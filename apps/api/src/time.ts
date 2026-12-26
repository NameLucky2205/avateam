import { pool } from './db.js';
import { accountId } from './metamodel.js';
import type { Role } from './auth/sessions.js';
import { datesTimeZone } from './user-timezone.js';
import { isManagerRole, logTimeVerdict, timeEntryVerdict } from './record-rights.js';
import {
  MAX_DAY_MINUTES, assertDayTotal, assertNotFutureDay, validateTimeNote, zonedToday,
} from './time-rules.js';
import { t } from '@avateam/shared';

/**
 * Учёт времени по записям/задачам (Planfix «Затраченное время»).
 *
 * Каждая запись времени привязана к записи (record_id) и к автору (user_id),
 * хранит длительность в минутах и опциональную заметку. Создание/чтение/удаление
 * вызывается из защищённой зоны API.
 *
 * BIGINT парсится в JS number (см. db.ts), но числовые агрегаты (SUM/COUNT)
 * возвращаются строкой/numeric — поэтому оборачиваем в Number() явно.
 */

export interface TimeEntry {
  id: number;
  recordId: number;
  userId: number;
  userName: string;
  /** kind автора: 'agent' показывается в списке значком. */
  userKind?: string;
  minutes: number;
  note: string;
  /** День, за который засчитаны часы (может отличаться от дня записи). */
  spentOn: string | null;
  createdAt: string;
  /** Кто внёс запись (может отличаться от того, чьё время). */
  createdBy?: number | null;
  /** Вправе ли смотрящий исправить и удалить запись (жучок №232). */
  canEdit?: boolean;
}

export interface TimeByUser {
  userId: number;
  name: string;
  kind?: string;
  minutes: number;
}

export interface TimeSummary {
  entries: TimeEntry[];
  totalMinutes: number;
  byUser: TimeByUser[];
  /** Может ли смотрящий вносить время за коллегу (жучок №227). */
  canLogForOthers?: boolean;
}

/** Кто смотрит журнал: по нему считаются права на каждую запись. */
export interface TimeViewer {
  userId: number;
  role: Role;
}

// Одна запись — не больше суток: больше за день и не бывает (time-rules.ts).
// Было семь суток у POST и сутки у PATCH — запись в 30 ч создавалась, а
// исправить её было нельзя.
export const MAX_MINUTES = MAX_DAY_MINUTES;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Сегодня — в поясе того, кто вносит время: день он выбирал в своём календаре. */
async function todayFor(actorId: number): Promise<string> {
  return zonedToday(new Date(), await datesTimeZone(actorId));
}

/**
 * Хватает ли суток: сумма записей человека за день плюс новая — не больше
 * 24 ч (GitLab #84). exceptId — правимая запись, её прежние минуты не в счёт.
 */
async function assertRoomInDay(
  acc: number, userId: number, day: string, minutes: number, exceptId: number | null,
): Promise<void> {
  const row = (await pool.query(
    `SELECT COALESCE(SUM(minutes), 0)::int AS total FROM time_entries
      WHERE account_id = $1 AND user_id = $2 AND spent_on = $3::date
        AND ($4::bigint IS NULL OR id <> $4::bigint)`,
    [acc, userId, day, exceptId],
  )).rows[0] as { total: number } | undefined;
  assertDayTotal(Number(row?.total ?? 0), minutes, day);
}

/** Целое в диапазоне (0, MAX_MINUTES]; иначе 400. */
export function validateMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > MAX_MINUTES) {
    throw Object.assign(
      new Error(t('Минуты должны быть целым числом от 1 до {v0}', { v0: MAX_MINUTES })),
      { status: 400 }
    );
  }
  return value;
}

/**
 * Добавляет запись времени к записи. Возвращает созданную запись с именем автора
 * (users.name||' '||surname). Привязка к аккаунту — через accountId().
 */
/**
 * Записать время.
 *
 * userId — чьё это время, actorId — кто вносит: их разделяют, потому что часы
 * фиксирует за коллегу руководитель (actorRole — его роль в аккаунте). spentOn — день, за который засчитано: без него
 * забытые в пятницу часы попадали в понедельник и портили отчёт по неделе.
 */
