'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SOCIAL_LINKS } from '@hitaba/shared/client';
import { openExternal } from '@/components/SocialLinks';
import { Icon } from '@/components/icons';
import { Button, Card, Notice } from '@/components/ui';
import { api } from '@/lib/api';
import { useErrorText } from '@/lib/format';

/**
 * Kanal bonusu: önce kanala gidilir, sonra "Tekshirish" ile abonelik sunucuda (bot üzerinden) doğrulanır
 * ve bir kez jeton verilir.
 */
export function ChannelBonusCard({ amount, telegramLinked, onClaimed }: { amount: number; telegramLinked: boolean; onClaimed: () => Promise<unknown> }) {
  const t = useTranslations('wallet.channelBonus');
  const errorText = useErrorText();
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function check() {
    setBusy(true);
    setError(null);
    try {
      await api('/connects/channel-bonus', { method: 'POST' });
      setDone(true);
      await onClaimed();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="mt-4">
        <Notice tone="success" icon="check">
          {t('done', { n: amount })}
        </Notice>
      </div>
    );
  }

  return (
    <Card className="mt-4 p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-accent">
          <Icon name="gift" size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{t('title', { n: amount })}</p>
          <p className="mt-0.5 text-sm text-ink-2">{telegramLinked ? t('text') : t('telegramOnly')}</p>
        </div>
      </div>
      {telegramLinked && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button
            variant={opened ? 'secondary' : 'primary'}
            size="sm"
            onClick={() => {
              openExternal(SOCIAL_LINKS.telegram);
              setOpened(true);
            }}
          >
            {t('open')}
          </Button>
          <Button variant={opened ? 'primary' : 'secondary'} size="sm" loading={busy} onClick={check}>
            {t('check')}
          </Button>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
    </Card>
  );
}
