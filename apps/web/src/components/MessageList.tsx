'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ChatMessage, Relation } from '@hitaba/shared/client';
import { useRelativeTime } from '@/lib/format';
import { Icon } from './icons';
import { TranslatedBubbleText } from './Translatable';
import { cx } from './ui';

/** API'deki MODERATOR_NOTE_PREFIX ile aynı. */
const MODERATOR_NOTE = 'moderator_note:';

export interface MessageActions {
  onReact?: (m: ChatMessage, reaction: string | null) => void;
  onEdit?: (m: ChatMessage) => void;
  onDelete?: (m: ChatMessage) => void;
  canEdit?: (m: ChatMessage) => boolean;
  onRetry?: (m: ListMessage) => void;
  /** Sohbet çevirisi açıkken karşı tarafın mesajlarının çevirileri (mesaj kimliği → metin). */
  translations?: Record<string, string>;
}

/** Sunucu onayı gelmeden ekrana konan mesaj: `pending` yolda, `failed` gönderilemedi. */
export type ListMessage = ChatMessage & { pending?: boolean; failed?: boolean };

/**
 * Mesaj listesi — katılımcı sohbeti ve salt-okunur veli portalı ortak kullanır.
 * `viewerId` yoksa (veli) "benim" hizalaması kadının mesajlarına göre yapılır.
 */
