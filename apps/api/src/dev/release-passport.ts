// Паспорт релиза продукта, его состояние, запуск и «что изменилось после старта» (GitLab #392).
//
// Состояние не хранится, а выводится из дат релиза и закрытия его доски. Состав по-прежнему
// читает product-releases.ts; снимок (dev_release_scope) только помнит, каким он был на старте.
//
// Снимок полный: в нём и задачи, которых запускающий не видит. Поэтому наружу из него
// выходят лишь числа, посчитанные правами того, кто смотрит.
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { NOT_DUPLICATE_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { assertBoardManage } from './boards.js';
import { httpError } from './intake-common.js';
import {
  lockReleaseTasks,
  normalizeCloseDecisionsSnapshot,
  type ReleaseCloseDecisionsSnapshot,
} from './product-release-actions.js';
import { compositionOf, readFoundInReleaseBugs, readReleases, releaseHeads, type ProductRelease, type ReleaseFoundBug } from './product-releases.js';
import { holdProductsOfBoards, productGaps } from './products.js';
import { readScopeForRecords } from './project-access.js';
import { forecastReleases, type ReleaseForecast } from './release-forecast.js';
import { USER_NAME } from './wiki-page-access.js';
import { estimateSql } from './estimate-sql.js';
import {
  readReleaseCrossProjectBlockers,
  type ReleaseCrossProjectBlockerRisk,
} from './cross-project-blockers.js';

export const MAX_RELEASE_TEXT = 2_000;

/** Закрыть можно только запущенный релиз (решение владельца от 13.12.2026). */
export function assertReleaseStarted(row: Pick<ReleaseRow, 'startedAt'>): void {
  if (!row.startedAt) throw httpError(409, 'Закрыть можно только запущенный релиз. Сначала запустите его, а ненужный — уберите в архив вместе с доской');
}

/** Черновик → планируется → в работе → выпущен; «в архиве» — доску убрали, не выпустив релиз. */
export type ReleaseState = 'draft' | 'planned' | 'active' | 'released' | 'archived';
export type ReleaseField = 'why' | 'audience' | 'success' | 'version' | 'due' | 'owner';
export interface ReleaseMissing { key: ReleaseField | 'product'; text: string }

/** Обязательное для запуска — то, что хранится у самого релиза и его доски. */
export interface ReleaseFacts {
  why: string | null;
  audience: string | null;
  success: string | null;
  version: string | null;
  endsOn: string | null;
  /** Ответственный и работает ли он: уволенный за релиз не отвечает. */
  ownerId: number | null;
  ownerActive: boolean;
}

const FIELD_TEXT: Record<ReleaseField, string> = {
  why: '«Зачем»', audience: '«Для кого»', success: '«Как поймём»',
  version: 'версия', due: 'срок', owner: 'ответственный',
};

export function missingFields(f: ReleaseFacts): ReleaseField[] {
  const has: Record<ReleaseField, boolean> = {
    why: !!f.why?.trim(), audience: !!f.audience?.trim(), success: !!f.success?.trim(),
    version: !!f.version?.trim(), due: f.endsOn !== null, owner: f.ownerId !== null && f.ownerActive,
  };
  return (Object.keys(has) as ReleaseField[]).filter((key) => !has[key]);
}

/** Чего не хватает для запуска. О задачах и проектах здесь ничего: часть их запускающему может быть не видна. */
export function releaseMissing(f: ReleaseFacts, gaps: readonly string[]): ReleaseMissing[] {
  return [
    ...missingFields(f).map((key) => ({ key, text: FIELD_TEXT[key] })),
    ...(gaps.length ? [{ key: 'product' as const, text: `у продукта — ${gaps.join(', ')}` }] : []),
  ];
}

const incomplete = (lead: string, texts: readonly string[]): Error =>
  Object.assign(httpError(400, `${lead}: ${texts.join(', ')}`), { code: 'release_incomplete' });

/**
 * Правка запущенного релиза: заполненное обязательное стереть нельзя. Ответственный мог уйти
 * из компании уже после запуска — это не мешает править остальное.
 */
export function assertReleaseNotEmptied(before: ReleaseFacts, after: ReleaseFacts): void {
  const was = new Set(missingFields(before));
  const lost = missingFields(after).filter((key) => !was.has(key));
  if (lost.length) throw incomplete('У запущенного релиза нельзя стереть', lost.map((key) => FIELD_TEXT[key]));
}

export function releaseState(r: { startedAt: unknown; releasedAt: unknown; closedAt: unknown }, missing: readonly unknown[]): ReleaseState {
  if (r.releasedAt) return 'released';
  if (r.closedAt) return 'archived';
  if (r.startedAt) return 'active';
  return missing.length ? 'draft' : 'planned';
}

export interface ReleaseRow extends ReleaseFacts {
  id: number;
  ownerName: string | null;
  startedAt: Date | null;
  releasedAt: Date | null;
  closeDecisions: unknown;
}

/** Паспорта релизов по доскам без проверки прав. Доски без релиза в ответе нет. */
export async function releaseRowsOf(db: Db, boardIds: readonly number[]): Promise<Map<number, ReleaseRow>> {
  if (!boardIds.length) return new Map();
  const { rows } = await db.query<Omit<ReleaseRow, 'id' | 'ownerId'> & { id: string; boardId: string; ownerId: string | null }>(
    `SELECT rel.id, rel.board_id AS "boardId", rel.why, rel.audience, rel.success, rel.version, to_char(b.ends_on, 'YYYY-MM-DD') AS "endsOn",
            rel.owner_id AS "ownerId", ${USER_NAME} AS "ownerName", COALESCE(u.status = 'active' AND u.is_staff, false) AS "ownerActive",
            rel.started_at AS "startedAt", rel.released_at AS "releasedAt", rel.close_decisions AS "closeDecisions"
       FROM dev_releases rel JOIN boards b ON b.id = rel.board_id
       LEFT JOIN users u ON u.id = rel.owner_id
      WHERE rel.account_id = $1 AND rel.board_id = ANY($2::bigint[])`, [await accountId(), [...boardIds]]);
  return new Map(rows.map(({ boardId, ...row }) => [
    Number(boardId), { ...row, id: Number(row.id), ownerId: row.ownerId == null ? null : Number(row.ownerId) },
  ]));
}

/** Паспорт релиза доски без проверки прав; null — доска не релиз. */
export async function releaseRowOf(db: Db, boardId: number): Promise<ReleaseRow | null> {
  return (await releaseRowsOf(db, [boardId])).get(boardId) ?? null;
}

export async function assertReleaseOwner(db: Db, ownerId: number): Promise<void> {
  const ok = await db.query(
    `SELECT 1 FROM users WHERE id = $1 AND account_id = $2 AND status = 'active' AND is_staff`, [ownerId, await accountId()]);
  if (!ok.rowCount) throw httpError(400, 'Отвечать за релиз может только работающий сотрудник');
}

/** Отказ управлять доской; null — вправе. Невидимая доска остаётся 404. */
export async function boardManageRefusal(boardId: number, viewer: Viewer): Promise<Error | null> {
  try {
    await assertBoardManage(boardId, viewer);
    return null;
  } catch (e) {
    if (e instanceof Error && (e as { status?: number }).status === 403) return e;
    throw e;
  }
}

/**
 * Менять паспорт, запускать и закрывать релиз вправе тот, кто управляет доской, и нынешний ответственный
 * за релиз (решение владельца от 13.12.2026). Видит ли он продукт, проверяют до этого. Зовут,
 * держа доску: ответственного меняют под той же блокировкой, бывший уже не пройдёт.
 */
export function assertMayRunRelease(refusal: Error | null, row: Pick<ReleaseRow, 'ownerId' | 'ownerActive'> | null, viewer: Viewer): void {
  if (!refusal) return;
  if (!row) throw refusal;
  if (viewer.isStaff === false || !row.ownerActive || row.ownerId !== viewer.userId) {
    throw httpError(403, 'Менять, запускать и закрывать релиз может его ответственный или тот, кто управляет доской');
  }
}

/**
 * Срок запущенного релиза стирают не только в карточке, но и правкой самой доски. Сначала
 * держим доску и лишь затем читаем: одновременный запуск либо уже виден, либо нас дождётся.
 */
export async function assertReleaseDueKept(db: Db, boardId: number): Promise<void> {
  await db.query('SELECT 1 FROM boards WHERE id = $1 AND account_id = $2 FOR UPDATE', [boardId, await accountId()]);
  const row = await releaseRowOf(db, boardId);
  if (row?.startedAt) assertReleaseNotEmptied(row, { ...row, endsOn: null });
}

/**
 * Запустить релиз: запомнить состав и оценки на старте. Повторный запуск ничего не меняет,
 * а второй одновременный ждёт доску и видит релиз уже запущенным — снимок всегда один.
 */
export async function startRelease(boardId: number, viewer: Viewer): Promise<void> {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
  const refusal = await boardManageRefusal(boardId, viewer);
  const head = (await releaseHeads(viewer, { boardIds: [boardId] }))[0];
  if (!head) throw httpError(404, 'Релиз не найден');
  const acc = await accountId();
  await tx(async (c) => {
    await holdProductsOfBoards(c, [boardId]);
    const board = (await c.query<{ closedAt: Date | null }>(
      `SELECT closed_at AS "closedAt" FROM boards WHERE id = $1 AND account_id = $2 AND archived_at IS NULL FOR UPDATE`,
      [boardId, acc])).rows[0];
    const row = board ? await releaseRowOf(c, boardId) : null;
    if (!board || !row) throw httpError(404, 'Релиз не найден');
    assertMayRunRelease(refusal, row, viewer);
    if (board.closedAt) throw httpError(409, 'Релиз уже закрыт');
    if (row.startedAt) return;
    const missing = releaseMissing(row, await productGaps(head.productId, c));
    if (missing.length) throw incomplete('Чтобы запустить релиз, заполните', missing.map((m) => m.text));

    // Задачи держим до чтения состава: перенос в другой релиз либо уже записан, либо нас дождётся.
    await lockReleaseTasks(c, [boardId]);
    const pairs = await compositionOf([{ id: row.id, closedAt: null }], acc, c);
    // Оценку берём, только если это число: нечитаемое значение не должно сорвать запуск.
    await c.query(
      `INSERT INTO dev_release_scope (account_id, release_id, record_id, planned, estimate, created_by)
       SELECT $1, $2, r.id, true,
              ${estimateSql()}, $3
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
        WHERE r.account_id = $1 AND r.id = ANY($4::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL}
       ON CONFLICT (release_id, record_id) DO UPDATE SET planned = true, estimate = EXCLUDED.estimate`,
      [acc, row.id, viewer.userId, pairs.map((p) => p.recordId)]);
    await c.query('UPDATE dev_releases SET started_at = now(), started_by = $2, updated_at = now() WHERE id = $1', [row.id, viewer.userId]);
  });
}

/** Видимых человеку задач: на старте, добавлено и ушло. Сейчас в релизе — planned + added − removed. */
export interface ReleaseChanges { planned: number; added: number; removed: number }

/**
 * Чем нынешний состав отличается от снимка — по доступным человеку задачам. Ушедшей считается
 * и удалённая задача, и ставшая дублем: в доле готовности их больше нет.
 */
async function releaseChanges(viewer: Viewer, releaseId: number): Promise<ReleaseChanges> {
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const now = new Set((await compositionOf([{ id: releaseId, closedAt: null }], acc)).map((p) => p.recordId));
    const planned = new Set((await pool.query<{ id: string }>(
      'SELECT record_id AS id FROM dev_release_scope WHERE account_id = $1 AND release_id = $2 AND planned', [acc, releaseId],
    )).rows.map((r) => Number(r.id)));
    const ids = [...new Set([...now, ...planned])];
    const params: unknown[] = [acc, ids];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
    const { rows } = await pool.query<{ id: string; counted: boolean }>(
      `SELECT r.id, (r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL}) AS counted
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) ${scope}`, params);
    const out: ReleaseChanges = { planned: 0, added: 0, removed: 0 };
    for (const row of rows) {
      const id = Number(row.id);
      const inside = row.counted === true && now.has(id);
      if (planned.has(id)) out.planned += 1;
      if (inside && !planned.has(id)) out.added += 1;
      if (!inside && planned.has(id)) out.removed += 1;
    }
    return out;
  });
}

