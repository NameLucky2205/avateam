/**
 * Повторяющиеся задачи: закрыли запись с правилом data.recurrence — появилась
 * следующая копия в начальном статусе.
 *
 * Вынесено из records.ts вместе с тремя исправлениями QA от 19.10.2026:
 * - GitLab #81: копия теряла проект, контрагента и родителя — вставлялась
 *   «голым» INSERT с parent_id = NULL и без связей;
 * - GitLab #82: каждое закрытие плодило копию — закрыли, вернули в работу,
 *   закрыли снова, и на один период висели две открытые копии;
 * - GitLab #118: срок копии считался от старого срока на один шаг — задача со
 *   сроком 15.10, закрытая 19.10, давала копию на 16.10, просроченную сразу.
 */
import type pg from 'pg';
import { shiftDate, zonedParts, zonedWeekday, type ShiftFreq } from '@avateam/shared';
import { emit } from './events.js';
import { cloneableData } from './record-clone.js';
import { endOfZonedDay } from './record-dates.js';
import { copyRecordPageInTx } from './record-page/model.js';

export interface Recurrence {
  freq: ShiftFreq | 'yearly';
  interval: number;
  weekdays?: number[];
  monthDay?: number;
  until?: string;
  /** Всего появлений, включая исходную задачу. */
  count?: number;
  occurrence?: number;
  fromCompletion?: boolean;
}

/**
 * Сколько шагов повтора догоняем самое большее. Ежедневная задача,
 * просроченная на десять лет, — 3650 шагов; дальше считать незачем, а цикл
 * без потолка на испорченных данных повесил бы закрытие задачи.
 */
const MAX_CATCH_UP_STEPS = 5000;

/** Валидирует data.recurrence. Возвращает нормализованное правило либо null. */
export function parseRecurrence(data: Readonly<Record<string, unknown>> | null | undefined): Recurrence | null {
  const raw = data?.recurrence;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const freq = r.freq;
  if (freq !== 'daily' && freq !== 'weekly' && freq !== 'monthly' && freq !== 'yearly') return null;
  const intervalRaw = r.interval;
  let interval = 1;
  if (typeof intervalRaw === 'number' && Number.isFinite(intervalRaw) && intervalRaw >= 1 && intervalRaw <= 1000) {
    interval = Math.trunc(intervalRaw);
  }
  const result: Recurrence = { freq, interval };
  if (r.weekdays != null) {
    if (!Array.isArray(r.weekdays) || !r.weekdays.length
      || r.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return null;
    result.weekdays = [...new Set(r.weekdays as number[])].sort((a, b) => a - b);
  }
  if (r.monthDay != null) {
    if (!Number.isInteger(r.monthDay) || Number(r.monthDay) < 1 || Number(r.monthDay) > 31) return null;
    result.monthDay = Number(r.monthDay);
  }
  if (r.until != null) {
    if (typeof r.until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.until)
      || !Number.isFinite(Date.parse(r.until)) || new Date(r.until).toISOString().slice(0, 10) !== r.until) return null;
    result.until = r.until;
  }
  for (const key of ['count', 'occurrence'] as const) {
    if (r[key] != null) {
      if (!Number.isSafeInteger(r[key]) || Number(r[key]) < 1 || Number(r[key]) > 10000) return null;
      result[key] = Number(r[key]);
    }
  }
  if (r.fromCompletion === true) result.fromCompletion = true;
  return result;
}

/** Сдвиг календарного дня/месяца сохраняет местное время и при переходе на летнее. */
function calendarShift(base: Date, freq: Recurrence['freq'], amount: number, timeZone: string, monthDay?: number): Date {
  return shiftDate(
    base,
    freq === 'yearly' ? 'monthly' : freq,
    freq === 'yearly' ? amount * 12 : amount,
    {
      timeZone,
      ...(monthDay != null && (freq === 'monthly' || freq === 'yearly') ? { anchorDay: monthDay } : {}),
    },
  );
}

export function recurrenceAllowsNext(rule: Recurrence, nextDue: Date, timeZone: string): boolean {
  if (rule.count != null && (rule.occurrence ?? 1) >= rule.count) return false;
  if (!rule.until) return true;
  const p = zonedParts(nextDue, timeZone);
  const day = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  return day <= rule.until;
}

/**
 * Следующая копия помнит исходное число при расписании от срока: февраль не
 * сдвигает серию с 29–31 на 28-е (#653). При fromCompletion период каждый раз
 * отсчитывается от фактического завершения, поэтому автоматически вычисленный
 * monthDay не закрепляется — сохраняется только явно заданный пользователем (#531).
 */
