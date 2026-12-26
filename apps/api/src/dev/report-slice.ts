// Срез отчётов раздела «Разработка» по тому, чем задача заканчивается (GitLab #361).
//
// Раздел ведёт работу над продуктом целиком: код, дизайн, контент, управление.
// Отчёты считали всё одной кучей. Срез делит задачи на три части:
//   • «с кодом»   — у задачи есть связь с кодом (ветка, коммит, MR) или её
//                   направление — код (Frontend, Backend, Mobile, DevOps, QA);
//   • «без кода»  — связи с кодом нет, и направление — не код (UX/UI, Motion,
//                   Management, контент, документация);
//   • «не разобрано» — ни связи, ни направления: сказать нечего, и приписывать
//                   такую задачу к коду или «не коду» было бы выдумкой.
// Три части не пересекаются и вместе дают все задачи.
//
// Встречи и звонки — отдельный признак: они ведутся карточками на тех же
// досках, но разработкой не являются. Из показателей скорости они исключаются
// в любом срезе, а их число отчёт называет.
import { TASK_DISCIPLINES, isCodeDiscipline, normalizeTaskDiscipline, type TaskDiscipline } from '@avateam/shared';

export const REPORT_SLICES = ['all', 'code', 'nocode', 'unsorted'] as const;
export type ReportSlice = (typeof REPORT_SLICES)[number];

export interface ReportFilter {
  slice: ReportSlice;
  discipline: TaskDiscipline | null;
}

export const NO_REPORT_FILTER: ReportFilter = { slice: 'all', discipline: null };

/** Параметры запроса → срез. Незнакомое значение — ошибка, а не «все»: иначе отчёт молча покажет не то. */
export function parseReportFilter(query: { slice?: unknown; discipline?: unknown }): ReportFilter | { error: string } {
  const rawSlice = typeof query.slice === 'string' && query.slice !== '' ? query.slice : 'all';
  if (!(REPORT_SLICES as readonly string[]).includes(rawSlice)) {
    return { error: `Срез должен быть одним из: ${REPORT_SLICES.join(', ')}` };
  }
  let discipline: TaskDiscipline | null = null;
  if (typeof query.discipline === 'string' && query.discipline !== '') {
    discipline = normalizeTaskDiscipline(query.discipline);
    if (!discipline) return { error: `Направление должно быть одним из: ${TASK_DISCIPLINES.join(', ')}` };
  }
  return { slice: rawSlice as ReportSlice, discipline };
}

const quoted = (list: readonly string[]): string => list.map((v) => `'${v}'`).join(', ');
const CODE_LIST = quoted(TASK_DISCIPLINES.filter((d) => isCodeDiscipline(d) === true));
const NOCODE_LIST = quoted(TASK_DISCIPLINES.filter((d) => isCodeDiscipline(d) === false));

/** Направление задачи как оно записано: ключ справочника в нижнем регистре. */
const disciplineSql = (alias: string): string => `lower(btrim(COALESCE(${alias}.data->>'discipline', '')))`;

/** Есть ли у задачи связь с кодом. account_id записи и связи совпадают — RLS это держит. */
const hasCodeSql = (alias: string): string =>
  `EXISTS (SELECT 1 FROM git_links gl WHERE gl.record_id = ${alias}.id AND gl.account_id = ${alias}.account_id)`;

/** Встреча или звонок: тип задачи из импорта и из формы создания. */
export function isMeetingSql(alias = 'r'): string {
  return `COALESCE(${alias}.data->>'_weeekType', '') IN ('meet', 'call')`;
}

/** Условие среза без ведущего AND; TRUE — «все». Значения — только из справочника, не из запроса. */
export function reportSliceCondition(filter: ReportFilter, alias = 'r'): string {
  const parts: string[] = [];
  const d = disciplineSql(alias);
  const code = `(${hasCodeSql(alias)} OR ${d} IN (${CODE_LIST}))`;
  const nocode = `(NOT ${hasCodeSql(alias)} AND ${d} IN (${NOCODE_LIST}))`;
  if (filter.slice === 'code') parts.push(code);
  else if (filter.slice === 'nocode') parts.push(nocode);
  else if (filter.slice === 'unsorted') parts.push(`(NOT ${code} AND NOT ${nocode})`);
  if (filter.discipline) parts.push(`${d} = '${filter.discipline}'`);
  return parts.length ? parts.join(' AND ') : 'TRUE';
}

/** То же с ведущим AND — дописывать в WHERE; для «все» — пустая строка, запрос остаётся прежним. */
export function reportSliceSql(filter: ReportFilter, alias = 'r'): string {
  const cond = reportSliceCondition(filter, alias);
  return cond === 'TRUE' ? '' : `AND ${cond}`;
}

/** По каким задачам посчитан отчёт: срез, сколько задач в него попало и сколько встреч не вошло в скорость. */
export interface ReportBasis {
  slice: ReportSlice;
  discipline: TaskDiscipline | null;
  /** Задач доски в срезе, включая встречи. */
  tasks: number;
  /** Задач доски всего, без среза. */
  boardTasks: number;
  /** Встреч и звонков в срезе: в нагрузке они есть, в скорости — нет. */
  meetings: number;
}
