// Изменения релизов продукта: сделать доску вех релизом, добавить и вынуть задачу,
// перенести незакрытое при закрытии (GitLab #386). Чтение — product-releases.ts.
import type pg from 'pg';
import { sprintDropReasonByKey, type SprintDropReasonKey, t as tr } from '@avateam/shared';
import { pool, tx, type Db } from '../db.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { settleOpenChildren } from '../records-open-children.js';
import { recordReadScopeSql, setStatusInTransaction, type Viewer } from '../records.js';
import { BACKLOG_ARCHIVE_KIND } from './backlog.js';
import { boardColumnsCte, RELEASE_OPEN_SQL } from './backlog-sql.js';
import { applyBoardPatch, canChangeCardSql } from './boards.js';
import { assertCanTriageRecord, httpError } from './intake-common.js';
import {
  compositionOf, membershipsOf, openMembershipOf, releaseHeads, type ReleaseHead,
} from './product-releases.js';
import { holdProductsOfBoards, productGaps, productsOfProjects } from './products.js';
import { readScopeForRecords, type ReadScope } from './project-access.js';
import { RELEASE_FEED_KIND, RELEASE_FEED_TEXT } from './release-feed-kind.js';
import {
  assertMayRunRelease, assertReleaseNotEmptied, assertReleaseOwner, boardManageRefusal, releaseRowOf, type ReleaseFacts,
} from './release-passport.js';
import { dropReasonText } from './sprint-close.js';
import { localDay } from './sprint-due.js';

export const MAX_RELEASE_VERSION = 60;
/** Сколько задач можно добавить в релиз за раз. */
export const MAX_RELEASE_TASKS = 200;
export const MAX_RELEASE_REASON = 500;

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

/**
 * Даты доски под новый срок релиза (ГГГГ-ММ-ДД). У доски либо обе даты, либо ни одной,
 * а человек задаёт только срок: недостающее начало — сегодня или сам срок, если он раньше.
 * Заданное начало не меняем; без срока не нужно и начало.
 */
export function releaseDates(startsOn: string | null, endsOn: string | null, today: string): { startsOn: string | null; endsOn: string | null } {
  if (endsOn === null) return { startsOn: null, endsOn: null };
  if (startsOn !== null && endsOn < startsOn) {
    const start = startsOn.split('-').reverse().join('.');
    throw httpError(400, tr('Срок релиза не может быть раньше его начала — {v0}. Нужен более ранний срок — сначала очистите прежний', { v0: start }));
  }
  return { startsOn: startsOn ?? (endsOn < today ? endsOn : today), endsOn };
}

/** Что меняют у релиза. Не указанное остаётся как было, null и пустая строка — стереть. */
export interface ReleaseInput {
  version?: string | null;
  endsOn?: string | null;
  why?: string | null;
  audience?: string | null;
  success?: string | null;
  ownerId?: number | null;
}

/**
 * Сделать доску вех продукта его релизом, поменять паспорт, версию и срок — всё или ничего.
 * Срок — дата окончания доски, второй даты у релиза нет. У запущенного релиза обязательное
 * можно менять, но не стирать. Ответственный за релиз вправе всё это и без управления доской,
 * кроме одного: передать релиз другому (и назначить себя) может только управляющий доской.
 */
export async function saveRelease(boardId: number, input: ReleaseInput, viewer: Viewer): Promise<ReleaseHead> {
  assertStaff(viewer);
  const refusal = await boardManageRefusal(boardId, viewer);
  const acc = await accountId();
  const today = localDay(new Date(), await accountTimezone());
  await tx(async (c) => {
    await holdProductsOfBoards(c, [boardId]);
    const board = (await c.query<{ kind: string; projectId: string | null; closedAt: Date | null; isRoot: boolean; exists: boolean; startsOn: string | null; endsOn: string | null }>(
      `SELECT b.kind, b.project_id AS "projectId", b.closed_at AS "closedAt", COALESCE(pc.is_product_root, false) AS "isRoot",
              to_char(b.starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn",
              EXISTS (SELECT 1 FROM dev_releases rel WHERE rel.board_id = b.id) AS exists
         FROM boards b LEFT JOIN project_code pc ON pc.project_id = b.project_id AND pc.account_id = b.account_id
        WHERE b.id = $1 AND b.account_id = $2 AND b.archived_at IS NULL FOR UPDATE OF b`, [boardId, acc])).rows[0];
    if (!board) throw httpError(404, 'Доска не найдена');
    // Доску держим, поэтому прочитанное не устареет до записи.
    const before = await releaseRowOf(c, boardId);
    assertMayRunRelease(refusal, before, viewer);
    if (board.closedAt) throw httpError(409, 'Релиз уже закрыт');
    if (!board.exists) {
      if (board.kind !== 'milestones') throw httpError(400, 'Релизом становится только доска вех');
      if (!board.isRoot) throw httpError(400, 'Релиз продукта заводят в самом продукте: отметьте проект «Сам продукт» в его настройках');
      const gaps = await productGaps(Number(board.projectId), c);
      if (gaps.length) throw httpError(409, tr('У продукта не хватает: {v0}. Без этого релиз не завести', { v0: gaps.join(', ') }));
    }
    const text = (key: 'why' | 'audience' | 'success' | 'version'): string | null =>
      (input[key] === undefined ? before?.[key] ?? null : input[key]?.trim() || null);
    const ownerId = input.ownerId === undefined ? before?.ownerId ?? null : input.ownerId;
    const newOwner = ownerId !== (before?.ownerId ?? null);
    if (newOwner && refusal) throw httpError(403, 'Сменить ответственного может только тот, кто управляет доской');
    if (newOwner && ownerId !== null) await assertReleaseOwner(c, ownerId);
    const after: ReleaseFacts = {
      why: text('why'), audience: text('audience'), success: text('success'), version: text('version'),
      endsOn: input.endsOn === undefined ? board.endsOn : input.endsOn,
      ownerId, ownerActive: newOwner ? ownerId !== null : before?.ownerActive ?? false,
    };
    if (before?.startedAt) assertReleaseNotEmptied(before, after);
    await c.query(
      `INSERT INTO dev_releases (account_id, board_id, version, created_by, why, audience, success, owner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (board_id) DO UPDATE SET version = EXCLUDED.version, why = EXCLUDED.why, audience = EXCLUDED.audience,
              success = EXCLUDED.success, owner_id = EXCLUDED.owner_id, updated_at = now()`,
      [acc, boardId, after.version, viewer.userId, after.why, after.audience, after.success, after.ownerId]);
    if (input.endsOn !== undefined && input.endsOn !== board.endsOn) {
      await applyBoardPatch(c, boardId, releaseDates(board.startsOn, input.endsOn, today), viewer.userId);
    }
  });
  const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
  if (!head) throw httpError(404, 'Доска не найдена');
  return head;
}

