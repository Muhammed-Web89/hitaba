'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FEEDBACK_LIMITS, FeedbackKind } from '@hitaba/shared/client';
import { api } from '@/lib/api';
import { useErrorText } from '@/lib/format';
import { Icon } from './icons';
import { Button, Chip, Field, Modal, Notice, Textarea } from './ui';

/** Uygulamaya dair şikâyet / öneri / hata bildirimi: Hitaba ekibine gider (kişiye karşı şikâyet ReportDialog'dadır). */
export function FeedbackDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('feedback');
  const tc = useTranslations('common');
  const errorText = useErrorText();
  const [kind, setKind] = useState<FeedbackKind>('SUGGESTION');
  const [message, setMessage] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState<string | null>(null);
  const length = message.trim().length;
  const valid = length >= FEEDBACK_LIMITS.minChars && length <= FEEDBACK_LIMITS.maxChars;

  async function submit() {
    if (!valid) return;
    setState('busy');
    setError(null);
    try {
      await api('/feedback', { method: 'POST', body: { kind, message: message.trim() } });
      setState('done');
    } catch (e) {
      setError(errorText(e));
      setState('idle');
    }
  }

  const close = () => {
    onClose();
    setTimeout(() => {
      if (state === 'done') {
        setMessage('');
        setKind('SUGGESTION');
      }
      setState('idle');
      setError(null);
    }, 200);
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('title')}
      footer={
        state === 'done' ? (
          <Button onClick={close}>{tc('close')}</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close}>
              {tc('cancel')}
            </Button>
            <Button loading={state === 'busy'} disabled={!valid} onClick={submit}>
              {t('submit')}
            </Button>
          </>
        )
      }
    >
      {state === 'done' ? (
        <Notice tone="success" icon="check">
          {t('thanks')}
        </Notice>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-ink-2">{t('intro')}</p>
          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-ink">{t('kind')}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('kind')}>
              {Object.values(FeedbackKind).map((k) => (
                <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
                  {t(`kinds.${k}`)}
                </Chip>
              ))}
            </div>
          </div>
          <Field
            label={t('message')}
            hint={length < FEEDBACK_LIMITS.minChars ? t('minHint', { n: FEEDBACK_LIMITS.minChars }) : undefined}
            counter={<span className="text-xs font-normal text-ink-3">{length}/{FEEDBACK_LIMITS.maxChars}</span>}
          >
            <Textarea rows={6} maxLength={FEEDBACK_LIMITS.maxChars} value={message} placeholder={t(`placeholder.${kind}`)} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
      )}
    </Modal>
  );
}

/** Profil ve ayarlar menüsündeki satır: dokununca geri bildirim formu açılır. */
export function FeedbackRow({ className }: { className?: string }) {
  const t = useTranslations('feedback');
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`flex w-full items-center gap-3 px-4 py-3.5 text-start hover:bg-surface-alt ${className ?? ''}`}>
        <Icon name="chat" className="text-brand-500" />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{t('button')}</span>
          <span className="block text-xs text-ink-3">{t('buttonHint')}</span>
        </span>
        <Icon name="forward" size={18} className="flip-rtl text-ink-3" />
      </button>
      <FeedbackDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
