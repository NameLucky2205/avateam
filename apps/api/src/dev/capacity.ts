// Недельная ёмкость исполнителей, учёт отпусков/дежурств и переназначение задач
// без блокировки перегруза (GitLab #344).

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { isManagerRole } from '../record-rights.js';
import { getRecord, isRecordAuditor, type Viewer } from '../records.js';
import { transferTaskAssignee } from '../records/assignees.js';
import { displayNameSql } from '../user-name.js';

export type CapacityMode = 'tasks' | 'hours';
export type ActorKind = 'human' | 'agent';

export const DEFAULT_CAPACITY_MODE: CapacityMode = 'tasks';
export const DEFAULT_WEEKLY_HOURS = 40;
export const DEFAULT_WEEKLY_TASKS = 8;
export const DEFAULT_DUTY_HOURS = 0;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface RawCapacityConfig {
  mode: CapacityMode;
  weeklyHours: number;
  weeklyTasks: number;
  vacationFrom: string | null;
  vacationTo: string | null;
  dutyHoursPerWeek: number;
}

export interface EffectiveCapacity extends RawCapacityConfig {
  hoursAfterDuty: number;
  dutyFactor: number;
  vacationDaysInWeek: number;
  vacationFactor: number;
  onVacation: boolean;
  effectiveWeeklyHours: number;
  effectiveWeeklyTasks: number;
}

export interface UserCapacityItem {
  userId: number;
  login: string;
  name: string;
  actorKind: ActorKind;
  capacity: EffectiveCapacity;
  updatedAt: string | null;
  canEdit: boolean;
}