export function MessageList({
  messages,
  mineId,
  reactions = [],
  actions,
  labels,
}: {
  messages: ListMessage[];
  mineId: string | null;
  reactions?: readonly string[];
  actions?: MessageActions;
  labels?: { mine?: string; theirs?: string };
}) {
  const t = useTranslations('chat');
  const te = useTranslations('enums.relation');
  const time = useRelativeTime();

  let lastDay = '';
  return (
    <ol className="select-none space-y-2" onCopy={(e) => e.preventDefault()}>
      {messages.map((m) => {
        const day = time.day(m.createdAt);
        const showDay = day !== lastDay;
        lastDay = day;
        const dayRow = showDay && (
          <li key={`day-${m.id}`} className="py-2 text-center text-xs font-semibold text-ink-3" aria-hidden="true">
            {day}
          </li>
        );

        if (m.kind === 'SYSTEM' && m.text.startsWith(MODERATOR_NOTE)) {
          return [
            dayRow,
            <li key={m.id} className="flex justify-center">
              <div className="w-full max-w-md glass rounded-card border border-accent/40 p-4">
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-accent">
                  <Icon name="shield" size={14} /> {t('system.moderator_note')}
                </p>
                <p className="mt-2 whitespace-pre-line text-sm leading-relaxed">{m.text.slice(MODERATOR_NOTE.length)}</p>
              </div>
            </li>,
          ];
        }

        if (m.kind === 'SYSTEM') {
          return [
            dayRow,
            <li key={m.id} className="flex justify-center">
              <span
                className={cx(
                  'max-w-[85%] bg-surface-alt text-center text-xs text-ink-2',
                  m.text === 'chat_daily_pause' || m.text === 'chat_moderator_warning' ? 'whitespace-pre-line rounded-card px-4 py-3 leading-relaxed' : 'rounded-full px-3 py-1',
                )}
              >
                {t.has(`system.${m.text}` as never) ? t(`system.${m.text}` as never) : m.text}
              </span>
            </li>,
          ];
        }

        if (m.kind === 'MAHRAM_CONTACT') {
          let c: {
            name: string;
            relation: Relation;
            contact: string;
            note?: string | null;
          } | null = null;
          try {
            c = JSON.parse(m.text);
          } catch {
            /* yoksay */
          }
          return [
            dayRow,
            <li key={m.id} className="flex justify-center">
              <div className="w-full max-w-sm glass rounded-card border border-accent/40 p-4">
                <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-accent">
                  <Icon name="shield" size={14} /> {t('mahramCard')}
                </p>
                {m.deleted ? (
                  <p className="mt-2 text-sm italic text-ink-3">{t('mahramWithdrawn')}</p>
                ) : c && (
                  <>
                    <p className="mt-2 font-semibold">
                      {c.name} · {te(c.relation)}
                    </p>
                    <p className="mt-1 font-mono text-[15px]" dir="ltr">
                      {c.contact}
                    </p>
                    {c.note && <p className="mt-1 text-sm text-ink-2">{c.note}</p>}
                  </>
                )}
                {!m.deleted && m.senderId === mineId && actions?.onDelete && (
                  <MahramWithdraw onConfirm={() => actions.onDelete?.(m)} />
                )}
              </div>
            </li>,
          ];
        }

        const mine = m.senderId === mineId;
        const held = m.state === 'HELD';
        const rejected = m.state === 'REJECTED';
        return [
          dayRow,
          <li key={m.id} className={cx('group flex flex-col', mine ? 'items-end' : 'items-start')}>
            {labels && <span className="mb-0.5 px-1 text-[11px] font-semibold text-ink-3">{mine ? labels.mine : labels.theirs}</span>}
            <div
              className={cx(
                'relative max-w-[82%] rounded-2xl px-3.5 py-2 text-[15px] leading-relaxed',
                mine ? 'rounded-ee-sm bg-bubble' : 'rounded-es-sm bg-surface-alt',
                (held || rejected) && 'border border-dashed border-warning bg-warning-bg',
                m.failed && 'border border-dashed border-danger',
              )}
            >
              {m.deleted ? (
                <span className="italic text-ink-3">{t('deleted')}</span>
              ) : !mine && actions?.translations?.[m.id] ? (
                <TranslatedBubbleText text={m.text} translated={actions.translations[m.id]} />
              ) : (
                <span className="whitespace-pre-wrap break-words">{m.text}</span>
              )}
              <span className="ms-2 inline-flex translate-y-0.5 items-center gap-1 text-[11px] text-ink-3">
                {m.editedAt && !m.deleted && t('edited')}
                {time.time(m.createdAt)}
                {m.pending && <Icon name="clock" size={11} aria-label={t('sendingNote')} />}
              </span>
            </div>
            {held && (
              <span className="mt-1 inline-flex items-center gap-1 text-xs text-warning">
                <Icon name="clock" size={12} /> {t('heldNote')}
              </span>
            )}
            {rejected && <span className="mt-1 text-xs text-danger">{t('rejectedNote')}</span>}
            {m.failed && (
              <button type="button" onClick={() => actions?.onRetry?.(m)} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-danger">
                <Icon name="undo" size={12} /> {t('failedNote')} · {t('retry')}
              </button>
            )}

            {m.reactions.length > 0 && (
              <div className="-mt-1.5 flex gap-0.5 rounded-full border border-line bg-surface px-1.5 text-sm">
                {m.reactions.map((r) => (
                  <span key={r.userId}>{r.reaction}</span>
                ))}
              </div>
            )}

            {actions && !m.deleted && !m.pending && !m.failed && m.state === 'DELIVERED' && (
              <div className="mt-1 flex gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                {!mine &&
                  reactions.map((r) => {
                    const active = m.reactions.some((x) => x.userId === mineId && x.reaction === r);
                    return (
                      <button
                        key={r}
                        type="button"
                        aria-pressed={active}
                        onClick={() => actions.onReact?.(m, active ? null : r)}
                        className={cx('h-7 rounded-full px-2 text-sm', active ? 'bg-brand-100' : 'hover:bg-surface-alt')}
                      >
                        {r}
                      </button>
                    );
                  })}
                {mine && actions.canEdit?.(m) && (
                  <button
                    type="button"
                    onClick={() => actions.onEdit?.(m)}
                    className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-semibold text-ink-3 hover:bg-surface-alt"
                  >
                    <Icon name="edit" size={14} /> {t('edit')}
                  </button>
                )}
                {mine && (
                  <button
                    type="button"
                    onClick={() => actions.onDelete?.(m)}
                    className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-semibold text-ink-3 hover:bg-surface-alt"
                  >
                    <Icon name="trash" size={14} /> {t('delete')}
                  </button>
                )}
              </div>
            )}
          </li>,
        ];
      })}
    </ol>
  );
}


/** Paylaşan kişi kendi mahrem numarasını geri çeker — iki adımlı onay. */
function MahramWithdraw({ onConfirm }: { onConfirm: () => void }) {
  const t = useTranslations('chat');
  const [armed, setArmed] = useState(false);
  const btn = 'inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-semibold hover:bg-surface-alt';
  if (!armed) {
    return (
      <button type="button" onClick={() => setArmed(true)} className={cx(btn, 'mt-3 text-danger')}>
        <Icon name="trash" size={14} /> {t('mahramWithdraw')}
      </button>
    );
  }
  return (
    <div className="mt-3 space-y-2">
      <p className="text-xs text-ink-2">{t('mahramWithdrawConfirm')}</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => setArmed(false)} className={cx(btn, 'text-ink-3')}>
          {t('mahramWithdrawCancel')}
        </button>
        <button type="button" onClick={() => (setArmed(false), onConfirm())} className={cx(btn, 'text-danger')}>
          <Icon name="trash" size={14} /> {t('mahramWithdrawYes')}
        </button>
      </div>
    </div>
  );
}
