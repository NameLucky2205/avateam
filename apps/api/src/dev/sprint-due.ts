import { zonedParts, zonedTimeToInstant } from '@avateam/shared';
import type pg from 'pg';
import { emit } from '../events.js';

/*
 * Срок задачи из спринта (задача №60681, решение владельца от 16.10.2026).
 *
 * Было: задачи «Разработки» (data._dev) жили на досках без срока — правило
 * «исполнитель и срок обязательны» для них отключено, и по списку задач
 * нельзя было понять, к какому сроку их ждут.
 * Стало: срок задачи на доске берётся из спринта. Когда задачу ставят на
 * доску с датой окончания (создание в колонке, перенос, place_on_board,
 * перенос незавершённых при закрытии спринта), её срок становится концом
 * спринта, если он пуст или позже. Срок раньше конца спринта не трогаем —
 * его поставили осознанно. При переносе незавершённой задачи в следующий
 * спринт срок, совпадавший с концом старого (то есть поставленный
 * автоматически) или уже прошедший, переезжает на конец нового.
 *
 * Конец спринта — 23:59 последнего дня в часовом поясе организации: так же
 * ставит срок «на дату» ИИ-ассистент (ai/action-context.ts), и задача из
 * сибирского филиала не «просрочивается» в 20:00 по местному.
 */

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Часы и минуты «конца дня» спринта. */
const END_HOUR = 23;
const END_MINUTE = 59;

export interface SprintDueInput {
  /** Текущий срок задачи. */
  currentDue: Date | string | null;
  /** Последний день спринта доски, YYYY-MM-DD; null — у доски нет даты окончания. */
  endsOn: string | null;
  timeZone: string;
  /** Перенос с закрытого спринта: его последний день, YYYY-MM-DD. */
  carriedFromEndsOn?: string | null;
  now: Date;
}

/** Момент конца спринта: 23:59 его последнего дня в поясе организации. */
export function sprintEndInstant(endsOn: string, timeZone: string): Date | null {
  const m = DAY_RE.exec(endsOn);
  if (!m) return null;
  try {
    const at = zonedTimeToInstant(timeZone, Number(m[1]), Number(m[2]), Number(m[3]), END_HOUR, END_MINUTE);
    return Number.isNaN(at.getTime()) ? null : at;
  } catch {
    return null;
  }
}

/** Календарный день момента в поясе: YYYY-MM-DD — сравнивается как строка. */
export function localDay(at: Date, timeZone: string): string {
  const p = zonedParts(at, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * Каким должен стать срок задачи при постановке на доску; null — не менять.
 *
 * Дни сравниваем в поясе организации, а не моменты: срок «31.10 18:00» при
 * конце спринта 31.10 — уже в пределах спринта, и сдвигать его на 23:59
 * значило бы перетирать осознанно поставленное время.
 */
export function sprintDueFor(input: SprintDueInput): Date | null {
  if (!input.endsOn) return null;
  const end = sprintEndInstant(input.endsOn, input.timeZone);
  if (!end) return null;
  if (input.currentDue == null) return end;

  const due = new Date(input.currentDue);
  if (Number.isNaN(due.getTime())) return end;
  if (due.getTime() === end.getTime()) return null;

  const dueDay = localDay(due, input.timeZone);
  if (input.carriedFromEndsOn) {
    // Срок был концом старого спринта — его ставили автоматически; прошедший
    // срок в новом спринте смысла не имеет. Оба переезжают на конец нового.
    if (dueDay === input.carriedFromEndsOn || due.getTime() < input.now.getTime()) return end;
  }
  return dueDay > input.endsOn ? end : null;
}

/** Где стоит задача: доска и её спринт — для записи в историю. */
export interface SprintBoard {
  boardId: number;
  boardName: string;
  endsOn: string | null;
}

/**
 * Применить срок спринта к задаче в транзакции размещения.
 *
 * Только для задач (тип task): у других записей на доске своя жизнь сроков.
 * Изменение пишется в ленту обычным field_change «Срок: было → стало» с
 * пометкой, что срок взят из спринта, и рассылается событием, как правка
 * срока руками (records.ts: updateRecord).
 */
export async function applySprintDue(
  c: pg.PoolClient,
  args: {
    accountId: number; recordId: number; actorId: number; board: SprintBoard;
    timeZone: string; carriedFromEndsOn?: string | null; now?: Date;
  }
): Promise<Date | null> {
  if (!args.board.endsOn) return null;
  const rec = (await c.query(
    `SELECT r.due_at AS "dueAt", ot.key AS "typeKey", s.active AS "statusActive"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1 AND r.account_id = $2`,
    [args.recordId, args.accountId]
  )).rows[0] as { dueAt: Date | null; typeKey: string; statusActive: boolean | null } | undefined;
  // Завершённая задача на доске — история, а не план: её срок не переписываем.
  if (!rec || rec.typeKey !== 'task' || rec.statusActive === false) return null;

  const next = sprintDueFor({
    currentDue: rec.dueAt,
    endsOn: args.board.endsOn,
    timeZone: args.timeZone,
    carriedFromEndsOn: args.carriedFromEndsOn ?? null,
    now: args.now ?? new Date(),
  });
  if (!next) return null;

  await c.query('UPDATE records SET due_at = $2, updated_at = now() WHERE id = $1', [args.recordId, next]);
  const change = {
    key: 'dueAt',
    label: 'Срок',
    old: rec.dueAt ? new Date(rec.dueAt).toISOString() : null,
    new: next.toISOString(),
    note: `взят из спринта «${args.board.boardName}»`,
    source: 'sprint',
    boardId: args.board.boardId,
  };
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, payload) VALUES ($1, $2, 'field_change', $3)`,
    [args.recordId, args.actorId, JSON.stringify({ changes: [change] })]
  );
  await emit(c, {
    accountId: args.accountId, aggregateType: 'record', aggregateId: args.recordId, type: 'record.updated',
    payload: { changed: ['dueAt'] }, actorId: args.actorId,
  });
  await emit(c, {
    accountId: args.accountId, aggregateType: 'record', aggregateId: args.recordId, type: 'record.field_changed',
    payload: { recordId: args.recordId, changed: ['dueAt'] }, actorId: args.actorId,
  });
  return next;
}
