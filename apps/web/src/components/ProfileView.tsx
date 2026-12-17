'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import type { PhotoRevealState, PublicProfile } from '@hitaba/shared/client';
import { api, mediaUrl } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { INTEREST_ICONS, useCatalog } from '@/lib/catalog';
import { useDisplayNames, useErrorText } from '@/lib/format';
import { Icon, type IconName } from './icons';
import { AutoTranslatedText, useProfileTranslation } from './Translatable';
import { Button, Chip, cx, Modal, Notice, Spinner } from './ui';

/**
 * Profil görünümü. Fotoğraf çoğu zaman gizli olduğundan (kadın onaylamadan erkek göremez, erkekler
 * varsayılan olarak akışta göstermez) büyük bir fotoğraf alanı yerine küçük, girih çerçeveli bir
 * avatar kullanılır; fotoğraf erişimi varsa dokununca büyür.
 */

/** Sekiz köşeli yıldız (girih) çerçeve — Hitaba logosundaki iç içe iki karenin halkası. */
export function GirihRing({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={cx('pointer-events-none absolute inset-0', className)} aria-hidden="true">
      <rect x="15" y="15" width="70" height="70" rx="10" fill="none" stroke="var(--brand-500)" strokeWidth="2.5" />
      <rect x="15" y="15" width="70" height="70" rx="10" fill="none" stroke="var(--accent-500)" strokeWidth="2.5" transform="rotate(45 50 50)" />
    </svg>
  );
}

/**
 * Hitaba'ya özel kadın amblemi: başörtülü siluet + altın sekiz köşeli yıldız. Kadının küçük avatarında
 * fotoğraf asla gösterilmez; fotoğraf yalnızca izinle, tam ekran ve tek seferlik açılır.
 */
export function FemaleEmblem() {
  return (
    <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true">
      {/* Aşağı doğru açılan başörtüsü; yüz hatsız oval. Çapraz kıvrım örtünün omza atıldığını gösterir. */}
      <path
        d="M50 15C36 15 28 26 28 40c0 11-3 19-9 29-5 9-8 19-8 31h78c0-12-3-22-8-31-6-10-9-18-9-29 0-14-8-25-22-25Z"
        fill="var(--brand-100)"
        stroke="var(--brand-500)"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <ellipse cx="50" cy="41" rx="11" ry="13.5" fill="var(--bg-base)" stroke="var(--brand-500)" strokeWidth="2.5" />
      <path d="M38.5 52c4 10 16 15 33 12" fill="none" stroke="var(--brand-500)" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M40 75l2 4.2 4.4.7-3.2 3.1.8 4.4-4-2.1-4 2.1.8-4.4-3.2-3.1 4.4-.7Z" fill="var(--accent-500)" />
    </svg>
  );
}

export function ProfileAvatar({ profile, size = 88, onOpen }: { profile: PublicProfile; size?: number; onOpen?: () => void }) {
  const t = useTranslations('profile');
  const female = profile.gender === 'FEMALE';
  // Sahibin izniyle herkese açık fotoğraf: avatar her zaman bulanık sürümü gösterir (net hali dokununca açılır).
  const blurred = profile.photoReveal?.blurUrls[0];
  const photo = blurred ?? (female ? undefined : profile.photoUrls[0]);
  const label = blurred
    ? t('revealPhoto')
    : photo
      ? t('openPhoto')
      : profile.hasPhoto
        ? t(profile.gender === 'FEMALE' ? 'photoHiddenFemale' : 'photoHiddenMale')
        : t('noPhoto');
  const clickable = Boolean(photo && onOpen);
  const inner = Math.round(size * 0.66);
  return (
    <button
      type="button"
      onClick={clickable ? onOpen : undefined}
      disabled={!clickable}
      aria-label={label}
      title={label}
      className="group relative shrink-0 disabled:cursor-default"
      style={{ width: size, height: size + (clickable ? 14 : 0) }}
    >
      <span className="absolute inset-x-0 top-0 block" style={{ height: size }}>
        <GirihRing />
        <span
          className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center overflow-hidden rounded-full bg-brand-50"
          style={{ width: inner, height: inner }}
        >
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              loading="lazy"
              decoding="async"
              src={mediaUrl(photo)}
              alt=""
              className="h-full w-full select-none object-cover transition-transform group-hover:scale-105"
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
            />
          ) : female ? (
            <FemaleEmblem />
          ) : (
            <span className="font-serif text-2xl font-semibold text-brand-600">{profile.displayName.slice(0, 1)}</span>
          )}
        </span>
        {!clickable && (photo || profile.hasPhoto) && (
          <span className="absolute bottom-0 end-0 flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface bg-brand-500 text-brand-ink">
            <Icon name={photo ? 'camera' : 'lock'} size={14} />
          </span>
        )}
      </span>
      {clickable && (
        // Dokunulacağı belli olsun: halkanın altında belirgin "Ko'rish" düğmesi.
        <span className="absolute inset-x-0 bottom-0 flex justify-center">
          <span className="inline-flex items-center gap-1 rounded-full border-2 border-surface bg-brand-500 px-2.5 py-1 text-xs font-bold text-brand-ink shadow-[0_4px_14px_-4px_var(--brand-500)] group-hover:bg-brand-600">
            <Icon name="eye" size={13} />
            {t('viewPhotoShort')}
          </span>
        </span>
      )}
    </button>
  );
}

