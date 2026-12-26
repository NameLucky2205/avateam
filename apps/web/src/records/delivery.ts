// Состояние доставки ответа клиенту в ленте обращения (сервер: helpdesk/delivery.ts).
//
// Было (аудит 16.10.2026): ответ письмом сразу выглядел отправленным, хотя
// только вставал в «Исходящие» ящика поддержки; не ушёл — об этом знала лишь
// почта. Стало: у исходящего в ленте метка «в очереди» / «отправлено» /
// «не отправлено».

import type { RecordAction } from './record-detail';

export interface DeliveryBadge { label: string; title: string; cls: string }

const BADGES: Record<string, DeliveryBadge> = {
  queued: {
    label: 'в очереди',
    title: 'Письмо ждёт отправки в «Исходящих» ящика поддержки — обычно уходит за минуту',
    cls: 'border-status-warning-border bg-status-warning-bg text-status-warning-fg',
  },
  sent: {
    label: 'отправлено',
    title: 'Письмо ушло клиенту',
    cls: 'border-status-success-border bg-status-success-bg text-status-success-fg',
  },
  failed: {
    label: 'не отправлено',
    title: 'Клиент этот ответ не получил. Причина и «Отправить сейчас» — в «Исходящих» ящика поддержки; '
      + 'обращение снова в «Ждут нашего ответа»',
    cls: 'border-destructive/40 bg-destructive/10 text-destructive',
  },
};

/** Метка доставки исходящего; null — не ответ клиенту или состояние неизвестно. */
export function deliveryBadge(a: Pick<RecordAction, 'direction' | 'delivery'>): DeliveryBadge | null {
  if (a.direction !== 'out' || !a.delivery) return null;
  return BADGES[a.delivery] ?? null;
}
