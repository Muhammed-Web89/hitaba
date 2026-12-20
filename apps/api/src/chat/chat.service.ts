import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import type { Chat, ChatCloseReason, Match, Message, MessageReaction, Prisma, User } from '@prisma/client';
import {
  ageFromBirthDate,
  RULES,
  scanForContactInfo,
  type ChatMessage,
  type ChatParticipantInfo,
  type ChatSummary,
  type MahramContactInput,
  type Reaction,
} from '@hitaba/shared';
import { decrypt, encrypt } from '../common/crypto';
import { ageRange, hours, minutes, startOfLocalDay } from '../common/time';
import { ConnectsService } from '../connects/connects.service';
import { ModerationService } from '../moderation/moderation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { REVIEW_EMAILS } from '../config/production-checks';

type ChatWithMatch = Chat & { match: Match };
type MessageWithReactions = Message & { reactions: MessageReaction[] };

/** Moderatör notu: SYSTEM mesajı, metni bu önekle başlar; istemci başlıklı kart olarak gösterir. */
export const MODERATOR_NOTE_PREFIX = 'moderator_note:';

/** Sistem mesajları anahtar olarak saklanır, istemci çevirir. */
export type SystemMessageKey =
  | 'chat_opened'
  | 'chat_reopened'
  | 'chat_paused_contact'
  | 'chat_resumed'
  | 'silence_reminder_1'
  | 'silence_reminder_2'
  | 'chat_closed_user'
  | 'chat_closed_silence'
  | 'chat_closed_moderator'
  | 'chat_closed_ban'
  | 'chat_extension_requested'
  | 'chat_extended'
  | 'chat_extension_denied'
  | 'chat_daily_pause'
  | 'chat_moderator_warning';

const OPEN_STATUSES = ['ACTIVE', 'PAUSED'] as const;

/**
 * Doğrudan iletişim bilgisi (numara, e-posta, link, kullanıcı adı): mesaj tutulur VE sohbet moderatör bakana dek durur.
 * Diğerleri (niyet sözcükleri, küfür, sayı kuralı) yalnızca o mesajı tutar; sohbet devam eder.
 */
const PAUSING_SIGNALS = ['PHONE', 'EMAIL', 'URL', 'HANDLE', 'MESSENGER'];
const pauses = (signals: string[]) => signals.some((s) => PAUSING_SIGNALS.includes(s));

/** Neredeyse yalnızca sayıdan oluşan mesaj (numarayı parça parça gönderme denemesi). */
const numberOnly = (text: string) => /\d/.test(text) && (text.match(/\p{L}/gu)?.length ?? 0) < 3;

/** Mesajdaki sayılar (Arapça-Hint rakamları dahil). */
function numbersIn(text: string): string[] {
  return text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).match(/\d+/g) ?? [];
}

