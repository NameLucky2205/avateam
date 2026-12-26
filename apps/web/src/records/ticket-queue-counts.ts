/**
 * Числа у рабочих пресетов обращений в левой панели («Очередь 4», «Ждут
 * нашего ответа 7»). Было: пресеты без чисел, и понять, есть ли кто в очереди,
 * можно было только открыв каждый (AVA-61414).
 */
import type { FilterGroup } from '../api';
import type { SystemFilter } from '../filters';
import type { DslContext } from '../filters-to-dsl';
import { recordQuery } from './server-query';

/** Пресеты, у которых в левой панели стоит число: работа, а не архив. */
export const QUEUE_COUNT_PRESETS: readonly string[] = ['queue', 'line-1', 'line-2', 'mine-open', 'waiting', 'sla-overdue', 'open'];

/**
 * Запросы для чисел у пресетов — тем же построителем, что и сам список
 * (команда, «мои» как исполнитель), иначе число разошлось бы со строками.
 */
export function ticketQueueBuckets(
  filters: readonly SystemFilter[],
  opts: { teamId?: number | null; ctx: DslContext },
): Record<string, FilterGroup> {
  const entries = filters
    .filter((f) => QUEUE_COUNT_PRESETS.includes(f.id))
    .map((f) => [f.id, recordQuery({ objectTypeKey: 'ticket', teamId: opts.teamId, filter: f.conditions, ctx: opts.ctx }).filter] as const)
    .filter((entry): entry is readonly [string, FilterGroup] => entry[1] != null);
  return Object.fromEntries(entries);
}
