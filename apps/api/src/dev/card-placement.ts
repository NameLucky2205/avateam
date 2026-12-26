/*
 * Постановка на доску и снятие с неё — без молчаливых правок задачи.
 *
 * Жучки №148 и №158 (QA, 17.10.2026): «Добавить существующую задачу»
 * поставила выполненную #60732 в Backlog — и задача стала «Новой»: первое
 * размещение записи — главное, а перенос в главном размещении проецирует
 * статус колонки. Человек выбирал задачу из списка, где было написано
 * «Выполнена», и не знал, что переоткрывает её. «Снять с доски» статус не
 * вернула, зато проставила задаче проект доски — тоже молча, без строки в
 * ленте. Отсюда и тысяча закрытых карточек в «Бэклоге» (жучок №134).
 *
 * Правила:
 * - закрытую задачу размещение, которое начинает вести её статус (новая для
 *   неё доска или второстепенная карточка, куда переезжает главное место), не
 *   переоткрывает без явного согласия (`reopen`) — сервер отвечает 409 и
 *   называет колонку её статуса. Перетаскивание главной карточки по колонкам
 *   своей доски — осознанное действие, его не трогаем;
 * - снятие с доски сохраняет проект задачи только там, где без этого она
 *   стала бы видна всем: доска закрытого проекта. Публичный проект доски
 *   задаче не навязываем. Сохранённый проект пишется в ленту и возвращается
 *   вызывающему, чтобы интерфейс сказал об этом вслух.
 */
import type pg from 'pg';
import { emit } from '../events.js';
import { projectVisibilitySql } from './project-access.js';
import { t } from '@avateam/shared';

/** Статус записи в момент постановки на доску. */
export interface PlacedTaskStatus {
  statusKey: string | null;
  statusName: string | null;
  /** false — статус конечный (выполнена, отменена); null — статуса нет. */
  statusActive: boolean | null;
}

/**
 * Начинает ли это размещение вести статус задачи.
 *
 * Да — когда оно станет главным, а до сих пор главным не было: карточки на
 * доске ещё нет, или она лежала на ней второстепенной и теперь сюда переезжает
 * главное место с другой доски. Второй случай нашло ревью: закрытая задача
 * главная в «Готово» доски A и второстепенная в «Бэклоге» доски B; перенос
 * A → B делал строку B главной, и колонка молча переоткрывала задачу.
 * Перетаскивание главной карточки по своей доске — нет: это осознанный перенос.
 */
export function takesOverStatus(prev: { isPrimary: boolean } | undefined, primary: boolean): boolean {
  return primary && !prev?.isPrimary;
}

/**
 * Вернула бы постановка закрытую задачу в работу.
 *
 * Только когда всё сразу: размещение начинает вести статус (takesOverStatus),
 * задача закрыта и у колонки другой статус.
 */
export function reopensClosedTask(args: {
  task: PlacedTaskStatus;
  columnStatusKey: string | null;
  takesOverStatus: boolean;
}): boolean {
  const { task, columnStatusKey } = args;
  if (!args.takesOverStatus || columnStatusKey == null) return false;
  return task.statusActive === false && task.statusKey !== columnStatusKey;
}

/**
 * Отказ с объяснением: что случилось бы и что делать.
 *
 * 409, а не 400: запрос верный, но противоречит состоянию задачи — его
 * повторяют либо с другой колонкой, либо с согласием на возврат в работу.
 */
export function closedTaskConflict(
  task: PlacedTaskStatus, columnName: string, matchingColumnName: string | null,
): Error {
  const status = task.statusName?.trim() || 'закрыта';
  const where = matchingColumnName
    ? `Положите её в колонку «${matchingColumnName}» или подтвердите возврат в работу.`
    : 'Подтвердите возврат в работу или оставьте задачу вне этой доски.';
  return Object.assign(
    new Error(t('Задача «{v0}»: в колонке «{v1}» она вернётся в работу. {v2}', { v0: status, v1: columnName, v2: where })),
    { status: 409, code: CLOSED_TASK_CODE },
  );
}

/** Код отказа: интерфейс по нему спрашивает согласие и повторяет с reopen. */
export const CLOSED_TASK_CODE = 'closed_task';

/** Код отказа «карточку уже унесли с исходной доски» — другой 409, лечится обновлением. */
export const ALREADY_MOVED_CODE = 'already_moved';

/** Колонка доски с тем же статусом — куда закрытая задача встаёт без смены статуса. */
export async function matchingColumnName(
  c: pg.PoolClient, boardId: number, statusKey: string | null,
): Promise<string | null> {
  if (statusKey == null) return null;
  const row = (await c.query(
    `SELECT name FROM board_columns WHERE board_id = $1 AND status_key = $2 ORDER BY position, id LIMIT 1`,
    [boardId, statusKey]
  )).rows[0] as { name: string } | undefined;
  return row?.name ?? null;
}