/**
 * Увеличить счётчик переносов задачи между релизами (records.data.releaseTransferCount, GitLab #416).
 * Вызывается атомарно в транзакции переноса между двумя разными релизами.
 */
export async function incrementReleaseTransferCount(
  db: Db,
  acc: number,
  recordIds: readonly number[],
): Promise<void> {
  const unique = [...new Set(recordIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!unique.length) return;
  await db.query(
    `UPDATE records
        SET data = jsonb_set(
              COALESCE(data, '{}'::jsonb),
              '{releaseTransferCount}',
              to_jsonb(
                CASE
                  WHEN COALESCE(data->>'releaseTransferCount', '') ~ '^[0-9]+$'
                    THEN (data->>'releaseTransferCount')::int + 1
                  ELSE 1
                END
              ),
              true
            ),
            updated_at = now()
      WHERE account_id = $1 AND id = ANY($2::bigint[])`,
    [acc, unique],
  );
}

/**
 * Строка «изменён релиз задачи» в ленте каждой задачи: без названий, номера — только в
 * данных. Строка скрытая: внешний участник задачи о релизах не узнаёт.
 */
async function logReleaseChange(db: Db, changes: ReadonlyArray<{ recordId: number; from: number | null; to: number | null }>, actorId: number): Promise<void> {
  if (!changes.length) return;
  await db.query(
    `INSERT INTO record_actions (record_id, author_id, type, is_hidden, text, payload)
     SELECT x.record_id, $1, 'system', true, $2, jsonb_build_object('kind', $3::text, 'from', x.from_id, 'to', x.to_id)
       FROM unnest($4::bigint[], $5::bigint[], $6::bigint[]) AS x(record_id, from_id, to_id)`,
    [actorId, RELEASE_FEED_TEXT, RELEASE_FEED_KIND, changes.map((c) => c.recordId), changes.map((c) => c.from), changes.map((c) => c.to)]);
}

interface TaskRow { id: string; title: string; projectId: string | null; canChange: boolean }

export interface ApplyTaskReleaseOptions {
  /** Разрешить перенос из любого другого видимого открытого релиза. */
  move?: boolean;
  /** Разрешить перенос только из указанного видимого открытого релиза (для переноса эпика). */
  allowMoveFromReleaseId?: number | null;
  /** Добавление из карточки релиза: у запущенного обязательна причина. */
  fromCard?: boolean;
  reason?: string | null;
  /** Пропустить инкремент releaseTransferCount (когда его делает markCarried). */
  skipTransferCount?: boolean;
  /** Целевая доска уже заблокирована (FOR SHARE) и проверена как открытая в этой транзакции. */
  boardLocked?: boolean;
  /** Предвычисленные область видимости и видимые релизы (если рассчитаны до транзакции). */
  readScope?: ReadScope;
  knownReleases?: ReadonlyMap<number, ReleaseHead>;
}

/**
 * Применить смену релиза к списку задач внутри уже открытой транзакции по всем правилам
 * setTaskRelease: видимость, право менять каждую задачу, принадлежность продукту релиза,
 * запрет на конфликт с другим открытым релизом или доской релиза, закрытие прежней связи,
 * обновление dev_release_scope, счётчик переносов и запись в ленту.
 */
export async function applyTaskReleaseInTx(
  c: pg.PoolClient,
  acc: number,
  recordIds: readonly number[],
  target: ReleaseHead | null,
  viewer: Viewer,
  opts: ApplyTaskReleaseOptions = {},
): Promise<{ changed: number; changedIds: number[] }> {
  const ids = [...new Set(recordIds)].sort((a, b) => a - b);
  if (!ids.length) return { changed: 0, changedIds: [] };
  const reason = opts.reason?.trim() || null;

  // Порядок блокировок: доска, затем задачи. Закрытие релиза держит доску и нас дождётся.
  let running = false;
  if (target) {
    if (!opts.boardLocked) {
      const open = await c.query(
        `SELECT 1 FROM boards b WHERE b.id = $1 AND b.account_id = $2 AND ${RELEASE_OPEN_SQL} FOR SHARE`,
        [target.boardId, acc],
      );
      if (!open.rowCount) throw httpError(409, 'Релиз уже закрыт');
    }
    // Запуск держит ту же доску: он либо уже виден, либо дождётся нас и возьмёт задачи в план.
    running = (await releaseRowOf(c, target.boardId))?.startedAt != null;
    if (running && opts.fromCard && !reason) {
      throw Object.assign(httpError(400, 'Релиз уже идёт: укажите, почему добавляете задачу'), { code: 'release_reason_required' });
    }
  }

  const readScope = opts.readScope ?? await readScopeForRecords(viewer, ids);
  const params: unknown[] = [acc, ids];
  const scope = recordReadScopeSql(viewer, params, readScope);
  const canChange = canChangeCardSql(viewer, params);
  const { rows: tasks } = await c.query<TaskRow>(
    `SELECT r.id, r.title, ${TASK_PROJECT_SQL} AS "projectId", ${canChange} AS "canChange"
       FROM records r JOIN object_types t ON t.id = r.object_type_id AND t.key = 'task'
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}
      ORDER BY r.id FOR UPDATE OF r`, params);
  if (tasks.length !== ids.length) throw httpError(404, 'Задача не найдена');
  const locked = tasks.find((t) => t.canChange !== true);
  if (locked) throw httpError(403, tr('Нет права менять задачу «{v0}»', { v0: locked.title }));

  // Читаем после блокировки: пока мы ждали, релиз могли закрыть и перенести его задачи.
  const current = openMembershipOf(await membershipsOf(ids, c));
  let known = opts.knownReleases;
  if (!known) {
    const currentReleaseIds = [...new Set([...current.values()].map((m) => m.releaseId))];
    known = currentReleaseIds.length
      ? new Map((await releaseHeads(viewer, { releaseIds: currentReleaseIds })).map((h) => [h.id, h]))
      : new Map<number, ReleaseHead>();
  }
  const products = target ? await productsOfProjects(tasks.map((t) => (t.projectId == null ? null : Number(t.projectId))), c) : new Map<number, number>();

  const changes: Array<{ recordId: number; from: number | null; to: number | null }> = [];
  for (const task of tasks) {
    const recordId = Number(task.id);
    const now = current.get(recordId);
    if (now?.releaseId === (target?.id ?? null)) continue;
    const seen = now ? known.get(now.releaseId) : undefined;
    if (target) {
      if (task.projectId == null || products.get(Number(task.projectId)) !== target.productId) {
        throw httpError(400, tr('Задача «{v0}» не относится к проектам этого продукта', { v0: task.title }));
      }
      // Невидимый релиз не называем ни именем, ни номером, ни продуктом.
      if (now && !seen) throw httpError(409, tr('Задача «{v0}» уже в другом релизе', { v0: task.title }));
      const mayMove = opts.move === true
        || (opts.allowMoveFromReleaseId != null && now?.releaseId === opts.allowMoveFromReleaseId);
      if (now && seen && !now.viaBoard && !mayMove) {
        throw httpError(409, tr('Задача «{v0}» уже в релизе «{v1}»', { v0: task.title, v1: seen.name }));
      }
    } else if (!now || !seen) {
      // Отвечаем так же, как для задачи без релиза: отказ выдал бы закрытый релиз.
      continue;
    }
    if (now?.viaBoard) throw httpError(409, tr('Задача «{v0}» стоит на доске релиза «{v1}» — уберите её с доски или из вехи', { v0: task.title, v1: seen!.name }));
    changes.push({ recordId, from: now?.releaseId ?? null, to: target?.id ?? null });
  }
  if (!changes.length) return { changed: 0, changedIds: [] };

  const toClose = changes.filter((x) => x.from !== null);
  if (toClose.length) {
    await c.query(
      `UPDATE dev_release_tasks t SET removed_at = now(), removed_by = $2
         FROM unnest($3::bigint[], $4::bigint[]) AS x(record_id, release_id)
        WHERE t.account_id = $1 AND t.record_id = x.record_id AND t.release_id = x.release_id AND t.removed_at IS NULL`,
      [acc, viewer.userId, toClose.map((x) => x.recordId), toClose.map((x) => x.from)]);
  }
  if (target) {
    await c.query(
      `INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by)
       SELECT $1, $2, x, $3 FROM unnest($4::bigint[]) x
       ON CONFLICT (release_id, record_id) WHERE removed_at IS NULL DO NOTHING`,
      [acc, target.id, viewer.userId, changes.map((x) => x.recordId)]);
    // Причина — от последнего добавления: прежняя относилась к прошлому разу.
    if (running) {
      await c.query(
        `INSERT INTO dev_release_scope (account_id, release_id, record_id, reason, created_by)
         SELECT $1, $2, x, $3, $4 FROM unnest($5::bigint[]) x
         ON CONFLICT (release_id, record_id) DO UPDATE SET reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, created_at = now()`,
        [acc, target.id, reason, viewer.userId, changes.map((x) => x.recordId)]);
    }
  }
  if (!opts.skipTransferCount) {
    const transferred = changes
      .filter((x) => x.from !== null && x.to !== null && x.from !== x.to)
      .map((x) => x.recordId);
    if (transferred.length) {
      await incrementReleaseTransferCount(c, acc, transferred);
    }
  }
  await logReleaseChange(c, changes, viewer.userId);
  return { changed: changes.length, changedIds: changes.map((x) => x.recordId) };
}

/**
 * Поставить задачи в релиз (releaseId) или вынуть из него (null) — все или ни одной.
 * Нужно право менять каждую задачу, а релиз должен быть виден и не закрыт.
 * move — явный перенос из другого видимого релиза; без него занятая задача — отказ.
 * fromCard — добавляют из карточки релиза: у идущего там обязательна причина (решение владельца
 * от 13.12.2026). Из остальных мест причину не требуем — останется «причина не указана».
 */
export async function setTaskRelease(
  recordIds: readonly number[], releaseId: number | null, viewer: Viewer,
  opts: { move?: boolean; fromCard?: boolean; reason?: string | null } = {},
): Promise<{ changed: number }> {
  assertStaff(viewer);
  const ids = [...new Set(recordIds)].sort((a, b) => a - b);
  if (!ids.length || ids.length > MAX_RELEASE_TASKS) throw httpError(400, tr('За раз — от 1 до {v0} задач', { v0: MAX_RELEASE_TASKS }));
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) throw httpError(403, 'Недостаточно прав: редактирование задач запрещено');
    const acc = await accountId();
    const target = releaseId === null ? null : (await releaseHeads(viewer, { releaseIds: [releaseId] }))[0];
    if (target === undefined) throw httpError(404, 'Релиз не найден');
    if (target?.closedAt) throw httpError(409, 'Релиз уже закрыт');
    const readScope = await readScopeForRecords(viewer, ids);
    // Какие из нынешних релизов человек видит. Появится новый после этой проверки — считаем его закрытым.
    const before = await membershipsOf(ids);
    const known = new Map((await releaseHeads(viewer, { releaseIds: [...new Set(before.map((m) => m.releaseId))] })).map((h) => [h.id, h]));

    const { changed } = await tx((c) => applyTaskReleaseInTx(c, acc, ids, target, viewer, {
      move: opts.move,
      fromCard: opts.fromCard,
      reason: opts.reason,
      readScope,
      knownReleases: known,
    }));
    return { changed };
  });
}

