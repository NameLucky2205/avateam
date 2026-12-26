/**
 * Массовое «Взять» в списке обращений (AVA-61486).
 *
 * Было: оператор брал обращения по одному, а флажки выбора видели только
 * владелец и администратор.
 *
 * Берём по одному через тот же POST /records/:id/take, что у кнопки в строке:
 * там блокировка строки, отказ «уже взял …» и запрет на закрытое. Пакетный
 * /records/batch проверку «ведёт другой» не делает (server.ts), поэтому через
 * него не идём. По очереди, а не разом: обращений в очереди десятки, а
 * параллельные блокировки одной линии ничего не выигрывают.
 *
 * «Спам N» (23.11.2026) — так же по одному через POST /records/:id/spam: в
 * очереди бывало по девять писем одного рассыльщика подряд.
 */
import type { RecordFull } from '../api';
import type { Role } from '../auth';
import { mayHandleTicket } from './ticket-contact';
import { canTakeFromList } from './ticket-list';
import { CLOSED_TICKET_STATUSES } from './ticket-queue';
import { t, tp } from '@/i18n';

export interface BulkTakeFailure { id: number; reason: string }
export interface BulkTakeResult { taken: number[]; failed: BulkTakeFailure[]; warnings?: BulkTakeFailure[] }
export interface BulkTakeSummary { level: 'success' | 'warning' | 'error'; title: string; reasons: string[] }

/** Сколько причин показать в уведомлении, прежде чем написать «и ещё N». */
const MAX_REASONS = 5;

/** Из выбранных — ничьи открытые обращения, в порядке списка. */
export function takeableIds(rows: readonly RecordFull[], selected: ReadonlySet<number>, now: Date = new Date()): number[] {
  return rows.filter((row) => selected.has(row.id) && canTakeFromList(row, now)).map((row) => row.id);
}

/** По одному; отказ одного не останавливает остальные. fallback — причина, если сервер её не назвал. */
async function eachTicket(
  ids: readonly number[], act: (id: number) => Promise<unknown>, fallback: string,
): Promise<BulkTakeResult> {
  const taken: number[] = [];
  const failed: BulkTakeFailure[] = [];
  const warnings: BulkTakeFailure[] = [];
  for (const id of ids) {
    try {
      const answer = await act(id);
      if (answer && typeof answer === 'object' && 'statusWarning' in answer
        && typeof answer.statusWarning === 'string' && answer.statusWarning) {
        warnings.push({ id, reason: answer.statusWarning });
      }
      taken.push(id);
    } catch (e) {
      failed.push({ id, reason: e instanceof Error && e.message ? e.message : fallback });
    }
  }
  return { taken, failed, ...(warnings.length ? { warnings } : {}) };
}

/** Берёт по одному; отказ одного не останавливает остальные. */
export function takeTickets(ids: readonly number[], take: (id: number) => Promise<unknown>): Promise<BulkTakeResult> {
  return eachTicket(ids, take, t('Не удалось взять обращение'));
}

/** Закрывает как спам по одному (POST /records/:id/spam, helpdesk/spam.ts). */
export function spamTickets(ids: readonly number[], spam: (id: number) => Promise<unknown>): Promise<BulkTakeResult> {
  return eachTicket(ids, spam, t('Не удалось закрыть как спам'));
}

interface SpamActor { id: number; role: Role; isStaff?: boolean }

/**
 * Из выбранных — открытые обращения, которые сотрудник вправе вести: то же
 * правило, что у сервера (helpdesk/rights.ts). Чужое обращение закрыть
 * спамом может только владелец или администратор.
 */
export function spamableIds(
  rows: readonly RecordFull[], selected: ReadonlySet<number>, actor: SpamActor | null | undefined,
): number[] {
  if (!actor || actor.isStaff === false) return [];
  return rows.filter((row) => selected.has(row.id) && row.objectTypeKey === 'ticket'
    && !CLOSED_TICKET_STATUSES.has(row.statusKey ?? '') && mayHandleTicket(row, actor)).map((row) => row.id);
}

export function ticketsWord(n: number): string {
  return tp(n, ['обращение', 'обращения', 'обращений'], ['ticket', 'tickets']);
}

/** «из 2 обращений»: после «из» — родительный падеж, у 2–4 он тоже «обращений». */
function ofTicketsWord(n: number): string {
  return tp(n, ['обращения', 'обращений', 'обращений'], ['ticket', 'tickets']);
}

interface SummaryTitles { all(n: number): string; some(done: number, total: number): string; none(total: number): string }

function summarize(result: BulkTakeResult, titles: SummaryTitles): BulkTakeSummary {
  const total = result.taken.length + result.failed.length;
  const issues = [...result.failed, ...(result.warnings ?? [])];
  const reasons = issues.slice(0, MAX_REASONS).map((f) => `№${f.id}: ${f.reason}`);
  if (issues.length > MAX_REASONS) reasons.push(t('и ещё {v0}', { v0: issues.length - MAX_REASONS }));
  if (result.warnings?.length) {
    return { level: 'warning', title: t('Назначено вам {v0} из {v1}. Без перехода в работу — {v2}', { v0: result.taken.length, v1: total, v2: result.warnings.length }), reasons };
  }
  if (!result.failed.length) return { level: 'success', title: titles.all(result.taken.length), reasons };
  if (!result.taken.length) return { level: 'error', title: titles.none(total), reasons };
  return { level: 'warning', title: titles.some(result.taken.length, total), reasons };
}

/** Итог одним уведомлением: сколько взято и почему не взялись остальные. */
export function bulkTakeSummary(result: BulkTakeResult): BulkTakeSummary {
  return summarize(result, {
    all: (n) => t('Взято {v0} {v1}', { v0: n, v1: ticketsWord(n) }),
    some: (done, total) => t('Взято {v0} из {v1} {v2}', { v0: done, v1: total, v2: ofTicketsWord(total) }),
    none: (total) => t('Не удалось взять {v0} {v1}', { v0: total, v1: ticketsWord(total) }),
  });
}

/** Итог «Спам N»: сколько закрыто и почему не закрылись остальные. */
export function bulkSpamSummary(result: BulkTakeResult): BulkTakeSummary {
  return summarize(result, {
    all: (n) => t('Закрыто как спам: {v0} {v1}', { v0: n, v1: ticketsWord(n) }),
    some: (done, total) => t('Закрыто как спам: {v0} из {v1} {v2}', { v0: done, v1: total, v2: ofTicketsWord(total) }),
    none: (total) => t('Не удалось закрыть как спам {v0} {v1}', { v0: total, v1: ticketsWord(total) }),
  });
}
