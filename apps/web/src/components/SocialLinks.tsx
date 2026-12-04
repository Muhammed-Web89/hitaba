'use client';

import { useTranslations } from 'next-intl';
import { SOCIAL_LINKS } from '@hitaba/shared/client';
import { cx } from '@/components/ui';
import { telegramWebApp } from '@/lib/telegram';

type Network = keyof typeof SOCIAL_LINKS;

const EMOJI: Record<Network, string> = { telegram: '📢', instagram: '📸', youtube: '▶️', tiktok: '🎵' };

/**
 * Dış bağlantıyı açar. Mini App içinde t.me bağlantısı Telegram'ın kendisinde açılır (uygulama kapanmaz),
 * diğerleri tarayıcıda.
 */
export function openExternal(url: string) {
  const tg = telegramWebApp();
  if (tg && url.startsWith('https://t.me/') && tg.openTelegramLink) return tg.openTelegramLink(url);
  if (tg?.openLink) return tg.openLink(url);
  window.open(url, '_blank', 'noopener');
}

/** Göze batmayan "bizi takip edin" satırı: yalnızca adresi tanımlı hesaplar gösterilir. */
export function SocialLinks({ className }: { className?: string }) {
  const t = useTranslations('social');
  const links = (Object.entries(SOCIAL_LINKS) as [Network, string | null][]).filter((e): e is [Network, string] => Boolean(e[1]));
  if (!links.length) return null;
  return (
    <div className={cx('rounded-card border border-dashed border-line px-4 py-3', className)}>
      <p className="text-sm font-semibold">{t('title')}</p>
      <p className="mt-0.5 text-xs text-ink-3">{t('hint')}</p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {links.map(([net, url]) => (
          <a
            key={net}
            href={url}
            target="_blank"
            rel="noopener"
            onClick={(e) => {
              e.preventDefault();
              openExternal(url);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-xs font-semibold text-ink-2 transition-colors hover:bg-surface-alt hover:text-ink"
          >
            <span aria-hidden>{EMOJI[net]}</span>
            {t(net)}
          </a>
        ))}
      </div>
    </div>
  );
}
