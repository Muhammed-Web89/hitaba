'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import useSWR from 'swr';
import type { NotificationItem } from '@hitaba/shared/client';
import { Icon, type IconName } from '@/components/icons';
import { Button, Card, cx, EmptyState, PageLoader } from '@/components/ui';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useRelativeTime } from '@/lib/format';

const ICONS: Record<string, IconName> = {
  new_like: 'heart',
  likes_released: 'heart',
  mutual_match: 'heart',
  photo_approved: 'camera',
  photo_view_first_request: 'eye',
  photo_view_requested: 'eye',
  photo_view_granted: 'camera',
  photo_view_declined: 'lock',
  photo_reveal_requested: 'eye',
  photo_reveal_granted: 'camera',
  photo_reveal_declined: 'lock',
  chat_requested: 'chat',
  chat_opened: 'chat',
  chat_message: 'chat',
  chat_extended: 'chat',
  chat_extension_denied: 'x',
  chat_closed: 'x',
  silence_reminder: 'clock',
  mahram_approved: 'shield',
  mahram_rejected: 'shield',
  profile_approved: 'check',
  profile_rejected: 'info',
  photo_rejected: 'camera',
  connects_credited: 'wallet',
  report_reply: 'shield',
  feedback_reply: 'chat',
  chat_warning: 'shield',
  moderator_note: 'shield',
};

/** Bildirim verisindeki sayı/metin alanları çeviriye aktarılır (ör. {count}). */
function textValues(data: Record<string, unknown>): Record<string, string | number> {
  return Object.fromEntries(Object.entries(data).filter((e): e is [string, string | number] => typeof e[1] === 'string' || typeof e[1] === 'number'));
}

function hrefFor(n: NotificationItem): string | null {
  const d = n.data as { matchId?: string; chatId?: string; viewerId?: string; userId?: string };
  if (n.type === 'photo_reveal_requested' && d.viewerId) return `/app/profiles/${d.viewerId}`;
  if ((n.type === 'photo_reveal_granted' || n.type === 'photo_reveal_declined') && d.userId) return `/app/profiles/${d.userId}`;
  if (d.chatId) return `/app/chats/${d.chatId}`;
  if (d.matchId) return `/app/matches/${d.matchId}`;
  if (n.type.startsWith('profile') || n.type === 'photo_rejected') return '/app/profile';
  if (n.type === 'connects_credited') return '/app/wallet';
  if (n.type === 'new_like' || n.type === 'likes_released') return '/app/likes?tab=received';
  return null;
}

export default function NotificationsPage() {
  const t = useTranslations('notifications');
  const time = useRelativeTime();
  const { data, mutate } = useSWR<{ items: NotificationItem[]; unreadCount: number }>('/notifications');
  // Fotoğrafımı tekrar görmek isteyenler: karar düğmeleri yalnızca bekleyen istekte görünür.
  const hasRevealAsk = Boolean(data?.items.some((n) => n.type === 'photo_reveal_requested'));
  const { data: pending, mutate: mutatePending } = useSWR<string[]>(hasRevealAsk ? '/photos/reveal-requests' : null);
  const [deciding, setDeciding] = useState<string | null>(null);
  async function decide(viewerId: string, approve: boolean) {
    setDeciding(viewerId);
    try {
      await api(`/photos/reveal-requests/${viewerId}/decision`, { method: 'POST', body: { approve } });
      await mutatePending();
    } finally {
      setDeciding(null);
    }
  }

  useEffect(() => {
    if (data?.unreadCount) void api('/notifications/read-all', { method: 'POST' }).then(() => mutate());
  }, [data?.unreadCount, mutate]);

  if (!data) return <PageLoader />;
  const shownAsks = new Set<string>();
  if (!data.items.length) return <EmptyState icon="bell" title={t('empty')} />;

  return (
    <div>
      <h1 className="mb-4 text-2xl font-semibold">{t('title')}</h1>
      <Card className="divide-y divide-line">
        {data.items.map((n) => {
          const href = hrefFor(n);
          const body = (
            <div className={cx('flex gap-3 px-4 py-3', !n.readAt && 'bg-brand-50')}>
              <Icon name={ICONS[n.type] ?? 'bell'} className="mt-0.5 shrink-0 text-brand-500" />
              <div className="min-w-0 flex-1">
                <p className="text-[15px]">{t.has(`types.${n.type}` as never) ? t(`types.${n.type}` as never, textValues(n.data) as never) : n.type}</p>
                {typeof n.data.reason === 'string' && n.data.reason && <p className="text-sm text-ink-3">{n.data.reason}</p>}
                <p className="mt-0.5 text-xs text-ink-3">{time.ago(n.createdAt)}</p>
              </div>
            </div>
          );
          const askFrom = n.type === 'photo_reveal_requested' && typeof n.data.viewerId === 'string' ? n.data.viewerId : null;
          // Aynı kişinin eski istek bildirimlerinde düğme tekrar edilmez (liste yeniden eskiye sıralı).
          if (askFrom && pending?.includes(askFrom) && !shownAsks.has(askFrom)) {
            shownAsks.add(askFrom);
            return (
              <div key={n.id}>
                <Link href={href!} className="block hover:bg-surface-alt">
                  {body}
                </Link>
                <div className="flex gap-2 px-4 pb-3 ps-11">
                  <Button size="sm" icon="check" loading={deciding === askFrom} onClick={() => decide(askFrom, true)}>
                    {t('revealAllow')}
                  </Button>
                  <Button size="sm" variant="secondary" icon="x" disabled={deciding === askFrom} onClick={() => decide(askFrom, false)}>
                    {t('revealDeny')}
                  </Button>
                </div>
              </div>
            );
          }
          return href ? (
            <Link key={n.id} href={href} className="block hover:bg-surface-alt">
              {body}
            </Link>
          ) : (
            <div key={n.id}>{body}</div>
          );
        })}
      </Card>
    </div>
  );
}
