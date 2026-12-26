// Когда факт из GitLab уже не вправе двигать задачу (GitLab #384).
//
// «Только вперёд» бережёт от отката, но не от повтора: человек вернул задачу на
// доработку, а запоздавшее «MR влит» или выкладка того же кода снова уводили её в
// «На проверке». Возврат назад делает только человек, поэтому всё, что случилось с
// кодом до возврата, статус больше не меняет — двигает лишь новая работа.
//
// Действует только у проектов со схемой выкладки; остальные живут как раньше.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';

/** Что случилось с кодом и когда. */
export interface CodeFact {
  /** Событие журнала: время его приёма — запасное, если в самом событии времени нет. */
  eventId: number | null;
  /** Время из события GitLab. */
  at?: string | null;
  /**
   * Событие везёт уже сделанную работу (выкладка, выпуск тест → прод): считаем по времени
   * самой работы, а не события. branches — ветки этапов: слияния из них работой не считаем.
   */
  carries?: { branches: readonly string[] };
}

/** Когда задачу в последний раз вернули назад: на шаг раньше или из закрытых. */
async function returnedAt(recordId: number): Promise<Date | null> {
  const { rows } = await pool.query<{ created_at: Date }>(
    `SELECT a.created_at
       FROM record_actions a
       JOIN records r ON r.id = a.record_id
       JOIN object_types ot ON ot.id = r.object_type_id
       JOIN statuses f ON f.status_set_id = ot.status_set_id AND f.key = a.payload->>'fromKey'
       JOIN statuses t ON t.status_set_id = ot.status_set_id AND t.key = a.payload->>'toKey'
      WHERE a.record_id = $1 AND r.account_id = $2 AND a.type = 'status_change'
        AND t.active IS NOT FALSE AND (f.active IS FALSE OR t.position < f.position)
      ORDER BY a.id DESC LIMIT 1`, [recordId, await accountId()]);
  return rows[0]?.created_at ?? null;
}

/** Когда по задаче в последний раз закончили работу: коммит с «fixes» или влитый закрывающий MR. */
async function workedAt(recordId: number, branches: readonly string[]): Promise<Date | null> {
  const { rows } = await pool.query<{ at: Date | null }>(
    `SELECT max(COALESCE(m.at, l.created_at)) AS at
       FROM git_links l
       LEFT JOIN LATERAL (
         SELECT e.received_at AS at, e.payload#>>'{object_attributes,source_branch}' AS source
           FROM git_events e
          WHERE l.kind = 'mr' AND e.account_id = $1 AND e.repo_id = l.repo_id AND e.event_kind = 'merge_request'
            AND e.payload#>>'{object_attributes,iid}' = l.ref AND e.payload#>>'{object_attributes,state}' = 'merged'
          ORDER BY e.id LIMIT 1) m ON true
      WHERE l.account_id = $1 AND l.record_id = $2 AND l.resolving
        AND (l.kind = 'commit' OR (l.kind = 'mr' AND l.state = 'merged'))
        AND NOT COALESCE(m.source = ANY($3::text[]), false)
        AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) b
                         WHERE l.kind = 'commit' AND starts_with(l.title, concat('Merge branch ', chr(39), b, chr(39))))`,
    [await accountId(), recordId, [...branches]]);
  return rows[0]?.at ?? null;
}

async function receivedAt(eventId: number | null): Promise<Date | null> {
  if (eventId == null) return null;
  const { rows } = await pool.query<{ received_at: Date }>(
    'SELECT received_at FROM git_events WHERE id = $1 AND account_id = $2', [eventId, await accountId()]);
  return rows[0]?.received_at ?? null;
}

/** Факт старше ручного возврата — статус решает человек. */
export async function isOutdated(recordId: number, fact: CodeFact): Promise<boolean> {
  const returned = await returnedAt(recordId);
  if (!returned) return false;
  const own = fact.at ? new Date(fact.at) : null;
  const at = fact.carries ? await workedAt(recordId, fact.carries.branches)
    : own && !Number.isNaN(own.getTime()) ? own : await receivedAt(fact.eventId);
  return !at || at <= returned;
}

/**
 * Значение колонки, в которой задача стоит на своей доске, если у колонки нет статуса:
 * статус о таком переносе не знает, а решение человека — в значении колонки.
 */
export async function columnStageOfRecord(recordId: number): Promise<string | null> {
  const { rows } = await pool.query<{ stage: string; status_key: string | null }>(
    `SELECT c.stage, c.status_key
       FROM record_locations l
       JOIN boards b ON b.id = l.board_id AND b.archived_at IS NULL AND b.closed_at IS NULL
       JOIN board_columns c ON c.id = l.column_id
      WHERE l.account_id = $1 AND l.record_id = $2
      ORDER BY l.is_primary DESC, l.board_id LIMIT 1`, [await accountId(), recordId]);
  return rows[0] && rows[0].status_key == null ? rows[0].stage : null;
}

/** Этот же коммит в эту ветку уже приезжал раньше: force-push и повтор — не новое событие. */
export async function arrivedBefore(repoId: number, branch: string, sha: string, eventId: number | null): Promise<boolean> {
  if (eventId == null) return false;
  const r = await pool.query(
    `SELECT 1 FROM git_events
      WHERE account_id = $1 AND repo_id = $2 AND event_kind = 'push' AND payload->>'ref' = $3 AND id < $5
        AND (payload->>'after' = $4 OR payload->'commits' @> jsonb_build_array(jsonb_build_object('id', $4::text)))
      LIMIT 1`, [await accountId(), repoId, `refs/heads/${branch}`, sha, eventId]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Пришло ли по этому MR более новое событие: «открыт» после «влит» — запоздавшая
 * доставка, а не новое открытие. Без времени в событиях влитый MR считаем конечным.
 */
export async function isStaleMrEvent(
  repoId: number, iid: number, eventId: number | null, state: string, at: string | null | undefined,
): Promise<boolean> {
  const { rows } = await pool.query<{ state: string | null; at: string | null }>(
    `SELECT payload#>>'{object_attributes,state}' AS state, payload#>>'{object_attributes,updated_at}' AS at
       FROM git_events
      WHERE account_id = $1 AND repo_id = $2 AND event_kind = 'merge_request'
        AND payload#>>'{object_attributes,iid}' = $3 AND id IS DISTINCT FROM $4::bigint AND applied_at IS NOT NULL`,
    [await accountId(), repoId, String(iid), eventId]);
  return isStaleMr({ state, at }, rows);
}

export function isStaleMr(
  current: { state: string; at?: string | null }, seen: ReadonlyArray<{ state: string | null; at: string | null }>,
): boolean {
  const own = Date.parse(current.at ?? '');
  return seen.some((e) => {
    // Влитый MR заново не открывают — какое бы время ни стояло в событии.
    if (e.state === 'merged') return current.state !== 'merged';
    if (current.state === 'merged') return false;
    return Date.parse(e.at ?? '') > own;
  });
}