/** Куда можно перенести незакрытое: другие незакрытые релизы того же продукта. */
export async function carryTargets(release: ReleaseHead, viewer: Viewer): Promise<ReleaseHead[]> {
  return (await releaseHeads(viewer, { productIds: [release.productId] }, { openOnly: true })).filter((r) => r.id !== release.id);
}

/**
 * Держит записи задач этих релизов — связанных, стоящих на доске и их подзадач — в порядке номеров.
 * Зовут после блокировки досок: у setTaskRelease тот же порядок «доски, затем задачи».
 * Состав читают следующим запросом: пока ждали, задачу могли перенести.
 */
export async function lockReleaseTasks(db: Db, boardIds: readonly number[]): Promise<void> {
  await db.query(
    `SELECT r.id FROM records r
      WHERE r.account_id = $1 AND r.id IN (
        SELECT t.record_id FROM dev_release_tasks t JOIN dev_releases rel ON rel.id = t.release_id
         WHERE rel.account_id = $1 AND rel.board_id = ANY($2::bigint[]) AND t.removed_at IS NULL
        UNION
        SELECT l.record_id FROM record_locations l JOIN dev_releases rel ON rel.board_id = l.board_id
         WHERE rel.account_id = $1 AND rel.board_id = ANY($2::bigint[])
        UNION
        SELECT sub.id FROM record_locations l JOIN dev_releases rel ON rel.board_id = l.board_id
          JOIN records sub ON sub.parent_id = l.record_id
         WHERE rel.account_id = $1 AND rel.board_id = ANY($2::bigint[]))
      ORDER BY r.id FOR UPDATE`, [await accountId(), [...boardIds]]);
}

