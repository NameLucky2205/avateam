// Чистая логика вкладки «Отклонённые» в «Разборе»: группы, счёт причин по агенту,
// что стало с задачей в GitLab и что случится при возврате (#381).
import { REJECT_REASONS, rejectReasonByKey, splitRejectReason } from '@avateam/shared';
import type { IntakeAgentStat, IntakeGitlabAccess, IntakeItem } from '../api';
import { acceptedPct, type IntakeGroup } from './intake-rows';
import { i18n, intlLocale, t, tp } from '@/i18n';

/** Значение отбора для прежних отклонений: причина записана словами, не из перечня. */
export const OTHER_REASON = 'other';
const OTHER_LABEL = i18n('Другая причина');

const rejectedCount = (n: number): string => `${n} ${tp(n, ['отклонена', 'отклонено', 'отклонено'], ['rejected', 'rejected'])}`;

/** Сначала от людей, потом по агентам, в конце — задачи GitLab без автора в ERP. Порядок строк — как с сервера. */
export function groupRejected(
  items: readonly IntakeItem[],
  stats: Readonly<Record<number, IntakeAgentStat>> = {},
): IntakeGroup[] {
  const groups: IntakeGroup[] = [];
  const people = items.filter((i) => i.authorKind === 'person');
  if (people.length > 0) {
    groups.push({ key: 'people', kind: 'people', title: t('От людей · {v0}', { v0: rejectedCount(people.length) }), items: people, acceptedPct: null });
  }
  const byAgent = new Map<number | null, IntakeItem[]>();
  for (const item of items) {
    if (item.authorKind !== 'agent') continue;
    const list = byAgent.get(item.authorId);
    if (list) list.push(item); else byAgent.set(item.authorId, [item]);
  }
  for (const [agentId, list] of byAgent) {
    groups.push({
      key: `agent:${agentId ?? 0}`,
      kind: 'agent',
      title: `${list[0]!.authorName ?? t('Агент')} · ${rejectedCount(list.length)}`,
      items: list,
      acceptedPct: acceptedPct(agentId != null ? stats[agentId] : undefined),
      agentId,
    });
  }
  const integration = items.filter((i) => i.authorKind === 'integration');
  if (integration.length > 0) {
    groups.push({
      key: 'integration', kind: 'integration', acceptedPct: null, items: integration,
      title: t('Из GitLab, автор не найден в ERP · {v0}', { v0: rejectedCount(integration.length) }),
    });
  }
  return groups;
}

export interface ReasonShare { key: string; label: string; count: number; pct: number }

/** Причины агента по убыванию; прежние отклонения со своим текстом — одной строкой в конце. */
export function reasonShares(stat: IntakeAgentStat | undefined): ReasonShare[] {
  if (!stat || stat.rejected <= 0) return [];
  const share = (key: string, label: string, count: number): ReasonShare =>
    ({ key, label, count, pct: Math.round((count / stat.rejected) * 100) });
  const known = REJECT_REASONS
    .map((r) => share(r.key, t(r.label), stat.reasons[r.key] ?? 0))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);
  const other = stat.rejected - known.reduce((n, r) => n + r.count, 0);
  return other > 0 ? [...known, share(OTHER_REASON, t(OTHER_LABEL), other)] : known;
}

/** Строка в шапке группы: «принимают 44 % · чаще всего: уже сделано — 56 %». */
export function agentSummary(stat: IntakeAgentStat | undefined): string {
  const parts: string[] = [];
  const pct = acceptedPct(stat);
  if (pct != null) parts.push(t('принимают {v0} %', { v0: pct }));
  const top = reasonShares(stat).find((r) => r.key !== OTHER_REASON);
  if (top) parts.push(t('чаще всего: {v0} — {v1} %', { v0: top.label.toLocaleLowerCase(intlLocale()), v1: top.pct }));
  return parts.join(' · ');
}

/** Отбор по причине: только те, что есть в списке. */
export function reasonOptions(items: readonly IntakeItem[]): Array<{ value: string; label: string }> {
  const present = new Set(items.map((i) => i.rejectCode ?? OTHER_REASON));
  return [
    { value: '', label: t('Причины: все') },
    ...REJECT_REASONS.filter((r) => present.has(r.key)).map((r) => ({ value: r.key as string, label: t(r.label) })),
    ...(present.has(OTHER_REASON) ? [{ value: OTHER_REASON, label: t(OTHER_LABEL) }] : []),
  ];
}

export function matchesReason(item: IntakeItem, reason: string): boolean {
  return !reason || (item.rejectCode ?? OTHER_REASON) === reason;
}

/** Причина и пояснение для показа. Своими словами — значит, весь текст и есть пояснение. */
export function rejectView(item: IntakeItem): { label: string; note: string } {
  const split = splitRejectReason(item.rejectReason);
  const reason = rejectReasonByKey(item.rejectCode) ?? split.reason;
  return { label: reason ? t(reason.label) : (split.note ? t(OTHER_LABEL) : t('не записана')), note: split.note };
}

/** День без года, пока он текущий: «12 дек.». */
export function dayOf(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString(intlLocale(), {
    day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

const linked = (item: IntakeItem): boolean => item.gitIssueUrl != null || item.gitIssueIid != null;

export function gitlabStateText(item: IntakeItem): string {
  if (!linked(item)) return t('связанной задачи нет');
  if (item.gitlabClosed) return t('закрыта с той же причиной');
  if (item.gitlabState === 'closed') return t('закрыта');
  return item.gitlabClosed === false || item.gitlabState === 'opened' ? t('осталась открытой') : t('не записано');
}

export interface RestoreEffect { title: string; details: string }

/** Что случится при возврате: обещаем только то, что сервер действительно сделает. */
export function restoreEffect(item: IntakeItem, gitlab: IntakeGitlabAccess, meId: number | null): RestoreEffect {
  const reopens = linked(item) && item.gitlabClosed === true;
  const parts = [t('Причина отклонения останется в истории задачи.')];
  if (reopens && !gitlab.available) {
    parts.push(t('В GitLab задача останется закрытой: {v0}.', { v0: gitlab.reason ?? t('запись недоступна') }));
  } else if (linked(item) && !reopens && item.gitlabState === 'closed') {
    parts.push(t('В GitLab задачу закрыли не из ERP — она останется закрытой.'));
  }
  if (item.authorKind !== 'integration' && item.authorId != null && item.authorId !== meId) parts.push(t('Автор получит уведомление.'));
  return {
    title: reopens && gitlab.available ? t('Задача вернётся в «Разбор» и откроется в GitLab') : t('Задача вернётся в «Разбор»'),
    details: parts.join(' '),
  };
}