/** Büyük fotoğraf görünümü (kadın fotoğrafları filigranlı gelir). */
export function PhotoFrame({ urls, alt, className }: { urls: string[]; alt: string; className?: string }) {
  const [i, setI] = useState(0);
  if (!urls.length) return null;
  return (
    <div className={cx('relative overflow-hidden rounded-card bg-surface-alt', className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        loading="lazy"
        decoding="async"
        src={mediaUrl(urls[i % urls.length])}
        alt={alt}
        className="h-full w-full select-none object-cover"
        draggable={false}
        onContextMenu={(e) => e.preventDefault()}
      />
      {urls.length > 1 && (
        <div className="absolute inset-x-3 top-2 flex gap-1">
          {urls.map((_, j) => (
            <button
              key={j}
              type="button"
              aria-label={`${j + 1}`}
              onClick={() => setI(j)}
              className={cx('h-1 flex-1 rounded-full', j === i ? 'bg-white' : 'bg-white/40')}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Herkese açık (bulanık) fotoğraf: ilk dokunuşta birkaç dakika net açılır, süre bitince yeniden bulanıklaşır.
 * Tekrar görmek için sahibinden izin istenir. Kendi profil önizlemesinde yalnızca bulanık hali gösterilir.
 */
function PhotoRevealView({
  profile,
  preview,
  state,
  setState,
}: {
  profile: PublicProfile;
  preview: boolean;
  state: PhotoRevealState | null;
  setState: (s: PhotoRevealState | null) => void;
}) {
  const t = useTranslations('photoReveal');
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const until = state?.openUntil ? Date.parse(state.openUntil) : 0;
  const isOpen = until > now;

  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);

  // Süre dolunca yeniden bulanık: tekrar görmek izin ister.
  useEffect(() => {
    if (state?.openUntil && !isOpen) setState({ ...state, openUntil: null, clearUrls: [], canOpen: false });
  }, [isOpen, state, setState]);

  async function call(path: 'open' | 'request') {
    setBusy(true);
    setError(null);
    try {
      setState(await api<PhotoRevealState>(`/profiles/${profile.userId}/photo/${path}`, { method: 'POST' }));
      setNow(Date.now());
    } catch (e) {
      // Hak kullanılmış (ör. başka cihazda açıldı): istek düğmesi gösterilir.
      if (path === 'open' && state) setState({ ...state, canOpen: false });
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  // İlk dokunuş (ya da sahibin verdiği izin) doğrudan açar.
  useEffect(() => {
    if (!preview && state?.canOpen && !isOpen) void call('open');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- yalnızca açılışta
  }, []);

  if (!state) return null;
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <div className="space-y-3">
      <PhotoFrame urls={isOpen ? state.clearUrls : state.blurUrls} alt={profile.displayName} className="aspect-[3/4] w-full" />
      {preview ? (
        <Notice icon="eye">{t('previewNote')}</Notice>
      ) : isOpen ? (
        <p className="flex items-center justify-center gap-1.5 text-sm font-semibold text-ink-2">
          <Icon name="clock" size={15} className="text-brand-500" />
          {t('closesIn', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}
        </p>
      ) : busy && state.canOpen ? (
        <div className="flex justify-center">
          <Spinner />
        </div>
      ) : state.requested ? (
        <Notice icon="clock">{t('requested')}</Notice>
      ) : state.retryAfter ? (
        <Notice icon="lock">{t('declined')}</Notice>
      ) : (
        <div className="space-y-2 text-center">
          <p className="text-sm text-ink-2">{t('askHint')}</p>
          <Button icon="send" loading={busy} onClick={() => call('request')} className="w-full">
            {t('ask')}
          </Button>
        </div>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </div>
  );
}

function SectionCard({ icon, title, children, accent }: { icon: IconName; title: string; children: ReactNode; accent?: boolean }) {
  return (
    <section className={cx('glass glow rounded-card border p-4', accent && 'border-accent/40')}>
      <h3 className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-ink-3">
        <Icon name={icon} size={15} className="text-brand-500" />
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Çocuk figürleri: dolu = birlikte yaşıyor, çizgili = ayrı yaşıyor. */
function ChildFigures({ total, living }: { total: number; living: number }) {
  const shown = Math.min(total, 6);
  return (
    <span className="flex shrink-0 items-end gap-1" aria-hidden="true">
      {Array.from({ length: shown }, (_, i) => (
        <svg key={i} viewBox="0 0 16 20" className={cx('h-5 w-4', i < living ? 'text-brand-500' : 'text-ink-3')}>
          <circle cx="8" cy="5" r="3.5" fill={i < living ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
          <path d="M2 19c.5-5 3-7.5 6-7.5s5.5 2.5 6 7.5Z" fill={i < living ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" />
        </svg>
      ))}
      {total > shown && <span className="text-xs font-semibold text-ink-3">+{total - shown}</span>}
    </span>
  );
}

export function ProfileCard({ profile, actions }: { profile: PublicProfile; actions?: ReactNode }) {
  const t = useTranslations('profile');
  const te = useTranslations('enums');
  const names = useDisplayNames();
  const [photoOpen, setPhotoOpen] = useState(false);
  // Bulanık fotoğrafın durumu pencere kapanınca da korunur; profil tazelenince sunucudakiyle değişir.
  const [reveal, setReveal] = useState<PhotoRevealState | null>(profile.photoReveal ?? null);
  useEffect(() => setReveal(profile.photoReveal ?? null), [profile.photoReveal]);
  const { me } = useAuth();
  // Otomatik çeviri: başkasının profilinde ve sunucuda açıksa (kendi önizlemende ve yöneticide yok).
  const tr = useProfileTranslation(profile.userId, Boolean(me?.translation && me.role === 'USER' && me.id !== profile.userId));
  const catalog = useCatalog();
  // Kısa bilgiler ikonla: milliyet · boy · kilo.
  const facts: Array<{ icon: IconName; text: string }> = [
    ...(profile.nationality ? [{ icon: 'flag' as const, text: catalog.nationality(profile.nationality) }] : []),
    ...(profile.heightCm ? [{ icon: 'ruler' as const, text: `${profile.heightCm} cm` }] : []),
    ...(profile.weightKg ? [{ icon: 'scale' as const, text: `~${profile.weightKg} kg` }] : []),
  ];
  const living =
    profile.childrenLivingWith === profile.childrenCount
      ? t('childrenLivingAll')
      : profile.childrenLivingWith === 0
        ? t('childrenLivingNone')
        : t('childrenLivingSome', { n: profile.childrenLivingWith });

  return (
    <div className="space-y-3">
      {/* Başlık: kimlik bilgisi yok, yaş yerine aralık (§8.4) */}
      <div className="relative overflow-hidden glass glow rounded-card border p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[26px] font-semibold leading-tight">
              {profile.displayName}
              <span className="ms-2 font-sans text-lg font-normal text-ink-2">{t('ageRange', { range: profile.ageRange })}</span>
            </h2>
            <p className="mt-1 flex items-center gap-1 text-[15px] text-ink-2">
              <Icon name="pin" size={15} className="shrink-0 text-brand-500" />
              {profile.city}, {names.country(profile.country)}
            </p>
            {facts.length > 0 && (
              <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[15px] text-ink-2">
                {facts.map((f) => (
                  <span key={f.icon} className="inline-flex items-center gap-1">
                    <Icon name={f.icon} size={15} className="text-ink-3" />
                    {f.text}
                  </span>
                ))}
              </p>
            )}
          </div>
          <ProfileAvatar profile={profile} size={108} onOpen={() => setPhotoOpen(true)} />
        </div>
        <div className="mt-3 flex items-end gap-2">
          <div className="flex flex-1 flex-wrap gap-1.5">
            {profile.gender === 'FEMALE' && profile.polygamyAnswer === 'YES' && (
              <Chip tone="brand">
                <Icon name="users" size={12} /> {t('polygamyYes')}
              </Chip>
            )}
            {profile.busy && (
              <Chip tone="warning">
                <Icon name="chat" size={12} /> {t('busy')}
              </Chip>
            )}
            {profile.willingToRelocate && (
              <Chip tone="info">
                <Icon name="globe" size={12} /> {t('relocate')}
              </Chip>
            )}
            {profile.gender === 'FEMALE' && profile.witnessCount > 0 && (
              <Chip tone="accent">
                <Icon name="users" size={12} /> {t('witnesses', { n: profile.witnessCount })}
              </Chip>
            )}
            {profile.hasWali && (
              <Chip tone="accent">
                <Icon name="shield" size={12} /> {t('wali')}
              </Chip>
            )}
          </div>
          {actions && <div className="-mb-2 -me-2 flex shrink-0">{actions}</div>}
        </div>
      </div>

      <SectionCard icon="users" title={t('family')}>
        <div className="divide-y divide-line">
          <p className="pb-2 text-[15px] font-semibold">
            {te(`marital.${profile.maritalStatus}`, { gender: profile.gender })}
            {profile.currentWives > 0 && <span className="font-normal text-warning"> · {t('currentWivesChip', { n: profile.currentWives })}</span>}
          </p>
          <div className="flex items-center justify-between gap-3 py-2">
            {profile.childrenCount === 0 ? (
              <p className="text-[15px]">{t('noChildren')}</p>
            ) : (
              <>
                <div>
                  <p className="text-[15px] font-semibold">{t('children', { n: profile.childrenCount })}</p>
                  <p className="text-sm text-ink-3">{living}</p>
                </div>
                <ChildFigures total={profile.childrenCount} living={profile.childrenLivingWith} />
              </>
            )}
          </div>
          {(profile.nikahCount > 0 || (profile.polygamyAnswer && profile.polygamyAnswer !== 'PREFER_NOT_TO_SAY')) && (
            <div className="space-y-1 pt-2 text-sm text-ink-3">
              {profile.nikahCount > 0 && (
                <p className="flex items-center gap-1.5">
                  <Icon name="clock" size={14} /> {t('previousNikahs', { n: profile.nikahCount })}
                </p>
              )}
              {profile.polygamyAnswer && profile.polygamyAnswer !== 'PREFER_NOT_TO_SAY' && (
                <p className="flex items-center gap-1.5">
                  <Icon name="users" size={14} /> {t('polygamy')}: {te(`polygamy.${profile.polygamyAnswer}`)}
                </p>
              )}
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard icon="shield" title={t('beliefs')} accent>
        <AutoTranslatedText text={profile.beliefsManhaj} translated={tr?.beliefsManhaj} className="whitespace-pre-line text-[15px] leading-relaxed" />
      </SectionCard>
      <SectionCard icon="user" title={t('aboutMe')}>
        <AutoTranslatedText text={profile.aboutMe} translated={tr?.aboutMe} className="whitespace-pre-line text-[15px] leading-relaxed" />
      </SectionCard>
      <SectionCard icon="heart" title={t('aboutSpouse')}>
        <AutoTranslatedText text={profile.aboutSpouse} translated={tr?.aboutSpouse} className="whitespace-pre-line text-[15px] leading-relaxed" />
      </SectionCard>
      {profile.interests.length > 0 && (
        <SectionCard icon="sparkle" title={t('interests')}>
          <div className="grid grid-cols-3 gap-2">
            {profile.interests.map((code) => (
              <span key={code} className="flex flex-col items-center gap-1 rounded-control bg-surface-alt px-1 py-2.5 text-center text-xs font-semibold leading-tight text-ink-2">
                <Icon name={INTEREST_ICONS[code as keyof typeof INTEREST_ICONS] ?? 'sparkle'} size={22} className="text-brand-500" />
                {catalog.interest(code)}
              </span>
            ))}
          </div>
        </SectionCard>
      )}
      <SectionCard icon="translate" title={t('languages')}>
        <div className="flex flex-wrap gap-1.5">
          {profile.languages.map((l) => (
            <Chip key={l}>{names.language(l)}</Chip>
          ))}
        </div>
      </SectionCard>

      <Modal open={photoOpen} onClose={() => setPhotoOpen(false)} title={profile.displayName}>
        {photoOpen &&
          (profile.photoReveal ? (
            <PhotoRevealView profile={profile} preview={me?.id === profile.userId} state={reveal} setState={setReveal} />
          ) : (
            <PhotoFrame urls={profile.photoUrls} alt={profile.displayName} className="aspect-[3/4] w-full" />
          ))}
      </Modal>
    </div>
  );
}
