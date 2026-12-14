'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useSWRConfig } from 'swr';
import { Icon } from '@/components/icons';
import { Link, usePathname } from '@/i18n/navigation';
import { getSocket } from '@/lib/socket';

const SHOW_MS = 6000;

/** Başka bir sayfadayken gelen mesaj için üstten çıkan uyarı; dokununca sohbet açılır. */
export function MessageToast() {
  const t = useTranslations('notifications');
  const tc = useTranslations('common');
  const pathname = usePathname();
  const { mutate } = useSWRConfig();
  const [alert, setAlert] = useState<{ chatId: string; name: string; at: number } | null>(null);

  useEffect(() => {
    const s = getSocket();
    if (!s) return;
    const onAlert = (p: { chatId: string; name: string }) => {
      setAlert({ ...p, at: Date.now() });
      void mutate('/chats');
      navigator.vibrate?.(80);
    };
    s.on('message:alert', onAlert);
    return () => {
      s.off('message:alert', onAlert);
    };
  }, [mutate]);

  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [alert]);

  const href = alert && `/app/chats/${alert.chatId}`;
  if (!alert || !href || pathname === href) return null;

  return (
    <div role="status" className="fixed inset-x-0 top-0 z-50 mx-auto max-w-lg px-3" style={{ paddingTop: 'calc(var(--app-safe-top, 0px) + 12px)' }}>
      <div key={alert.at} className="animate-pop flex items-center gap-3 rounded-card border border-brand-500/50 bg-base p-3 shadow-lg">
        <Link href={href} onClick={() => setAlert(null)} className="flex min-w-0 flex-1 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-500">
            <Icon name="chat" size={20} />
          </span>
          <span className="truncate font-semibold">{t('types.chat_message', { name: alert.name })}</span>
        </Link>
        <button type="button" aria-label={tc('close')} onClick={() => setAlert(null)} className="shrink-0 p-2 text-ink-3">
          <Icon name="x" size={16} />
        </button>
      </div>
    </div>
  );
}
