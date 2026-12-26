// Чистая логика вкладки «Отклонённые» в «Разборе»: группы, счёт причин по агенту,
// что стало с задачей в GitLab и что случится при возврате (#381).
import { REJECT_REASONS, rejectReasonByKey, splitRejectReason } from '@avateam/shared';
import type { IntakeAgentStat, IntakeGitlabAccess, IntakeItem } from '../api';
import { acceptedPct, plural, type IntakeGroup } from './intake-rows';

/** Значение отбора для прежних отклонений: причина записана словами, не из перечня. */
export const OTHER_REASON = 'other';
const OTHER_LABEL = 'Другая причина';

const rejectedCount = (n: number): string => `${n} ${plural(n, 'отклонена', 'отклонено', 'отклонено')}`;

/** Сначала от людей, потом по агентам, в конце — задачи GitLab без автора в ERP. Порядок строк — как с сервера. */
export function groupRejected(
  items: readonly IntakeItem[],
  stats: Readonly<Record<number, IntakeAgentStat>> = {},
): IntakeGroup[] {
  const groups: IntakeGroup[] = [];
  const people = items.filter((i) => i.authorKind === 'person');
  if (people.length > 0) {
    groups.push({ key: 'people', kind: 'people', title: `От людей · ${rejectedCount(people.length)}`, items: people, acceptedPct: null });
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
      title: `${list[0]!.authorName ?? 'Агент'} · ${rejectedCount(list.length)}`,
      items: list,
      acceptedPct: acceptedPct(agentId != null ? stats[agentId] : undefined),
      agentId,
    });
  }
  const integration = items.filter((i) => i.authorKind === 'integration');
  if (integration.length > 0) {
    groups.push({
      key: 'integration', kind: 'integration', acceptedPct: null, items: integration,
      title: `Из GitLab, автор не найден в ERP · ${rejectedCount(integration.length)}`,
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
    .map((r) => share(r.key, r.label, stat.reasons[r.key] ?? 0))
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count);
  const other = stat.rejected - known.reduce((n, r) => n + r.count, 0);
  return other > 0 ? [...known, share(OTHER_REASON, OTHER_LABEL, other)] : known;
}

/** Строка в шапке группы: «принимают 44 % · чаще всего: уже сделано — 56 %». */
export function agentSummary(stat: IntakeAgentStat | undefined): string {
  const parts: string[] = [];
  const pct = acceptedPct(stat);
  if (pct != null) parts.push(`принимают ${pct} %`);
  const top = reasonShares(stat).find((r) => r.key !== OTHER_REASON);
  if (top) parts.push(`чаще всего: ${top.label.toLocaleLowerCase('ru')} — ${top.pct} %`);
  return parts.join(' · ');
}

/** Отбор по причине: только те, что есть в списке. */
export function reasonOptions(items: readonly IntakeItem[]): Array<{ value: string; label: string }> {
  const present = new Set(items.map((i) => i.rejectCode ?? OTHER_REASON));
  return [
    { value: '', label: 'Причины: все' },
    ...REJECT_REASONS.filter((r) => present.has(r.key)).map((r) => ({ value: r.key as string, label: r.label as string })),
    ...(present.has(OTHER_REASON) ? [{ value: OTHER_REASON, label: OTHER_LABEL }] : []),
  ];
}

export function matchesReason(item: IntakeItem, reason: string): boolean {
  return !reason || (item.rejectCode ?? OTHER_REASON) === reason;
}

/** Причина и пояснение для показа. Своими словами — значит, весь текст и есть пояснение. */
export function rejectView(item: IntakeItem): { label: string; note: string } {
  const split = splitRejectReason(item.rejectReason);
  const reason = rejectReasonByKey(item.rejectCode) ?? split.reason;
  return { label: reason?.label ?? (split.note ? OTHER_LABEL : 'не записана'), note: split.note };
}

/** День без года, пока он текущий: «12 дек.». */
export function dayOf(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString('ru-RU', {
    day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

const linked = (item: IntakeItem): boolean => item.gitIssueUrl != null || item.gitIssueIid != null;

export function gitlabStateText(item: IntakeItem): string {
  if (!linked(item)) return 'связанной задачи нет';
  if (item.gitlabClosed) return 'закрыта с той же причиной';
  if (item.gitlabState === 'closed') return 'закрыта';
  return item.gitlabClosed === false || item.gitlabState === 'opened' ? 'осталась открытой' : 'не записано';
}

export interface RestoreEffect { title: string; details: string }

/** Что случится при возврате: обещаем только то, что сервер действительно сделает. */
export function restoreEffect(item: IntakeItem, gitlab: IntakeGitlabAccess, meId: number | null): RestoreEffect {
  const reopens = linked(item) && item.gitlabClosed === true;
  const parts = ['Причина отклонения останется в истории задачи.'];
  if (reopens && !gitlab.available) {
    parts.push(`В GitLab задача останется закрытой: ${gitlab.reason ?? 'запись недоступна'}.`);
  } else if (linked(item) && !reopens && item.gitlabState === 'closed') {
    parts.push('В GitLab задачу закрыли не из ERP — она останется закрытой.');
  }
  if (item.authorKind !== 'integration' && item.authorId != null && item.authorId !== meId) parts.push('Автор получит уведомление.');
  return {
    title: reopens && gitlab.available ? 'Задача вернётся в «Разбор» и откроется в GitLab' : 'Задача вернётся в «Разбор»',
    details: parts.join(' '),
  };
}