export async function addTimeEntry(
  recordId: number,
  userId: number,
  minutes: number,
  note?: string,
  opts: { spentOn?: string | null; actorId?: number | null; actorRole?: Role } = {}
): Promise<TimeEntry> {
  const acc = await accountId();
  const safeMinutes = validateMinutes(minutes);
  const safeNote = validateTimeNote(note);
  // За коллегу — только руководитель (жучок №227). Роль передаёт маршрут;
  // без неё (внутренний вызов, MCP пишет только своё) проверять нечего.
  if (opts.actorRole && opts.actorId != null) {
    const verdict = logTimeVerdict({ accountRole: opts.actorRole, actorId: opts.actorId, targetUserId: userId });
    if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
  }
  /*
   * День без указания — сегодняшний по местному календарю того, кто вносит
   * (личный пояс → пояс организации → браузер), а не CURRENT_DATE базы: база
   * живёт в UTC, и часы, внесённые в Якутске до 09:00, ложились во вчера
   * (жучок №214). Будущий день — отказ (GitLab #85).
   */
  const today = await todayFor(opts.actorId ?? userId);
  const spentOn = opts.spentOn && DAY_RE.test(opts.spentOn) ? opts.spentOn : today;
  assertNotFutureDay(spentOn, today);
  // Время вносят и за коллегу: чужой/несуществующий userId раньше доходил до
  // базы и отвечал 500 по FK вместо понятного 400.
  const target = (await pool.query(
    'SELECT 1 FROM users WHERE id = $1 AND account_id = $2', [userId, acc]
  )).rows[0];
  if (!target) throw Object.assign(new Error('Сотрудник не найден'), { status: 400 });
  await assertRoomInDay(acc, userId, spentOn, safeMinutes, null);
  const rows = (await pool.query(
    `WITH inserted AS (
       INSERT INTO time_entries (account_id, record_id, user_id, minutes, note, spent_on, created_by)
       VALUES ($1, $2, $3, $4, $5, $6::date, $7)
       RETURNING id, record_id, user_id, minutes, note, spent_on, created_at
     )
     SELECT i.id, i.record_id AS "recordId", i.user_id AS "userId",
            (u.name || ' ' || u.surname) AS "userName",
            i.minutes, i.note, to_char(i.spent_on, 'YYYY-MM-DD') AS "spentOn", i.created_at AS "createdAt"
       FROM inserted i
       JOIN users u ON u.id = i.user_id`,
    [acc, recordId, userId, safeMinutes, safeNote, spentOn, opts.actorId ?? userId]
  )).rows as TimeEntry[];

  const entry = rows[0];
  if (!entry) throw Object.assign(new Error('Не удалось создать запись времени'), { status: 500 });
  return { ...entry, minutes: Number(entry.minutes) };
}

/**
 * Все записи времени по записи + агрегаты: суммарные минуты и разбивка по
 * пользователям. Агрегаты приводятся к number.
 *
 * Журнал упорядочен по дню, за который засчитаны часы, а не по времени ввода:
 * забытые в пятницу часы вносят в понедельник, и по id они вставали бы поверх
 * более поздних. kind рядом с именем — чтобы в списке было видно, где агент.
 */
export async function listTime(recordId: number, viewer?: TimeViewer): Promise<TimeSummary> {
  const entries = (await pool.query(
    `SELECT t.id, t.record_id AS "recordId", t.user_id AS "userId",
            (u.name || ' ' || u.surname) AS "userName", u.kind AS "userKind",
            t.minutes, t.note, to_char(t.spent_on, 'YYYY-MM-DD') AS "spentOn", t.created_at AS "createdAt",
            t.created_by AS "createdBy"
       FROM time_entries t
       JOIN users u ON u.id = t.user_id
      WHERE t.record_id = $1
      ORDER BY t.spent_on DESC NULLS LAST, t.id DESC`,
    [recordId]
  )).rows as TimeEntry[];

  const byUser = (await pool.query(
    `SELECT t.user_id AS "userId",
            (u.name || ' ' || u.surname) AS name, u.kind,
            SUM(t.minutes)::int AS minutes
       FROM time_entries t
       JOIN users u ON u.id = t.user_id
      WHERE t.record_id = $1
      GROUP BY t.user_id, u.name, u.surname, u.kind
      ORDER BY minutes DESC`,
    [recordId]
  )).rows as TimeByUser[];

  const totalMinutes = entries.reduce((sum, e) => sum + Number(e.minutes), 0);

  // Кнопки «Исправить/Удалить» показываются только там, где сервер их примет.
  const mayEdit = (e: TimeEntry): boolean => viewer != null && timeEntryVerdict({
    accountRole: viewer.role, actorId: viewer.userId,
    entryUserId: Number(e.userId), entryCreatedBy: e.createdBy == null ? null : Number(e.createdBy),
  }).ok;
  return {
    entries: entries.map((e) => ({ ...e, minutes: Number(e.minutes), canEdit: mayEdit(e) })),
    totalMinutes,
    byUser: byUser.map((u) => ({ ...u, minutes: Number(u.minutes) })),
    canLogForOthers: viewer != null && isManagerRole(viewer.role),
  };
}

