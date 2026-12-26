import { t } from '@/i18n';
// Что написать над письмом в «Исходящих»: ждёт задержку, уходит, не ушло.
//
// Было: «Ожидает отправки — уйдёт автоматически в ближайшую минуту» у любого
// письма без ошибки — и у того, что ждёт задержку, и у того, что уже уходит;
// «повторим автоматически» — даже когда попытки кончились и не повторит никто.

export interface OutboxStatusInput {
  sendError?: string | null;
  deliveryUnconfirmed?: boolean;
  /** Когда письмо уйдёт: конец задержки или следующая попытка; null — не ждёт. */
  sendAt?: string | null;
  /** Человек нажал «Отправить сейчас». */
  retryRequested: boolean;
}

/** Сколько целых секунд до срока (вверх); 0 — срок прошёл или его нет. */
export function secondsUntil(sendAt: string | null | undefined, now: number): number {
  if (!sendAt) return 0;
  const ms = Date.parse(sendAt) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / 1000) : 0;
}

export function outboxStatus(input: OutboxStatusInput, now: number): string {
  if (input.deliveryUnconfirmed) {
    return t('Подтверждения отправки пока нет. Если статус не меняется, проверьте доставку у провайдера. Автоповтор отключён.');
  }
  if (input.retryRequested) return t('Отправка запрошена — уйдёт в ближайшие секунды.');
  if (input.sendError) {
    return input.sendAt
      ? t('Не отправлено: {v0} — повторим автоматически.', { v0: input.sendError })
      : t('Не отправлено: {v0} — попытки кончились. Проверьте ящик и нажмите «Отправить сейчас».', { v0: input.sendError });
  }
  const left = secondsUntil(input.sendAt, now);
  if (left > 0) return t('Уйдёт через {v0} сек. — до этого письмо можно остановить.', { v0: left });
  return t('Отправляется — уйдёт в ближайшие секунды.');
}
