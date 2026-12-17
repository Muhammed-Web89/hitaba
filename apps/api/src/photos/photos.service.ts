import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Photo, PhotoKind, User } from '@prisma/client';
import { RULES, type OwnPhoto, type PhotoRevealState } from '@hitaba/shared';
import sharp from 'sharp';
import { env } from '../config/env';
import { AiScreenService } from '../moderation/ai-screen.service';
import { ModerationService } from '../moderation/moderation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const URL_TTL = '10m';

interface PhotoTokenPayload {
  p: string;
  v: string;
  /** 1: bulanık sürüm (herkese açık fotoğraf). */
  b?: 1;
}

type Viewer = Pick<User, 'id' | 'role' | 'gender'>;

@Injectable()
export class PhotosService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly jwt: JwtService,
    private readonly ai: AiScreenService,
    private readonly moderation: ModerationService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    this.moderation.register('PHOTO', {
      apply: async ({ item, approved, reason }) => {
        const photo = await this.prisma.photo.update({
          where: { id: item.targetId },
          data: { status: approved ? 'APPROVED' : 'REJECTED', rejectionReason: reason, moderatedAt: new Date() },
        });
        if (!approved) await this.notifications.notify(photo.userId, 'photo_rejected', { photoId: photo.id, reason });
      },
      context: async (item, moderator) => {
        const photo = await this.prisma.photo.findUnique({ where: { id: item.targetId } });
        if (!photo) return null;
        return { photo: { id: photo.id, kind: photo.kind, status: photo.status }, url: await this.signedUrl(photo.id, moderator.id) };
      },
    });
  }

  // ── Sahibin işlemleri ─────────────────────────────────────────────────

  async upload(user: User, file: Express.Multer.File | undefined, kind: PhotoKind, isPublic = false): Promise<OwnPhoto> {
    if (!file) throw new BadRequestException({ error: 'file_required' });
    if (!ALLOWED_MIME.has(file.mimetype)) throw new BadRequestException({ error: 'unsupported_type' });

    const active = await this.prisma.photo.findMany({ where: { userId: user.id, status: { not: 'REJECTED' } } });
    if (active.length >= RULES.maxPhotos) throw new BadRequestException({ error: 'photo_limit' });

    // Yeniden kodlama: EXIF (konum dahil) ve tüm metadata atılır, boyut sınırlanır.
    let normalized: Buffer;
    try {
      normalized = await sharp(file.buffer, { failOn: 'error', limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 85, mozjpeg: true })
        .toBuffer();
    } catch {
      throw new BadRequestException({ error: 'invalid_image' });
    }

    const hasMain = active.some((p) => p.kind === 'MAIN');
    const finalKind: PhotoKind = !hasMain ? 'MAIN' : kind === 'MAIN' ? 'EXTRA' : kind;
    const storageKey = await this.storage.put(`photos/${user.id}`, normalized, 'jpg');
    const photo = await this.prisma.photo.create({
      data: { userId: user.id, kind: finalKind, position: active.length, storageKey, mime: 'image/jpeg', isPublic },
    });

    await this.moderation.enqueue({
      targetType: 'PHOTO',
      targetId: photo.id,
      subjectUserId: user.id,
      subjectGender: user.gender,
      aiFlags: await this.ai.screenImage(normalized),
    });
    return this.toOwn(photo, user.id);
  }

  async remove(user: User, photoId: string) {
    const photo = await this.prisma.photo.findFirst({ where: { id: photoId, userId: user.id } });
    if (!photo) throw new NotFoundException();
    await this.prisma.photo.delete({ where: { id: photo.id } });
    await this.prisma.moderationItem.updateMany({
      where: { targetType: 'PHOTO', targetId: photo.id, status: 'PENDING' },
      data: { status: 'REJECTED', reason: 'deleted_by_owner', decidedAt: new Date() },
    });
    await this.storage.remove(photo.storageKey);
    if (photo.kind === 'MAIN') {
      const next = await this.prisma.photo.findFirst({ where: { userId: user.id }, orderBy: { position: 'asc' } });
      if (next) await this.prisma.photo.update({ where: { id: next.id }, data: { kind: 'MAIN' } });
    }
  }

  async setMain(user: User, photoId: string) {
    const photo = await this.prisma.photo.findFirst({ where: { id: photoId, userId: user.id } });
    if (!photo) throw new NotFoundException();
    await this.prisma.$transaction([
      this.prisma.photo.updateMany({ where: { userId: user.id, kind: 'MAIN' }, data: { kind: 'EXTRA' } }),
      this.prisma.photo.update({ where: { id: photo.id }, data: { kind: 'MAIN' } }),
    ]);
  }

  /** Sahibin izni: fotoğraf profilde herkese bulanık gösterilsin mi. */
  async setPublic(user: User, photoId: string, isPublic: boolean) {
    const res = await this.prisma.photo.updateMany({ where: { id: photoId, userId: user.id }, data: { isPublic } });
    if (res.count === 0) throw new NotFoundException();
  }

  async listOwn(user: User): Promise<OwnPhoto[]> {
    const photos = await this.prisma.photo.findMany({ where: { userId: user.id }, orderBy: [{ kind: 'asc' }, { position: 'asc' }] });
    return Promise.all(photos.map((p) => this.toOwn(p, user.id)));
  }

  private async toOwn(p: Photo, ownerId: string): Promise<OwnPhoto> {
    return {
      id: p.id,
      kind: p.kind,
      status: p.status,
      rejectionReason: p.rejectionReason,
      isPublic: p.isPublic,
      url: await this.signedUrl(p.id, ownerId),
    };
  }

  // ── Herkese açık (bulanık) fotoğraflar ───────────────────────────────

  private publicPhotos(ownerId: string) {
    return this.prisma.photo.findMany({
      where: { userId: ownerId, status: 'APPROVED', isPublic: true },
      orderBy: [{ kind: 'asc' }, { position: 'asc' }],
    });
  }

  /**
   * Görüntüleyenin bu kişinin herkese açık fotoğraflarına göre durumu. Karşı cinsten kullanıcıya (ve önizlemede
   * sahibine) verilir; sahibin açık fotoğrafı yoksa null. Erişim (engel, onay) çağıran tarafından denetlenir.
   * signer: adresleri imzalayan kullanıcı (önizlemede sahibin kendisi).
   */
  async revealState(viewer: Viewer, ownerId: string, signer: string = viewer.id): Promise<PhotoRevealState | null> {
    if (viewer.role !== 'USER') return null;
    const photos = await this.publicPhotos(ownerId);
    if (!photos.length) return null;
    const r =
      viewer.id === ownerId || viewer.id === 'preview'
        ? null
        : await this.prisma.photoReveal.findUnique({ where: { viewerId_ownerId: { viewerId: viewer.id, ownerId } } });
    const now = new Date();
    const open = Boolean(r?.openUntil && r.openUntil > now);
    const retry = r?.declinedAt ? new Date(r.declinedAt.getTime() + RULES.photoRevealRequestCooldownHours * 3600_000) : null;
    return {
      blurUrls: await Promise.all(photos.map((p) => this.signedUrl(p.id, signer, true))),
      clearUrls: open ? await Promise.all(photos.map((p) => this.signedUrl(p.id, signer))) : [],
      openUntil: open ? r!.openUntil!.toISOString() : null,
      canOpen: !open && (!r || r.opens === 0 || r.granted > 0),
      requested: Boolean(r?.requestedAt),
      retryAfter: retry && retry > now ? retry.toISOString() : null,
    };
  }

  /** Net açılış: ilki serbest, sonrakiler sahibinin verdiği izinle. Birkaç dakika sonra yeniden bulanıklaşır. */
  async openReveal(viewer: Viewer, ownerId: string): Promise<PhotoRevealState> {
    if (!(await this.publicPhotos(ownerId)).length) throw new BadRequestException({ error: 'photo_not_available' });
    const until = new Date(Date.now() + RULES.photoRevealMinutes * 60_000);
    const key = { viewerId_ownerId: { viewerId: viewer.id, ownerId } };
    const r = await this.prisma.photoReveal.findUnique({ where: key });
    if (!r) {
      await this.prisma.photoReveal.create({ data: { viewerId: viewer.id, ownerId, opens: 1, openUntil: until } });
    } else if (r.openUntil && r.openUntil > new Date()) {
      // Zaten açık: süre uzamaz.
    } else {
      // Koşullu güncelleme: aynı izin iki kez kullanılamaz.
      const res = await this.prisma.photoReveal.updateMany({
        where: { viewerId: viewer.id, ownerId, ...(r.opens > 0 && { granted: { gt: 0 } }) },
        data: { opens: { increment: 1 }, openUntil: until, ...(r.opens > 0 && { granted: { decrement: 1 } }) },
      });
      if (res.count === 0) throw new ForbiddenException({ error: 'photo_view_not_granted' });
    }
    return (await this.revealState(viewer, ownerId))!;
  }

  /** Tekrar görmek için sahibinden izin ister (bekleyen tek istek; ret sonrası bir süre beklenir). */
  async requestReveal(viewer: Viewer, ownerId: string): Promise<PhotoRevealState> {
    const state = await this.revealState(viewer, ownerId);
    if (!state) throw new BadRequestException({ error: 'photo_not_available' });
    if (state.canOpen || state.openUntil) throw new BadRequestException({ error: 'photo_view_already_granted' });
    if (state.retryAfter) throw new BadRequestException({ error: 'photo_view_cooldown' });
    if (state.requested) return state;
    await this.prisma.photoReveal.update({
      where: { viewerId_ownerId: { viewerId: viewer.id, ownerId } },
      data: { requestedAt: new Date(), declinedAt: null },
    });
    await this.notifications.notify(ownerId, 'photo_reveal_requested', { viewerId: viewer.id });
    return { ...state, requested: true };
  }

  /** Sahibin kararı: onayda görüntüleyene bir açılış hakkı verilir. */
  async decideReveal(owner: User, viewerId: string, approve: boolean) {
    const res = await this.prisma.photoReveal.updateMany({
      where: { viewerId, ownerId: owner.id, requestedAt: { not: null } },
      data: approve ? { requestedAt: null, granted: 1, declinedAt: null } : { requestedAt: null, declinedAt: new Date() },
    });
    if (res.count === 0) throw new NotFoundException();
    await this.notifications.notify(viewerId, approve ? 'photo_reveal_granted' : 'photo_reveal_declined', { userId: owner.id });
    return { ok: true };
  }

  /** Sahibin bekleyen istekleri (bildirimdeki düğmeler için). */
  async pendingRevealRequests(owner: User): Promise<string[]> {
    const rows = await this.prisma.photoReveal.findMany({ where: { ownerId: owner.id, requestedAt: { not: null } }, select: { viewerId: true } });
    return rows.map((r) => r.viewerId);
  }

  // ── Erişim kuralları (§5.4) ──────────────────────────────────────────

  /**
   * - Sahibi her zaman görür.
   * - Moderatör/admin yalnızca kendi cinsiyetindeki kullanıcıların fotoğrafını görür.
   * - Kadın erkeğin fotoğrafını: erkek "akışta göster" demişse ya da aralarında açık bir eşleşme varsa.
   * - Erkek kadının fotoğrafını: yalnızca açtığı tek seferlik görüntülemenin birkaç dakikalık süresinde
   *   (her yeni görüntüleme kadının onayını ister — MatchingService.openPhoto/requestPhotoView).
   */
  async canView(viewer: Pick<User, 'id' | 'role' | 'gender'>, ownerId: string): Promise<boolean> {
    if (viewer.id === ownerId) return true;
    const owner = await this.prisma.user.findUnique({ where: { id: ownerId }, include: { profile: true } });
    if (!owner) return false;
    if (viewer.role !== 'USER') return viewer.gender === owner.gender;
    if (viewer.gender === owner.gender) return false;

    if (owner.gender === 'MALE') {
      if (owner.profile?.showPhotoInFeed) return true;
      const match = await this.prisma.match.findUnique({
        where: { maleId_femaleId: { maleId: owner.id, femaleId: viewer.id } },
      });
      return Boolean(match && match.stage !== 'CLOSED');
    }

    const match = await this.prisma.match.findUnique({
      where: { maleId_femaleId: { maleId: viewer.id, femaleId: owner.id } },
    });
    return Boolean(match?.malePhotoAccessUntil && match.malePhotoAccessUntil > new Date() && match.stage !== 'CLOSED');
  }

  /** Herkese açık fotoğrafın net hali: görüntüleyenin açık bir görüntüleme süresi varsa. */
  private async revealOpen(viewerId: string, photo: Pick<Photo, 'userId' | 'isPublic'>): Promise<boolean> {
    if (!photo.isPublic) return false;
    const r = await this.prisma.photoReveal.findUnique({ where: { viewerId_ownerId: { viewerId, ownerId: photo.userId } } });
    return Boolean(r?.openUntil && r.openUntil > new Date());
  }

  /** Yönetim paneli: kullanıcının tüm fotoğrafları (yalnızca aynı cinsiyetteki ekip üyesi görür, aksi halde null). */
  async forStaff(staff: User, ownerId: string) {
    if (!(await this.canView(staff, ownerId))) return null;
    const photos = await this.prisma.photo.findMany({ where: { userId: ownerId }, orderBy: [{ kind: 'asc' }, { position: 'asc' }, { createdAt: 'desc' }] });
    return Promise.all(
      photos.map(async (p) => ({ id: p.id, kind: p.kind, status: p.status, rejectionReason: p.rejectionReason, createdAt: p.createdAt, url: await this.signedUrl(p.id, staff.id) })),
    );
  }

  /** Onaylanmış bir fotoğrafı sonradan geri çevirir (ör. "gerçek değil" şikâyeti); kullanıcı yenisini yükler. */
  async rejectByStaff(staff: User, photoId: string, reason: string) {
    const photo = await this.prisma.photo.findUnique({ where: { id: photoId } });
    if (!photo) throw new NotFoundException();
    if (!(await this.canView(staff, photo.userId))) throw new ForbiddenException();
    await this.prisma.photo.update({ where: { id: photoId }, data: { status: 'REJECTED', rejectionReason: reason, moderatedAt: new Date() } });
    await this.notifications.notify(photo.userId, 'photo_rejected', { photoId, reason });
    await this.moderation.audit(staff.id, 'photo.reject', { targetType: 'PHOTO', targetId: photoId }, { reason });
    return { ok: true };
  }

  /** Görüntüleyenin erişebildiği onaylı fotoğrafların imzalı URL'leri. */
  async urlsFor(viewer: Pick<User, 'id' | 'role' | 'gender'>, ownerId: string): Promise<string[]> {
    if (!(await this.canView(viewer, ownerId))) return [];
    const photos = await this.prisma.photo.findMany({
      where: { userId: ownerId, status: 'APPROVED' },
      orderBy: [{ kind: 'asc' }, { position: 'asc' }],
    });
    return Promise.all(photos.map((p) => this.signedUrl(p.id, viewer.id)));
  }

  async signedUrl(photoId: string, viewerId: string, blur = false): Promise<string> {
    const payload: PhotoTokenPayload = { p: photoId, v: viewerId, ...(blur && { b: 1 as const }) };
    const t = await this.jwt.signAsync(payload, { secret: env.JWT_ACCESS_SECRET, audience: 'photo', expiresIn: URL_TTL });
    return `/photos/${photoId}/file?t=${t}`;
  }

  /** İmzalı URL'den dosyayı servis eder; kadın fotoğrafına izleyen adı + ID filigranı basar ve loglar. */
  async serve(photoId: string, token: string): Promise<Buffer> {
    let payload: PhotoTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<PhotoTokenPayload>(token, { secret: env.JWT_ACCESS_SECRET, audience: 'photo' });
    } catch {
      throw new ForbiddenException();
    }
    if (payload.p !== photoId) throw new ForbiddenException();

    const [photo, viewer] = await Promise.all([
      this.prisma.photo.findUnique({ where: { id: photoId }, include: { user: true } }),
      this.prisma.user.findUnique({ where: { id: payload.v }, include: { profile: true } }),
    ]);
    if (!photo || !viewer || viewer.status === 'BANNED') throw new NotFoundException();
    const isOwner = viewer.id === photo.userId;
    if (!isOwner && viewer.role === 'USER' && photo.status !== 'APPROVED') throw new NotFoundException();

    // Herkese açık fotoğrafın bulanık sürümü: sahibi ya da karşı cinsten onaylı bir kullanıcı.
    if (payload.b) {
      const allowed =
        isOwner ||
        (photo.isPublic && viewer.role === 'USER' && viewer.gender !== photo.user.gender && viewer.status === 'APPROVED' && photo.user.status === 'APPROVED');
      if (!allowed) throw new ForbiddenException();
      const blurred = await blur(await this.storage.get(photo.storageKey));
      return isOwner || photo.user.gender === 'MALE' ? blurred : watermark(blurred, viewer.id.slice(-8).toUpperCase());
    }

    // Erişim imza anında değil, servis anında yeniden doğrulanır (ör. pencere kapandıysa).
    if (!(await this.canView(viewer, photo.userId)) && !(await this.revealOpen(viewer.id, photo))) throw new ForbiddenException();

    const data = await this.storage.get(photo.storageKey);
    if (isOwner || photo.user.gender === 'MALE') return data;

    await this.prisma.photoView.create({ data: { photoId, viewerId: viewer.id } });
    return watermark(data, viewer.id.slice(-8).toUpperCase());
  }
}

