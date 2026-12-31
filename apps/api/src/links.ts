// Связи записей (record_links): зависимости/блокировки/связи для Gantt и карточки.
// record_links не имеет account_id — изоляция через RLS родителя records (соединения
// к records автоматически скоупятся аккаунтом). Дополнительно проверяем видимость
// записей актору (recordVisibleTo) — как у комментариев/перемещения.

import { pool, tx, type Db } from './db.js';
import {
  acquireBlockingGraphLock,
  BLOCKING_CYCLE_ERROR,
  blockingEdge,
  hasBlockingCycle,
  hasBlockingPathInTx,
  isBlockingLinkKind,
  transferBlockingLinksInTx,
  type BlockingLinkKind,
} from './blocking-links.js';
import { assertMayChangeTask, isRecordAuditor, recordVisibleTo, type Viewer } from './records.js';
import { OBSERVER_READ_ONLY } from './record-rights.js';
import { can } from './permissions.js';
import { assertMayHandleTicket } from './helpdesk/rights.js';
import { accountId } from './metamodel.js';
import { readScopeOf } from './dev/project-access.js';
import { RECORD_OPEN_SQL } from './record-open.js';
import { recordReadScopeSql, withRecordActor } from './records/scope.js';
import { t } from '@avateam/shared';

/** Допустимые виды связи: связана / зависит от / блокирует / дубль (from=дубль → to=оригинал). */
export const LINK_KINDS = ['rel', 'depends', 'blocks', 'duplicate'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export {
  acquireBlockingGraphLock,
  BLOCKING_CYCLE_ERROR,
  blockingEdge,
  hasBlockingCycle,
  hasBlockingPathInTx,
  isBlockingLinkKind,
  transferBlockingLinksInTx,
  type BlockingLinkKind,
};

async function insertBlockingLinkInTx(
  c: Db,
  fromId: number,
  toId: number,
  kind: BlockingLinkKind,
): Promise<void> {
  if (fromId === toId) throw Object.assign(new Error('Нельзя связать запись саму с собой'), { status: 400 });
  await acquireBlockingGraphLock(c);
  const alive = await c.query<{ id: number }>(
    `SELECT id FROM records WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`,
    [[fromId, toId]],
  );
  if (alive.rows.length !== 2) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  const { blockerId, blockedId } = blockingEdge(fromId, toId, kind);
  if (await hasBlockingPathInTx(c, blockedId, blockerId)) {
    throw Object.assign(new Error(BLOCKING_CYCLE_ERROR), { status: 400, code: 'blocking_cycle' });
  }
  await c.query(
    `INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,$3)
     ON CONFLICT (from_id, to_id, kind) DO NOTHING`,
    [fromId, toId, kind],
  );
}

/** Снимок существующих связей 'duplicate', касающихся пары (fromId, toId). */
export interface DuplicateLinkState {
  /** Текущий оригинал записи fromId (если она уже отмечена как дубль). */
  existingOriginalOfFrom: number | null;
  /** Текущий оригинал целевой записи toId (если цель сама является дублем). */
  originalOfTarget: number | null;
  /** Любой дубль, уже ссылающийся на fromId как на оригинал. */
  incomingDuplicateOfFrom: number | null;
}

export type DuplicateValidationResult =
  | { ok: true; alreadyExists: boolean }
  | { ok: false; status: 400; error: string };

/**
 * Чистая проверка инвариантов связи 'duplicate' (GitLab #316):
 *   • направление: fromId (дубль) → toId (оригинал);
 *   • запрещён self-link (A → A);
 *   • запрещены циклы (A → B при B → A) и цепочки «дубль дубля» (A → B → C);
 *   • у дубля может быть не более одного оригинала;
 *   • повтор той же пары (A → B) идемпотентен.
 */
export function checkDuplicateLinkInvariants(
  fromId: number,
  toId: number,
  state: DuplicateLinkState,
): DuplicateValidationResult {
  if (fromId === toId) {
    return { ok: false, status: 400, error: 'Нельзя связать запись саму с собой' };
  }
  if (state.existingOriginalOfFrom != null) {
    if (state.existingOriginalOfFrom === toId) {
      return { ok: true, alreadyExists: true };
    }
    return {
      ok: false,
      status: 400,
      error: `Запись #${fromId} уже отмечена как дубль записи #${state.existingOriginalOfFrom}. У дубля может быть только один оригинал.`,
    };
  }
  if (state.originalOfTarget != null) {
    if (state.originalOfTarget === fromId) {
      return {
        ok: false,
        status: 400,
        error: `Нельзя создать цикл дублей: запись #${toId} уже отмечена как дубль записи #${fromId}.`,
      };
    }
    return {
      ok: false,
      status: 400,
      error: `Нельзя указать дубль как оригинал: запись #${toId} сама является дублем записи #${state.originalOfTarget}. Свяжите с оригиналом #${state.originalOfTarget}.`,
    };
  }
  if (state.incomingDuplicateOfFrom != null) {
    if (state.incomingDuplicateOfFrom === toId) {
      return {
        ok: false,
        status: 400,
        error: `Нельзя создать цикл дублей: запись #${toId} уже отмечена как дубль записи #${fromId}.`,
      };
    }
    return {
      ok: false,
      status: 400,
      error: `Запись #${fromId} уже является оригиналом для дубля #${state.incomingDuplicateOfFrom}. Сначала перепривяжите её дубли к #${toId}.`,
    };
  }
  return { ok: true, alreadyExists: false };
}

async function insertDuplicateLinkInTx(c: Db, fromId: number, toId: number): Promise<{ created: boolean }> {
  if (fromId === toId) throw Object.assign(new Error('Нельзя связать запись саму с собой'), { status: 400 });
  // Блокируем обе записи в возрастающем порядке id — защита от гонки и deadlock.
  const locked = await c.query<{ key: string }>(
    `SELECT ot.key FROM records r JOIN object_types ot ON ot.id=r.object_type_id
      WHERE r.id = ANY($1::bigint[]) ORDER BY r.id FOR UPDATE OF r`,
    [[Math.min(fromId, toId), Math.max(fromId, toId)]],
  );
  if (locked.rows.some((r) => r.key === 'goal')) {
    throw Object.assign(new Error('Квартальные цели нельзя пометить дублями'), { status: 400 });
  }
  const { rows } = await c.query<{ fromId: number; toId: number }>(
    `SELECT from_id AS "fromId", to_id AS "toId"
       FROM record_links
      WHERE kind = 'duplicate'
        AND (from_id = $1 OR from_id = $2 OR to_id = $1)
      ORDER BY id`,
    [fromId, toId],
  );
  const state: DuplicateLinkState = {
    existingOriginalOfFrom: rows.find((r) => Number(r.fromId) === fromId)?.toId ?? null,
    originalOfTarget: rows.find((r) => Number(r.fromId) === toId)?.toId ?? null,
    incomingDuplicateOfFrom: rows.find((r) => Number(r.toId) === fromId)?.fromId ?? null,
  };
  const verdict = checkDuplicateLinkInvariants(fromId, toId, {
    existingOriginalOfFrom: state.existingOriginalOfFrom == null ? null : Number(state.existingOriginalOfFrom),
    originalOfTarget: state.originalOfTarget == null ? null : Number(state.originalOfTarget),
    incomingDuplicateOfFrom: state.incomingDuplicateOfFrom == null ? null : Number(state.incomingDuplicateOfFrom),
  });
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
  if (verdict.alreadyExists) return { created: false };

  try {
    const res = await c.query(
      `INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, 'duplicate')
       ON CONFLICT (from_id, to_id, kind) DO NOTHING`,
      [fromId, toId],
    );
    return { created: (res.rowCount ?? 0) > 0 };
  } catch (e) {
    if ((e as { code?: string }).code === '23505') {
      throw Object.assign(
        new Error(t('Запись #{v0} уже отмечена как дубль другой записи. У дубля может быть только один оригинал.', { v0: fromId })),
        { status: 400 },
      );
    }
    throw e;
  }
}

/**
 * Системная привязка дубля (backfill / синхронизация): те же инварианты, что в addLink,
 * без проверки пользовательского viewer. Направление: fromId (дубль) → toId (оригинал).
 */
export async function linkDuplicateRecord(fromId: number, toId: number): Promise<{ created: boolean }> {
  if (fromId === toId) throw Object.assign(new Error('Нельзя связать запись саму с собой'), { status: 400 });
  return tx((c) => insertDuplicateLinkInTx(c, fromId, toId));
}

/** Вернуть оригинал записи, если она сама отмечена как 'duplicate' (иначе саму запись). */
export async function resolveOriginalRecordId(recordId: number, db: Db = pool): Promise<number> {
  const row = (await db.query<{ toId: number }>(
    `SELECT to_id AS "toId" FROM record_links WHERE from_id = $1 AND kind = 'duplicate' LIMIT 1`,
    [recordId],
  )).rows[0];
  return row ? Number(row.toId) : recordId;
}

export interface RecordLink {
  /** Отрицательный id — производная связь (контрагент/проект/родитель), её нельзя удалить. */
  id: number;
  fromId: number;
  toId: number;
  kind: LinkKind;
  otherId: number;
  dir: 'out' | 'in';
  otherTitle: string;
  otherTypeKey: string;
  /** Название типа («Задача», «Сделка»): ключ «task» человеку ничего не говорит. */
  otherTypeName?: string | null;
  otherStatusKey: string | null;
  otherStatusName: string | null;
  /** Открыта ли явно связанная запись с учётом статуса и дублей. */
  otherOpen?: boolean;
  /** Подпись производной связи: «контрагент», «проект», «родитель». Пусто у обычных. */
  derivedAs?: string;
}

function assertVisible(ok: boolean): void {
  if (!ok) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
}

/**
 * Связь меняет обе записи: она видна во вкладке «Связи» и источника, и цели,
 * а также влияет на блокировку закрытия и учёт дублей в воронке (#129, #513).
 * Проверяем видимость (сначала — чтобы не раскрывать 403 по скрытой записи),
 * затем запрет наблюдателя, право редактирования типа (`can(..., 'edit')`,
 * включая кастомные роли прав), право менять задачу и право вести обращение.
 */
async function assertCanEditLinkEndpoints(
  ids: readonly number[],
  viewer: Viewer,
  opts?: { notFoundMessage?: string },
): Promise<void> {
  if (viewer.isStaff === false) {
    throw Object.assign(new Error(t('Доступно сотрудникам')), { status: 403 });
  }
  const notFoundMsg = opts?.notFoundMessage ?? t('Запись не найдена');
  for (const id of ids) {
    if (!(await recordVisibleTo(id, viewer))) {
      throw Object.assign(new Error(notFoundMsg), { status: 404 });
    }
  }
  for (const id of ids) {
    if (await isRecordAuditor(id, viewer.userId)) {
      throw Object.assign(new Error(OBSERVER_READ_ONLY), { status: 403 });
    }
  }
  const typeRows = (await pool.query<{ id: number; key: string }>(
    `SELECT r.id, ot.key
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = ANY($1::bigint[]) AND r.deleted_at IS NULL`,
    [ids],
  )).rows;
  const typeById = new Map(typeRows.map((row) => [Number(row.id), row.key]));
  for (const id of ids) {
    const typeKey = typeById.get(id);
    if (!typeKey) throw Object.assign(new Error(notFoundMsg), { status: 404 });
    if (!(await can(typeKey, viewer.role, 'edit'))) {
      throw Object.assign(
        new Error(t('Недостаточно прав: редактирование записей этого типа запрещено')),
        { status: 403 },
      );
    }
    await assertMayChangeTask(id, viewer.userId);
    await assertMayHandleTicket(id, { userId: viewer.userId, role: viewer.role });
  }
}

/*
 * Связи, касающиеся записи, — вместе с производными.
 *
 * Ради контрагента запись и заводят, но во вкладке «Связи» его сделка не
 * показывалась: связь живёт в колонке counterparty_id, а вкладка читала только
 * record_links. Тот же разрыв у проекта и родителя. Производные связи выдаём
 * наравне с явными и помечаем, чем именно они держатся; удалять их из вкладки
 * нельзя — они меняются в полях записи.
 */
export async function listLinks(recordId: number, viewer: Viewer): Promise<RecordLink[]> {
  assertVisible(await recordVisibleTo(recordId, viewer));
  const explicitArgs: unknown[] = [recordId];
  const explicit = (await pool.query(
    `SELECT l.id, l.from_id AS "fromId", l.to_id AS "toId", l.kind,
            CASE WHEN l.from_id=$1 THEN l.to_id ELSE l.from_id END AS "otherId",
            CASE WHEN l.from_id=$1 THEN 'out' ELSE 'in' END AS dir,
            r.title AS "otherTitle", ot.key AS "otherTypeKey", ot.name AS "otherTypeName",
            s.key AS "otherStatusKey", s.name AS "otherStatusName", ${RECORD_OPEN_SQL} AS "otherOpen"
       FROM record_links l
       JOIN records r ON r.id = (CASE WHEN l.from_id=$1 THEN l.to_id ELSE l.from_id END)
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE (l.from_id=$1 OR l.to_id=$1) AND r.deleted_at IS NULL
        ${recordReadScopeSql(viewer, explicitArgs)}
      ORDER BY l.id`,
    explicitArgs
  )).rows as RecordLink[];

  const derivedArgs: unknown[] = [recordId, DERIVED_LIMIT];
  const derived = (await pool.query(
    `SELECT r.id AS "otherId", r.title AS "otherTitle", ot.key AS "otherTypeKey", ot.name AS "otherTypeName",
            s.key AS "otherStatusKey", s.name AS "otherStatusName", d.rel AS "derivedAs", d.dir AS dir
       FROM (
         -- записи, которые ссылаются на нашу
         SELECT id, 'контрагент' AS rel, 'in' AS dir FROM records WHERE counterparty_id = $1
         UNION ALL SELECT id, 'проект', 'in' FROM records WHERE project_id = $1
         UNION ALL SELECT id, 'подзадача', 'in' FROM records WHERE parent_id = $1
         -- и записи, на которые ссылается наша
         UNION ALL SELECT counterparty_id, 'контрагент', 'out' FROM records WHERE id = $1 AND counterparty_id IS NOT NULL
         UNION ALL SELECT project_id, 'проект', 'out' FROM records WHERE id = $1 AND project_id IS NOT NULL
         UNION ALL SELECT parent_id, 'родитель', 'out' FROM records WHERE id = $1 AND parent_id IS NOT NULL
       ) d
       JOIN records r ON r.id = d.id
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.deleted_at IS NULL
        ${recordReadScopeSql(viewer, derivedArgs)}
      ORDER BY r.id
      LIMIT $2`,
    derivedArgs
  )).rows as Array<Omit<RecordLink, 'id' | 'fromId' | 'toId' | 'kind'> & { derivedAs: string }>;

  const known = new Set(explicit.map((l) => l.otherId));
  const extra: RecordLink[] = derived
    .filter((d) => d.otherId !== recordId && !known.has(d.otherId))
    .map((d, i) => ({
      ...d,
      id: -(i + 1),
      fromId: d.dir === 'out' ? recordId : d.otherId,
      toId: d.dir === 'out' ? d.otherId : recordId,
      kind: 'rel' as LinkKind,
    }));

  return [...explicit, ...extra];
}

/** Сколько производных связей показываем: вкладка — обзор, а не выгрузка. */
const DERIVED_LIMIT = 50;

/** Привязка только что созданного договора. Обе карточки читаем внутри транзакции создания. */
export async function linkCreatedContract(db: Db, dealId: number, contractId: number, viewer: Viewer): Promise<void> {
  const params: unknown[] = [dealId, contractId, viewer.userId];
  const scope = recordReadScopeSql(viewer, params);
  const rows = (await db.query(`SELECT r.id,
      EXISTS (SELECT 1 FROM record_assignees a WHERE a.record_id=r.id AND a.user_id=$3 AND a.role='auditor') AS observer
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id
    WHERE ((r.id=$1 AND ot.key='deal') OR (r.id=$2 AND ot.key='contract'))
      AND r.deleted_at IS NULL ${scope}
    ORDER BY r.id FOR UPDATE OF r`, params)).rows;
  assertVisible(rows.length === 2);
  if (rows.some(row => row.observer)) throw Object.assign(new Error(OBSERVER_READ_ONLY), { status: 403 });
  await db.query("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'rel')", [dealId, contractId]);
}

/** Создать связь from→to. Обе записи должны быть видимы и доступны на правку; запрет self-link и дублей. */
export async function addLink(
  fromId: number, toId: number, kind: LinkKind, viewer: Viewer
): Promise<RecordLink[]> {
  if (!LINK_KINDS.includes(kind)) throw Object.assign(new Error('Неизвестный вид связи'), { status: 400 });
  if (fromId === toId) throw Object.assign(new Error('Нельзя связать запись саму с собой'), { status: 400 });
  await assertCanEditLinkEndpoints([fromId, toId], viewer);
  if (kind === 'duplicate') {
    await tx((c) => insertDuplicateLinkInTx(c, fromId, toId));
    return listLinks(fromId, viewer);
  }
  if (isBlockingLinkKind(kind)) {
    await tx((c) => insertBlockingLinkInTx(c, fromId, toId, kind));
    return listLinks(fromId, viewer);
  }
  await pool.query(
    `INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,$3)
     ON CONFLICT (from_id, to_id, kind) DO NOTHING`,
    [fromId, toId, kind]
  );
  return listLinks(fromId, viewer);
}

/**
 * Удалить связь по id (видимость и права правки проверяем по обеим записям).
 * Возвращает связи текущей открытой записи `forRecordId` (если передана и
 * является одной из сторон связи), иначе — связи источника `fromId` (#749).
 */
export async function deleteLink(id: number, viewer: Viewer, forRecordId?: number): Promise<RecordLink[]> {
  const link = (await pool.query('SELECT from_id AS "fromId", to_id AS "toId" FROM record_links WHERE id=$1', [id]))
    .rows[0] as { fromId: number; toId: number } | undefined;
  if (!link) throw Object.assign(new Error(t('Связь не найдена')), { status: 404 });
  const fromId = Number(link.fromId);
  const toId = Number(link.toId);
  await assertCanEditLinkEndpoints([fromId, toId], viewer, { notFoundMessage: t('Связь не найдена') });
  await pool.query('DELETE FROM record_links WHERE id=$1', [id]);
  const viewRecordId = forRecordId != null && (forRecordId === fromId || forRecordId === toId)
    ? forRecordId
    : fromId;
  return listLinks(viewRecordId, viewer);
}

/** Все связи между живыми доступными записями одного типа объекта — для отрисовки стрелок Gantt (#514). */
export async function ganttLinks(objectTypeKey: string, viewer: Viewer): Promise<{ id: number; fromId: number; toId: number; kind: LinkKind }[]> {
  return withRecordActor(viewer.userId, async () => {
    const acc = await accountId();
    const readScope = await readScopeOf(viewer);
    const params: unknown[] = [acc, objectTypeKey];
    const scope = recordReadScopeSql(viewer, params, readScope);
    return (await pool.query(
      `SELECT l.id, l.from_id AS "fromId", l.to_id AS "toId", l.kind
         FROM record_links l
         JOIN records rf ON rf.id = l.from_id
         JOIN object_types otf ON otf.id = rf.object_type_id AND otf.account_id = rf.account_id
         JOIN records rt ON rt.id = l.to_id
        WHERE rf.account_id = $1
          AND rt.account_id = $1
          AND otf.key = $2
          AND rf.deleted_at IS NULL
          AND rt.deleted_at IS NULL
          AND l.kind IN ('rel', 'depends', 'blocks')
          AND EXISTS (SELECT 1 FROM records r WHERE r.id = rf.id AND r.account_id = $1 AND r.deleted_at IS NULL ${scope})
          AND EXISTS (SELECT 1 FROM records r WHERE r.id = rt.id AND r.account_id = $1 AND r.deleted_at IS NULL ${scope})
        ORDER BY l.id`,
      params,
    )).rows as { id: number; fromId: number; toId: number; kind: LinkKind }[];
  });
}
