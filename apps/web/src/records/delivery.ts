// Состояние доставки ответа клиенту в ленте обращения (сервер: helpdesk/delivery.ts).
//
// Было (аудит 16.10.2026): ответ письмом сразу выглядел отправленным, хотя
// только вставал в «Исходящие» ящика поддержки; не ушёл — об этом знала лишь
// почта. Стало: у исходящего в ленте метка «в очереди» / «отправлено» /
// «не отправлено».

import type { RecordAction } from './record-detail';
import { i18n, t } from '@/i18n';

export interface DeliveryBadge { label: string; title: string; cls: string }

const BADGES: Record<string, DeliveryBadge> = {
  queued: {
    label: i18n('в очереди'),
    title: i18n('Письмо ждёт отправки в «Исходящих» ящика поддержки — обычно уходит за минуту'),
    cls: 'border-status-warning-border bg-status-warning-bg text-status-warning-fg',
  },
  sent: {
    label: i18n('отправлено'),
    title: i18n('Письмо ушло клиенту'),
    cls: 'border-status-success-border bg-status-success-bg text-status-success-fg',
  },
  failed: {
    label: i18n('не отправлено'),
    title: i18n('Клиент этот ответ не получил. Причина и «Отправить сейчас» — в «Исходящих» ящика поддержки; обращение снова в «Ждут нашего ответа»'),
    cls: 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]',
  },
};

/** Метка доставки исходящего; null — не ответ клиенту или состояние неизвестно. */
export function deliveryBadge(a: Pick<RecordAction, 'direction' | 'delivery'>): DeliveryBadge | null {
  if (a.direction !== 'out' || !a.delivery) return null;
  const badge = BADGES[a.delivery];
  return badge ? { ...badge, label: t(badge.label), title: t(badge.title) } : null;
}