export interface CapacityUpsertInput {
  mode?: CapacityMode;
  weeklyHours?: number;
  weeklyTasks?: number;
  vacationFrom?: string | null;
  vacationTo?: string | null;
  dutyHoursPerWeek?: number;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function toIsoDateUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseIsoDateUtc(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
}

function normalizeDbDate(raw: Date | string | null | undefined): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const slice = raw.trim().slice(0, 10);
    return ISO_DATE_RE.test(slice) ? slice : null;
  }
  const y = raw.getFullYear();
  const m = String(raw.getMonth() + 1).padStart(2, '0');
  const d = String(raw.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Является ли UTC-дата рабочим днём (Пн–Пт). */
export function isBusinessDayUtc(date: Date): boolean {
  const dow = date.getUTCDay();
  return dow >= 1 && dow <= 5;
}

/** Попадает ли дата YYYY-MM-DD в период отпуска [vacationFrom, vacationTo] включительно. */
export function isVacationDay(
  isoDate: string,
  vacationFrom: string | null | undefined,
  vacationTo: string | null | undefined,
): boolean {
  if (!vacationFrom || !vacationTo) return false;
  return isoDate >= vacationFrom && isoDate <= vacationTo;
}

function countVacationBusinessDaysInRange(
  startUtc: Date,
  calendarDays: number,
  vacationFrom: string | null,
  vacationTo: string | null,
): number {
  if (!vacationFrom || !vacationTo) return 0;
  let count = 0;
  for (let i = 0; i < calendarDays; i += 1) {
    const cur = new Date(startUtc.getTime() + i * DAY_MS);
    if (isBusinessDayUtc(cur) && isVacationDay(toIsoDateUtc(cur), vacationFrom, vacationTo)) {
      count += 1;
    }
  }
  return Math.min(5, count);
}

/**
 * Рассчитать эффективную недельную ёмкость с учётом часов дежурств и пересечения
 * отпуска с рабочими днями текущей/ближайшей недели (Пн–Пт).
 */
export function computeEffectiveCapacity(
  raw: Partial<RawCapacityConfig> = {},
  now: Date = new Date(),
): EffectiveCapacity {
  const mode: CapacityMode = raw.mode === 'hours' ? 'hours' : DEFAULT_CAPACITY_MODE;
  const weeklyHours = Math.max(0, Math.min(168, Number(raw.weeklyHours ?? DEFAULT_WEEKLY_HOURS)));
  const weeklyTasks = Math.max(0, Math.min(500, Number(raw.weeklyTasks ?? DEFAULT_WEEKLY_TASKS)));
  const dutyHoursPerWeek = Math.max(0, Math.min(168, Number(raw.dutyHoursPerWeek ?? DEFAULT_DUTY_HOURS)));
  const vacationFrom = raw.vacationFrom && ISO_DATE_RE.test(raw.vacationFrom) ? raw.vacationFrom : null;
  const vacationTo = raw.vacationTo && ISO_DATE_RE.test(raw.vacationTo) ? raw.vacationTo : null;
  const validVacation = vacationFrom && vacationTo && vacationFrom <= vacationTo;
  const vFrom = validVacation ? vacationFrom : null;
  const vTo = validVacation ? vacationTo : null;

  const hoursAfterDuty = round2(Math.max(0, weeklyHours - dutyHoursPerWeek));
  const dutyFactor = weeklyHours > 0
    ? hoursAfterDuty / weeklyHours
    : (dutyHoursPerWeek > 0 ? 0 : 1);

  const todayUtc = parseIsoDateUtc(toIsoDateUtc(now));
  const shiftToMonday = (todayUtc.getUTCDay() + 6) % 7;
  const mondayUtc = new Date(todayUtc.getTime() - shiftToMonday * DAY_MS);

  const isoWeekVacationDays = countVacationBusinessDaysInRange(mondayUtc, 7, vFrom, vTo);
  const rollingWeekVacationDays = countVacationBusinessDaysInRange(todayUtc, 7, vFrom, vTo);
  const vacationDaysInWeek = Math.min(5, Math.max(isoWeekVacationDays, rollingWeekVacationDays));
  const vacationFactor = round2((5 - vacationDaysInWeek) / 5);
  const todayIso = toIsoDateUtc(todayUtc);
  const onVacation = Boolean(vFrom && vTo && (isVacationDay(todayIso, vFrom, vTo) || vacationDaysInWeek >= 5));

  const effectiveWeeklyHours = round2(hoursAfterDuty * vacationFactor);
  const effectiveWeeklyTasks = round2(weeklyTasks * dutyFactor * vacationFactor);

  return {
    mode,
    weeklyHours: round2(weeklyHours),
    weeklyTasks: round2(weeklyTasks),
    vacationFrom: vFrom,
    vacationTo: vTo,
    dutyHoursPerWeek: round2(dutyHoursPerWeek),
    hoursAfterDuty,
    dutyFactor: round2(dutyFactor),
    vacationDaysInWeek,
    vacationFactor,
    onVacation,
    effectiveWeeklyHours,
    effectiveWeeklyTasks,
  };
}

/** Эффективная недельная ёмкость в единицах выбранного режима (часы или задачи). */
export function effectiveCapacityUnits(
  capacity: Pick<EffectiveCapacity, 'mode' | 'effectiveWeeklyHours' | 'effectiveWeeklyTasks'>,
): number {
  return capacity.mode === 'hours' ? capacity.effectiveWeeklyHours : capacity.effectiveWeeklyTasks;
}

/**
 * Процент текущей недельной загрузки относительно эффективной ёмкости.
 * При нулевой эффективной ёмкости (полный отпуск или 100% дежурство) и наличии
 * открытых задач возвращает >100% (перегруз), но никогда не блокирует работу.
 */
export function computeLoadPct(
  openCount: number,
  openEstimatedHours: number,
  unestimatedOpenCount: number,
  capacity: EffectiveCapacity,
): { loadPct: number; overloaded: boolean; workloadUnits: number; capacityUnits: number } {
  if (openCount <= 0) {
    return { loadPct: 0, overloaded: false, workloadUnits: 0, capacityUnits: effectiveCapacityUnits(capacity) };
  }

  if (capacity.mode === 'hours') {
    const impliedHoursPerTask = capacity.weeklyTasks > 0
      ? capacity.weeklyHours / capacity.weeklyTasks
      : 5;
    const workloadHours = round2(openEstimatedHours + unestimatedOpenCount * impliedHoursPerTask);
    const capHours = capacity.effectiveWeeklyHours;
    const loadPct = capHours > 0 ? Math.round((workloadHours / capHours) * 100) : Math.max(101, openCount * 100);
    return {
      loadPct,
      overloaded: loadPct > 100,
      workloadUnits: workloadHours,
      capacityUnits: capHours,
    };
  }

  const capTasks = capacity.effectiveWeeklyTasks;
  const loadPct = capTasks > 0 ? Math.round((openCount / capTasks) * 100) : Math.max(101, openCount * 100);
  return {
    loadPct,
    overloaded: loadPct > 100,
    workloadUnits: openCount,
    capacityUnits: capTasks,
  };
}

function assertStaffViewer(viewer: Viewer): void {
  if (!viewer.isStaff) {
    throw Object.assign(new Error('Доступно только сотрудникам'), { status: 403 });
  }
}

export function canManageAllCapacities(viewer: Viewer): boolean {
  return viewer.isStaff && isManagerRole(viewer.role);
}

/** Список ёмкостей всех активных сотрудников и ИИ-агентов аккаунта. */
export async function listUserCapacities(
  viewer: Viewer,
  now: Date = new Date(),
): Promise<{ items: UserCapacityItem[]; canManageAll: boolean }> {
  assertStaffViewer(viewer);
  const acc = await accountId();
  const canManageAll = canManageAllCapacities(viewer);
  const { rows } = await pool.query<{
    userId: number | string;
    login: string;
    name: string;
    kind: string;
    mode: CapacityMode | null;
    weeklyHours: string | number | null;
    weeklyTasks: string | number | null;
    vacationFrom: Date | string | null;
    vacationTo: Date | string | null;
    dutyHoursPerWeek: string | number | null;
    updatedAt: Date | string | null;
  }>(
    `SELECT u.id AS "userId",
            u.login,
            ${displayNameSql('u')} AS name,
            u.kind,
            c.mode,
            c.weekly_hours AS "weeklyHours",
            c.weekly_tasks AS "weeklyTasks",
            c.vacation_from::text AS "vacationFrom",
            c.vacation_to::text AS "vacationTo",
            c.duty_hours_per_week AS "dutyHoursPerWeek",
            c.updated_at AS "updatedAt"
       FROM users u
       LEFT JOIN dev_user_capacity c ON c.account_id = u.account_id AND c.user_id = u.id
      WHERE u.account_id = $1
        AND u.type = 'user'
        AND u.status = 'active'
        AND u.kind IN ('staff', 'agent')
      ORDER BY (u.kind = 'agent') ASC, ${displayNameSql('u')} ASC, u.id ASC`,
    [acc],
  );

  const items: UserCapacityItem[] = rows.map((row) => {
    const userId = Number(row.userId);
    const capacity = computeEffectiveCapacity(
      {
        mode: row.mode ?? DEFAULT_CAPACITY_MODE,
        weeklyHours: row.weeklyHours == null ? DEFAULT_WEEKLY_HOURS : Number(row.weeklyHours),
        weeklyTasks: row.weeklyTasks == null ? DEFAULT_WEEKLY_TASKS : Number(row.weeklyTasks),
        vacationFrom: normalizeDbDate(row.vacationFrom),
        vacationTo: normalizeDbDate(row.vacationTo),
        dutyHoursPerWeek: row.dutyHoursPerWeek == null ? DEFAULT_DUTY_HOURS : Number(row.dutyHoursPerWeek),
      },
      now,
    );
    return {
      userId,
      login: row.login,
      name: row.name,
      actorKind: row.kind === 'agent' ? 'agent' : 'human',
      capacity,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      canEdit: canManageAll || userId === viewer.userId,
    };
  });

  return { items, canManageAll };
}

/** Создать или обновить недельную ёмкость сотрудника/агента. */
export async function upsertUserCapacity(
  targetUserId: number,
  input: CapacityUpsertInput,
  viewer: Viewer,
  now: Date = new Date(),
): Promise<UserCapacityItem> {
  assertStaffViewer(viewer);
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
    throw Object.assign(new Error('Некорректный идентификатор пользователя'), { status: 400 });
  }
  const acc = await accountId();
  const canManageAll = canManageAllCapacities(viewer);
  if (!canManageAll && viewer.userId !== targetUserId) {
    throw Object.assign(
      new Error('Менять чужую недельную ёмкость может только владелец или администратор аккаунта'),
      { status: 403 },
    );
  }

  const userRow = (await pool.query<{ id: number | string; login: string; name: string; kind: string }>(
    `SELECT u.id, u.login, ${displayNameSql('u')} AS name, u.kind
       FROM users u
      WHERE u.account_id = $1 AND u.id = $2 AND u.type = 'user' AND u.kind IN ('staff', 'agent')`,
    [acc, targetUserId],
  )).rows[0];
  if (!userRow) {
    throw Object.assign(new Error('Сотрудник не найден'), { status: 404 });
  }

  const existing = (await pool.query<{
    mode: CapacityMode;
    weeklyHours: string | number;
    weeklyTasks: string | number;
    vacationFrom: Date | string | null;
    vacationTo: Date | string | null;
    dutyHoursPerWeek: string | number;
  }>(
    `SELECT mode,
            weekly_hours AS "weeklyHours",
            weekly_tasks AS "weeklyTasks",
            vacation_from::text AS "vacationFrom",
            vacation_to::text AS "vacationTo",
            duty_hours_per_week AS "dutyHoursPerWeek"
       FROM dev_user_capacity
      WHERE account_id = $1 AND user_id = $2`,
    [acc, targetUserId],
  )).rows[0];

  const mode: CapacityMode = input.mode ?? existing?.mode ?? DEFAULT_CAPACITY_MODE;
  if (mode !== 'hours' && mode !== 'tasks') {
    throw Object.assign(new Error('Режим ёмкости должен быть "hours" или "tasks"'), { status: 400 });
  }
  const weeklyHours = input.weeklyHours ?? (existing ? Number(existing.weeklyHours) : DEFAULT_WEEKLY_HOURS);
  const weeklyTasks = input.weeklyTasks ?? (existing ? Number(existing.weeklyTasks) : DEFAULT_WEEKLY_TASKS);
  const dutyHoursPerWeek = input.dutyHoursPerWeek ?? (existing ? Number(existing.dutyHoursPerWeek) : DEFAULT_DUTY_HOURS);

  if (!Number.isFinite(weeklyHours) || weeklyHours < 0 || weeklyHours > 168) {
    throw Object.assign(new Error('Недельные часы должны быть от 0 до 168'), { status: 400 });
  }
  if (!Number.isFinite(weeklyTasks) || weeklyTasks < 0 || weeklyTasks > 500) {
    throw Object.assign(new Error('Недельная ёмкость в задачах должна быть от 0 до 500'), { status: 400 });
  }
  if (!Number.isFinite(dutyHoursPerWeek) || dutyHoursPerWeek < 0 || dutyHoursPerWeek > 168) {
    throw Object.assign(new Error('Часы дежурств в неделю должны быть от 0 до 168'), { status: 400 });
  }

  const rawFrom = input.vacationFrom !== undefined ? input.vacationFrom : normalizeDbDate(existing?.vacationFrom);
  const rawTo = input.vacationTo !== undefined ? input.vacationTo : normalizeDbDate(existing?.vacationTo);
  const vacationFrom = rawFrom ? rawFrom.trim() : null;
  const vacationTo = rawTo ? rawTo.trim() : null;

  if (vacationFrom && !ISO_DATE_RE.test(vacationFrom)) {
    throw Object.assign(new Error('Дата начала отпуска должна быть в формате ГГГГ-ММ-ДД'), { status: 400 });
  }
  if (vacationTo && !ISO_DATE_RE.test(vacationTo)) {
    throw Object.assign(new Error('Дата окончания отпуска должна быть в формате ГГГГ-ММ-ДД'), { status: 400 });
  }
  if ((vacationFrom && !vacationTo) || (!vacationFrom && vacationTo)) {
    throw Object.assign(new Error('Укажите обе границы отпуска (начало и окончание) либо очистите обе'), { status: 400 });
  }
  if (vacationFrom && vacationTo && vacationFrom > vacationTo) {
    throw Object.assign(new Error('Окончание отпуска не может быть раньше начала'), { status: 400 });
  }

  const saved = (await pool.query<{ updatedAt: Date | string }>(
    `INSERT INTO dev_user_capacity (
       account_id, user_id, mode, weekly_hours, weekly_tasks, vacation_from, vacation_to, duty_hours_per_week, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
     ON CONFLICT (account_id, user_id) DO UPDATE
       SET mode = EXCLUDED.mode,
           weekly_hours = EXCLUDED.weekly_hours,
           weekly_tasks = EXCLUDED.weekly_tasks,
           vacation_from = EXCLUDED.vacation_from,
           vacation_to = EXCLUDED.vacation_to,
           duty_hours_per_week = EXCLUDED.duty_hours_per_week,
           updated_at = now()
     RETURNING updated_at AS "updatedAt"`,
    [acc, targetUserId, mode, round2(weeklyHours), round2(weeklyTasks), vacationFrom, vacationTo, round2(dutyHoursPerWeek)],
  )).rows[0]!;

  return {
    userId: Number(userRow.id),
    login: userRow.login,
    name: userRow.name,
    actorKind: userRow.kind === 'agent' ? 'agent' : 'human',
    capacity: computeEffectiveCapacity(
      { mode, weeklyHours, weeklyTasks, vacationFrom, vacationTo, dutyHoursPerWeek },
      now,
    ),
    updatedAt: new Date(saved.updatedAt).toISOString(),
    canEdit: true,
  };
}

