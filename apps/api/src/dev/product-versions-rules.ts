// Чистые правила экрана «Версии всех продуктов» и «Страницы версии» (GitLab #393).
// Без обращений к БД — удобно проверять модульными тестами.

export type VersionSourceKind = 'deploy' | 'release';
export type VersionKey = `${VersionSourceKind}:${number}`;
export type VersionEnvKind = 'prod' | 'preprod' | 'test' | 'other';
export type VersionRatingValue = 'ok' | 'minor' | 'major';

export interface ParsedVersionKey {
  kind: VersionSourceKind;
  id: number;
  key: VersionKey;
}

export interface VersionRatingsSummary {
  ok: number;
  minor: number;
  major: number;
  total: number;
}

export interface CadenceMonth {
  /** ГГГГ-ММ */
  month: string;
  /** Короткая русская подпись месяца: «Нояб.», «Дек.» */
  label: string;
  count: number;
}

export interface ReleaseCadence6m {
  months: CadenceMonth[];
  total: number;
  /** Средний интервал между выпусками в днях; null — выпусков меньше одного. */
  avgIntervalDays: number | null;
}

export interface TimelineEntryInput {
  versionKey: VersionKey;
  label: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  tasksCount: number | null;
}

export interface TimelineDot {
  versionKey: VersionKey;
  label: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  /** Положение на шкале 0..100 (процент от начала окна). */
  percent: number;
  tasksCount: number | null;
}

export interface TimelineMonthTick {
  month: string;
  label: string;
  percent: number;
}

export interface VersionTimeline {
  months: TimelineMonthTick[];
  points: TimelineDot[];
}

const VERSION_KEY_RE = /^(deploy|release):([1-9][0-9]*)$/;
const VERSION_REF_RE = /^v?(\d+(?:\.\d+)+(?:[-+][0-9a-z.-]+)?)$/i;
const SAFE_BRANCH_RE = /^(main|master|dev|develop|staging|stage|test|preprod|prod|production|release\/[0-9a-z._-]+)$/i;
const BUG_LABEL_RE = /(^|::|\s)(баг|ошибка|bug|defect|hotfix)(\s|$)/i;

const RU_MONTHS_SHORT = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'] as const;
const RU_MONTHS_FULL = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'] as const;

export function formatVersionKey(kind: VersionSourceKind, id: number): VersionKey {
  return `${kind}:${id}`;
}

export function parseVersionKey(raw: string): ParsedVersionKey | null {
  const m = VERSION_KEY_RE.exec(raw.trim());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const kind = m[1] as VersionSourceKind;
  return { kind, id, key: `${kind}:${id}` };
}