/**
 * Bulanık sürüm: yüz hatları seçilmez ama kişi ve ortam tamamen kaybolmaz (hafif, ~%15 bulanıklık).
 * Küçültülmüş kopyada yapılır; net hali istemciye hiç gitmez (CSS bulanıklığı tarayıcıda kaldırılabilirdi).
 */
async function blur(data: Buffer): Promise<Buffer> {
  const img = sharp(data).rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true });
  const { info, data: small } = await img.jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  const sigma = Math.max(4, Math.round(Math.min(info.width, info.height) * BLUR_RATIO));
  return sharp(small).blur(sigma).jpeg({ quality: 78 }).toBuffer();
}
/** Bulanıklık kısa kenarın bu oranı kadar (sigma). Artırınca yüz daha belirsiz olur. */
const BLUR_RATIO = 0.016;

/**
 * Kadın fotoğrafı filigranı: seyrek, kontursuz "hitaba.me" yazısı (çapraz) + sağ alt köşede küçük bakan kodu.
 * Kod, fotoğraf dışarı sızarsa kimin görüntülediğini bulmaya yarar (PhotoView kaydıyla eşleşir).
 */
async function watermark(data: Buffer, viewerCode: string): Promise<Buffer> {
  const img = sharp(data);
  const { width = 1200, height = 1200 } = await img.metadata();
  const size = Math.round(Math.min(width, height) / 9);
  const stepX = size * 6;
  const stepY = size * 3.2;
  const marks: string[] = [];
  for (let row = 0, y = -height * 0.5; y < height * 1.5; row++, y += stepY) {
    for (let x = -width * 0.5 + (row % 2) * (stepX / 2); x < width * 1.5; x += stepX) {
      marks.push(`<text x="${Math.round(x)}" y="${Math.round(y)}">hitaba.me</text>`);
    }
  }
  const code = viewerCode.replace(/[^A-Z0-9]/g, '');
  const small = Math.max(12, Math.round(Math.min(width, height) / 45));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <g transform="rotate(-28 ${width / 2} ${height / 2})" fill="#ffffff" fill-opacity="0.2"
       font-family="sans-serif" font-size="${size}" font-weight="700" letter-spacing="2">${marks.join('')}</g>
    <text x="${width - small}" y="${height - small}" text-anchor="end" fill="#ffffff" fill-opacity="0.45"
       font-family="monospace" font-size="${small}">${code}</text>
  </svg>`;
  return img.composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).jpeg({ quality: 82 }).toBuffer();
}