/** Запомнить, из какого релиза задачи пришли. Запуск следующего релиза эту пометку не стирает. */
export async function markCarried(db: Db, fromReleaseId: number, toReleaseId: number, recordIds: readonly number[], actorId: number): Promise<void> {
  if (!recordIds.length) return;
  const acc = await accountId();
  await db.query(
    `INSERT INTO dev_release_scope (account_id, release_id, record_id, carried_from, created_by)
     SELECT $1, $2, x, $3, $4 FROM unnest($5::bigint[]) x
     ON CONFLICT (release_id, record_id) DO UPDATE SET carried_from = EXCLUDED.carried_from`,
    [acc, toReleaseId, fromReleaseId, actorId, [...recordIds]]);
  if (fromReleaseId !== toReleaseId) {
    await incrementReleaseTransferCount(db, acc, recordIds);
  }
}

/**
 * Веху закрыли, а её подзадача открыта: веха остаётся на закрытой доске, и подзадача осталась бы
 * в выпущенном релизе. Ставим её в следующий отдельной связью. Зовут после переноса карточек.
 */
export async function carryOrphanSubtasks(db: Db, fromReleaseId: number, toReleaseId: number, actorId: number): Promise<void> {
  const acc = await accountId();
  const rest = await compositionOf([{ id: fromReleaseId, closedAt: null }], acc, db);
  const { rows } = await db.query<{ record_id: string }>(
    `INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by)
     SELECT $1, $2, r.id, $3
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       JOIN records up ON up.id = r.parent_id
       JOIN record_locations l ON l.record_id = up.id
       JOIN dev_releases rel ON rel.id = $4 AND rel.board_id = l.board_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.id = ANY($5::bigint[]) AND r.deleted_at IS NULL AND ${RECORD_OPEN_SQL}
        AND NOT EXISTS (SELECT 1 FROM record_locations own WHERE own.record_id = r.id AND own.board_id = rel.board_id)
     ON CONFLICT (release_id, record_id) WHERE removed_at IS NULL DO NOTHING
     RETURNING record_id`, [acc, toReleaseId, actorId, fromReleaseId, rest.map((p) => p.recordId)]);
  const ids = rows.map((r) => Number(r.record_id));
  await markCarried(db, fromReleaseId, toReleaseId, ids, actorId);
  await logReleaseChange(db, ids.map((recordId) => ({ recordId, from: fromReleaseId, to: toReleaseId })), actorId);
}

