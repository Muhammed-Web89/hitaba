import { Body, Controller, Get, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Param, Post, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { ReportStatus, User } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { FEEDBACK_LIMITS, feedbackSchema, type FeedbackInput } from '@hitaba/shared';
import { CurrentUser, Roles } from '../auth/guards';
import { ZodPipe } from '../common/zod.pipe';
import { ModerationService } from '../moderation/moderation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { TelegramService } from '../telegram/telegram.service';

const resolveSchema = z.object({
  status: z.enum(['RESOLVED', 'DISMISSED']),
  resolution: z.string().trim().max(1000).optional(),
});
const replySchema = z.object({ text: z.string().trim().min(2).max(1000) });

const KIND_LABEL: Record<string, string> = { COMPLAINT: 'Shikoyat', SUGGESTION: 'Taklif', BUG: 'Xatolik', OTHER: 'Boshqa' };

/**
 * Uygulamaya dair geri bildirim (şikâyet / öneri / hata). Kişiye karşı şikâyet Report'tadır;
 * bu kayıtların hedef kişisi yoktur. Moderatör panelinde «Fikrlar» sekmesinde listelenir.
 */
@Injectable()
export class FeedbackService {
  private readonly log = new Logger('Feedback');

  constructor(
    private readonly prisma: PrismaService,
    private readonly moderation: ModerationService,
    private readonly notifications: NotificationsService,
    private readonly telegram: TelegramService,
  ) {}

  async create(user: User, input: FeedbackInput, meta: { userAgent?: string }) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await this.prisma.feedback.findMany({
      where: { userId: user.id, createdAt: { gte: since } },
      select: { message: true },
    });
    if (recent.length >= FEEDBACK_LIMITS.perDay) {
      throw new HttpException({ error: 'feedback_limit' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    // Aynı metni tekrar tekrar göndermek (çift tıklama, spam) yeni kayıt açmaz.
    const normalized = input.message.replace(/\s+/g, ' ').toLowerCase();
    if (recent.some((r) => r.message.replace(/\s+/g, ' ').toLowerCase() === normalized)) {
      throw new HttpException({ error: 'feedback_duplicate' }, HttpStatus.CONFLICT);
    }
    const f = await this.prisma.feedback.create({
      data: {
        userId: user.id,
        kind: input.kind,
        message: input.message,
        locale: user.locale,
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
      },
    });
    void this.notifyStaff(user, f.kind, f.message);
    return { id: f.id };
  }

  /** Telegram'ı bağlı yönetici ve moderatörlere kısa bir haber: panelden bakmaları için. */
  private async notifyStaff(user: User, kind: string, message: string) {
    try {
      if (!this.telegram.enabled) return;
      const staff = await this.prisma.user.findMany({
        where: { role: { in: ['ADMIN', 'MODERATOR'] }, status: { not: 'BANNED' }, telegramId: { not: null } },
        select: { telegramId: true },
      });
      const preview = message.length > 300 ? `${message.slice(0, 300)}…` : message;
      const who = user.telegramUsername ? `@${user.telegramUsername}` : user.id;
      const text = `Hitaba · Yangi fikr-mulohaza (${KIND_LABEL[kind] ?? kind})\n${who}\n\n${preview}`;
      await Promise.all(staff.map((s) => this.telegram.sendMessage(s.telegramId!, text)));
    } catch (e) {
      this.log.warn(`staff notify failed: ${(e as Error).message}`);
    }
  }

  list(status: ReportStatus = 'OPEN') {
    return this.prisma.feedback.findMany({
      where: { status },
      orderBy: { createdAt: status === 'OPEN' ? 'asc' : 'desc' },
      include: {
        user: { select: { id: true, gender: true, role: true, telegramUsername: true, profile: { select: { displayName: true } } } },
      },
      take: 200,
    });
  }

  async resolve(mod: User, id: string, body: z.infer<typeof resolveSchema>) {
    const exists = await this.prisma.feedback.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw new NotFoundException();
    const f = await this.prisma.feedback.update({
      where: { id },
      data: { status: body.status, resolvedById: mod.id, resolvedAt: new Date(), ...(body.resolution && { resolution: body.resolution }) },
    });
    await this.moderation.audit(mod.id, `feedback.${body.status.toLowerCase()}`, { targetType: 'FEEDBACK', targetId: id });
    return f;
  }

  /** Gönderene yanıt: uygulama bildirimi + Telegram. Yanıtlar kayıtta saklanır. */
  async reply(mod: User, id: string, text: string) {
    const f = await this.prisma.feedback.findUnique({ where: { id } });
    if (!f) throw new NotFoundException();
    const updated = await this.prisma.feedback.update({
      where: { id },
      data: { resolution: f.resolution ? `${f.resolution}\n\n${text}` : text },
    });
    await this.notifications.notify(f.userId, 'feedback_reply', { feedbackId: id, reason: text });
    await this.moderation.audit(mod.id, 'feedback.reply', { targetType: 'FEEDBACK', targetId: id });
    return updated;
  }
}

@Controller('feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post()
  // IP başına kaba sınır (aynı NAT arkasındaki kullanıcıları boğmasın); asıl spam koruması kullanıcı başına günlük sınırdır.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  create(@CurrentUser() user: User, @Body(new ZodPipe(feedbackSchema)) body: FeedbackInput, @Req() req: Request) {
    return this.feedback.create(user, body, { userAgent: req.headers['user-agent'] });
  }
}

@Controller('admin/feedback')
@Roles('MODERATOR', 'ADMIN')
export class AdminFeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Get()
  list(@Query('status') status?: string) {
    return this.feedback.list(status === 'RESOLVED' || status === 'DISMISSED' ? status : 'OPEN');
  }

  @Post(':id/resolve')
  resolve(@CurrentUser() mod: User, @Param('id') id: string, @Body(new ZodPipe(resolveSchema)) body: z.infer<typeof resolveSchema>) {
    return this.feedback.resolve(mod, id, body);
  }

  @Post(':id/reply')
  reply(@CurrentUser() mod: User, @Param('id') id: string, @Body(new ZodPipe(replySchema)) body: z.infer<typeof replySchema>) {
    return this.feedback.reply(mod, id, body.text);
  }
}
