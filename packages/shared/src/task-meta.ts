// Структурированные поля задач разработки: серьёзность (P0–P3), компонент и окружение
// (GitLab #330, #331, #338). Чистые функции без привязки к Vue/Express — общие для API и веба.

import { i18n, t } from './i18n/core.js';

export const TASK_SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type TaskSeverity = (typeof TASK_SEVERITIES)[number];

export const TASK_SEVERITY_LABELS: Readonly<Record<TaskSeverity, string>> = {
  P0: i18n('Критичный'),
  P1: i18n('Высокий'),
  P2: i18n('Средний'),
  P3: i18n('Низкий'),
};

/** Числовой ранг для сортировки: P0 (0) выше P3 (3); без серьёзности — в конец. */
export const TASK_SEVERITY_RANK: Readonly<Record<TaskSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export const UNSET_SEVERITY_RANK = 9;

export const TASK_SEVERITY_OPTIONS: ReadonlyArray<{
  value: TaskSeverity;
  label: string;
  shortLabel: string;
  rank: number;
}> = [
  { value: 'P0', label: i18n('P0 — Критичный'), shortLabel: i18n('Критичный'), rank: 0 },
  { value: 'P1', label: i18n('P1 — Высокий'), shortLabel: i18n('Высокий'), rank: 1 },
  { value: 'P2', label: i18n('P2 — Средний'), shortLabel: i18n('Средний'), rank: 2 },
  { value: 'P3', label: i18n('P3 — Низкий'), shortLabel: i18n('Низкий'), rank: 3 },
];

export const TASK_COMPONENTS = [
  'api',
  'web',
  'db',
  'git',
  'mail',
  'calendar',
  'helpdesk',
  'crm',
  'wiki',
  'mcp',
  'infra',
  'security',
  'qa',
  'other',
] as const;
export type KnownTaskComponent = (typeof TASK_COMPONENTS)[number];

export const TASK_ENVIRONMENTS = ['prod', 'staging', 'dev', 'local'] as const;
export type KnownTaskEnvironment = (typeof TASK_ENVIRONMENTS)[number];

const SEVERITY_SET: ReadonlySet<string> = new Set(TASK_SEVERITIES);
const COMPONENT_SET: ReadonlySet<string> = new Set(TASK_COMPONENTS);

const SEVERITY_ALIASES: Readonly<Record<string, TaskSeverity>> = {
  p0: 'P0',
  crit: 'P0',
  critical: 'P0',
  blocker: 'P0',
  sev0: 'P0',
  s0: 'P0',
  p1: 'P1',
  high: 'P1',
  major: 'P1',
  sev1: 'P1',
  s1: 'P1',
  p2: 'P2',
  med: 'P2',
  medium: 'P2',
  sev2: 'P2',
  s2: 'P2',
  p3: 'P3',
  low: 'P3',
  minor: 'P3',
  trivial: 'P3',
  sev3: 'P3',
  s3: 'P3',
};

const ENVIRONMENT_ALIASES: Readonly<Record<string, string>> = {
  prod: 'prod',
  production: 'prod',
  staging: 'staging',
  stage: 'staging',
  dev: 'dev',
  development: 'dev',
  local: 'local',
  localhost: 'local',
  saastest: 'saastest',
  test: 'test',
  sandbox: 'sandbox',
};

const COMPONENT_ALIASES: Readonly<Record<string, KnownTaskComponent>> = {
  api: 'api',
  backend: 'api',
  web: 'web',
  frontend: 'web',
  ui: 'web',
  db: 'db',
  postgres: 'db',
  sql: 'db',
  git: 'git',
  gitlab: 'git',
  mail: 'mail',
  calendar: 'calendar',
  helpdesk: 'helpdesk',
  crm: 'crm',
  wiki: 'wiki',
  mcp: 'mcp',
  infra: 'infra',
  devops: 'infra',
  security: 'security',
  sec: 'security',
  qa: 'qa',
  other: 'other',
};

