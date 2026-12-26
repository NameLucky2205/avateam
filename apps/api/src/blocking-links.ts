// Запрет круговых блокировок в графе record_links (GitLab #407).
// Вынесен в отдельный листовой модуль (зависит только от типа Db), чтобы им
// безопасно пользовались links.ts, intake-merge.ts и records-merge.ts.

import type { Db } from './db.js';

export type BlockingLinkKind = 'blocks' | 'depends';

/**
 * Сообщение об отказе при круговой блокировке (GitLab #407).
 * Намеренно без номеров и названий промежуточных задач: часть цепочки может быть
 * скрыта правами доступа, и ошибка не должна раскрывать их существование.
 */
export const BLOCKING_CYCLE_ERROR =
  'Нельзя создать круговую блокировку: задачи будут ждать друг друга по кругу';

export function isBlockingLinkKind(kind: string): kind is BlockingLinkKind {
  return kind === 'blocks' || kind === 'depends';
}

/**
 * Направление блокировки в едином графе:
 *   • A blocks B  → A блокирует B (blockerId=A, blockedId=B);
 *   • A depends B → A ждёт B, значит B блокирует A (blockerId=B, blockedId=A).
 */
export function blockingEdge(
  fromId: number,
  toId: number,
  kind: BlockingLinkKind,
): { blockerId: number; blockedId: number } {
  return kind === 'blocks'
    ? { blockerId: fromId, blockedId: toId }
    : { blockerId: toId, blockedId: fromId };
}

/**
 * Чистая проверка, создаст ли новая связь blocks/depends цикл в графе блокировок
 * (GitLab #407). Ребро blockerId → blockedId замыкает цикл тогда и только тогда,
 * когда из blockedId уже есть направленный путь к blockerId.
 */
export function hasBlockingCycle(
  edges: ReadonlyArray<{ fromId: number; toId: number; kind: string }>,
  candidate: { fromId: number; toId: number; kind: BlockingLinkKind },
): boolean {
  if (candidate.fromId === candidate.toId) return true;
  const { blockerId, blockedId } = blockingEdge(candidate.fromId, candidate.toId, candidate.kind);
  const adj = new Map<number, Set<number>>();
  for (const edge of edges) {
    if (!isBlockingLinkKind(edge.kind)) continue;
    const { blockerId: from, blockedId: to } = blockingEdge(edge.fromId, edge.toId, edge.kind);
    let next = adj.get(from);
    if (!next) {
      next = new Set<number>();
      adj.set(from, next);
    }
    next.add(to);
  }
  const visited = new Set<number>([blockedId]);
  const queue: number[] = [blockedId];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    const neighbors = adj.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (next === blockerId) return true;
      if (visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }
  return false;
}

/** Сериализует запись связей блокировки в пределах аккаунта, чтобы гонка двух запросов не замкнула цикл. */
export async function acquireBlockingGraphLock(c: Db): Promise<void> {
  await c.query(
    `SELECT pg_advisory_xact_lock(
       hashtextextended(
         'record_links_blocking:' || COALESCE(NULLIF(current_setting('app.current_account', true), ''), '0'),
         0
       )
     )`,
  );
}

/**
 * Есть ли уже путь блокировок startId → … → goalId среди неудалённых записей аккаунта.
 * Используем UNION (без ALL) по одному node_id: PostgreSQL глобально дедуплицирует
 * посещённые вершины между итерациями, поэтому обход идёт за O(V + E) без взрыва
 * путей на ромбах, без произвольного лимита глубины и с гарантированным завершением
 * на исторических циклах.
 */
export async function hasBlockingPathInTx(c: Db, startId: number, goalId: number): Promise<boolean> {
  if (startId === goalId) return true;
  const { rows } = await c.query(
    `WITH RECURSIVE blocking_edges(blocker_id, blocked_id) AS (
       SELECT l.from_id, l.to_id
         FROM record_links l
         JOIN records rf ON rf.id = l.from_id AND rf.deleted_at IS NULL
         JOIN records rt ON rt.id = l.to_id AND rt.deleted_at IS NULL
        WHERE l.kind = 'blocks'
       UNION ALL
       SELECT l.to_id, l.from_id
         FROM record_links l
         JOIN records rf ON rf.id = l.from_id AND rf.deleted_at IS NULL
         JOIN records rt ON rt.id = l.to_id AND rt.deleted_at IS NULL
        WHERE l.kind = 'depends'
     ),
     reach(node_id) AS (
       SELECT $1::bigint
       UNION
       SELECT e.blocked_id
         FROM reach
         JOIN blocking_edges e ON e.blocker_id = reach.node_id
     )
     SELECT 1 FROM reach WHERE node_id = $2 LIMIT 1`,
    [startId, goalId],
  );
  return rows.length > 0;
}

/**
 * Перенести (move) или скопировать (copy) связи блокировки (blocks/depends) с
 * sourceId на targetId, пропуская петли и рёбра, замыкающие цикл (GitLab #407).
 * Advisory lock берётся ДО чтения связей, чтобы не упустить параллельную вставку.
 */
export async function transferBlockingLinksInTx(
  c: Db,
  sourceId: number,
  targetId: number,
  mode: 'copy' | 'move',
): Promise<number> {
  await acquireBlockingGraphLock(c);
  if (mode === 'move') {
    // Прямые связи между самой парой (source ↔ target) превратились бы в петлю — снимаем их сразу.
    await c.query(
      `DELETE FROM record_links
        WHERE kind IN ('blocks', 'depends')
          AND ((from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1))`,
      [sourceId, targetId],
    );
  }
  const rows = (await c.query<{ id: number; fromId: number; toId: number; kind: BlockingLinkKind }>(
    `SELECT id, from_id AS "fromId", to_id AS "toId", kind
       FROM record_links
      WHERE (from_id = $1 OR to_id = $1) AND kind IN ('blocks', 'depends')
      ORDER BY id`,
    [sourceId],
  )).rows;
  let transferred = 0;
  for (const link of rows) {
    const nextFrom = Number(link.fromId) === sourceId ? targetId : Number(link.fromId);
    const nextTo = Number(link.toId) === sourceId ? targetId : Number(link.toId);
    if (nextFrom !== nextTo) {
      const { blockerId, blockedId } = blockingEdge(nextFrom, nextTo, link.kind);
      if (!(await hasBlockingPathInTx(c, blockedId, blockerId))) {
        const ins = await c.query(
          `INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, $3)
           ON CONFLICT (from_id, to_id, kind) DO NOTHING`,
          [nextFrom, nextTo, link.kind],
        );
        transferred += ins.rowCount ?? 0;
      }
    }
    if (mode === 'move') {
      await c.query('DELETE FROM record_links WHERE id = $1', [link.id]);
    }
  }
  return transferred;
}