/**
 * При закрытии релиза незакрытые задачи других проектов уходят в другой релиз или в
 * бэклог (null). Среди них могут быть невидимые закрывающему: их связи переносим
 * вместе с остальными, а сколько их — наружу не отдаём, поэтому и ответа здесь нет.
 * Сами задачи не меняются. Записи задач уже держит lockReleaseTasks.
 */
export async function carryLinkedTasks(db: Db, fromReleaseId: number, toReleaseId: number | null, actorId: number): Promise<void> {
  const acc = await accountId();
  const { rows } = await db.query<{ record_id: string }>(
    `UPDATE dev_release_tasks t SET removed_at = now(), removed_by = $3
      WHERE t.account_id = $1 AND t.release_id = $2 AND t.removed_at IS NULL
        AND t.record_id IN (
          SELECT r.id FROM records r LEFT JOIN statuses s ON s.id = r.status_id
           WHERE r.id IN (SELECT x.record_id FROM dev_release_tasks x WHERE x.release_id = $2 AND x.removed_at IS NULL)
             AND r.deleted_at IS NULL AND ${RECORD_OPEN_SQL})
      RETURNING t.record_id`, [acc, fromReleaseId, actorId]);
  if (!rows.length) return;
  const ids = rows.map((r) => Number(r.record_id));
  if (toReleaseId !== null) {
    await db.query(
      `INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by)
       SELECT $1, $2, x, $3 FROM unnest($4::bigint[]) x
       ON CONFLICT (release_id, record_id) WHERE removed_at IS NULL DO NOTHING`, [acc, toReleaseId, actorId, ids]);
    await markCarried(db, fromReleaseId, toReleaseId, ids, actorId);
  }
  await logReleaseChange(db, ids.map((recordId) => ({ recordId, from: fromReleaseId, to: toReleaseId })), actorId);
}

/**
 * Возврат досок из архива, до открытия. Пока релиз лежал в архиве, отметку «Сам продукт»
 * могли снять: открытого релиза у обычного проекта быть не должно.
 */
export async function assertReleasesReturnable(db: Db, boardIds: readonly number[]): Promise<void> {
  await holdProductsOfBoards(db, boardIds);
  const orphan = await db.query(
    `SELECT 1 FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
      WHERE rel.account_id = $1 AND b.id = ANY($2::bigint[])
        AND NOT EXISTS (SELECT 1 FROM project_code pc
                         WHERE pc.account_id = $1 AND pc.project_id = b.project_id AND pc.is_product_root)
      LIMIT 1`, [await accountId(), [...boardIds]]);
  if (orphan.rowCount) {
    throw httpError(409, 'Доска была релизом продукта, а её проект больше не отмечен «Сам продукт». Верните отметку в настройках проекта, затем верните доску');
  }
}

/**
 * Доски вернули из архива: пока они лежали там, их задачи могли добавить в другой
 * незакрытый релиз. Новая связь остаётся, прежняя закрывается.
 */