@Injectable()
export class ChatService implements OnModuleInit {
  private readonly log = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly connects: ConnectsService,
    private readonly moderation: ModerationService,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
  ) {}

  onModuleInit() {
    this.moderation.register('MESSAGE', {
      apply: async ({ item, moderator, approved, reason, warn }) => {
        const msg = await this.prisma.message.update({
          where: { id: item.targetId },
          data: { state: approved ? 'DELIVERED' : 'REJECTED' },
          include: { reactions: true },
        });
        if (approved) {
          this.realtime.toChat(msg.chatId, 'message:new', toChatMessage(msg));
          if (msg.senderId) void this.alertRecipient(msg.chatId, msg.senderId);
        }
        else this.realtime.toChat(msg.chatId, 'message:updated', toChatMessage(msg));
        // Uyarı: mesaj iletilmez, gönderen engellenmez; sohbette herkese hatırlatma, gönderene kişisel uyarı.
        if (warn && msg.senderId) {
          const sys = await this.prisma.$transaction((tx) => this.systemMessage(tx, msg.chatId, 'chat_moderator_warning'));
          this.emitNew(sys);
          await this.notifications.notify(msg.senderId, 'chat_warning', { chatId: msg.chatId, ...(reason && { reason }) });
          await this.resumeIfClear(msg.chatId);
          return;
        }
        // Moderatörün reddettiği tutulmuş mesaj kural ihlalidir (iletişim bilgisi, kural dışı sayı, küfür): gönderen engellenir.
        if (!approved && moderator && msg.senderId) {
          await this.banForViolation(msg.senderId, moderator.id, reason ?? 'Sohbet kuralı ihlali (moderatör onayladı)');
          return;
        }
        await this.resumeIfClear(msg.chatId);
      },
      context: async (item, moderator) => {
        const msg = await this.prisma.message.findUnique({ where: { id: item.targetId } });
        if (!msg) return null;
        const warnings = msg.senderId ? await this.prisma.notification.count({ where: { userId: msg.senderId, type: 'chat_warning' } }) : 0;
        return { message: msg, warnings, transcript: await this.transcriptForModerator(moderator, msg.chatId) };
      },
    });

    this.moderation.register('CHAT_EXTENSION', {
      apply: async ({ item, approved }) => {
        const chat = await this.prisma.chat.findUnique({ where: { id: item.targetId }, include: { match: true } });
        if (!chat) return;
        const sys = await this.prisma.$transaction(async (tx) => {
          await tx.chat.update({
            where: { id: chat.id },
            data: { extensionRequestedAt: null, ...(approved && { quotaResetAt: new Date(), lastActivityAt: new Date(), reminder1SentAt: null, reminder2SentAt: null }) },
          });
          return this.systemMessage(tx, chat.id, approved ? 'chat_extended' : 'chat_extension_denied');
        });
        this.emitNew(sys);
        this.emitStatus(chat.id);
        await Promise.all(
          [chat.match.maleId, chat.match.femaleId].map((u) =>
            this.notifications.notify(u, approved ? 'chat_extended' : 'chat_extension_denied', { chatId: chat.id }),
          ),
        );
      },
      context: async (item, moderator) => ({ transcript: await this.transcriptForModerator(moderator, item.targetId) }),
    });

    this.moderation.register('MAHRAM_CONTACT', {
      apply: async ({ item, moderator, approved }) => {
        const mc = await this.prisma.mahramContact.update({
          where: { id: item.targetId },
          data: { status: approved ? 'APPROVED' : 'REJECTED', decidedById: moderator?.id ?? null, decidedAt: new Date() },
        });
        if (!approved) {
          await this.notifications.notify(mc.submittedById, 'mahram_rejected', { chatId: mc.chatId });
          return;
        }
        const pair = await this.prisma.chat.findUnique({ where: { id: mc.chatId }, include: { match: true } });
        const blocked = pair
          ? await this.prisma.block.count({
              where: { OR: [{ fromId: pair.match.maleId, toId: pair.match.femaleId }, { fromId: pair.match.femaleId, toId: pair.match.maleId }] },
            })
          : 1;
        // Bu arada engelleme olduysa numara sohbete yazılmaz.
        if (blocked) return;
        const payload = { name: mc.name, relation: mc.relation, contact: decrypt(mc.contactEnc), note: mc.note };
        const msg = await this.prisma.message.create({
          data: { chatId: mc.chatId, senderId: mc.submittedById, kind: 'MAHRAM_CONTACT', text: JSON.stringify(payload) },
          include: { reactions: true },
        });
        const chat = await this.prisma.chat.update({
          where: { id: mc.chatId },
          data: { mahramSharedAt: new Date(), lastActivityAt: new Date() },
          include: { match: true },
        });
        this.realtime.toChat(chat.id, 'message:new', toChatMessage(msg));
        await Promise.all(
          [chat.match.maleId, chat.match.femaleId].map((u) => this.notifications.notify(u, 'mahram_approved', { chatId: chat.id })),
        );
      },
      context: async (item) => {
        const mc = await this.prisma.mahramContact.findUnique({ where: { id: item.targetId } });
        if (!mc) return null;
        const { contactEnc, ...rest } = mc;
        const contact = decrypt(contactEnc);
        const chat = await this.prisma.chat.findUnique({
          where: { id: mc.chatId },
          include: { match: { include: { male: { include: { profile: true } }, female: { include: { profile: true } } } } },
        });
        const other = chat && (chat.match.maleId === mc.submittedById ? chat.match.female : chat.match.male);
        // Aynı numara başka kullanıcıların mahrem bilgisinde de geçiyorsa (ör. kendi numarasını "akam" diye veriyorsa) moderatör görsün.
        const digits = contact.replace(/\D/g, '');
        const others = await this.prisma.mahramContact.findMany({ where: { id: { not: mc.id } }, select: { id: true, contactEnc: true, submittedById: true, chatId: true, name: true, relation: true } });
        const sameContact = digits.length >= 7
          ? others.filter((o) => decrypt(o.contactEnc).replace(/\D/g, '').endsWith(digits.slice(-9))).map(({ contactEnc: _, ...o }) => o)
          : [];
        return {
          mahramContact: { ...rest, contact },
          chat: chat && { id: chat.id, status: chat.status, other: other && { id: other.id, displayName: other.profile?.displayName ?? null } },
          sameContact,
        };
      },
    });
  }

  // ── Açma / kapama ─────────────────────────────────────────────────────

  /** Erkek 1 connect harcayarak sohbeti açar (§5.5). Kadının aynı anda tek aktif sohbeti olabilir. */
  async open(viewer: User, matchId: string): Promise<ChatSummary> {
    if (viewer.gender !== 'MALE') throw new ForbiddenException({ error: 'only_brother_opens' });
    const match = await this.prisma.match.findUnique({ where: { id: matchId }, include: { chat: true, female: true } });
    if (!match || match.maleId !== viewer.id) throw new NotFoundException();
    if (match.stage !== 'PHOTO_APPROVED' || match.chat) throw new BadRequestException({ error: 'invalid_stage' });
    if (match.female.status !== 'APPROVED') throw new BadRequestException({ error: 'counterpart_unavailable' });

    const [maleModeratorId, femaleModeratorId] = await Promise.all([this.pickModerator('MALE'), this.pickModerator('FEMALE')]);

    const { chat, sys } = await this.prisma.$transaction(async (tx) => {
      await this.lockFemale(tx, match.femaleId);
      await this.assertFemaleFree(tx, match.femaleId);
      const chat = await tx.chat.create({
        data: { matchId, openedById: viewer.id, connectSpent: RULES.chatOpenCost, maleModeratorId, femaleModeratorId },
      });
      await this.connects.spend(tx, viewer.id, RULES.chatOpenCost, chat.id, 'chat_open');
      await tx.match.update({ where: { id: matchId }, data: { stage: 'CHAT_OPEN' } });
      return { chat, sys: await this.systemMessage(tx, chat.id, 'chat_opened') };
    });
    this.emitNew(sys);

    await this.notifications.notify(match.femaleId, 'chat_opened', { chatId: chat.id });
    void this.notifications.refreshTelegramStatus(viewer.id);
    return this.summary(viewer, chat.id);
  }

  /** Kapanan sohbet bir kez, 1 connect karşılığı yeniden açılabilir. */
  async reopen(viewer: User, chatId: string): Promise<ChatSummary> {
    const chat = await this.participantChat(viewer, chatId);
    if (!this.canReopen(viewer, chat)) throw new BadRequestException({ error: 'cannot_reopen' });
    const blocked = await this.prisma.block.count({
      where: { OR: [{ fromId: chat.match.maleId, toId: chat.match.femaleId }, { fromId: chat.match.femaleId, toId: chat.match.maleId }] },
    });
    if (blocked) throw new BadRequestException({ error: 'cannot_reopen' });

    const sys = await this.prisma.$transaction(async (tx) => {
      await this.lockFemale(tx, chat.match.femaleId);
      await this.assertFemaleFree(tx, chat.match.femaleId);
      await this.connects.spend(tx, viewer.id, RULES.chatReopenCost, chat.id, 'chat_reopen');
      await tx.chat.update({
        where: { id: chat.id },
        data: {
          status: 'ACTIVE',
          closeReason: null,
          closedAt: null,
          closedById: null,
          reopenCount: { increment: 1 },
          connectSpent: { increment: RULES.chatReopenCost },
          lastActivityAt: new Date(),
          reminder1SentAt: null,
          reminder2SentAt: null,
        },
      });
      return this.systemMessage(tx, chat.id, 'chat_reopened');
    });
    this.emitNew(sys);
    this.emitStatus(chat.id);
    await this.notifications.notify(chat.match.femaleId, 'chat_opened', { chatId: chat.id });
    void this.notifications.refreshTelegramStatus(viewer.id);
    return this.summary(viewer, chat.id);
  }

  async closeByUser(viewer: User, chatId: string) {
    const chat = await this.participantChat(viewer, chatId);
    if (chat.status === 'CLOSED') return this.summary(viewer, chatId);
    await this.close(chat, 'USER', viewer.id);
    return this.summary(viewer, chatId);
  }

  /**
   * Sohbeti kapatır. Moderatör kapatması ve karşı tarafın banlanmasında açan tarafa
   * harcadığı connect otomatik iade edilir (§5.7).
   */
  async close(chat: ChatWithMatch, reason: ChatCloseReason, closedById: string | null, refundOpener = false) {
    const key: SystemMessageKey =
      reason === 'USER' ? 'chat_closed_user' : reason === 'SILENCE' ? 'chat_closed_silence' : reason === 'BAN' ? 'chat_closed_ban' : 'chat_closed_moderator';
    const sys = await this.prisma.$transaction(async (tx) => {
      await tx.chat.update({
        where: { id: chat.id },
        data: { status: 'CLOSED', closeReason: reason, closedById, closedAt: new Date(), pausedReason: null },
      });
      if (refundOpener) await this.connects.refund(tx, chat.openedById, chat.connectSpent, chat.id, `refund_${reason.toLowerCase()}`);
      return this.systemMessage(tx, chat.id, key);
    });
    this.emitNew(sys);
    this.emitStatus(chat.id);
    await Promise.all(
      [chat.match.maleId, chat.match.femaleId]
        .filter((u) => u !== closedById)
        .map((u) => this.notifications.notify(u, 'chat_closed', { chatId: chat.id, reason })),
    );
    await this.releaseHeldLikes(chat.match.femaleId);
  }

  /** Kadının açık sohbeti kalmadıysa, sohbet sürerken bekletilen beğeniler ona iletilir (tek toplu bildirim). */
  private async releaseHeldLikes(femaleId: string) {
    const open = await this.prisma.chat.count({ where: { status: { in: [...OPEN_STATUSES] }, match: { femaleId } } });
    if (open) return;
    const { count } = await this.prisma.like.updateMany({ where: { toId: femaleId, held: true }, data: { held: false } });
    if (count) await this.notifications.notify(femaleId, 'likes_released', { count });
  }

  /**
   * Yönetici, yanlışlıkla kapanan sohbeti yeniden açar. İki taraf da onaylı olmalı ve başka açık sohbeti olmamalı.
   * Kapanışta yapılan jeton iadesi geri alınmaz.
   */
  async reopenByAdmin(chatId: string) {
    const chat = await this.prisma.chat.findUnique({ where: { id: chatId }, include: { match: { include: { male: true, female: true } } } });
    if (!chat) throw new NotFoundException();
    if (chat.status !== 'CLOSED') throw new BadRequestException({ error: 'chat_not_closed' });
    if (chat.match.male.status !== 'APPROVED' || chat.match.female.status !== 'APPROVED') throw new BadRequestException({ error: 'reopen_users_not_approved' });
    const others = await this.prisma.chat.count({
      where: { id: { not: chatId }, status: { in: [...OPEN_STATUSES] }, match: { OR: [{ femaleId: chat.match.femaleId }, { maleId: chat.match.maleId }] } },
    });
    if (others) throw new BadRequestException({ error: 'reopen_other_chat_open' });
    const sys = await this.prisma.$transaction(async (tx) => {
      await tx.chat.update({
        where: { id: chatId },
        data: { status: 'ACTIVE', closeReason: null, closedById: null, closedAt: null, pausedReason: null, lastActivityAt: new Date(), reminder1SentAt: null, reminder2SentAt: null },
      });
      return this.systemMessage(tx, chatId, 'chat_resumed');
    });
    this.emitNew(sys);
    this.emitStatus(chatId);
  }

  /** Moderatörün sohbete yazdığı serbest uyarı/hatırlatma; iki taraf da sohbette görür. */
  async moderatorNote(chatId: string, text: string) {
    const chat = await this.prisma.chat.findUnique({ where: { id: chatId }, include: { match: true } });
    if (!chat) throw new NotFoundException();
    const sys = await this.prisma.message.create({ data: { chatId, kind: 'SYSTEM', text: `${MODERATOR_NOTE_PREFIX}${text}` }, include: { reactions: true } });
    this.emitNew(sys);
    return chat;
  }

  /** Ban: kullanıcının tüm açık sohbetleri kapanır; karşı taraf açtıysa ona iade yapılır. */
  async closeAllForBan(userId: string, moderatorId: string) {
    const chats = await this.prisma.chat.findMany({
      where: { status: { in: [...OPEN_STATUSES] }, match: { OR: [{ maleId: userId }, { femaleId: userId }] } },
      include: { match: true },
    });
    for (const chat of chats) await this.close(chat, 'BAN', moderatorId, chat.openedById !== userId);
  }

  async extend(viewer: User, chatId: string) {
    const chat = await this.participantChat(viewer, chatId);
    if (chat.status !== 'ACTIVE') throw new BadRequestException({ error: 'chat_not_active' });
    await this.prisma.chat.update({
      where: { id: chatId },
      data: { lastActivityAt: new Date(), reminder1SentAt: null, reminder2SentAt: null },
    });
    return this.summary(viewer, chatId);
  }

  /**
   * Sohbet kuralları: iletişim bilgisi, niyet ve yasaklı kelimeler; ayrıca sayılar en fazla
   * {chatNumberMaxDigits} haneli olabilir ve sohbet boyunca en fazla {chatNumberMaxTimes} mesajda yeni sayı geçebilir
   * (daha önce yazılan sayıyı tekrar etmek sayılmaz).
   * Kural dışı mesaj karşı tarafa iletilmez, moderatöre tutulur.
   */
  private async screen(viewer: User, chatId: string, text: string, excludeId?: string) {
    const scan = scanForContactInfo(text);
    const signals: string[] = [...scan.signals];
    const numbers = numbersIn(text);
    if (numbers.length && !signals.includes('PHONE')) {
      const tooLong = numbers.some((n) => n.length > RULES.chatNumberMaxDigits);
      if (tooLong) signals.push('DIGITS');
      else {
        // Daha önce yazılmış bir sayıyı tekrar etmek (ör. "1 ta farzand" iki kez) yeni bir hak harcamaz;
        // yalnızca yeni sayı getiren mesajlar sınıra sayılır.
        const earlier = await this.prisma.message.findMany({
          where: { chatId, senderId: viewer.id, kind: 'TEXT', ...(excludeId && { id: { not: excludeId } }) },
          select: { text: true, history: true },
          orderBy: { createdAt: 'asc' },
        });
        const seen = new Set<string>();
        let times = 0;
        for (const m of earlier) {
          const ns = [m.text, ...m.history].flatMap(numbersIn);
          if (ns.some((n) => !seen.has(n))) times++;
          ns.forEach((n) => seen.add(n));
        }
        const fresh = numbers.some((n) => !seen.has(n));
        // Art arda iki "yalnızca sayı" mesajı: numara parçalara bölünerek gönderiliyor olabilir.
        const last = earlier.at(-1);
        const split = fresh && numberOnly(text) && last !== undefined && numberOnly(last.text);
        if ((fresh && times >= RULES.chatNumberMaxTimes) || split) signals.push('DIGITS');
      }
    }
    return { blocked: signals.length > 0, signals };
  }

  /** Kural ihlali (moderatör tutulmuş mesajı reddetti): hesap engellenir, bakiyesi sıfırlanır, açık sohbetleri kapanır. */
  private async banForViolation(userId: string, moderatorId: string, reason: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.role !== 'USER' || user.status === 'BANNED' || user.status === 'DELETED') return;
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: 'BANNED', statusReason: reason, tokenVersion: { increment: 1 } } });
      await this.connects.zeroOut(tx, userId);
    });
    await this.closeAllForBan(userId, moderatorId);
    await this.moderation.audit(moderatorId, 'user.ban', { targetType: 'USER', targetId: userId }, { reason, auto: 'chat_violation' });
  }

  // ── Mesajlar ──────────────────────────────────────────────────────────

  async send(viewer: User, chatId: string, text: string, clientId?: string): Promise<ChatMessage> {
    const trimmed = text.trim().slice(0, RULES.messageMaxChars);
    if (!trimmed) throw new BadRequestException({ error: 'empty_message' });
    // Sohbet kontrolü ile tekrar gönderim kontrolü aynı anda: istemci "tekrar dene" dediğinde
    // ilk deneme aslında ulaşmışsa aynı mesaj ikinci kez yazılmaz.
    const [chat, existing] = await Promise.all([
      this.participantChat(viewer, chatId),
      clientId ? this.prisma.message.findFirst({ where: { chatId, senderId: viewer.id, clientId }, include: { reactions: true } }) : null,
    ]);
    if (existing) return toChatMessage(existing);
    if (chat.status === 'CLOSED') throw new BadRequestException({ error: 'chat_closed' });
    if (chat.status === 'PAUSED') throw new BadRequestException({ error: 'chat_paused' });
    const sentToday = await this.dailyUsed(chatId, viewer);
    if (sentToday >= RULES.chatDailyMessages) throw new BadRequestException({ error: 'daily_limit_reached' });

    const scan = await this.screen(viewer, chatId, trimmed);
    const created = this.prisma.message.create({
      data: {
        chatId,
        senderId: viewer.id,
        text: trimmed,
        clientId: clientId ?? null,
        state: scan.blocked ? 'HELD' : 'DELIVERED',
        contactSignals: scan.signals,
      },
      include: { reactions: true },
    });

    if (scan.blocked) {
      const msg = await created;
      await this.holdForModeration(viewer, chat, msg, scan.signals);
      return toChatMessage(msg);
    }
    // Mesaj kaydı ile sohbet etkinliği güncellemesi birbirini beklemez.
    const [msg] = await Promise.all([
      created,
      this.prisma.chat.update({
        where: { id: chatId },
        data: { lastActivityAt: new Date(), reminder1SentAt: null, reminder2SentAt: null },
      }),
    ]);
    this.realtime.toChat(chatId, 'message:new', toChatMessage(msg));
    void this.alertRecipient(chatId, viewer.id);
    if (sentToday + 1 === RULES.chatDailyMessages) await this.dailyPauseNotice(chatId, viewer);
    return toChatMessage(msg);
  }

  /** Karşı taraf sohbete bakmıyorsa haber verir: uygulamadaysa ekranda, değilse Telegram'dan. Hata gönderimi bozmaz. */
  private async alertRecipient(chatId: string, senderId: string) {
    try {
      // Yazan kişi sohbeti okumuş demektir.
      await this.notifications.markChatRead(senderId, chatId);
      const chat = await this.prisma.chat.findUnique({ where: { id: chatId }, include: { match: true } });
      if (!chat) return;
      const recipientId = chat.match.maleId === senderId ? chat.match.femaleId : chat.match.maleId;
      const { viewing, present } = await this.realtime.presence(recipientId, chatId);
      if (viewing) return;
      const sender = await this.prisma.profile.findUnique({ where: { userId: senderId }, select: { displayName: true } });
      const name = sender?.displayName || 'Hitaba';
      this.realtime.toUser(recipientId, 'message:alert', { chatId, name });
      await this.notifications.chatMessage(recipientId, chatId, name, present);
    } catch (e) {
      this.log.warn(`message alert failed: ${(e as Error).message}`);
    }
  }

  /** Bugün (yazanın yerel günü) bu sohbette yazdığı mesajlar; tutulan ve silinenler dahil. */
  private dailyUsed(chatId: string, viewer: User) {
    return this.prisma.message.count({
      where: { chatId, senderId: viewer.id, kind: 'TEXT', createdAt: { gte: startOfLocalDay(viewer.timezone) } },
    });
  }

  /** Günlük hakkı dolunca iki tarafa nikâha teşvik eden, namahremle gereksiz sohbetten sakındıran hatırlatma (günde bir kez). */
  private async dailyPauseNotice(chatId: string, viewer: User) {
    const already = await this.prisma.message.findFirst({
      where: { chatId, kind: 'SYSTEM', text: 'chat_daily_pause', createdAt: { gte: startOfLocalDay(viewer.timezone) } },
    });
    if (already) return;
    const sys = await this.prisma.$transaction((tx) => this.systemMessage(tx, chatId, 'chat_daily_pause'));
    this.emitNew(sys);
  }

  async edit(viewer: User, messageId: string, text: string): Promise<ChatMessage> {
    const msg = await this.ownMessage(viewer, messageId);
    if (msg.kind !== 'TEXT' || msg.state !== 'DELIVERED' || msg.deletedAt) throw new BadRequestException({ error: 'not_editable' });
    if (Date.now() - msg.createdAt.getTime() > minutes(RULES.messageEditWindowMinutes)) {
      throw new BadRequestException({ error: 'edit_window_passed' });
    }
    const chat = await this.participantChat(viewer, msg.chatId);
    if (chat.status !== 'ACTIVE') throw new BadRequestException({ error: 'chat_not_active' });

    const trimmed = text.trim().slice(0, RULES.messageMaxChars);
    const scan = await this.screen(viewer, chat.id, trimmed, msg.id);
    const updated = await this.prisma.message.update({
      where: { id: msg.id },
      data: {
        text: trimmed,
        editedAt: new Date(),
        history: { push: msg.text },
        state: scan.blocked ? 'HELD' : 'DELIVERED',
        contactSignals: scan.signals,
      },
      include: { reactions: true },
    });
    if (scan.blocked) {
      // Karşı tarafta önceki sürüm de gizlenir (tutulmuş mesaj teslim edilmemiş sayılır).
      this.realtime.toChat(chat.id, 'message:updated', { ...toChatMessage(updated), text: '', deleted: true });
      await this.holdForModeration(viewer, chat, updated, scan.signals);
    } else {
      this.realtime.toChat(chat.id, 'message:updated', toChatMessage(updated));
    }
    return toChatMessage(updated);
  }

  async remove(viewer: User, messageId: string): Promise<ChatMessage> {
    const msg = await this.ownMessage(viewer, messageId);
    if (msg.kind === 'MAHRAM_CONTACT') return this.withdrawMahram(msg.id, viewer.id, 'user');
    if (msg.kind !== 'TEXT') throw new BadRequestException({ error: 'not_deletable' });
    const updated = await this.prisma.message.update({
      where: { id: msg.id },
      data: { deletedAt: new Date() },
      include: { reactions: true },
    });
    this.realtime.toChat(msg.chatId, 'message:updated', toChatMessage(updated));
    return toChatMessage(updated);
  }

  /**
   * Mahrem iletişim kartını geri çeker: karşı taraf, veli ve sohbet geçmişi numarayı artık görmez.
   * Mesaj metnindeki açık numara silinir (yalnızca ad/yakınlık kalır); şifreli kayıt moderasyon için MahramContact'ta durur.
   */
  async withdrawMahram(messageId: string, actorId: string | null, by: 'user' | 'moderator' | 'block'): Promise<ChatMessage> {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!msg || msg.kind !== 'MAHRAM_CONTACT') throw new NotFoundException();
    let kept: Record<string, unknown> = {};
    try {
      const { name, relation } = JSON.parse(msg.text) as { name?: string; relation?: string };
      kept = { name, relation };
    } catch {
      /* yoksay */
    }
    const updated = await this.prisma.message.update({
      where: { id: msg.id },
      data: { deletedAt: msg.deletedAt ?? new Date(), text: JSON.stringify({ ...kept, withdrawn: by }) },
      include: { reactions: true },
    });
    await this.moderation.audit(actorId, 'mahram.withdraw', { targetType: 'MESSAGE', targetId: msg.id }, { by, chatId: msg.chatId });
    this.realtime.toChat(msg.chatId, 'message:updated', toChatMessage(updated));
    return toChatMessage(updated);
  }

  /** Engellemede sohbetteki tüm mahrem kartları (iki tarafın) gizlenir. */
  async withdrawAllMahram(chatId: string, actorId: string) {
    const rows = await this.prisma.message.findMany({ where: { chatId, kind: 'MAHRAM_CONTACT', deletedAt: null }, select: { id: true } });
    for (const r of rows) await this.withdrawMahram(r.id, actorId, 'block');
  }

  async react(viewer: User, messageId: string, reaction: Reaction | null): Promise<ChatMessage> {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!msg || msg.state !== 'DELIVERED' || msg.deletedAt) throw new NotFoundException();
    await this.participantChat(viewer, msg.chatId);
    if (reaction) {
      await this.prisma.messageReaction.upsert({
        where: { messageId_userId: { messageId, userId: viewer.id } },
        create: { messageId, userId: viewer.id, reaction },
        update: { reaction },
      });
    } else {
      await this.prisma.messageReaction.deleteMany({ where: { messageId, userId: viewer.id } });
    }
    const updated = await this.prisma.message.findUniqueOrThrow({ where: { id: messageId }, include: { reactions: true } });
    this.realtime.toChat(msg.chatId, 'message:updated', toChatMessage(updated));
    return toChatMessage(updated);
  }

  /** Katılımcı görünümü: teslim edilmiş mesajlar + kendi tutulmuş mesajları; silinenler boş gösterilir. */
  async messages(viewer: User, chatId: string, before?: string): Promise<ChatMessage[]> {
    await this.participantChat(viewer, chatId);
    const rows = await this.prisma.message.findMany({
      where: {
        chatId,
        OR: [{ state: 'DELIVERED' }, { senderId: viewer.id, state: { in: ['HELD', 'REJECTED'] } }],
        ...(before && { createdAt: { lt: new Date(before) } }),
      },
      include: { reactions: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.reverse().map(toChatMessage);
  }

  /** Moderatör görünümü: her şey — silinen, düzenleme geçmişi, tutulmuş mesajlar. Erişim loglanır. */
  async transcriptForModerator(moderator: User, chatId: string) {
    await this.moderation.audit(moderator.id, 'chat.read', { targetType: 'CHAT', targetId: chatId });
    return this.prisma.message.findMany({
      where: { chatId },
      include: { reactions: true, sender: { select: { id: true, gender: true } } },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
  }

  // ── Mahrem iletişim paylaşımı (§5.6) ─────────────────────────────────

  async submitMahramContact(viewer: User, chatId: string, input: MahramContactInput) {
    const chat = await this.participantChat(viewer, chatId);
    if (chat.status !== 'ACTIVE') throw new BadRequestException({ error: 'chat_not_active' });
    const pending = await this.prisma.mahramContact.count({ where: { chatId, submittedById: viewer.id, status: 'PENDING' } });
    if (pending) throw new BadRequestException({ error: 'mahram_pending' });
    const mc = await this.prisma.mahramContact.create({
      data: {
        chatId,
        submittedById: viewer.id,
        name: input.name,
        relation: input.relation,
        contactEnc: encrypt(input.contact),
        note: input.note ?? null,
      },
    });
    await this.moderation.enqueue({
      targetType: 'MAHRAM_CONTACT',
      targetId: mc.id,
      subjectUserId: viewer.id,
      subjectGender: viewer.gender,
    });
    return { id: mc.id, status: mc.status };
  }

  // ── Listeleme ─────────────────────────────────────────────────────────

  async list(viewer: User): Promise<ChatSummary[]> {
    const chats = await this.prisma.chat.findMany({
      where: { match: viewer.gender === 'MALE' ? { maleId: viewer.id } : { femaleId: viewer.id } },
      orderBy: { lastActivityAt: 'desc' },
      take: 50,
      select: { id: true },
    });
    return Promise.all(chats.map((c) => this.summary(viewer, c.id)));
  }

  async summary(viewer: User, chatId: string): Promise<ChatSummary> {
    const chat = await this.participantChat(viewer, chatId);
    const otherId = viewer.id === chat.match.maleId ? chat.match.femaleId : chat.match.maleId;
    const [other, last, witnesses, wali, used] = await Promise.all([
      this.prisma.profile.findUnique({ where: { userId: otherId } }),
      this.prisma.message.findFirst({
        where: { chatId, state: 'DELIVERED', deletedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.witness.findMany({ where: { femaleId: chat.match.femaleId }, select: { relation: true } }),
      this.prisma.waliLink.findUnique({ where: { femaleId: chat.match.femaleId }, select: { id: true } }),
      this.dailyUsed(chatId, viewer),
    ]);
    const watchers: ChatParticipantInfo = {
      maleModerator: Boolean(chat.maleModeratorId),
      femaleModerator: Boolean(chat.femaleModeratorId),
      aiModerator: true,
      witnesses,
      hasWali: Boolean(wali),
    };
    return {
      id: chat.id,
      matchId: chat.matchId,
      status: chat.status,
      pausedReason: chat.pausedReason,
      closeReason: chat.closeReason,
      other: {
        userId: otherId,
        displayName: other?.displayName ?? '',
        ageRange: other?.birthDate ? ageRange(ageFromBirthDate(other.birthDate)) : '',
        city: other?.city ?? '',
      },
      lastMessage: last
        ? { text: last.kind === 'TEXT' ? last.text : `#${last.kind === 'SYSTEM' ? (last.text.startsWith(MODERATOR_NOTE_PREFIX) ? 'moderator_note' : last.text) : 'mahram'}`, at: last.createdAt.toISOString(), mine: last.senderId === viewer.id }
        : null,
      lastActivityAt: chat.lastActivityAt.toISOString(),
      canReopen: this.canReopen(viewer, chat),
      watchers,
      daily: { limit: RULES.chatDailyMessages, used },
    };
  }

  // ── Sessizlik kuralı (§5.5): 24 sa hatırlatma, 48 sa ikinci hatırlatma, 72 sa kapanış ─────

  async runSilenceRules(now = new Date()) {
    const at = (h: number) => new Date(now.getTime() - hours(h));

    // Google Play inceleme hesabının demo sohbeti sessizlikten kapanmaz, hatırlatma da almaz.
    const notReview = { NOT: { match: { OR: [{ male: { email: { in: REVIEW_EMAILS } } }, { female: { email: { in: REVIEW_EMAILS } } }] } } };
    const toClose = await this.prisma.chat.findMany({
      where: { status: 'ACTIVE', lastActivityAt: { lt: at(RULES.silenceAutoCloseHours) }, ...notReview },
      include: { match: true },
    });
    for (const chat of toClose) await this.close(chat, 'SILENCE', null);

    for (const [field, h, key] of [
      ['reminder2SentAt', RULES.silenceSecondReminderHours, 'silence_reminder_2'],
      ['reminder1SentAt', RULES.silenceFirstReminderHours, 'silence_reminder_1'],
    ] as const) {
      const chats = await this.prisma.chat.findMany({
        where: { status: 'ACTIVE', lastActivityAt: { lt: at(h) }, [field]: null, ...notReview },
        include: { match: true },
      });
      for (const chat of chats) {
        const sys = await this.prisma.$transaction(async (tx) => {
          await tx.chat.update({
            where: { id: chat.id },
            // İkinci hatırlatma gönderildiyse birincisi de gönderilmiş sayılır.
            data: { [field]: now, ...(field === 'reminder2SentAt' && { reminder1SentAt: chat.reminder1SentAt ?? now }) },
          });
          return this.systemMessage(tx, chat.id, key);
        });
        this.emitNew(sys);
        await Promise.all(
          [chat.match.maleId, chat.match.femaleId].map((u) => this.notifications.notify(u, 'silence_reminder', { chatId: chat.id })),
        );
      }
    }
    if (toClose.length) this.log.log(`silence: closed ${toClose.length} chats`);
  }

  // ── Yardımcılar ───────────────────────────────────────────────────────

  async participantChat(viewer: User, chatId: string): Promise<ChatWithMatch> {
    const chat = await this.prisma.chat.findUnique({ where: { id: chatId }, include: { match: true } });
    if (!chat || (chat.match.maleId !== viewer.id && chat.match.femaleId !== viewer.id)) throw new NotFoundException();
    return chat;
  }

  private canReopen(viewer: User, chat: Chat & { match: Match }): boolean {
    return (
      viewer.id === chat.match.maleId &&
      chat.status === 'CLOSED' &&
      chat.reopenCount < 1 &&
      // Kadın kapattıysa ya da moderatör kapattıysa yeniden açılamaz.
      (chat.closeReason === 'SILENCE' || (chat.closeReason === 'USER' && chat.closedById === viewer.id))
    );
  }

  private async holdForModeration(viewer: User, chat: Chat, msg: Message, signals: string[]) {
    const sys = pauses(signals)
      ? await this.prisma.$transaction(async (tx) => {
          await tx.chat.update({ where: { id: chat.id }, data: { status: 'PAUSED', pausedReason: 'contact_info' } });
          return chat.status !== 'PAUSED' ? this.systemMessage(tx, chat.id, 'chat_paused_contact') : null;
        })
      : null;
    if (sys) this.emitNew(sys);
    await this.moderation.enqueue({
      targetType: 'MESSAGE',
      targetId: msg.id,
      subjectUserId: viewer.id,
      subjectGender: viewer.gender,
      aiFlags: signals.map((s) => `contact:${s.toLowerCase()}`),
    });
    this.realtime.toUser(viewer.id, 'message:held', { chatId: chat.id, clientId: msg.clientId, signals });
    this.emitStatus(chat.id);
  }

  /** Tutulmuş mesaj kalmadıysa duraklatılmış sohbet yeniden açılır. */
  private async resumeIfClear(chatId: string) {
    const chat = await this.prisma.chat.findUnique({ where: { id: chatId }, include: { match: true } });
    if (!chat || chat.status !== 'PAUSED' || chat.pausedReason !== 'contact_info') return;
    // Yalnızca sohbeti durduran türden tutulmuş mesajlar beklenir; diğerleri sohbet açıkken incelenir.
    const held = await this.prisma.message.count({ where: { chatId, state: 'HELD', contactSignals: { hasSome: PAUSING_SIGNALS } } });
    if (held) return;
    const sys = await this.prisma.$transaction(async (tx) => {
      await tx.chat.update({
        where: { id: chatId },
        data: { status: 'ACTIVE', pausedReason: null, lastActivityAt: new Date(), reminder1SentAt: null, reminder2SentAt: null },
      });
      return this.systemMessage(tx, chatId, 'chat_resumed');
    });
    this.emitNew(sys);
    this.emitStatus(chatId);
  }

  /** İşlem içinde oluşturulur; çağıran, işlem tamamlandıktan sonra `emitNew` ile yayınlar. */
  private systemMessage(tx: Prisma.TransactionClient, chatId: string, key: SystemMessageKey) {
    return tx.message.create({ data: { chatId, kind: 'SYSTEM', text: key }, include: { reactions: true } });
  }

  private emitNew(msg: MessageWithReactions) {
    this.realtime.toChat(msg.chatId, 'message:new', toChatMessage(msg));
  }

  private emitStatus(chatId: string) {
    void this.prisma.chat.findUnique({ where: { id: chatId } }).then((c) => {
      if (c) this.realtime.toChat(chatId, 'chat:updated', { chatId, status: c.status, pausedReason: c.pausedReason });
    });
  }

  private async ownMessage(viewer: User, messageId: string) {
    const msg = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!msg || msg.senderId !== viewer.id) throw new NotFoundException();
    return msg;
  }

  /** Aynı kadın için eşzamanlı sohbet açılışlarını sıraya sokar. */
  private async lockFemale(tx: Prisma.TransactionClient, femaleId: string) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${femaleId}))::text AS locked`;
  }

  private async assertFemaleFree(tx: Prisma.TransactionClient, femaleId: string) {
    const active = await tx.chat.count({ where: { status: { in: [...OPEN_STATUSES] }, match: { femaleId } } });
    if (active >= RULES.femaleMaxActiveChats) throw new BadRequestException({ error: 'sister_busy' });
  }

  /** En az açık sohbeti olan aktif moderatör. */
  private async pickModerator(gender: 'MALE' | 'FEMALE'): Promise<string | null> {
    const mods = await this.prisma.user.findMany({
      where: { role: { in: ['MODERATOR', 'ADMIN'] }, gender, status: { notIn: ['BANNED', 'DELETED', 'FROZEN'] } },
      select: { id: true },
    });
    if (!mods.length) return null;
    const field = gender === 'MALE' ? 'maleModeratorId' : 'femaleModeratorId';
    const loads = await this.prisma.chat.groupBy({
      by: [field],
      where: { status: { in: [...OPEN_STATUSES] }, [field]: { in: mods.map((m) => m.id) } },
      _count: true,
    });
    const load = new Map(loads.map((l) => [(l as Record<string, unknown>)[field] as string, l._count]));
    return mods.reduce((best, m) => ((load.get(m.id) ?? 0) < (load.get(best.id) ?? 0) ? m : best)).id;
  }
}

export function toChatMessage(m: MessageWithReactions): ChatMessage {
  const deleted = Boolean(m.deletedAt);
  return {
    id: m.id,
    chatId: m.chatId,
    senderId: m.senderId,
    kind: m.kind,
    state: m.state,
    text: deleted ? '' : m.text,
    editedAt: m.editedAt?.toISOString() ?? null,
    deleted,
    createdAt: m.createdAt.toISOString(),
    reactions: m.reactions.map((r) => ({ userId: r.userId, reaction: r.reaction })),
    clientId: m.clientId,
  };
}
