// Помощники экрана «Журнал приложения» — без Vue, чтобы проверять тестами.

import { i18n, t } from '@/i18n';

export interface AppLogItem {
  id: number;
  ts: string;
  level: number;
  module: string | null;
  msg: string;
  reqId: string | null;
  userId: number | null;
  accountId: number | null;
  err: { type: string | null; message: string | null; stack: string | null } | null;
  extra: Record<string, unknown>;
}

export interface AppLogsPage {
  items: AppLogItem[];
  nextCursor: string | null;
}

export interface AppLogsStatus {
  configured: boolean;
  minLevel: string;
  retentionDays: number;
  queued: number;
  dropped: number;
  failing: boolean;
}

export interface AppLogsFilters {
  level: string;
  module: string;
  q: string;
  reqId: string;
  /** Значение <input type="datetime-local">: «2026-10-16T09:30», местное время. */
  from: string;
  to: string;
}

export const EMPTY_FILTERS: AppLogsFilters = { level: '', module: '', q: '', reqId: '', from: '', to: '' };

/** Варианты фильтра уровня: «и серьёзнее». */
export const LEVEL_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: i18n('Все уровни') },
  { value: 'info', label: i18n('Информация и выше') },
  { value: 'warn', label: i18n('Предупреждения и выше') },
  { value: 'error', label: i18n('Только ошибки') },
];

interface LevelView { label: string; cls: string }

const LEVEL_VIEW: ReadonlyArray<readonly [number, LevelView]> = [
  [60, { label: i18n('Авария'), cls: 'bg-status-danger-icon text-white' }],
  [50, { label: i18n('Ошибка'), cls: 'bg-status-danger-bg text-status-danger-fg' }],
  [40, { label: i18n('Внимание'), cls: 'bg-status-warning-bg text-status-warning-fg' }],
  [30, { label: i18n('Инфо'), cls: 'bg-status-info-bg text-status-info-fg' }],
  [0, { label: i18n('Отладка'), cls: 'bg-muted text-muted-foreground' }],
];

export function levelView(level: number): LevelView {
  const view = (LEVEL_VIEW.find(([min]) => level >= min) ?? LEVEL_VIEW[LEVEL_VIEW.length - 1]!)[1];
  return { ...view, label: t(view.label) };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** «16.10.2026 09:30:05» — всегда с годом и секундами, в местном времени. */
export function formatLogTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} `
    + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** datetime-local → ISO; пусто или мусор — пусто. */
function localToIso(value: string): string {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/** Строка запроса к /api/app-logs: пустые фильтры не передаются. */
export function buildLogsQuery(filters: AppLogsFilters, cursor: string | null, limit: number): string {
  const entries: Array<[string, string]> = [
    ['level', filters.level],
    ['module', filters.module],
    ['q', filters.q.trim()],
    ['reqId', filters.reqId.trim()],
    ['from', localToIso(filters.from)],
    ['to', localToIso(filters.to)],
    ['cursor', cursor ?? ''],
    ['limit', String(limit)],
  ];
  return new URLSearchParams(entries.filter(([, v]) => v !== '')).toString();
}

/** Есть ли что показать в раскрытой записи. */
export function hasDetails(item: AppLogItem): boolean {
  return item.err !== null || Object.keys(item.extra).length > 0;
}