/** Отфильтровать сохранённый снимок решений закрытия по правам смотрящего: чужие задачи и релизы не утекают. */
async function sanitizeCloseDecisions(
  viewer: Viewer,
  raw: unknown,
  visibleDoneCount: number,
): Promise<ReleaseCloseDecisionsSnapshot | null> {
  const snapshot = normalizeCloseDecisionsSnapshot(raw);
  if (!snapshot) return null;
  if (!snapshot.decisions.length) {
    return {
      ...snapshot,
      summary: { ...snapshot.summary, done: visibleDoneCount },
    };
  }
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const recordIds = [...new Set(snapshot.decisions.map((d) => d.recordId))];
    const targetRelIds = [...new Set(snapshot.decisions.flatMap((d) => (d.targetReleaseId != null ? [d.targetReleaseId] : [])))];
    const params: unknown[] = [acc, recordIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
    const [{ rows: readableRows }, visibleTargets] = await Promise.all([
      pool.query<{ id: string }>(
        `SELECT r.id FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) ${scope}`,
        params,
      ),
      targetRelIds.length ? releaseHeads(viewer, { releaseIds: targetRelIds }) : Promise.resolve([]),
    ]);
    const readable = new Set(readableRows.map((r) => Number(r.id)));
    const targetMap = new Map(visibleTargets.map((h) => [h.id, h]));

    const visibleDecisions = snapshot.decisions
      .filter((d) => readable.has(d.recordId))
      .map((d) => {
        if (d.action !== 'next_release' || d.targetReleaseId == null) return d;
        const rel = targetMap.get(d.targetReleaseId);
        if (rel) {
          return {
            ...d,
            targetReleaseName: rel.version ? `${rel.name} · ${rel.version}` : rel.name,
          };
        }
        return { ...d, targetReleaseId: null, targetReleaseName: null };
      });

    return {
      decisions: visibleDecisions,
      summary: {
        done: visibleDoneCount,
        movedToNext: visibleDecisions.filter((x) => x.action === 'next_release').length,
        returnedToBacklog: visibleDecisions.filter((x) => x.action === 'backlog').length,
        dropped: visibleDecisions.filter((x) => x.action === 'drop').length,
      },
      closedAt: snapshot.closedAt,
      closedBy: snapshot.closedBy,
    };
  });
}