export function nextRecurrenceRule(rule: Recurrence, baseDue: Date | null, now: Date, timeZone: string): Recurrence {
  const anchorDay = !rule.fromCompletion && (rule.freq === 'monthly' || rule.freq === 'yearly') && rule.monthDay == null
    ? zonedParts(baseDue ?? now, timeZone).day : rule.monthDay;
  return { ...rule, ...(anchorDay != null ? { monthDay: anchorDay } : {}),
    ...(rule.count != null ? { occurrence: (rule.occurrence ?? 1) + 1 } : {}) };
}

/**
 * Срок следующей копии: первый срок по правилу повтора позже сегодняшнего дня.
 *
 * Шагаем от старого срока, а не от даты закрытия: у еженедельной планёрки по
 * понедельникам копия остаётся на понедельник, в какой бы день её ни закрыли.
 * Но шагаем до тех пор, пока срок не уйдёт за сегодня (пояс — того, кто
 * закрыл): закрытие засчитывается за текущий период, и копия на него же или на
 * уже прошедший была бы просрочена с рождения. Срок 15.10, ежедневно, закрыли
 * 19.10 → копия на 20.10 (QA ждал именно этого, GitLab #118).
 *
 * Каждый шаг считается от исходного срока (base + k·interval), а не от
 * предыдущего шага: месячный повтор с 31-го числа, прибавленный по одному
 * месяцу, сполз бы на 28-е и там остался.
 */
export function nextRecurrenceDue(
  baseDue: Date | null, r: Recurrence, now: Date, timeZone: string,
): Date {
  const base = r.fromCompletion ? now : baseDue ?? now;
  const endOfToday = endOfZonedDay(now, timeZone).getTime();
  if (r.freq === 'weekly' && r.weekdays?.length) {
    const baseWeekday = zonedWeekday(base, timeZone);
    const mondayOffset = (baseWeekday + 6) % 7;
    for (let day = 1; day <= MAX_CATCH_UP_STEPS; day += 1) {
      const candidate = calendarShift(base, 'daily', day, timeZone);
      const week = Math.floor((mondayOffset + day) / 7);
      if (week % r.interval === 0 && r.weekdays.includes(zonedWeekday(candidate, timeZone))
        && candidate.getTime() > endOfToday) return candidate;
    }
    throw Object.assign(new Error('Не удалось рассчитать повтор задачи: проверьте дни недели и интервал'), { status: 400 });
  }
  const anchorDay = r.monthDay ?? ((r.freq === 'monthly' || r.freq === 'yearly')
    ? zonedParts(base, timeZone).day
    : undefined);
  for (let step = 1; step <= MAX_CATCH_UP_STEPS; step += 1) {
    const candidate = calendarShift(base, r.freq, r.interval * step, timeZone, anchorDay);
    if (candidate.getTime() > endOfToday) return candidate;
  }
  return calendarShift(now, r.freq, r.interval, timeZone, anchorDay);
}

/**
 * Начало копии — на том же расстоянии от срока, что у исходной: задача «с
 * понедельника по среду» остаётся трёхдневной. Без срока или начала — нет.
 */
export function shiftedStart(start: Date | null, due: Date | null, nextDue: Date): Date | null {
  if (!start || !due) return null;
  return new Date(nextDue.getTime() - (due.getTime() - start.getTime()));
}

interface SourceRow {
  objectTypeId: number;
  statusSetId: number | null;
  title: string;
  teamId: number | null;
  projectId: number | null;
  counterpartyId: number | null;
  parentId: number | null;
  data: Record<string, unknown> | null;
  dueAt: Date | null;
  startAt: Date | null;
  hasRecordPage: boolean;
}

/**
 * Создаёт следующую копию повторяющейся записи, если её ещё нет. Возвращает id
 * копии или null, если копия уже была.
 *
 * Копия наследует всё, что делает её «той же задачей на следующий период»:
 * тип, название, команду, проект, контрагента, родителя, исполнителей и данные
 * (чек-лист — без отметок, без служебного паспорта исходной: record-clone.ts).
 * Статус — начальный, срок — nextRecurrenceDue. Безопасно от зацикливания:
 * копия рождается незавершённой.
 */