export async function dropStaleReleaseLinks(db: Db, boardIds: readonly number[]): Promise<void> {
  await lockReleaseTasks(db, boardIds);
  await db.query(
    `UPDATE dev_release_tasks t SET removed_at = now()
       FROM dev_releases own
      WHERE own.id = t.release_id AND own.board_id = ANY($2::bigint[]) AND t.account_id = $1 AND t.removed_at IS NULL
        AND EXISTS (SELECT 1 FROM dev_release_tasks o JOIN dev_releases rel ON rel.id = o.release_id JOIN boards b ON b.id = rel.board_id
                     WHERE o.record_id = t.record_id AND o.removed_at IS NULL AND o.release_id <> t.release_id
                       AND NOT (rel.board_id = ANY($2::bigint[])) AND ${RELEASE_OPEN_SQL})`,
    [await accountId(), [...boardIds]]);
}

/** Доску незакрытого релиза нельзя унести из продукта или сделать обычной: её состав потерял бы смысл. */
export async function assertReleaseBoardKept(
  boardId: number, patch: { projectId?: number | null; kind?: string },
): Promise<void> {
  if (patch.projectId === undefined && patch.kind === undefined) return;
  const row = (await pool.query<{ projectId: string | null }>(
    `SELECT b.project_id AS "projectId" FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
      WHERE rel.account_id = $1 AND rel.board_id = $2`, [await accountId(), boardId])).rows[0];
  if (!row) return;
  const moved = patch.projectId !== undefined && patch.projectId !== (row.projectId == null ? null : Number(row.projectId));
  if (moved || (patch.kind !== undefined && patch.kind !== 'milestones')) {
    throw httpError(409, 'Эта доска — релиз продукта: перенести её в другой проект или сменить вид нельзя');
  }
}

// --- Решения по незакрытым задачам при закрытии релиза (GitLab #427) ---

export type ReleaseCloseDecisionAction = 'next_release' | 'backlog' | 'drop';

export interface ReleaseCloseDecisionInput {
  recordId: number;
  action: ReleaseCloseDecisionAction;
  dropReason?: SprintDropReasonKey;
  dropNote?: string;
  targetReleaseId?: number | null;
  targetBoardId?: number | null;
  closeChildren?: boolean;
}

export interface ReleaseCloseDecisionRecord {
  recordId: number;
  title: string;
  action: ReleaseCloseDecisionAction;
  dropReason?: SprintDropReasonKey;
  dropNote?: string;
  targetReleaseId?: number | null;
  targetReleaseName?: string | null;
  targetBoardId?: number | null;
}

export interface ReleaseCloseDecisionsSummary {
  done: number;
  movedToNext: number;
  returnedToBacklog: number;
  dropped: number;
}

export interface ReleaseCloseDecisionsSnapshot {
  decisions: ReleaseCloseDecisionRecord[];
  summary: ReleaseCloseDecisionsSummary;
  closedAt: string;
  closedBy: number | null;
}

/** Проверить массив решений по задачам закрываемого релиза: без дублей и с причиной для «Не делаем». */
export function validateReleaseDecisions(
  input: readonly ReleaseCloseDecisionInput[] | undefined,
): Map<number, ReleaseCloseDecisionInput> {
  const byId = new Map<number, ReleaseCloseDecisionInput>();
  for (const d of input ?? []) {
    if (byId.has(d.recordId)) throw httpError(400, 'По одной задаче пришло два решения');
    if (d.action === 'drop') {
      const reason = sprintDropReasonByKey(d.dropReason);
      if (!reason) throw httpError(400, 'Укажите, почему задачу не делаем');
      const note = d.dropNote?.trim().slice(0, MAX_RELEASE_REASON);
      byId.set(d.recordId, {
        ...d,
        dropReason: reason.key,
        ...(note ? { dropNote: note } : { dropNote: undefined }),
      });
    } else {
      byId.set(d.recordId, d);
    }
  }
  return byId;
}

/** Права на отмену задач проверяются до транзакции, чтобы чужой отказ ничего не блокировал. */
export async function assertMayDropReleaseTasks(
  input: readonly ReleaseCloseDecisionInput[] | undefined,
  viewer: Viewer,
): Promise<void> {
  for (const d of input ?? []) {
    if (d.action === 'drop') await assertCanTriageRecord(d.recordId, viewer);
  }
}

/**
 * «Не делаем» при закрытии релиза: отменяет задачу с причиной по шаблону sprint-close
 * (статус cancelled + BACKLOG_ARCHIVE_KIND) и снимает её связь с закрываемым релизом.
 */
