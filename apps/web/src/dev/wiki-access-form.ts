/*
 * Форма «Доступ» страницы вики (GitLab #194): чистая часть без запросов —
 * кого можно добавить, что уйдёт на сервер и как описать результат словами.
 */
import type { Person } from '../lib/people';
import type { TeamRow, WikiAccessInput, WikiAccessLevel, WikiAccessMode } from '../api';
import { t as tr } from '@/i18n';

export interface AccessRow { kind: 'user' | 'team'; id: number; name: string; level: WikiAccessLevel }
export interface AccessCandidate { kind: 'user' | 'team'; id: number; name: string; hint: string }

const MAX_CANDIDATES = 8;
const norm = (s: string): string => s.toLocaleLowerCase('ru').trim();

/**
 * Кого предложить: команды, затем действующие сотрудники. Агентам и клиентам
 * доступ к вики списком не выдаётся; автор страницы в списке не нужен — он и
 * так её видит и правит.
 */
export function accessCandidates(
  people: readonly Person[], teams: readonly TeamRow[], rows: readonly AccessRow[], query: string, ownerId: number | null,
): AccessCandidate[] {
  const taken = new Set(rows.map((r) => `${r.kind}:${r.id}`));
  const q = norm(query);
  const fromTeams = teams
    .filter((t) => !taken.has(`team:${t.id}`) && (!q || norm(t.name).includes(q)))
    .map((t): AccessCandidate => ({ kind: 'team', id: t.id, name: t.name, hint: tr('команда · {v0}', { v0: t.memberCount }) }));
  const fromPeople = people
    .filter((p) => p.kind === 'staff' && p.status === 'active' && p.id !== ownerId && !taken.has(`user:${p.id}`))
    .filter((p) => !q || norm(p.name ?? '').includes(q) || norm(p.login ?? '').includes(q))
    .map((p): AccessCandidate => ({ kind: 'user', id: p.id, name: p.name || p.login || `#${p.id}`, hint: p.login ?? '' }));
  return [...fromTeams, ...fromPeople].slice(0, MAX_CANDIDATES);
}

export function toAccessInput(mode: WikiAccessMode, rows: readonly AccessRow[]): WikiAccessInput {
  return {
    mode,
    grants: rows.map((r) => (r.kind === 'user' ? { userId: r.id, level: r.level } : { teamId: r.id, level: r.level })),
  };
}

/** Одной строкой: кто увидит и кто сможет править после сохранения. */
export function accessSummary(mode: WikiAccessMode, rows: readonly AccessRow[]): string {
  if (mode === 'all') {
    return rows.some((r) => r.level === 'edit')
      ? tr('Читают все сотрудники. Правят автор, администраторы и те, кому выдана правка.')
      : tr('Читают все сотрудники. Правят автор и администраторы.');
  }
  return rows.length
    ? tr('Видят автор, администраторы и перечисленные ниже. Остальным страницы и всего, что в ней, нет.')
    : tr('Видят только автор и администраторы.');
}