/** Карточка релиза: доли готовности, паспорт, состояние и изменения после старта. */
export interface ReleaseCard extends ProductRelease {
  state: ReleaseState;
  why: string | null;
  audience: string | null;
  success: string | null;
  owner: { id: number; name: string; active: boolean } | null;
  startedAt: string | null;
  releasedAt: string | null;
  /** Чего не хватает для запуска; у запущенного — что пропало уже после него. */
  missing: ReleaseMissing[];
  /** null — релиз не запущен или уже закрыт: при закрытии незаконченное уходит из состава, это не изменение плана. */
  changes: ReleaseChanges | null;
  /** Когда закончим при нынешнем темпе продукта; null — релиз не в работе или пуст. */
  forecast: ReleaseForecast | null;
  /** Вправе ли смотрящий менять паспорт, запускать и закрывать: управляет доской или отвечает за релиз. */
  canRun: boolean;
  /** Неизменяемый снимок решений по незакрытым задачам при закрытии релиза (#427). */
  closeDecisions?: ReleaseCloseDecisionsSnapshot | null;
  /** Баги, найденные в этом релизе (`data->>'brokenInReleaseId' = release.id`, #416). */
  foundInRelease?: ReleaseFoundBug[];
  /** Открытые кросс-проектные блокеры задач релиза (с RBAC-маскировкой закрытых проектов, #432). */
  crossProjectBlockers?: ReleaseCrossProjectBlockerRisk[];
}