export async function dropTaskFromRelease(
  c: pg.PoolClient,
  acc: number,
  releaseId: number | null,
  releaseName: string,
  d: ReleaseCloseDecisionInput,
  actorId: number,
  viewer?: Viewer,
): Promise<void> {
  const row = (await c.query<{ statusKey: string | null; typeKey: string }>(
    `SELECT s.key AS "statusKey", ot.key AS "typeKey"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1 AND r.account_id = $2`,
    [d.recordId, acc],
  )).rows[0];
  if (row?.typeKey !== 'task') throw httpError(400, 'В архив уходят только задачи');
  const reason = sprintDropReasonByKey(d.dropReason) ?? sprintDropReasonByKey('other')!;
  const comment = `Не делаем — ${dropReasonText(reason.key, d.dropNote)}. Решено при закрытии релиза «${releaseName}»`;
  await settleOpenChildren(d.recordId, 'cancelled', viewer ?? null, {
    closeChildren: d.closeChildren === true,
    comment,
    client: c,
    actorId,
  });
  await setStatusInTransaction(c, d.recordId, 'cancelled', actorId, {
    role: viewer?.role,
    comment,
    resolution: reason.resolution,
  });
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', NULL, $3::jsonb)`,
    [d.recordId, actorId, JSON.stringify({ kind: BACKLOG_ARCHIVE_KIND, fromKey: row.statusKey })],
  );
  if (releaseId !== null) {
    await c.query(
      `UPDATE dev_release_tasks
          SET removed_at = now(), removed_by = $3
        WHERE account_id = $1 AND release_id = $2 AND record_id = $4 AND removed_at IS NULL`,
      [acc, releaseId, actorId, d.recordId],
    );
  }
}

/** Перенести выбранные связанные задачи релиза в другой релиз или отцепить в бэклог (null). */
export async function moveLinkedTasksOnReleaseClose(
  db: Db,
  acc: number,
  fromReleaseId: number,
  toReleaseId: number | null,
  recordIds: readonly number[],
  actorId: number,
): Promise<number[]> {
  if (!recordIds.length) return [];
  const { rows } = await db.query<{ record_id: string }>(
    `UPDATE dev_release_tasks t SET removed_at = now(), removed_by = $3
      WHERE t.account_id = $1 AND t.release_id = $2 AND t.removed_at IS NULL
        AND t.record_id = ANY($4::bigint[])
      RETURNING t.record_id`,
    [acc, fromReleaseId, actorId, [...recordIds]],
  );
  if (!rows.length) return [];
  const moved = rows.map((r) => Number(r.record_id));
  if (toReleaseId !== null) {
    await db.query(
      `INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by)
       SELECT $1, $2, x, $3 FROM unnest($4::bigint[]) x
       ON CONFLICT (release_id, record_id) WHERE removed_at IS NULL DO NOTHING`,
      [acc, toReleaseId, actorId, moved],
    );
    await markCarried(db, fromReleaseId, toReleaseId, moved, actorId);
  }
  await logReleaseChange(db, moved.map((recordId) => ({ recordId, from: fromReleaseId, to: toReleaseId })), actorId);
  return moved;
}

/** Прицепить открытую подзадачу вехи к следующему релизу отдельной связью (когда веха не переехала туда). */
export async function attachSubtaskToNextRelease(
  db: Db,
  acc: number,
  fromReleaseId: number,
  toReleaseId: number,
  recordIds: readonly number[],
  actorId: number,
): Promise<void> {
  if (!recordIds.length) return;
  const { rows } = await db.query<{ record_id: string }>(
    `INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by)
     SELECT $1, $2, x, $3 FROM unnest($4::bigint[]) x
     ON CONFLICT (release_id, record_id) WHERE removed_at IS NULL DO NOTHING
     RETURNING record_id`,
    [acc, toReleaseId, actorId, [...recordIds]],
  );
  const ids = rows.map((r) => Number(r.record_id));
  if (!ids.length) return;
  await markCarried(db, fromReleaseId, toReleaseId, ids, actorId);
  await logReleaseChange(db, ids.map((recordId) => ({ recordId, from: fromReleaseId, to: toReleaseId })), actorId);
}

/**
 * Убрать карточку с закрываемой доски релиза в бэклог: если у задачи уже есть другая
 * открытая доска — остаётся на ней; иначе ставим в бэклог первой открытой рабочей доски
 * проекта (если есть). Всегда пишем системную запись в ленту.
 */
