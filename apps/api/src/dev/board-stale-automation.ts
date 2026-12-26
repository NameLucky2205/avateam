/*
 * Автоматизация залежавшихся карточек на досках «Разработки» (GitLab #159):
 * 1) Авто-архив выполненных через N дней: снимает выполненную карточку с доски
 *    (удаляет строку из record_locations, сохраняя закрытый проект у задачи,
 *    если без доски она стала бы видна всем), НЕ удаляя саму запись задачи.
 * 2) Авто-отмена без движения через N дней: переводит открытую задачу в статус
 *    `cancelled` (если он есть в наборе статусов типа) и оставляет системный
 *    комментарий «Автоматически отменена: без движения N дн.».
 *
 * Изоляция аккаунтов: модуль НЕ импортирует bypassQuery/bypassConnect.
 * Воркер передаёт cross-account выборку активных досок через deps.queryAllAccounts,
 * а каждая доска обрабатывается внутри runWithAccount(board.accountId, ...)
 * обычным RLS-пулом pool/tx.
 */
import type pg from 'pg';
import { pool, runWithAccount, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { emit } from '../events.js';
import { setStatusInTransaction, type Viewer } from '../records.js';
import { assertBoardAccess, assertBoardManage } from './boards.js';
import { projectVisibilitySql } from './project-access.js';
import { log } from '../logger.js';
import { t as tr } from '@avateam/shared';

const lg = log('board-stale-automation');

export const MIN_STALE_DAYS = 1;
export const MAX_STALE_DAYS = 365;
const SWEEP_BATCH_PER_BOARD = 100;

export interface BoardStaleRules {
  autoArchiveDays: number | null;
  autoCancelDays: number | null;
}

export interface StaleSweepBoardRow {
  id: number;
  accountId: number;
  name: string;
  autoArchiveDays: number | null;
  autoCancelDays: number | null;
}

export interface BoardStaleSweepResult {
  boardsChecked: number;
  archived: number;
  cancelled: number;
}

type QueryFn = (text: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;

export interface BoardStaleSweepDeps {
  /** Cross-account выборка досок (воркер передаёт bypassQuery; по умолчанию pool.query). */
  queryAllAccounts?: QueryFn;
  /** Обёртка контекста аккаунта (по умолчанию runWithAccount). */
  runInAccount?: <T>(accountId: number, fn: () => Promise<T>) => Promise<T>;
  /** SQL-запросы внутри аккаунта (по умолчанию pool.query). */
  query?: QueryFn;
  /** Транзакция внутри аккаунта (по умолчанию tx). */
  runTx?: <T>(fn: (client: pg.PoolClient) => Promise<T>) => Promise<T>;
  /** Перевод статуса внутри транзакции (по умолчанию setStatusInTransaction). */
  setStatus?: typeof setStatusInTransaction;
}

/** Проверка и нормализация срока в днях: null (выключено) или целое 1..365. */
export function normalizeStaleDays(value: unknown, fieldLabel: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_STALE_DAYS || value > MAX_STALE_DAYS) {
    throw Object.assign(
      new Error(tr('Поле «{v0}» должно быть целым числом от {v1} до {v2} или пустым', { v0: fieldLabel, v1: MIN_STALE_DAYS, v2: MAX_STALE_DAYS })),
      { status: 400 },
    );
  }
  return value;
}

/** Текст системного комментария при авто-отмене задачи без движения. */
export function autoCancelComment(days: number): string {
  return `Автоматически отменена: без движения ${days} дн.`;
}

/** Текст системного действия при авто-архиве выполненной карточки с доски. */
export function autoArchiveActionText(boardName: string, days: number): string {
  return `Автоматически убрана с доски «${boardName}»: выполнена более ${days} дн. назад`;
}

/** Прочитать правила авто-архива и авто-отмены доски. */
export async function getBoardStaleRules(boardId: number, viewer: Viewer): Promise<BoardStaleRules> {
  await assertBoardAccess(boardId, viewer);
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT auto_archive_days AS "autoArchiveDays", auto_cancel_days AS "autoCancelDays"
       FROM boards
      WHERE id = $1 AND account_id = $2 AND archived_at IS NULL`,
    [boardId, acc],
  )).rows[0] as { autoArchiveDays: number | null; autoCancelDays: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return {
    autoArchiveDays: row.autoArchiveDays == null ? null : Number(row.autoArchiveDays),
    autoCancelDays: row.autoCancelDays == null ? null : Number(row.autoCancelDays),
  };
}

/** Сохранить правила авто-архива и авто-отмены доски (только администратор/создатель/хозяин проекта). */
export async function saveBoardStaleRules(
  boardId: number,
  input: { autoArchiveDays?: unknown; autoCancelDays?: unknown },
  viewer: Viewer,
): Promise<BoardStaleRules> {
  await assertBoardManage(boardId, viewer);
  const autoArchiveDays = normalizeStaleDays(input.autoArchiveDays, 'Авто-архив выполненных');
  const autoCancelDays = normalizeStaleDays(input.autoCancelDays, 'Авто-отмена без движения');
  const acc = await accountId();
  const row = (await pool.query(
    `UPDATE boards
        SET auto_archive_days = $1,
            auto_cancel_days = $2,
            updated_at = now()
      WHERE id = $3 AND account_id = $4 AND archived_at IS NULL
      RETURNING auto_archive_days AS "autoArchiveDays", auto_cancel_days AS "autoCancelDays"`,
    [autoArchiveDays, autoCancelDays, boardId, acc],
  )).rows[0] as { autoArchiveDays: number | null; autoCancelDays: number | null } | undefined;
  if (!row) throw Object.assign(new Error('Доска не найдена'), { status: 404 });
  return {
    autoArchiveDays: row.autoArchiveDays == null ? null : Number(row.autoArchiveDays),
    autoCancelDays: row.autoCancelDays == null ? null : Number(row.autoCancelDays),
  };
}

/**
 * Убрать выполненную карточку с доски без удаления самой задачи.
 * Если доска принадлежит закрытому проекту и у записи нет project_id,
 * сохраняем project_id на задаче, чтобы она не открылась всем.
 */
async function archiveCardFromBoard(
  client: pg.PoolClient,
  board: StaleSweepBoardRow,
  recordId: number,
  days: number,
): Promise<boolean> {
  const fresh = (await client.query(
    `SELECT r.id
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = l.account_id
       JOIN board_columns c ON c.id = l.column_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE l.account_id = $1 AND l.board_id = $2 AND l.record_id = $3
        AND r.deleted_at IS NULL
        AND (c.stage = 'done' OR (s.active = false AND COALESCE(s.key, '') <> 'cancelled'))
        AND r.updated_at < now() - make_interval(days => $4::int)
      FOR UPDATE OF r`,
    [board.accountId, board.id, recordId, days],
  )).rows[0];
  if (!fresh) return false;

  const detached = (await client.query(
    `WITH loc AS (
       SELECT l.record_id, b.project_id
         FROM record_locations l JOIN boards b ON b.id = l.board_id
        WHERE l.account_id = $1 AND l.board_id = $2 AND l.record_id = $3 AND b.account_id = $1
     ), kept AS (
       UPDATE records r SET project_id = loc.project_id
         FROM loc
        WHERE r.id = loc.record_id AND r.account_id = $1
          AND r.project_id IS NULL AND loc.project_id IS NOT NULL
          AND NOT (${projectVisibilitySql('loc.project_id', 'NULL')})
        RETURNING r.project_id
     ), removed AS (
       DELETE FROM record_locations
        WHERE account_id = $1 AND board_id = $2 AND record_id = $3
        RETURNING record_id
     )
     SELECT (SELECT COUNT(*) FROM removed)::int AS removed,
            (SELECT project_id FROM kept LIMIT 1) AS "keptProjectId"`,
    [board.accountId, board.id, recordId],
  )).rows[0] as { removed: number; keptProjectId: number | null } | undefined;

  if (!detached || Number(detached.removed) === 0) return false;

  await client.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, NULL, 'system', $2, $3::jsonb)`,
    [
      recordId,
      autoArchiveActionText(board.name, days),
      JSON.stringify({ kind: 'board_remove', source: 'board_auto_archive', boardId: board.id, days }),
    ],
  );

  if (detached.keptProjectId != null) {
    await emit(client, {
      accountId: board.accountId,
      aggregateType: 'record',
      aggregateId: recordId,
      type: 'record.updated',
      payload: { changed: ['projectId'] },
      actorId: null,
    });
  }
  return true;
}