/** null — доска не релиз или человек его не видит. */
export async function readReleaseCard(viewer: Viewer, boardId: number): Promise<ReleaseCard | null> {
  const release = (await readReleases(viewer, { boardIds: [boardId] }))[0];
  const row = release ? await releaseRowOf(pool, boardId) : null;
  if (!release || !row) return null;
  const missing = release.closedAt ? [] : releaseMissing(row, await productGaps(release.productId));
  const refusal = await boardManageRefusal(boardId, viewer);
  const state = releaseState({ ...row, closedAt: release.closedAt }, missing);
  const crossBlockersRes = release.closedAt ? null : await readReleaseCrossProjectBlockers(viewer, boardId);
  return {
    ...release, state, missing,
    canRun: !refusal || (row.ownerActive && row.ownerId === viewer.userId),
    why: row.why, audience: row.audience, success: row.success,
    owner: row.ownerId === null ? null : { id: row.ownerId, name: row.ownerName ?? '', active: row.ownerActive },
    startedAt: row.startedAt ? new Date(row.startedAt).toISOString() : null,
    releasedAt: row.releasedAt ? new Date(row.releasedAt).toISOString() : null,
    changes: state === 'active' ? await releaseChanges(viewer, release.id) : null,
    forecast: state === 'active' ? (await forecastReleases(viewer, [release])).get(release.id) ?? null : null,
    closeDecisions: state === 'released' ? await sanitizeCloseDecisions(viewer, row.closeDecisions, release.closed) : null,
    foundInRelease: await readFoundInReleaseBugs(viewer, release.id),
    crossProjectBlockers: crossBlockersRes?.items ?? [],
  };
}