/** Проект, который задача сохранила, уходя с доски закрытого проекта. */
export interface KeptProject {
  id: number;
  title: string | null;
}

export interface DetachResult {
  /** Было ли размещение на этой доске. */
  removed: boolean;
  /** Было ли оно главным — по нему переносится главное место при переносе. */
  wasPrimary: boolean;
  keptProject: KeptProject | null;
}

/**
 * Снять запись с доски в транзакции вызывающего.
 *
 * `destinationProjectId` — проект доски, куда запись уезжает (перенос): если
 * он тот же, видимость не меняется, и проект записи не трогаем. При простом
 * снятии — undefined.
 */
export async function detachFromBoard(
  c: pg.PoolClient,
  args: { accountId: number; boardId: number; recordId: number; actorId: number; destinationProjectId?: number | null },
): Promise<DetachResult> {
  const row = (await c.query(
    `WITH loc AS (
       SELECT l.record_id, b.project_id, b.name AS board_name
         FROM record_locations l JOIN boards b ON b.id = l.board_id
        WHERE l.account_id = $1 AND l.board_id = $2 AND l.record_id = $3 AND b.account_id = $1
     ), kept AS (
       -- Проект — только закрытый (не виден «никому» — та же проверка, что в
       -- assertSafeProjectDetach) и только если запись уходит из него.
       UPDATE records r SET project_id = loc.project_id, updated_at = now()
         FROM loc
        WHERE r.id = loc.record_id AND r.account_id = $1
          AND r.project_id IS NULL AND loc.project_id IS NOT NULL
          AND loc.project_id IS DISTINCT FROM $4::bigint
          AND NOT (${projectVisibilitySql('loc.project_id', 'NULL')})
        RETURNING r.project_id
     ), removed AS (
       DELETE FROM record_locations
        WHERE account_id = $1 AND board_id = $2 AND record_id = $3
        RETURNING is_primary
     ), detached_sprints AS (
       -- Уходим с этой доски и из её открытых спринтов. Закрытые хранят историю.
       DELETE FROM dev_sprint_records sr USING dev_board_sprints s
        WHERE sr.account_id = $1 AND s.account_id = $1 AND sr.sprint_id = s.id
          AND s.board_id = $2 AND sr.record_id = $3 AND s.state IN ('planned', 'active')
          AND EXISTS (SELECT 1 FROM removed)
     )
     SELECT (SELECT COUNT(*) FROM removed)::int AS removed,
            COALESCE((SELECT bool_or(is_primary) FROM removed), false) AS "wasPrimary",
            (SELECT project_id FROM kept LIMIT 1) AS "keptProjectId",
            (SELECT p.title FROM records p WHERE p.id = (SELECT project_id FROM kept LIMIT 1)) AS "keptProjectTitle",
            (SELECT board_name FROM loc LIMIT 1) AS "boardName"`,
    [args.accountId, args.boardId, args.recordId, args.destinationProjectId ?? null]
  )).rows[0] as {
    removed: number; wasPrimary: boolean; keptProjectId: number | null;
    keptProjectTitle: string | null; boardName: string | null;
  } | undefined;

  const removed = Number(row?.removed ?? 0) > 0;
  const keptProject = removed && row?.keptProjectId != null
    ? { id: Number(row.keptProjectId), title: row.keptProjectTitle ?? null }
    : null;
  if (keptProject) await logKeptProject(c, args, keptProject, row?.boardName ?? null);
  return { removed, wasPrimary: row?.wasPrimary === true, keptProject };
}

/** Смена проекта — в ленту и событием, как правка поля руками (records.ts: updateRecord). */
async function logKeptProject(
  c: pg.PoolClient,
  args: { accountId: number; recordId: number; actorId: number; boardId: number },
  project: KeptProject,
  boardName: string | null,
): Promise<void> {
  const change = {
    key: 'projectId',
    label: 'Проект',
    old: null,
    // В ленте и «Истории» нужно имя, а не номер записи проекта.
    new: project.title ?? `#${project.id}`,
    projectId: project.id,
    note: `задача снята с доски${boardName ? ` «${boardName}»` : ''} закрытого проекта — `
      + 'проект оставлен, чтобы задача не стала видна всем',
    source: 'board_detach',
    boardId: args.boardId,
  };
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, payload) VALUES ($1, $2, 'field_change', $3)`,
    [args.recordId, args.actorId, JSON.stringify({ changes: [change] })]
  );
  await emit(c, {
    accountId: args.accountId, aggregateType: 'record', aggregateId: args.recordId, type: 'record.updated',
    payload: { changed: ['projectId'] }, actorId: args.actorId,
  });
  await emit(c, {
    accountId: args.accountId, aggregateType: 'record', aggregateId: args.recordId, type: 'record.field_changed',
    payload: { recordId: args.recordId, changed: ['projectId'] }, actorId: args.actorId,
  });
}
