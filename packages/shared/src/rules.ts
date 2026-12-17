/**
 * Platform kuralları — tek kaynak. API bunları uygular, web bunları kullanıcıya gösterir.
 * Bkz. docs/00-mimari-tasarim.md §5.
 */
export const RULES = {
  minAge: 18,
  maxAge: 80,
  /** Serbest metin alanlarının en az uzunluğu: kendini anlatma, aradığı kişi, itikad. */
  aboutMinChars: 20,
  spouseMinChars: 20,
  beliefsMinChars: 30,
  aboutMaxChars: 2000,
  maxNikahCount: 20,
  /** Evli erkeğin mevcut eş sayısı (en fazla 4 eşten biri olacağı için 1–3). */
  maxCurrentWives: 3,
  maxInterests: 10,

  maxPhotos: 3,
  /**
   * Tek seferlik görüntüleme: fotoğraflar açılışta bir kez yüklenir, kapatınca erişim hemen biter.
   * Bu süre yalnızca yükleme içindir (uygulama kapatma gibi "kapat" gelmeyen durumlar için üst sınır).
   */
  photoViewLoadSeconds: 60,
  /** Herkese açık (bulanık) fotoğraf dokununca bu kadar dakika net görünür, sonra yeniden bulanıklaşır. */
  photoRevealMinutes: 3,
  /** Sahibi tekrar görme isteğini reddederse yeni istek için bekleme süresi. */
  photoRevealRequestCooldownHours: 24,

  /** Günlük beğeni hakkı; geri alınan beğeni o günün hakkını geri vermez. */
  maleDailyFreeLikes: 15,
  femaleDailyLikes: 5,

  maxWitnesses: 2,

  /** Yeni erkek hesaba hediye jeton. 0: ücretsiz jeton yalnızca kanal ödülüyle (TELEGRAM_CHANNEL) verilir. */
  welcomeConnects: 0,

  chatOpenCost: 1,
  chatReopenCost: 1,
  messageMaxChars: 2000,
  messageEditWindowMinutes: 15,
  silenceFirstReminderHours: 24,
  silenceSecondReminderHours: 48,
  silenceAutoCloseHours: 72,
  femaleMaxActiveChats: 1,
  /** Günlük mesaj hakkı: her taraf bir sohbette kendi yerel gününde en fazla bu kadar mesaj yazar. */
  chatDailyMessages: 20,
  /**
   * Sohbette sayı yazma sınırı: en fazla 4 haneli sayılar (yıl, boy, kilo), sohbet boyunca en fazla 5 mesajda yeni sayı
   * (tekrarlar sayılmaz). Sınırı aşan mesaj tutulur ama sohbet durmaz; 7+ haneli numara ayrıca telefon sayılır.
   */
  chatNumberMaxDigits: 4,
  chatNumberMaxTimes: 5,

  reactions: ['👍', '✅', '❤️'] as const,
} as const;

export type Reaction = (typeof RULES.reactions)[number];

/**
 * Çok alan daha uygun alır: jeton başı 200 → 175 → 150 Yıldız. Kullanıcı 1 Yıldızı yaklaşık 0,02 $'a alır,
 * yani bir sohbet ≈ 4 $ (Telegram'ın bize ödediği ≈ 0,013 $/Yıldız).
 */
export const CONNECT_PACKAGES = [
  { id: 'c1', connects: 1, stars: 200 },
  { id: 'c3', connects: 3, stars: 525 },
  { id: 'c10', connects: 10, stars: 1500 },
] as const;

/** Kullanıcının 1 Yıldız için ödediği yaklaşık tutar (USD); yalnızca rehberde "≈ $" göstermek için. */
export const STAR_USD = 0.02;

export type ConnectPackageId = (typeof CONNECT_PACKAGES)[number]['id'];

/**
 * Lansman kampanyası: açıkken bu paket herkese ücretsizdir (%100 indirim). Bitiş tarihi yoktur;
 * kapatmak için `active: false`. Stoklanmasın diye yalnızca bakiyesi 0 olan alabilir.
 */
export const LAUNCH_OFFER = { active: false, packageId: 'c1' } as const satisfies { active: boolean; packageId: ConnectPackageId };

/** Tanışma indirimi: açıkken her kullanıcı bu paketi bir kez indirimli fiyatla alabilir (lansman kampanyası kapalıyken). */
export const INTRO_OFFER = { active: false, packageId: 'c1', stars: 20 } as const satisfies {
  active: boolean;
  packageId: ConnectPackageId;
  stars: number;
};

/**
 * Resmî Telegram kanalı. Kanala abone olan erkek kullanıcı bir kez `bonusConnects` jeton alır; abonelik bot
 * tarafından (getChatMember) doğrulanır, bu yüzden bot kanalda yönetici olmalıdır.
 */
export const TELEGRAM_CHANNEL = { username: 'hitaba_app', bonusConnects: 1 } as const;

/**
 * Uygulamada ve sitede gösterilen sosyal medya hesapları. Boş bırakılan (null) hesap hiçbir yerde gösterilmez;
 * yeni bir hesap açılınca adresi buraya yazmak yeter.
 */
export const SOCIAL_LINKS = {
  telegram: `https://t.me/${TELEGRAM_CHANNEL.username}`,
  instagram: 'https://instagram.com/hitaba.nikah',
  youtube: null,
  tiktok: null,
} as const satisfies Record<string, string | null>;

/**
 * Gizlilik politikası / kullanım koşulları sürümü. Metin değiştiğinde artırılır;
 * kullanıcının hangi sürümü onayladığı Consent tablosunda tutulur.
 */
export const POLICY_VERSION = '2026-10-29';

export const EMAIL_VERIFY_TTL_HOURS = 48;

/** Geri bildirim formu: mesaj uzunluğu ve spam sınırı (kullanıcı başına 24 saatte). */
export const FEEDBACK_LIMITS = { minChars: 10, maxChars: 2000, perDay: 5 } as const;