/** Запись времени и права на неё; 404, если её нет в аккаунте. */
async function assertMayEditTimeEntry(
  userId: number, role: Role, id: number, acc: number,
): Promise<{ userId: number; minutes: number; spentOn: string | null }> {
  const found = (await pool.query(
    `SELECT user_id AS "userId", created_by AS "createdBy", minutes, to_char(spent_on, 'YYYY-MM-DD') AS "spentOn"
       FROM time_entries WHERE id = $1 AND account_id = $2`,
    [id, acc]
  )).rows[0] as { userId: number; createdBy: number | null; minutes: number; spentOn: string | null } | undefined;
  if (!found) throw Object.assign(new Error('Запись времени не найдена'), { status: 404 });
  const verdict = timeEntryVerdict({
    accountRole: role, actorId: userId,
    entryUserId: Number(found.userId), entryCreatedBy: found.createdBy == null ? null : Number(found.createdBy),
  });
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
  return { userId: Number(found.userId), minutes: Number(found.minutes), spentOn: found.spentOn };
}

/**
 * Правка записи времени: минуты, примечание, день.
 *
 * Удалять было можно, а исправить — нет: ошибся на час — стирай и заводи
 * заново, теряя примечание и день. Права те же, что на удаление: тот, чьё время,
 * тот, кто внёс, или владелец/администратор (жучок №232). Жучок №40.
 */
export async function updateTimeEntry(
  userId: number,
  role: Role,
  id: number,
  patch: { minutes?: number; note?: string; spentOn?: string | null }
): Promise<TimeEntry> {
  const acc = await accountId();
  const found = await assertMayEditTimeEntry(userId, role, id, acc);

  const sets: string[] = [];
  const vals: unknown[] = [];
  const minutes = patch.minutes !== undefined ? validateMinutes(patch.minutes) : Number(found.minutes);
  const newDay = patch.spentOn && DAY_RE.test(patch.spentOn) ? patch.spentOn : null;
  if (patch.minutes !== undefined) {
    vals.push(minutes);
    sets.push(`minutes = $${vals.length}`);
  }
  if (patch.note !== undefined) {
    // Тот же предел, что при создании, и отказ вместо молчаливой обрезки (GitLab #85).
    vals.push(validateTimeNote(patch.note));
    sets.push(`note = $${vals.length}`);
  }
  if (patch.spentOn !== undefined) {
    if (newDay) assertNotFutureDay(newDay, await todayFor(userId));
    vals.push(newDay);
    sets.push(`spent_on = COALESCE($${vals.length}::date, spent_on)`);
  }
  if (!sets.length) throw Object.assign(new Error('Нечего менять'), { status: 400 });
  const day = newDay ?? found.spentOn;
  if (day && (patch.minutes !== undefined || newDay)) {
    await assertRoomInDay(acc, Number(found.userId), day, minutes, id);
  }

  vals.push(id); const idIdx = vals.length;
  vals.push(acc); const accIdx = vals.length;
  const rows = (await pool.query(
    `WITH updated AS (
       UPDATE time_entries SET ${sets.join(', ')}
        WHERE id = $${idIdx} AND account_id = $${accIdx}
       RETURNING id, record_id, user_id, minutes, note, spent_on, created_at
     )
     SELECT t.id, t.record_id AS "recordId", t.user_id AS "userId",
            (u.name || ' ' || u.surname) AS "userName",
            t.minutes, t.note, to_char(t.spent_on, 'YYYY-MM-DD') AS "spentOn", t.created_at AS "createdAt"
       FROM updated t JOIN users u ON u.id = t.user_id`,
    vals
  )).rows as TimeEntry[];
  const out = rows[0];
  if (!out) throw Object.assign(new Error('Запись времени не найдена'), { status: 404 });
  return { ...out, minutes: Number(out.minutes) };
}

/**
 * Удаляет запись времени. Разрешено тому, чьё это время (user_id), тому, кто
 * её внёс (created_by), и owner/admin (жучок №232: внёсший за коллегу не мог
 * исправить свою ошибку). Иначе 403; чужой аккаунт — 404.
 */
export async function deleteTimeEntry(userId: number, role: Role, id: number): Promise<void> {
  const acc = await accountId();
  await assertMayEditTimeEntry(userId, role, id, acc);

  await pool.query('DELETE FROM time_entries WHERE id = $1 AND account_id = $2', [id, acc]);
}