/** Перевести залежавшуюся открытую задачу в `cancelled` и оставить системный комментарий. */
async function cancelStaleCard(
  client: pg.PoolClient,
  board: StaleSweepBoardRow,
  recordId: number,
  days: number,
  setStatusFn: typeof setStatusInTransaction,
): Promise<boolean> {
  const fresh = (await client.query(
    `SELECT r.id
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.account_id = l.account_id
       JOIN board_columns c ON c.id = l.column_id
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE l.account_id = $1 AND l.board_id = $2 AND l.record_id = $3
        AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        AND s.active IS DISTINCT FROM false
        AND c.stage NOT IN ('done', 'cancelled')
        AND r.updated_at < now() - make_interval(days => $4::int)
        AND EXISTS (
          SELECT 1 FROM statuses cs
           WHERE cs.status_set_id = ot.status_set_id AND cs.key = 'cancelled'
        )
      FOR UPDATE OF r`,
    [board.accountId, board.id, recordId, days],
  )).rows[0];
  if (!fresh) return false;

  await setStatusFn(client, recordId, 'cancelled', null, { system: true });
  await client.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, NULL, 'comment', $2, $3::jsonb)`,
    [
      recordId,
      autoCancelComment(days),
      JSON.stringify({ by: 'system', source: 'board_auto_cancel', boardId: board.id, days }),
    ],
  );
  return true;
}

/**
 * Прогон автоматизации залежавшихся карточек по всем активным доскам с
 * настроенными правилами `auto_archive_days` или `auto_cancel_days`.
 *
 * Best-effort: сбой одной карточки не прерывает прогон остальных.
 */
export async function runBoardStaleAutomationSweep(
  deps: BoardStaleSweepDeps = {},
): Promise<BoardStaleSweepResult> {
  const queryAllAccounts: QueryFn = deps.queryAllAccounts ?? ((t, p) => pool.query(t, p));
  const runInAccount = deps.runInAccount ?? runWithAccount;
  const queryInAccount: QueryFn = deps.query ?? ((t, p) => pool.query(t, p));
  const runTx = deps.runTx ?? tx;
  const setStatusFn = deps.setStatus ?? setStatusInTransaction;

  const boards = (await queryAllAccounts(
    `SELECT id, account_id AS "accountId", name,
            auto_archive_days AS "autoArchiveDays",
            auto_cancel_days AS "autoCancelDays"
       FROM boards
      WHERE archived_at IS NULL
        AND closed_at IS NULL
        AND (auto_archive_days IS NOT NULL OR auto_cancel_days IS NOT NULL)
      ORDER BY id`,
  )).rows as StaleSweepBoardRow[];

  let archived = 0;
  let cancelled = 0;

  for (const rawBoard of boards) {
    const board: StaleSweepBoardRow = {
      id: Number(rawBoard.id),
      accountId: Number(rawBoard.accountId),
      name: String(rawBoard.name),
      autoArchiveDays: rawBoard.autoArchiveDays == null ? null : Number(rawBoard.autoArchiveDays),
      autoCancelDays: rawBoard.autoCancelDays == null ? null : Number(rawBoard.autoCancelDays),
    };

    await runInAccount(board.accountId, async () => {
      if (board.autoArchiveDays != null && board.autoArchiveDays >= MIN_STALE_DAYS) {
        const days = board.autoArchiveDays;
        const doneCandidates = (await queryInAccount(
          `SELECT r.id
             FROM record_locations l
             JOIN records r ON r.id = l.record_id AND r.account_id = l.account_id
             JOIN board_columns c ON c.id = l.column_id
             LEFT JOIN statuses s ON s.id = r.status_id
            WHERE l.account_id = $1 AND l.board_id = $2
              AND r.deleted_at IS NULL
              AND (c.stage = 'done' OR (s.active = false AND COALESCE(s.key, '') <> 'cancelled'))
              AND r.updated_at < now() - make_interval(days => $3::int)
            ORDER BY r.updated_at ASC, r.id ASC
            LIMIT $4`,
          [board.accountId, board.id, days, SWEEP_BATCH_PER_BOARD],
        )).rows as { id: number | string }[];

        for (const row of doneCandidates) {
          const recId = Number(row.id);
          try {
            const did = await runTx((client) => archiveCardFromBoard(client, board, recId, days));
            if (did) archived += 1;
          } catch (err) {
            lg.error({ err, boardId: board.id, recordId: recId }, 'auto-archive card failed');
          }
        }
      }

      if (board.autoCancelDays != null && board.autoCancelDays >= MIN_STALE_DAYS) {
        const days = board.autoCancelDays;
        const staleCandidates = (await queryInAccount(
          `SELECT r.id
             FROM record_locations l
             JOIN records r ON r.id = l.record_id AND r.account_id = l.account_id
             JOIN board_columns c ON c.id = l.column_id
             JOIN object_types ot ON ot.id = r.object_type_id
             LEFT JOIN statuses s ON s.id = r.status_id
            WHERE l.account_id = $1 AND l.board_id = $2
              AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
              AND s.active IS DISTINCT FROM false
              AND c.stage NOT IN ('done', 'cancelled')
              AND r.updated_at < now() - make_interval(days => $3::int)
              AND EXISTS (
                SELECT 1 FROM statuses cs
                 WHERE cs.status_set_id = ot.status_set_id AND cs.key = 'cancelled'
              )
            ORDER BY r.updated_at ASC, r.id ASC
            LIMIT $4`,
          [board.accountId, board.id, days, SWEEP_BATCH_PER_BOARD],
        )).rows as { id: number | string }[];

        for (const row of staleCandidates) {
          const recId = Number(row.id);
          try {
            const did = await runTx((client) => cancelStaleCard(client, board, recId, days, setStatusFn));
            if (did) cancelled += 1;
          } catch (err) {
            lg.error({ err, boardId: board.id, recordId: recId }, 'auto-cancel card failed');
          }
        }
      }
    });
  }

  return { boardsChecked: boards.length, archived, cancelled };
}