/**
 * Переназначить задачу прямо с экрана загрузки (GitLab #344).
 * Соблюдает видимость записи, права типа, запрет наблюдателю и assertMayChangeTask.
 * Перегруз получателя (loadPct > 100%) НИКОГДА не блокирует переназначение.
 */
export async function reassignWorkloadTask(
  input: { recordId: number; fromUserId?: number | null; toUserId: number },
  viewer: Viewer,
): Promise<{ ok: true; recordId: number; fromUserId: number | null; toUserId: number; assigneeIds: number[] }> {
  assertStaffViewer(viewer);
  const { recordId, toUserId } = input;
  const fromUserId = input.fromUserId ?? null;

  const rec = await getRecord(recordId, viewer);
  if (!rec) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

  if (rec.objectTypeKey !== 'task') throw Object.assign(new Error('Задача не найдена'), { status: 404 });
  if (!(await can('task', viewer.role, 'edit'))) {
    throw Object.assign(new Error('Недостаточно прав: редактирование записей этого типа запрещено'), { status: 403 });
  }
  if (await isRecordAuditor(recordId, viewer.userId)) {
    throw Object.assign(new Error('Роль «наблюдатель» на этой записи — доступно только чтение'), { status: 403 });
  }
  const assigneeIds = await transferTaskAssignee(recordId, fromUserId, toUserId, viewer.userId);
  return { ok: true, recordId, fromUserId, toUserId, assigneeIds };
}
