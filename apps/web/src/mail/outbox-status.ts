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
    return 'Подтверждения отправки пока нет. Если статус не меняется, проверьте доставку у провайдера. Автоповтор отключён.';
  }
  if (input.retryRequested) return 'Отправка запрошена — уйдёт в ближайшие секунды.';
  if (input.sendError) {
    return input.sendAt
      ? `Не отправлено: ${input.sendError} — повторим автоматически.`
      : `Не отправлено: ${input.sendError} — попытки кончились. Проверьте ящик и нажмите «Отправить сейчас».`;
  }
  const left = secondsUntil(input.sendAt, now);
  if (left > 0) return `Уйдёт через ${left} сек. — до этого письмо можно остановить.`;
  return 'Отправляется — уйдёт в ближайшие секунды.';
}