export async function spawnRecurringCopy(
  c: pg.PoolClient, acc: number, sourceId: number, r: Recurrence,
  actorId: number | null, timeZone: string, now: Date = new Date(),
): Promise<number | null> {
  // Одна копия на запись (GitLab #82). Копия в Корзине не считается: её не
  // захотели, и новое закрытие вправе создать следующую.
  const existing = await c.query(
    'SELECT 1 FROM records WHERE recurred_from_id = $1 AND deleted_at IS NULL LIMIT 1', [sourceId],
  );
  if (existing.rowCount) return null;

  const src = (await c.query(
    `SELECT r.object_type_id AS "objectTypeId", ot.status_set_id AS "statusSetId", r.title,
            r.team_id AS "teamId", r.project_id AS "projectId", r.counterparty_id AS "counterpartyId",
            r.parent_id AS "parentId", r.data, r.due_at AS "dueAt", r.start_at AS "startAt",
            EXISTS (SELECT 1 FROM record_pages rp WHERE rp.account_id = r.account_id AND rp.record_id = r.id) AS "hasRecordPage"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2`,
    [sourceId, acc],
  )).rows[0] as SourceRow | undefined;
  if (!src) return null;

  // Начальный статус набора (тот же, что выдаётся при создании записи).
  const initial = src.statusSetId
    ? (await c.query(
        'SELECT id FROM statuses WHERE status_set_id=$1 ORDER BY is_initial DESC, position, id LIMIT 1',
        [src.statusSetId],
      )).rows[0] as { id: number } | undefined
    : undefined;

  const due = src.dueAt ? new Date(src.dueAt) : null;
  const nextDue = nextRecurrenceDue(due, r, now, timeZone);
  if (!recurrenceAllowsNext(r, nextDue, timeZone)) return null;
  const nextStart = shiftedStart(src.startAt ? new Date(src.startAt) : null, due, nextDue);
  const data = cloneableData(src.data, { hasRecordPage: src.hasRecordPage === true });
  data.recurrence = nextRecurrenceRule(r, due, now, timeZone);

  const ins = await c.query(
    `INSERT INTO records (account_id, object_type_id, title, status_id, project_id, counterparty_id,
                          parent_id, author_id, team_id, data, start_at, due_at, recurred_from_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [acc, src.objectTypeId, src.title, initial?.id ?? null, src.projectId, src.counterpartyId,
     src.parentId, actorId, src.teamId, JSON.stringify(data),
     nextStart?.toISOString() ?? null, nextDue.toISOString(), sourceId],
  );
  const newId = Number(ins.rows[0].id);

  // Копируем актуальное описание из record_pages в той же транзакции (#542).
  await copyRecordPageInTx(c, acc, sourceId, newId, actorId);

  // Исполнители — те же (role='assignee'); наблюдатели остаются при исходной.
  // В порядке назначения: у повтора отвечает тот же, кто у исходной (0303).
  await c.query(
    `INSERT INTO record_assignees (record_id, user_id, role)
     SELECT $1, user_id, 'assignee' FROM record_assignees WHERE record_id=$2 AND role='assignee' ORDER BY assigned_seq
     ON CONFLICT DO NOTHING`,
    [newId, sourceId],
  );

  await logRecurrence(c, { sourceId, newId, parentId: src.parentId, title: src.title, actorId });
  await emit(c, { accountId: acc, aggregateType: 'record', aggregateId: newId, type: 'record.created',
    payload: { recordId: newId, recurredFrom: sourceId }, actorId });
  return newId;
}

/**
 * След в лентах: откуда взялась копия и куда ушёл следующий период.
 * Подзадача-копия — событие и в жизни родителя, как у createRecord (жучок №180).
 */
async function logRecurrence(
  c: pg.PoolClient,
  a: { sourceId: number; newId: number; parentId: number | null; title: string; actorId: number | null },
): Promise<void> {
  const insert = (recordId: number, text: string, payload: Record<string, unknown>): Promise<unknown> => c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1,$2,'system',$3,$4::jsonb)`,
    [recordId, a.actorId, text, JSON.stringify(payload)],
  );
  await insert(a.sourceId, `создал следующую копию по повтору: #${a.newId}`,
    { kind: 'recurrence', action: 'spawned', nextId: a.newId });
  await insert(a.newId, `создана по повтору задачи #${a.sourceId}`,
    { kind: 'recurrence', action: 'created', recurredFrom: a.sourceId });
  if (a.parentId != null) {
    await insert(a.parentId, `добавил подзадачу #${a.newId} «${a.title || 'без названия'}»`,
      { kind: 'child', action: 'added', childId: a.newId });
  }
}