const CUSTOM_ENV_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/i;
const MAX_COMPONENT_LENGTH = 80;
const MAX_ENVIRONMENT_LENGTH = 64;

export function isTaskSeverity(value: unknown): value is TaskSeverity {
  return typeof value === 'string' && SEVERITY_SET.has(value);
}

/** Приводит значение серьёзности к каноническому P0–P3 (понимает регистр и алиасы). */
export function normalizeTaskSeverity(value: unknown): TaskSeverity | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  if (!key) return null;
  return SEVERITY_ALIASES[key] ?? null;
}

export function severityRank(value: unknown): number {
  const norm = normalizeTaskSeverity(value);
  return norm ? TASK_SEVERITY_RANK[norm] : UNSET_SEVERITY_RANK;
}

export function severityLabel(value: unknown): string {
  const norm = normalizeTaskSeverity(value);
  return norm ? `${norm} — ${t(TASK_SEVERITY_LABELS[norm])}` : '—';
}

export function severityShortLabel(value: unknown): string {
  const norm = normalizeTaskSeverity(value);
  return norm ? t(TASK_SEVERITY_LABELS[norm]) : '—';
}

/** Нормализует компонент: trim + нижний регистр, пустое → null. */
export function normalizeTaskComponent(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_COMPONENT_LENGTH);
}

/** Нормализует окружение: канонизирует prod/staging/dev/local, иначе trim + нижний регистр. */
export function normalizeTaskEnvironment(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  return (ENVIRONMENT_ALIASES[trimmed] ?? trimmed).slice(0, MAX_ENVIRONMENT_LENGTH);
}

export function isKnownTaskComponent(value: unknown): value is KnownTaskComponent {
  return typeof value === 'string' && COMPONENT_SET.has(value);
}

export interface ExtractedTaskTitlePrefixes {
  severity?: TaskSeverity;
  component?: string;
  environment?: string;
  cleanTitle: string;
  matched: boolean;
}

interface ParsedBracketGroup {
  severity?: TaskSeverity;
  component?: string;
  environment?: string;
  recognized: boolean;
}

