import { Controller, Get, Global, HttpCode, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import type { Notification, User } from '@prisma/client';
import type { NotificationItem } from '@hitaba/shared';
import { CurrentUser } from '../auth/guards';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { TelegramService } from '../telegram/telegram.service';
import { NudgeService } from './nudges';
import { OPEN_APP, tgStatusText } from './tg-status';

export type NotificationType =
  | 'profile_approved'
  | 'profile_rejected'
  | 'photo_rejected'
  | 'new_like'
  | 'likes_released'
  | 'mutual_match'
  | 'photo_approved'
  | 'photo_view_first_request'
  | 'photo_view_requested'
  | 'photo_view_granted'
  | 'photo_view_declined'
  | 'photo_reveal_requested'
  | 'photo_reveal_granted'
  | 'photo_reveal_declined'
  | 'chat_requested'
  | 'chat_opened'
  | 'chat_message'
  | 'chat_paused'
  | 'chat_resumed'
  | 'chat_extended'
  | 'chat_extension_denied'
  | 'chat_closed'
  | 'silence_reminder'
  | 'mahram_approved'
  | 'mahram_rejected'
  | 'connects_credited'
  | 'report_reply'
  | 'feedback_reply'
  | 'chat_warning'
  | 'moderator_note';

/** Telegram'a gönderilen kısa metinler. Uygulama içi metinler web tarafında çevrilir. */
const TG_TEXT: Record<string, Partial<Record<NotificationType, string>>> = {
  uz: {
    photo_reveal_requested: 'Kimdir suratingizni yana bir bor ochiq koʻrish uchun ruxsat soʻramoqda.',
    photo_reveal_granted: 'Suratni yana bir bor koʻrishga ruxsat berildi.',
    photo_reveal_declined: 'Suratni qayta koʻrish soʻrovi rad etildi.',
    profile_approved: 'Profilingiz tasdiqlandi. Endi anketlarni ko‘rishingiz mumkin.',
    profile_rejected: 'Profilingiz moderatsiyadan o‘tmadi. Iltimos, ilovada tafsilotlarni ko‘ring.',
    new_like: 'Kimdir sizga qiziqish bildirdi. Kimligini «Qiziqish» boʻlimida koʻring.',
    likes_released: 'Suhbatingiz davomida sizga qiziqish bildirganlar bor. Ularni «Qiziqish» boʻlimida koʻring.',
    photo_view_requested: 'Sizdan suratingizni yana bir bor koʻrish uchun ruxsat soʻrashdi.',
    photo_view_granted: 'Surat koʻrishga ruxsat berildi — bir marta ochishingiz mumkin.',
    photo_view_declined: 'Suratni qayta koʻrish soʻrovi rad etildi.',
    photo_view_first_request: 'Oʻzaro qiziqish: bir erkak suratingizni koʻrishni soʻramoqda. Avval uning suratini koʻrib, qaror qiling.',
    mutual_match: 'Sizda yangi o‘zaro qiziqish bor.',
    photo_approved: 'Suratingiz tasdiqlandi — endi suhbat boshlashingiz mumkin.',
    chat_requested: 'Sizdan suhbatni boshlashingizni so‘rashdi.',
    chat_message: 'Sizga Hitabada yangi xabar keldi. Oʻqish uchun ilovani oching.',
    chat_opened: 'Siz uchun yangi suhbat ochildi.',
    silence_reminder: 'Suhbatingizda bir muddatdan beri xabar yo‘q.',
    chat_closed: 'Suhbatingiz yopildi.',
    mahram_approved: 'Mahram aloqa ma’lumoti suhbatda e’lon qilindi.',
    connects_credited: 'Hisobingizga tanga qo‘shildi.',
    chat_extended: 'Moderator suhbatni davom ettirishga ruxsat berdi.',
    chat_extension_denied: 'Suhbatni davom ettirish soʻrovi rad etildi.',
    report_reply: 'Shikoyatingizga moderator javob berdi:',
    feedback_reply: 'Fikr-mulohazangizga Hitaba jamoasi javob berdi:',
    chat_warning: 'Moderator ogohlantirishi: suhbatda telefon raqami, Telegram yoki boshqa aloqa maʼlumotini soʻrash va ulashish mumkin emas — xabaringiz yetkazilmadi. Aloqa faqat «Mahram maʼlumotlari» orqali, oila ishtirokida boʻladi. Takrorlansa, hisobingiz bloklanadi.',
    moderator_note: 'Moderatordan xabar:',
  },
  ru: {
    photo_reveal_requested: 'Вас просят разрешить ещё раз посмотреть ваше фото без размытия.',
    photo_reveal_granted: 'Вам разрешили ещё раз посмотреть фото.',
    photo_reveal_declined: 'Запрос на повторный просмотр фото отклонён.',
    profile_approved: 'Ваш профиль одобрен. Теперь вы можете смотреть анкеты.',
    profile_rejected: 'Профиль не прошёл модерацию. Подробности — в приложении.',
    new_like: 'Вы кому-то понравились. Посмотрите в разделе «Интерес».',
    likes_released: 'Пока шёл ваш чат, вы понравились другим. Посмотрите в разделе «Интерес».',
    photo_view_requested: 'Вас просят разрешить ещё раз посмотреть ваше фото.',
    photo_view_granted: 'Разрешение получено — фото можно открыть один раз.',
    photo_view_declined: 'Запрос на повторный просмотр фото отклонён.',
    photo_view_first_request: 'Взаимная симпатия: мужчина просит посмотреть ваше фото. Сначала посмотрите его фото и решите.',
    mutual_match: 'У вас новая взаимная симпатия.',
    photo_approved: 'Ваше фото одобрено — теперь вы можете начать чат.',
    chat_requested: 'Вас просят начать чат.',
    chat_message: 'Вам пришло новое сообщение в Хитабе. Откройте приложение, чтобы прочитать.',
    chat_opened: 'Для вас открыт новый чат.',
    silence_reminder: 'В вашем чате давно нет сообщений.',
    chat_closed: 'Ваш чат закрыт.',
    mahram_approved: 'Контакт махрама опубликован в чате.',
    connects_credited: 'Монеты зачислены на ваш баланс.',
    chat_extended: 'Модератор разрешил продолжить чат.',
    chat_extension_denied: 'Запрос на продолжение чата отклонён.',
    report_reply: 'Модератор ответил на вашу жалобу:',
    feedback_reply: 'Команда Hitaba ответила на ваш отзыв:',
    chat_warning: 'Предупреждение модератора: в чате нельзя просить или передавать номер телефона, Telegram и другие контакты — ваше сообщение не доставлено. Контакт — только через «Контакт махрама», с участием семьи. При повторе аккаунт будет заблокирован.',
    moderator_note: 'Сообщение модератора:',
  },
  tr: {
    photo_reveal_requested: 'Biri fotoğrafınızı bir kez daha net görmek için izin istiyor.',
    photo_reveal_granted: 'Fotoğrafı bir kez daha görmenize izin verildi.',
    photo_reveal_declined: 'Fotoğrafı tekrar görme isteğiniz reddedildi.',
    profile_approved: 'Profiliniz onaylandı. Artık profilleri görebilirsiniz.',
    profile_rejected: 'Profiliniz moderasyondan geçmedi. Ayrıntılar uygulamada.',
    new_like: 'Biri sizi beğendi. Kim olduğunu “İlgi” bölümünde görün.',
    likes_released: 'Sohbetiniz sürerken sizi beğenenler oldu. “İlgi” bölümünde görün.',
    photo_view_requested: 'Fotoğrafınızı bir kez daha görmek için izin istendi.',
    photo_view_granted: 'Fotoğraf izni verildi — bir kez açabilirsiniz.',
    photo_view_declined: 'Fotoğrafı tekrar görme isteğiniz reddedildi.',
    photo_view_first_request: 'Karşılıklı ilgi: bir erkek fotoğrafınızı görmek istiyor. Önce onun fotoğrafına bakıp karar verin.',
    mutual_match: 'Yeni bir karşılıklı ilginiz var.',
    photo_approved: 'Fotoğrafınız onaylandı — artık sohbet başlatabilirsiniz.',
    chat_requested: 'Sizden sohbeti başlatmanız isteniyor.',
    chat_message: "Hitaba'da size yeni bir mesaj geldi. Okumak için uygulamayı açın.",
    chat_opened: 'Sizin için yeni bir sohbet açıldı.',
    silence_reminder: 'Sohbetinizde bir süredir mesaj yok.',
    chat_closed: 'Sohbetiniz kapatıldı.',
    mahram_approved: 'Mahrem iletişim bilgisi sohbette paylaşıldı.',
    connects_credited: 'Bakiyenize jeton eklendi.',
    chat_extended: 'Moderatör sohbetin devam etmesine izin verdi.',
    chat_extension_denied: 'Sohbeti devam ettirme isteği reddedildi.',
    report_reply: 'Şikâyetinize moderatör yanıt verdi:',
    feedback_reply: 'Hitaba ekibi geri bildiriminize yanıt verdi:',
    chat_warning: 'Moderatör uyarısı: Sohbette telefon, Telegram veya başka iletişim bilgisi istemek ve paylaşmak yasaktır — mesajınız iletilmedi. İletişim yalnızca «Mahrem yakın bilgisi» ile, aile aracılığıyla olur. Tekrarlanırsa hesabınız engellenir.',
    moderator_note: 'Moderatörden mesaj:',
  },
  en: {
    photo_reveal_requested: 'Someone is asking to see your photo unblurred once more.',
    photo_reveal_granted: 'You may see the photo once more.',
    photo_reveal_declined: 'Your request to see the photo again was declined.',
    profile_approved: 'Your profile is approved. You can now browse profiles.',
    profile_rejected: 'Your profile did not pass moderation. See details in the app.',
    new_like: 'Someone liked you. See who in the “Interest” tab.',
    likes_released: 'While your chat was open, others liked you. See them in the “Interest” tab.',
    photo_view_requested: 'Someone asked to see your photo once more.',
    photo_view_granted: 'Photo access granted — you can open it once.',
    photo_view_declined: 'Your request to see the photo again was declined.',
    photo_view_first_request: 'Mutual interest: a man is asking to see your photo. Look at his photo first, then decide.',
    mutual_match: 'You have a new mutual interest.',
    photo_approved: 'Your photo was approved — you can now start a chat.',
    chat_requested: 'You have been asked to start a chat.',
    chat_message: 'You have a new message on Hitaba. Open the app to read it.',
    chat_opened: 'A new chat has been opened for you.',
    silence_reminder: 'Your chat has been quiet for a while.',
    chat_closed: 'Your chat was closed.',
    mahram_approved: 'The mahram contact was posted in the chat.',
    connects_credited: 'Connects were added to your balance.',
    chat_extended: 'A moderator allowed the chat to continue.',
    chat_extension_denied: 'The request to continue the chat was declined.',
    report_reply: 'A moderator replied to your report:',
    feedback_reply: 'The Hitaba team replied to your feedback:',
    chat_warning: 'Moderator warning: asking for or sharing a phone number, Telegram or other contacts in chat is not allowed — your message was not delivered. Contact happens only through “Mahram contact”, with the family involved. If it happens again, your account will be blocked.',
    moderator_note: 'Message from the moderator:',
  },
  ar: {
    photo_reveal_requested: 'شخص يطلب الإذن برؤية صورتك بوضوح مرة أخرى.',
    photo_reveal_granted: 'سُمح لك برؤية الصورة مرة أخرى.',
    photo_reveal_declined: 'رُفض طلبك لرؤية الصورة مرة أخرى.',
    profile_approved: 'تمت الموافقة على ملفك. يمكنك الآن تصفح الملفات.',
    profile_rejected: 'لم يجتز ملفك المراجعة. التفاصيل في التطبيق.',
    new_like: 'أُعجب بك أحدهم. اطّلع عليه في قسم «الاهتمام».',
    likes_released: 'أُعجب بك آخرون أثناء محادثتك. اطّلع عليهم في قسم «الاهتمام».',
    photo_view_requested: 'طُلب منك السماح برؤية صورتك مرة أخرى.',
    photo_view_granted: 'تم منح الإذن — يمكنك فتح الصورة مرة واحدة.',
    photo_view_declined: 'رُفض طلبك لرؤية الصورة مرة أخرى.',
    photo_view_first_request: 'اهتمام متبادل: رجل يطلب رؤية صورتك. اطّلعي على صورته أولًا ثم قرّري.',
    mutual_match: 'لديك اهتمام متبادل جديد.',
    photo_approved: 'تمت الموافقة على صورتك — يمكنك الآن بدء المحادثة.',
    chat_requested: 'طُلب منك بدء المحادثة.',
    chat_message: 'وصلتك رسالة جديدة في هتابة. افتح التطبيق لقراءتها.',
    chat_opened: 'تم فتح محادثة جديدة لك.',
    silence_reminder: 'لا توجد رسائل في محادثتك منذ مدة.',
    chat_closed: 'تم إغلاق محادثتك.',
    mahram_approved: 'تم نشر بيانات تواصل المحرم في المحادثة.',
    connects_credited: 'أُضيفت العملات إلى رصيدك.',
    chat_extended: 'سمح المشرف بمتابعة المحادثة.',
    chat_extension_denied: 'رُفض طلب متابعة المحادثة.',
    report_reply: 'ردّ المشرف على بلاغك:',
    feedback_reply: 'ردّ فريق Hitaba على ملاحظتك:',
    chat_warning: 'تنبيه من المشرف: لا يُسمح بطلب أو مشاركة رقم الهاتف أو تيليجرام أو أي وسيلة تواصل في المحادثة — لم تُرسل رسالتك. التواصل يكون فقط عبر «بيانات المحرم» وبحضور الأسرة. عند التكرار سيُحظر حسابك.',
    moderator_note: 'رسالة من المشرف:',
  },
};

const OPEN_LABEL: Record<string, string> = { uz: 'Ochish', ru: 'Открыть', tr: 'Aç', en: 'Open', ar: 'فتح' };

export function toNotificationItem(n: Notification): NotificationItem {
  return {
    id: n.id,
    type: n.type,
    data: (n.data ?? {}) as Record<string, unknown>,
    readAt: n.readAt?.toISOString() ?? null,
    createdAt: n.createdAt.toISOString(),
  };
}

@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly telegram: TelegramService,
  ) {}

  async notify(userId: string, type: NotificationType, data: Record<string, unknown> = {}) {
    const n = await this.prisma.notification.create({ data: { userId, type, data: data as object } });
    this.realtime.toUser(userId, 'notification:new', toNotificationItem(n));

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { telegramId: true, locale: true },
    });
    const head = user && (TG_TEXT[user.locale] ?? TG_TEXT.en)[type];
    // Moderatör yanıtında yazılan metin de Telegram'a gider.
    const text = head && (type === 'report_reply' || type === 'feedback_reply' || type === 'chat_warning' || type === 'moderator_note') && typeof data.reason === 'string' ? `${head}\n\n${data.reason}` : head;
    if (user?.telegramId && text) {
      void this.telegram.sendMessage(user.telegramId, `Hitaba · ${text}`, OPEN_LABEL[user.locale] ?? OPEN_LABEL.en);
    }
    void this.refreshTelegramStatus(userId);
    return n;
  }

  /** Aynı sohbete art arda gelen mesajlar tek bildirim açsın. */
  private readonly alerting = new Set<string>();

  /**
   * Alıcı sohbete bakmıyorken gelen mesaj. Okunana dek sohbet başına tek bildirim ve tek Telegram uyarısı;
   * uygulama ekrandaysa Telegram'a yazılmaz (uygulama içi uyarı yeter), sonradan çıkıp yeni mesaj gelirse yazılır.
   * Mesajın içeriği ve yazanın adı Telegram'a gitmez.
   */
  async chatMessage(userId: string, chatId: string, name: string, present: boolean) {
    const key = `${userId}:${chatId}`;
    if (this.alerting.has(key)) return;
    this.alerting.add(key);
    try {
      const open = await this.prisma.notification.findFirst({
        where: { userId, type: 'chat_message', readAt: null, data: { path: ['chatId'], equals: chatId } },
      });
      const sendTelegram = !present && !(open?.data as { telegram?: boolean } | undefined)?.telegram;
      if (open && !sendTelegram) return;
      const data = { chatId, name, telegram: sendTelegram };
      if (open) await this.prisma.notification.update({ where: { id: open.id }, data: { data } });
      else {
        const n = await this.prisma.notification.create({ data: { userId, type: 'chat_message', data } });
        this.realtime.toUser(userId, 'notification:new', toNotificationItem(n));
      }
      if (sendTelegram) {
        const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { telegramId: true, locale: true } });
        const text = user && (TG_TEXT[user.locale] ?? TG_TEXT.en).chat_message;
        if (user?.telegramId && text) void this.telegram.sendMessage(user.telegramId, `💬 ${text}`, OPEN_LABEL[user.locale] ?? OPEN_LABEL.en);
      }
      if (!open) void this.refreshTelegramStatus(userId);
    } finally {
      this.alerting.delete(key);
    }
  }

  /** Sohbet açıldı: o sohbetin mesaj bildirimleri okunmuş sayılır; sonraki mesaj yeniden uyarır. */
  async markChatRead(userId: string, chatId: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId, type: 'chat_message', readAt: null, data: { path: ['chatId'], equals: chatId } },
      data: { readAt: new Date() },
    });
    if (!count) return;
    this.realtime.toUser(userId, 'notification:read', { chatId });
    void this.refreshTelegramStatus(userId);
  }

  /**
   * Bot sohbetindeki sabitlenmiş durum mesajını günceller (yoksa gönderip sabitler).
   * Hata olursa sessizce geçer — bildirimler bundan etkilenmez.
   */
  async refreshTelegramStatus(userId: string) {
    try {
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!user?.telegramId || user.role !== 'USER' || !this.telegram.enabled) return;
      const mine = user.gender === 'MALE' ? { maleId: user.id } : { femaleId: user.id };
      const [likedMe, matches, chats, unread] = await Promise.all([
        this.prisma.like.count({ where: { toId: user.id, held: false, from: { status: 'APPROVED', likesReceived: { none: { fromId: user.id } } } } }),
        this.prisma.match.count({ where: { ...mine, stage: { not: 'CLOSED' } } }),
        this.prisma.chat.count({ where: { status: { in: ['ACTIVE', 'PAUSED'] }, match: mine } }),
        this.prisma.notification.count({ where: { userId: user.id, readAt: null } }),
      ]);
      const text = tgStatusText(user.locale, { status: user.status, gender: user.gender, likedMe, matches, chats, connects: user.connectBalance, unread });
      const reply_markup = this.telegram.openAppKeyboard(OPEN_APP[user.locale] ?? OPEN_APP.en);

      if (user.tgStatusMessageId) {
        const r = await this.telegram.callRaw('editMessageText', { chat_id: user.telegramId, message_id: user.tgStatusMessageId, text, reply_markup });
        if (r.ok || r.description?.includes('not modified')) return;
      }
      const sent = await this.telegram.callRaw<{ message_id: number }>('sendMessage', {
        chat_id: user.telegramId,
        text,
        reply_markup,
        disable_notification: true,
        protect_content: true,
      });
      if (!sent.ok || !sent.result) return;
      await this.telegram.callRaw('pinChatMessage', { chat_id: user.telegramId, message_id: sent.result.message_id, disable_notification: true });
      await this.prisma.user.update({ where: { id: user.id }, data: { tgStatusMessageId: sent.result.message_id } });
    } catch {
      /* durum satırı isteğe bağlı */
    }
  }
}

@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get()
  async list(@CurrentUser() user: User, @Query('unread') unread?: string) {
    const rows = await this.prisma.notification.findMany({
      where: { userId: user.id, ...(unread === '1' && { readAt: null }) },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const unreadCount = await this.prisma.notification.count({ where: { userId: user.id, readAt: null } });
    return { items: rows.map(toNotificationItem), unreadCount };
  }

  @Post('read-all')
  @HttpCode(204)
  async readAll(@CurrentUser() user: User) {
    await this.prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
    void this.notifications.refreshTelegramStatus(user.id);
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@CurrentUser() user: User, @Param('id') id: string) {
    await this.prisma.notification.updateMany({ where: { id, userId: user.id }, data: { readAt: new Date() } });
  }
}

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, NudgeService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
