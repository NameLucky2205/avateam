// Чистый разбор меток GitLab issue (priority, severity::*, area::*/Область::*/Модуль::*)
// и защита от петель обратной синхронизации (GitLab #313, #354, #157).

/** Логин служебного пользователя обратной синхронизации: его события не зацикливаем. */
export const ERP_SYNC_USERNAME = 'erp-sync';
/** Явный маркер происхождения записи из ERP в тексте/описании issue. */
export const ERP_ORIGIN_MARKER = '<!-- erp-origin -->';

const ERP_ORIGIN_MARKER_RE = /<!--\s*erp-(?:origin|sync)\b[^>]*-->|\[erp-sync\]/i;
const PRIORITY_LABEL_RE = /^(?:(?:приоритет|severity)::)?p([0-3])$/i;
const SEVERITY_LABEL_RE = /^severity::([a-z0-9_-]+)$/i;
const AREA_LABEL_RE = /^(area|область|модуль)::(.+)$/i;
const MAX_AREA_LEN = 120;

export type GitLabIssueLabel = string | { title?: string | null };
export type NormalizedSeverity = 'critical' | 'high' | 'medium' | 'low';

export interface ParsedGitLabPriority {
  /** Числовой приоритет задачи ERP: 1 срочно, 2 обычный, 3 потом. */
  priority: 1 | 2 | 3;
  /** Исходный код метки GitLab (P0–P3). */
  label: 'P0' | 'P1' | 'P2' | 'P3';
}

export interface ParsedGitLabSeverity {
  severity: NormalizedSeverity;
  priority: 1 | 2 | 3;
  label: string;
}

const PRIORITY_LEVEL_TO_ERP: Record<number, 1 | 2 | 3> = {
  0: 1,
  1: 1,
  2: 2,
  3: 3,
};

const SEVERITY_MAP: Readonly<Record<string, { severity: NormalizedSeverity; priority: 1 | 2 | 3; rank: number }>> = {
  critical: { severity: 'critical', priority: 1, rank: 0 },
  blocker: { severity: 'critical', priority: 1, rank: 0 },
  s1: { severity: 'critical', priority: 1, rank: 0 },
  p0: { severity: 'critical', priority: 1, rank: 0 },
  high: { severity: 'high', priority: 1, rank: 1 },
  major: { severity: 'high', priority: 1, rank: 1 },
  s2: { severity: 'high', priority: 1, rank: 1 },
  p1: { severity: 'high', priority: 1, rank: 1 },
  medium: { severity: 'medium', priority: 2, rank: 2 },
  normal: { severity: 'medium', priority: 2, rank: 2 },
  s3: { severity: 'medium', priority: 2, rank: 2 },
  p2: { severity: 'medium', priority: 2, rank: 2 },
  low: { severity: 'low', priority: 3, rank: 3 },
  minor: { severity: 'low', priority: 3, rank: 3 },
  trivial: { severity: 'low', priority: 3, rank: 3 },
  s4: { severity: 'low', priority: 3, rank: 3 },
  p3: { severity: 'low', priority: 3, rank: 3 },
};

/** Привести путь проекта GitLab к единому виду (`avateam/avateam`). */
export function normalizeRepoPath(raw: string | null | undefined): string | null {
  const cleaned = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

/** Извлечь уникальные названия меток из вебхука (`{ title }[]`) или REST API (`string[]`). */
export function extractLabelNames(labels: readonly GitLabIssueLabel[] | undefined): string[] {
  if (!labels?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of labels) {
    const title = typeof item === 'string' ? item.trim() : String(item?.title ?? '').trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    out.push(title);
  }
  return out;
}

/**
 * Разобрать приоритет из меток GitLab (`Приоритет::P0`–`P3`, `severity::P0`–`P3`, `P0`–`P3`).
 * Если ни одной метки приоритета нет — возвращает `null` (приоритет не выдумываем).
 */
export function parseGitLabPriority(labels: readonly string[]): ParsedGitLabPriority | null {
  let bestLevel: number | null = null;
  for (const raw of labels) {
    const m = PRIORITY_LABEL_RE.exec(raw.trim());
    if (!m) continue;
    const level = Number(m[1]);
    if (bestLevel === null || level < bestLevel) bestLevel = level;
  }
  if (bestLevel === null) return null;
  const erpPriority = PRIORITY_LEVEL_TO_ERP[bestLevel]!;
  return {
    priority: erpPriority,
    label: `P${bestLevel}` as ParsedGitLabPriority['label'],
  };
}

/**
 * Разобрать критичность (severity) из меток GitLab (`severity::critical|high|medium|low`,
 * `severity::P0..P3`, `Приоритет::P0..P3`, `P0..P3`) с нормализацией и привязкой к priority.
 */
export function parseGitLabSeverity(labels: readonly string[]): ParsedGitLabSeverity | null {
  let best: { severity: NormalizedSeverity; priority: 1 | 2 | 3; rank: number; label: string } | null = null;
  for (const raw of labels) {
    const trimmed = raw.trim();
    const sevMatch = SEVERITY_LABEL_RE.exec(trimmed);
    const key = sevMatch
      ? sevMatch[1]!.toLowerCase()
      : (() => {
          const prioMatch = PRIORITY_LABEL_RE.exec(trimmed);
          return prioMatch ? `p${prioMatch[1]}` : null;
        })();
    if (!key) continue;
    const mapped = SEVERITY_MAP[key];
    if (!mapped) continue;
    if (!best || mapped.rank < best.rank) {
      best = { ...mapped, label: trimmed };
    }
  }
  if (!best) return null;
  return { severity: best.severity, priority: best.priority, label: best.label };
}

/**
 * Разобрать область/модуль из меток GitLab (`area::*`, `Область::*`, `Модуль::*`).
 * При наличии обеих меток `area::`/`Область::` приоритетнее `Модуль::`.
 */
export function parseGitLabArea(labels: readonly string[]): string | null {
  let areaValue: string | null = null;
  let moduleFallback: string | null = null;
  for (const raw of labels) {
    const m = AREA_LABEL_RE.exec(raw.trim());
    if (!m) continue;
    const prefix = m[1]!.toLowerCase();
    const val = m[2]!.trim().slice(0, MAX_AREA_LEN);
    if (!val) continue;
    if (prefix === 'area' || prefix === 'область') {
      if (!areaValue) areaValue = val;
    } else if (!moduleFallback) {
      moduleFallback = val;
    }
  }
  return areaValue ?? moduleFallback;
}

/** Защита от петель: событие порождено ботом `erp-sync` или помечено маркером ERP. */
export function isErpSyncOrigin(input: {
  authorUsername?: string | null;
  title?: string | null;
  description?: string | null;
}): boolean {
  if ((input.authorUsername ?? '').trim().toLowerCase() === ERP_SYNC_USERNAME) return true;
  if (input.title && ERP_ORIGIN_MARKER_RE.test(input.title)) return true;
  if (input.description && ERP_ORIGIN_MARKER_RE.test(input.description)) return true;
  return false;
}