export async function detachBoardCardToBacklog(
  c: pg.PoolClient,
  acc: number,
  boardId: number,
  boardName: string,
  taskId: number,
  actorId: number,
): Promise<void> {
  await c.query(
    `DELETE FROM record_locations
      WHERE record_id = $1 AND board_id = $2 AND account_id = $3`,
    [taskId, boardId, acc],
  );

  const remaining = (await c.query<{ id: string; isPrimary: boolean }>(
    `SELECT l.id, l.is_primary AS "isPrimary"
       FROM record_locations l
       JOIN boards b ON b.id = l.board_id AND b.account_id = l.account_id
      WHERE l.account_id = $1 AND l.record_id = $2 AND b.archived_at IS NULL AND b.closed_at IS NULL
      ORDER BY l.is_primary DESC, l.id ASC`,
    [acc, taskId],
  )).rows;

  if (remaining.length > 0) {
    if (!remaining.some((r) => r.isPrimary)) {
      // Снять признак главного с архивных/закрытых досок до назначения нового главного места.
      await c.query(
        `UPDATE record_locations SET is_primary = false
          WHERE account_id = $1 AND record_id = $2 AND is_primary`,
        [acc, taskId],
      );
      await c.query(`UPDATE record_locations SET is_primary = true WHERE id = $1`, [Number(remaining[0]!.id)]);
    }
  } else {
    // Нет другой открытой доски — пробуем поставить в колонку бэклога рабочей доски того же проекта.
    const proj = (await c.query<{ projectId: string | null }>(
      `SELECT ${TASK_PROJECT_SQL} AS "projectId" FROM records r WHERE r.id = $1 AND r.account_id = $2`,
      [taskId, acc],
    )).rows[0];
    const projId = proj?.projectId == null ? null : Number(proj.projectId);
    if (projId !== null) {
      const backlogBoard = (await c.query<{ boardId: string; columnId: string }>(
        `WITH wb AS (
           SELECT b.id, b.kind, b.position FROM boards b
            WHERE b.account_id = $1 AND b.project_id = $2 AND b.id <> $3
              AND b.archived_at IS NULL AND b.closed_at IS NULL AND b.kind IN ('standard', 'backlog')
         ), col AS (${boardColumnsCte('SELECT id FROM wb')})
         SELECT bc.board_id AS "boardId", bc.id AS "columnId"
           FROM col
           JOIN board_columns bc ON bc.id = col.id
           JOIN wb ON wb.id = bc.board_id
          WHERE col.is_backlog
          ORDER BY (wb.kind = 'backlog') DESC, wb.position, wb.id, bc.position, bc.id
          LIMIT 1`,
        [acc, projId, boardId],
      )).rows[0];
      if (backlogBoard) {
        // Снять признак главного места с закрытых/архивных досок (уникальный индекс record_locations_primary_idx).
        await c.query(
          `UPDATE record_locations SET is_primary = false
            WHERE account_id = $1 AND record_id = $2 AND is_primary`,
          [acc, taskId],
        );
        await c.query(
          `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
           VALUES ($1, $2, $3, $4, 0, true)
           ON CONFLICT (record_id, board_id)
           DO UPDATE SET column_id = EXCLUDED.column_id, is_primary = true`,
          [acc, taskId, Number(backlogBoard.boardId), Number(backlogBoard.columnId)],
        );
      }
    }
  }

  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [
      taskId,
      actorId,
      `возвращена в бэклог при закрытии релиза «${boardName}»`,
      JSON.stringify({ kind: 'release_close_backlog', fromBoardId: boardId, fromBoardName: boardName }),
    ],
  );
}

/** Разобрать и нормализовать сохранённый в JSONB снимок решений закрытия релиза. */
export function normalizeCloseDecisionsSnapshot(raw: unknown): ReleaseCloseDecisionsSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawList = Array.isArray(obj.decisions) ? obj.decisions : [];
  const decisions: ReleaseCloseDecisionRecord[] = rawList.flatMap((entry): ReleaseCloseDecisionRecord[] => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const d = entry as Record<string, unknown>;
    const recordId = Number(d.recordId);
    if (!Number.isSafeInteger(recordId) || recordId <= 0) return [];
    const action = d.action;
    if (action !== 'next_release' && action !== 'backlog' && action !== 'drop') return [];
    const title = typeof d.title === 'string' ? d.title : `#${recordId}`;
    const dropReason = action === 'drop' ? sprintDropReasonByKey(d.dropReason)?.key : undefined;
    const dropNote = action === 'drop' && typeof d.dropNote === 'string' && d.dropNote.trim() ? d.dropNote.trim() : undefined;
    const targetReleaseId = typeof d.targetReleaseId === 'number' && Number.isSafeInteger(d.targetReleaseId)
      ? d.targetReleaseId : null;
    const targetReleaseName = typeof d.targetReleaseName === 'string' && d.targetReleaseName.trim()
      ? d.targetReleaseName.trim() : null;
    const targetBoardId = typeof d.targetBoardId === 'number' && Number.isSafeInteger(d.targetBoardId)
      ? d.targetBoardId : null;
    return [{
      recordId,
      title,
      action,
      ...(dropReason ? { dropReason } : {}),
      ...(dropNote ? { dropNote } : {}),
      ...(targetReleaseId != null ? { targetReleaseId } : {}),
      ...(targetReleaseName != null ? { targetReleaseName } : {}),
      ...(targetBoardId != null ? { targetBoardId } : {}),
    }];
  });
  const rawSummary = (obj.summary && typeof obj.summary === 'object' && !Array.isArray(obj.summary))
    ? obj.summary as Record<string, unknown>
    : {};
  const num = (v: unknown, fallback: number): number =>
    (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : fallback);
  const summary: ReleaseCloseDecisionsSummary = {
    done: num(rawSummary.done, 0),
    movedToNext: num(rawSummary.movedToNext, decisions.filter((x) => x.action === 'next_release').length),
    returnedToBacklog: num(rawSummary.returnedToBacklog, decisions.filter((x) => x.action === 'backlog').length),
    dropped: num(rawSummary.dropped, decisions.filter((x) => x.action === 'drop').length),
  };
  return {
    decisions,
    summary,
    closedAt: typeof obj.closedAt === 'string' ? obj.closedAt : new Date().toISOString(),
    closedBy: typeof obj.closedBy === 'number' && Number.isSafeInteger(obj.closedBy) ? obj.closedBy : null,
  };
}
