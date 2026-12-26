// Чистые правила автоперехода статуса задачи по событиям GitLab MR и
// целевой ветке (GitLab #355). Без обращений к базе — всё проверяется
// модульными тестами.
import type { MrState } from '../git/links.js';

export type GitMrRuleEvent = 'draft' | 'opened' | 'merged';

export interface GitMrRule {
  event: GitMrRuleEvent;
  /** Точное имя ветки ('staging', 'main'), шаблон ('release/*') или '*' (любая ветка). */
  branch: string;
  /** Ключ статуса задачи ('in_progress', 'review', 'done'…) или null («без действия»). */
  statusKey: string | null;
}

export interface StatusStep {
  key: string;
  position: number;
  active: boolean;
}

export const GIT_MR_RULE_EVENTS: readonly GitMrRuleEvent[] = ['draft', 'opened', 'merged'];
export const MAX_GIT_MR_RULES = 50;

/**
 * Правила по умолчанию, когда на доске не задана собственная таблица git_mr_rules.
 *
 * Сохраняют прежнее поведение (#164): черновик → «В работе», открыт и влит →
 * «На проверке» (автозакрытие при слиянии в main команда включает осознанно
 * через настройки доски или пресет).
 */
export const DEFAULT_GIT_MR_RULES: readonly GitMrRule[] = [
  { event: 'draft', branch: '*', statusKey: 'in_progress' },
  { event: 'opened', branch: '*', statusKey: 'review' },
  { event: 'merged', branch: 'staging', statusKey: 'review' },
  { event: 'merged', branch: '*', statusKey: 'review' },
];

/** Пресет для быстрого заполнения таблицы на доске: staging → На проверке, main → Выполнена. */
export const PRESET_GIT_MR_RULES: readonly GitMrRule[] = [
  { event: 'draft', branch: '*', statusKey: 'in_progress' },
  { event: 'opened', branch: '*', statusKey: 'review' },
  { event: 'merged', branch: 'staging', statusKey: 'review' },
  { event: 'merged', branch: 'main', statusKey: 'done' },
];

const EXACT_SCORE = 1_000_000;
const GLOB_BASE_SCORE = 100;
const WILDCARD_SCORE = 1;

function escapeRegex(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Оценка совпадения шаблона ветки с целевой веткой MR.
 * 0 — не совпало; 1 — '*'; 100 + число литералов — glob/префикс ('release/*');
 * 1_000_000 — точное совпадение ('staging', 'main').
 */
export function matchBranchSpecificity(pattern: string, targetBranch: string | null | undefined): number {
  const p = pattern.trim();
  if (!p) return 0;
  if (p === '*') return WILDCARD_SCORE;
  const target = String(targetBranch ?? '').trim();
  if (!target) return 0;
  if (!p.includes('*')) return p === target ? EXACT_SCORE : 0;

  const collapsed = p.replace(/\*+/g, '*');
  const re = new RegExp(`^${collapsed.split('*').map(escapeRegex).join('.*')}$`);
  if (!re.test(target)) return 0;
  const literalLen = collapsed.replace(/\*/g, '').length;
  return GLOB_BASE_SCORE + literalLen;
}

/**
 * Подобрать целевой статус задачи по событию MR, целевой ветке и правилам доски.
 *
 * - `closed` никогда не двигает задачу (null).
 * - Приоритет совпадения ветки: точное имя > префикс/glob (чем длиннее литерал,
 *   тем выше приоритет) > '*'.
 * - `statusKey: null` в совпавшем правиле означает «без действия» и перекрывает
 *   менее специфичные правила.
 * - Если у доски `rules == null`, применяются `DEFAULT_GIT_MR_RULES`.
 */
export function resolveMrStatus(
  state: MrState,
  targetBranch?: string | null,
  rules?: readonly GitMrRule[] | null,
): string | null {
  if (state === 'closed') return null;
  const list = rules == null ? DEFAULT_GIT_MR_RULES : rules;
  let bestScore = 0;
  let bestStatus: string | null = null;
  for (const rule of list) {
    if (rule.event !== state) continue;
    const score = matchBranchSpecificity(rule.branch, targetBranch);
    if (score > bestScore) {
      bestScore = score;
      bestStatus = rule.statusKey;
    }
  }
  return bestScore > 0 ? bestStatus : null;
}

/**
 * Строго вперёд («Назад — только руками»):
 * закрытая задача (active=false, done, cancelled) и более высокий по порядку
 * статус назад не откатываются.
 */
export function canMoveForward(current: StatusStep | null, target: StatusStep | null): boolean {
  if (!target) return false;
  if (!current) return true;
  if (current.key === target.key) return false;
  if (!current.active || current.key === 'done' || current.key === 'cancelled') return false;
  return target.position > current.position;
}

/** Нормализовать значение колонки boards.git_mr_rules из БД или API. */
export function normalizeGitMrRules(raw: unknown): GitMrRule[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw)) return null;
  const out: GitMrRule[] = [];
  for (const item of raw) {
    if (out.length >= MAX_GIT_MR_RULES) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const ev = rec.event;
    if (ev !== 'draft' && ev !== 'opened' && ev !== 'merged') continue;
    const branch = typeof rec.branch === 'string' ? rec.branch.trim().slice(0, 120) : '';
    if (!branch) continue;
    const rawStatus = rec.statusKey;
    const statusKey = rawStatus == null
      ? null
      : (typeof rawStatus === 'string' && rawStatus.trim().length > 0 ? rawStatus.trim().slice(0, 60) : null);
    out.push({ event: ev, branch, statusKey });
  }
  return out;
}