function parseBracketGroup(rawInner: string): ParsedBracketGroup {
  const tokens = rawInner
    .trim()
    .split(/[\s/,|:]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return { recognized: false };

  let severity: TaskSeverity | undefined;
  let component: string | undefined;
  let environment: string | undefined;
  const unknownTokens: string[] = [];

  for (const token of tokens) {
    const key = token.toLowerCase();
    const sev = SEVERITY_ALIASES[key];
    if (sev) {
      if (!severity) severity = sev;
      continue;
    }
    const comp = COMPONENT_ALIASES[key];
    if (comp) {
      if (!component) component = comp;
      continue;
    }
    const env = ENVIRONMENT_ALIASES[key];
    if (env) {
      if (!environment) environment = env;
      continue;
    }
    unknownTokens.push(token);
  }

  // Поддержка составного тега вида `[QA saastest]` или `[QA stand-2]`:
  // известный компонент + один латинский/цифровой идентификатор окружения.
  if (
    component &&
    !environment &&
    unknownTokens.length === 1 &&
    CUSTOM_ENV_TOKEN_RE.test(unknownTokens[0]!)
  ) {
    environment = unknownTokens[0]!.toLowerCase();
    unknownTokens.length = 0;
  }

  const hasAny = Boolean(severity || component || environment);
  // Если внутри скобки есть нераспознанный текст (например `[QA проверка авторизации]`),
  // не вырезаем скобку, чтобы не потерять смысл заголовка.
  if (!hasAny || unknownTokens.length > 0) {
    return { recognized: false };
  }

  return { severity, component, environment, recognized: true };
}

/**
 * Извлекает ведущие квадратные префиксы серьёзности/компонента/окружения из заголовка задачи.
 *
 * Примеры:
 * - `[SECURITY][CRIT] XSS в профиле` → `{ severity: 'P0', component: 'security', cleanTitle: 'XSS в профиле' }`
 * - `[QA][P1] Сломан вход` → `{ severity: 'P1', component: 'qa', cleanTitle: 'Сломан вход' }`
 * - `[QA saastest][Minor] Обрезан тултип` → `{ severity: 'P3', component: 'qa', environment: 'saastest', cleanTitle: 'Обрезан тултип' }`
 *
 * Никогда не возвращает пустой `cleanTitle`: если после снятия префиксов ничего
 * не осталось, сохраняет исходный заголовок.
 */
export function extractTaskTitlePrefixes(title: string): ExtractedTaskTitlePrefixes {
  const original = title;
  let rest = title.trimStart();
  let severity: TaskSeverity | undefined;
  let component: string | undefined;
  let environment: string | undefined;
  let matched = false;

  while (rest.startsWith('[')) {
    const closeIdx = rest.indexOf(']');
    if (closeIdx <= 1) break;
    const inner = rest.slice(1, closeIdx);
    const parsed = parseBracketGroup(inner);
    if (!parsed.recognized) break;

    matched = true;
    if (parsed.severity && !severity) severity = parsed.severity;
    if (parsed.component && !component) component = parsed.component;
    if (parsed.environment && !environment) environment = parsed.environment;

    rest = rest.slice(closeIdx + 1).trimStart();
  }

  if (!matched) {
    return { cleanTitle: original, matched: false };
  }

  const stripped = rest.replace(/^[:—–-]\s+/, '').trim();
  const cleanTitle = stripped.length > 0 ? stripped : original.trim() || original;

  return {
    ...(severity ? { severity } : {}),
    ...(component ? { component } : {}),
    ...(environment ? { environment } : {}),
    cleanTitle,
    matched: true,
  };
}

// ─── Направление работы (GitLab #359) ────────────────────────────────────────
// Раздел «Разработка» ведёт работу над продуктом целиком: код — только часть
// направлений. До поля направление вели тегами (Frontend, Backend, Management,
// UX/UI, Motion…), и они расползлись: «UX» и «UX/UI», «баг» и «Bug».

export const TASK_DISCIPLINES = [
  'frontend', 'backend', 'mobile', 'devops', 'qa', 'design', 'motion', 'management', 'content', 'docs',
] as const;
export type TaskDiscipline = (typeof TASK_DISCIPLINES)[number];

export const TASK_DISCIPLINE_LABELS: Readonly<Record<TaskDiscipline, string>> = {
  frontend: 'Frontend',
  backend: 'Backend',
  mobile: 'Mobile',
  devops: 'DevOps',
  qa: 'QA',
  design: 'UX/UI',
  motion: 'Motion',
  management: 'Management',
  content: i18n('Контент'),
  docs: i18n('Документация'),
};

/** Направления, результат которых — код: к ним применимы MR, пайплайны и выкладки. */
const CODE_DISCIPLINES: ReadonlySet<TaskDiscipline> = new Set(['frontend', 'backend', 'mobile', 'devops', 'qa']);

export const TASK_DISCIPLINE_OPTIONS: ReadonlyArray<{ value: TaskDiscipline; label: string; code: boolean }> =
  TASK_DISCIPLINES.map((value) => ({ value, label: TASK_DISCIPLINE_LABELS[value], code: CODE_DISCIPLINES.has(value) }));

/** Как направление называли в тегах и других системах. */
const DISCIPLINE_ALIASES: Readonly<Record<string, TaskDiscipline>> = {
  frontend: 'frontend', front: 'frontend', 'front-end': 'frontend', 'фронтенд': 'frontend', 'фронт': 'frontend',
  backend: 'backend', back: 'backend', 'back-end': 'backend', 'бэкенд': 'backend', 'бэк': 'backend',
  mobile: 'mobile', 'mobile dev': 'mobile', 'мобильная разработка': 'mobile',
  devops: 'devops', 'dev ops': 'devops',
  qa: 'qa', 'тестирование': 'qa',
  design: 'design', 'ux/ui': 'design', 'ui/ux': 'design', ux: 'design', ui: 'design', 'дизайн': 'design',
  motion: 'motion', 'моушн': 'motion',
  management: 'management', 'менеджмент': 'management', 'управление': 'management',
  content: 'content', 'контент': 'content',
  docs: 'docs', documentation: 'docs', 'документация': 'docs',
};

/** Приводит направление к каноническому ключу; неизвестное и пустое → null. */
export function normalizeTaskDiscipline(value: unknown): TaskDiscipline | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!key) return null;
  return DISCIPLINE_ALIASES[key] ?? null;
}

