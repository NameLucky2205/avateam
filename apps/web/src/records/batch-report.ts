/*
 * Итог пакетной операции — с причинами отказов.
 *
 * Раньше список отвечал «Не удалось (статус изменён): 1»: человек не узнавал,
 * почему строка не изменилась, а про открытые подзадачи его не спрашивали
 * вовсе (GitLab #87, #119). Причины приходят с сервера построчно — здесь они
 * собираются в короткий текст, а отказы из-за подзадач отбираются по коду,
 * чтобы спросить согласие и повторить.
 */
import { RETURN_REASON_REQUIRED_CODE } from '@avateam/shared';
import type { BatchResult } from '../api';
import { t } from '@/i18n';

export interface BatchSummary {
  level: 'success' | 'warning' | 'error';
  title: string;
  /** Причины отказов: «#5, #6: текст». Не длиннее MAX_REASONS строк. */
  reasons: string[];
}

const MAX_REASONS = 3;
const OPEN_CHILDREN = 'open_children';

/** «Статус изменён» → «Статус не изменён»: отрицание ставится перед сказуемым. */
function negate(verb: string): string {
  const at = verb.lastIndexOf(' ');
  return at === -1 ? t('Не {v0}', { v0: verb.toLowerCase() }) : t('{v0} не {v1}', { v0: verb.slice(0, at), v1: verb.slice(at + 1) });
}

export function batchSummary(res: BatchResult, verb: string): BatchSummary {
  const failed = res.results.filter((r) => !r.ok);
  if (!failed.length) return { level: 'success', title: `${verb}: ${res.ok}`, reasons: [] };

  const byReason = new Map<string, number[]>();
  for (const r of failed) {
    const reason = r.error?.trim() || t('Причина не названа');
    byReason.set(reason, [...(byReason.get(reason) ?? []), ...(r.id == null ? [] : [r.id])]);
  }
  const reasons = [...byReason.entries()].slice(0, MAX_REASONS)
    .map(([reason, ids]) => (ids.length ? `${ids.map((id) => `#${id}`).join(', ')}: ${reason}` : reason));

  const negated = negate(verb);
  return res.ok === 0
    ? { level: 'error', title: `${negated}: ${failed.length}`, reasons }
    : { level: 'warning', title: `${verb}: ${res.ok}, ${negated.slice(negated.indexOf('не '))}: ${failed.length}`, reasons };
}

/** Строки, которым сервер отказал из-за открытых подзадач. */
export function openChildrenIds(res: BatchResult): number[] {
  return res.results.flatMap((r) => (!r.ok && r.code === OPEN_CHILDREN && r.id != null ? [r.id] : []));
}

/** Строки, которым сервер отказал из-за отсутствия причины возврата с проверки (#404). */
export function returnReasonIds(res: BatchResult): number[] {
  return res.results.flatMap((r) => (!r.ok && r.code === RETURN_REASON_REQUIRED_CODE && r.id != null ? [r.id] : []));
}

/** Итог после повтора: прежние отказы повторённых строк заменены новыми результатами. */
export function mergeRetry(first: BatchResult, retry: BatchResult): BatchResult {
  const retried = new Set(retry.results.map((r) => r.id));
  const results = [...first.results.filter((r) => !retried.has(r.id)), ...retry.results];
  const ok = results.filter((r) => r.ok).length;
  return { total: results.length, ok, failed: results.length - ok, results };
}