/** Номер версии из тега или ref: v0.7.0-rc2 -> 0.7.0-rc2; иначе null. */
export function extractVersionTag(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const trimmed = ref.trim().replace(/^refs\/(tags|heads)\//, '');
  const direct = VERSION_REF_RE.exec(trimmed);
  if (direct) return direct[1] ?? null;
  const fromReleaseBranch = /^release\/v?(\d+(?:\.\d+)+(?:[-+][0-9a-z.-]+)?)$/i.exec(trimmed);
  return fromReleaseBranch?.[1] ?? null;
}

/**
 * Безопасная подпись версии выкладки: тег версии, иначе короткий sha (8 знаков).
 * Произвольное имя рабочей ветки наружу не отдаём, чтобы не раскрывать чужие задачи.
 */
export function safeVersionLabel(ref: string | null | undefined, sha: string | null | undefined, fallback?: string | null): string {
  const tag = extractVersionTag(ref);
  if (tag) return tag;
  if (fallback && fallback.trim()) return fallback.trim();
  const cleanSha = (sha ?? '').trim().toLowerCase();
  if (cleanSha) return cleanSha.slice(0, 8);
  return 'сборка';
}

/**
 * Безопасное имя ветки/тега для блока «Об этой сборке»: только тег версии, общая
 * ветка этапа схемы, основная ветка репозитория или release/*.
 */
export function safeBranchLabel(
  ref: string | null | undefined,
  sharedBranches: ReadonlySet<string>,
  defaultBranches: ReadonlySet<string>,
): string | null {
  if (!ref) return null;
  const clean = ref.trim().replace(/^refs\/(tags|heads)\//, '');
  if (!clean) return null;
  if (extractVersionTag(clean)) return clean;
  if (sharedBranches.has(clean) || defaultBranches.has(clean) || SAFE_BRANCH_RE.test(clean)) return clean;
  return null;
}

export function normalizeEnvKind(stageKind: string | null | undefined, fallbackStage: string | null | undefined): VersionEnvKind {
  const raw = (stageKind || fallbackStage || '').trim().toLowerCase();
  if (raw === 'prod' || raw === 'production') return 'prod';
  if (raw === 'preprod' || raw === 'pre-prod' || raw === 'uat') return 'preprod';
  if (raw === 'test' || raw === 'testing' || raw === 'staging' || raw === 'stage') return 'test';
  return 'other';
}

export function envBadgeLabel(envKind: VersionEnvKind, stageName?: string | null): string {
  if (envKind === 'prod') return 'ПРОД';
  if (envKind === 'preprod') return 'ПРЕДПРОД';
  if (envKind === 'test') return 'ТЕСТ';
  return (stageName || 'СТЕНД').slice(0, 20).toUpperCase();
}

export function summarizeRatings(rows: ReadonlyArray<{ rating: VersionRatingValue }>): VersionRatingsSummary {
  let ok = 0;
  let minor = 0;
  let major = 0;
  for (const r of rows) {
    if (r.rating === 'ok') ok += 1;
    else if (r.rating === 'minor') minor += 1;
    else if (r.rating === 'major') major += 1;
  }
  return { ok, minor, major, total: ok + minor + major };
}

/**
 * Новое или исправление для блока «Что изменилось» на странице версии.
 * Правило совпадает с карточкой релиза (release-tasks.ts): заполнено «Найдено в релизе»
 * или есть метка бага -> «Исправлено», остальное -> «Новое».
 */
export function classifyChangeItem(task: { foundIn: string | null; labels: readonly string[] }): 'fixed' | 'added' {
  if (task.foundIn && task.foundIn.trim()) return 'fixed';
  if (task.labels.some((l) => BUG_LABEL_RE.test(l))) return 'fixed';
  return 'added';
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const monthKeyOf = (year: number, monthIndex: number): string => `${year}-${pad2(monthIndex + 1)}`;

/** Частота выпусков за последние 6 календарных месяцев (включая текущий). */
export function buildCadence6m(dates: readonly Date[], now: Date = new Date()): ReleaseCadence6m {
  const endYear = now.getUTCFullYear();
  const endMonth = now.getUTCMonth();
  const buckets: CadenceMonth[] = [];
  const indexByKey = new Map<string, number>();

  for (let offset = 5; offset >= 0; offset -= 1) {
    const d = new Date(Date.UTC(endYear, endMonth - offset, 1));
    const key = monthKeyOf(d.getUTCFullYear(), d.getUTCMonth());
    indexByKey.set(key, buckets.length);
    buckets.push({ month: key, label: RU_MONTHS_SHORT[d.getUTCMonth()]!, count: 0 });
  }

  let total = 0;
  for (const d of dates) {
    if (Number.isNaN(d.getTime())) continue;
    const key = monthKeyOf(d.getUTCFullYear(), d.getUTCMonth());
    const idx = indexByKey.get(key);
    if (idx !== undefined) {
      buckets[idx]!.count += 1;
      total += 1;
    }
  }

  const avgIntervalDays = total > 0 ? Math.max(1, Math.round(180 / total)) : null;
  return { months: buckets, total, avgIntervalDays };
}

/**
 * Шкала выпусков продукта точками за окно 5 месяцев (4 прошлых + текущий + граница следующего),
 * как на макете Figma «Последние выпуски».
 */
export function buildVersionTimeline(entries: readonly TimelineEntryInput[], now: Date = new Date()): VersionTimeline {
  const endYear = now.getUTCFullYear();
  const endMonth = now.getUTCMonth();
  const startDate = new Date(Date.UTC(endYear, endMonth - 3, 1));
  const endDate = new Date(Date.UTC(endYear, endMonth + 2, 1));
  const startMs = startDate.getTime();
  const spanMs = Math.max(1, endDate.getTime() - startMs);

  const months: TimelineMonthTick[] = [];
  for (let i = 0; i < 5; i += 1) {
    const d = new Date(Date.UTC(endYear, endMonth - 3 + i, 1));
    const percent = Math.round(((d.getTime() - startMs) / spanMs) * 1000) / 10;
    months.push({
      month: monthKeyOf(d.getUTCFullYear(), d.getUTCMonth()),
      label: RU_MONTHS_FULL[d.getUTCMonth()]!,
      percent,
    });
  }

  const points: TimelineDot[] = [];
  for (const item of entries) {
    const t = Date.parse(item.at);
    if (Number.isNaN(t)) continue;
    if (t < startMs || t > endDate.getTime()) continue;
    const rawPct = ((t - startMs) / spanMs) * 100;
    const percent = Math.max(1, Math.min(99, Math.round(rawPct * 10) / 10));
    points.push({
      versionKey: item.versionKey,
      label: item.label,
      envKind: item.envKind,
      envLabel: item.envLabel,
      at: item.at,
      rollback: item.rollback,
      percent,
      tasksCount: item.tasksCount,
    });
  }
  points.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { months, points };
}

/** Отбирает до limit последних выпусков («Только что вышло»), без дублирования одной пары продукт+окружение+версия. */
export function selectRecentVersions<T extends { productId: number; envKind: VersionEnvKind; version: string; at: string }>(
  items: readonly T[],
  limit = 4,
): T[] {
  const sorted = [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of sorted) {
    const dedup = `${item.productId}:${item.envKind}:${item.version}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