export function disciplineLabel(value: unknown): string {
  const norm = normalizeTaskDiscipline(value);
  return norm ? t(TASK_DISCIPLINE_LABELS[norm]) : '—';
}

/** Результат направления — код? Для пустого и неизвестного — null: «не знаем». */
export function isCodeDiscipline(value: unknown): boolean | null {
  const norm = normalizeTaskDiscipline(value);
  return norm ? CODE_DISCIPLINES.has(norm) : null;
}

/**
 * Направление по тегам задачи — для переноса из тегов. Берётся, только если
 * теги называют ровно одно направление: задача с «Frontend» и «Backend» сразу
 * остаётся без направления, решать за человека нельзя.
 */
export function disciplineFromTags(tags: unknown): TaskDiscipline | null {
  if (!Array.isArray(tags)) return null;
  const found = new Set<TaskDiscipline>();
  for (const tag of tags) {
    const norm = normalizeTaskDiscipline(tag);
    if (norm) found.add(norm);
  }
  return found.size === 1 ? [...found][0]! : null;
}

// ── Результат задачи без кода (GitLab #360) ──────────────────────────────────
// У задачи с кодом результат — влитый MR. У презентации, ролика, документа
// результат — ссылка или файл, приложенный к задаче. Хранится в data.results.

export interface TaskResultLink { kind: 'link'; url: string; title: string }
export interface TaskResultFile { kind: 'file'; attachmentId: number; title: string }
export type TaskResult = TaskResultLink | TaskResultFile;

export const TASK_RESULTS_MAX = 20;
const TASK_RESULT_TITLE_MAX = 200;
const TASK_RESULT_URL_MAX = 2000;

/** Ссылка результата: только http и https — в карточке она становится кликабельной. */
export function normalizeTaskResultUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw || raw.length > TASK_RESULT_URL_MAX) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
  return url.toString();
}

function resultTitle(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return (text || fallback).slice(0, TASK_RESULT_TITLE_MAX);
}

/** Подпись ссылки, когда человек её не дал: хост и путь без протокола. */
export function taskResultUrlLabel(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname;
    return `${u.hostname}${path}`;
  } catch {
    return url;
  }
}

/**
 * Результаты задачи из data.results. Всё, что не разобрать, отбрасывается:
 * поле свободное, а карточка рисует из него ссылки. Повторы убираются.
 */
export function normalizeTaskResults(value: unknown): TaskResult[] {
  if (!Array.isArray(value)) return [];
  const out: TaskResult[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (row.kind === 'file') {
      const id = Number(row.attachmentId);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(`f${id}`)) continue;
      seen.add(`f${id}`);
      out.push({ kind: 'file', attachmentId: id, title: resultTitle(row.title, t('Файл {id}', { id })) });
    } else {
      const url = normalizeTaskResultUrl(row.url);
      if (!url || seen.has(`l${url}`)) continue;
      seen.add(`l${url}`);
      out.push({ kind: 'link', url, title: resultTitle(row.title, taskResultUrlLabel(url)) });
    }
    if (out.length >= TASK_RESULTS_MAX) break;
  }
  return out;
}
