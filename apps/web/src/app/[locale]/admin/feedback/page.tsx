'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import useSWR from 'swr';
import { Button, Card, Chip, EmptyState, PageLoader, Textarea } from '@/components/ui';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useRelativeTime } from '@/lib/format';

interface FeedbackRow {
  id: string;
  kind: 'COMPLAINT' | 'SUGGESTION' | 'BUG' | 'OTHER';
  message: string;
  locale: string | null;
  userAgent: string | null;
  status: 'OPEN' | 'RESOLVED' | 'DISMISSED';
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
  user: { id: string; role: string; telegramUsername: string | null; profile: { displayName: string | null } | null };
}

const KIND_TONE = { COMPLAINT: 'warning', BUG: 'info', SUGGESTION: 'brand', OTHER: 'neutral' } as const;

/** Kullanıcılardan gelen uygulama geri bildirimleri (şikâyet / öneri / hata). */
export default function FeedbackPage() {
  const t = useTranslations('admin');
  const tk = useTranslations('feedback.kinds');
  const time = useRelativeTime();
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED' | 'DISMISSED'>('OPEN');
  const { data, mutate } = useSWR<FeedbackRow[]>(`/admin/feedback?status=${status}`);

  const resolve = (id: string, s: 'RESOLVED' | 'DISMISSED') => api(`/admin/feedback/${id}/resolve`, { method: 'POST', body: { status: s } }).then(() => mutate());

  return (
    <div>
      <div className="mb-4 flex gap-2">
        {(['OPEN', 'RESOLVED', 'DISMISSED'] as const).map((s) => (
          <Chip key={s} active={status === s} onClick={() => setStatus(s)}>
            {t(`reportStatus.${s}`)}
          </Chip>
        ))}
      </div>
      {!data ? (
        <PageLoader />
      ) : !data.length ? (
        <EmptyState icon="chat" title={t('feedbackEmpty')} />
      ) : (
        <div className="space-y-3">
          {data.map((f) => (
            <Card key={f.id} className="space-y-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Chip tone={KIND_TONE[f.kind]}>{tk(f.kind)}</Chip>
                <span className="text-xs text-ink-3">{time.ago(f.createdAt)}</span>
                {f.locale && <span className="text-xs uppercase text-ink-3">{f.locale}</span>}
              </div>
              <p className="text-sm">
                <Link href={`/admin/users/${f.user.id}`} className="font-semibold hover:underline">
                  {f.user.profile?.displayName ?? (f.user.telegramUsername ? `@${f.user.telegramUsername}` : f.user.id)}
                </Link>
                {f.user.telegramUsername && f.user.profile?.displayName && <span className="text-ink-3"> · @{f.user.telegramUsername}</span>}
              </p>
              <p className="whitespace-pre-wrap break-words text-sm text-ink-2">{f.message}</p>
              {f.userAgent && <p className="truncate text-xs text-ink-3" title={f.userAgent}>{f.userAgent}</p>}
              {f.status === 'OPEN' && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => resolve(f.id, 'RESOLVED')}>
                    {t('resolve')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => resolve(f.id, 'DISMISSED')}>
                    {t('dismiss')}
                  </Button>
                </div>
              )}
              {f.resolution && (
                <div className="rounded-control border border-line bg-surface-alt p-3">
                  <p className="text-xs font-semibold text-ink-3">{t('repliesSent')}</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm">{f.resolution}</p>
                </div>
              )}
              <ReplyBox feedbackId={f.id} onSent={() => mutate()} />
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/** Gönderene yanıt: uygulama bildirimi ve Telegram mesajı olarak gider. */
function ReplyBox({ feedbackId, onSent }: { feedbackId: string; onSent: () => void }) {
  const t = useTranslations('admin');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await api(`/admin/feedback/${feedbackId}/reply`, { method: 'POST', body: { text } });
      setText('');
      setSent(true);
      onSent();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <Textarea rows={3} maxLength={1000} value={text} placeholder={t('replyPlaceholder')} onChange={(e) => (setText(e.target.value), setSent(false))} />
      <div className="flex items-center gap-3">
        <Button size="sm" variant="secondary" disabled={busy || text.trim().length < 2} onClick={send}>
          {t('sendReply')}
        </Button>
        {sent && <span className="text-xs text-brand-500">{t('replySent')}</span>}
      </div>
    </div>
  );
}
