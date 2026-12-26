// След в ленте задачи, завершённой при открытом блокере.
//
// Было: предупреждение «задача заблокирована, всё равно завершить?» жило только
// в браузере, на экранах «Разработки». Сервер блокер не проверял, и ту же задачу
// молча завершали REST, MCP, вебхук GitLab и сценарий — через неделю не понять,
// закрыли её вопреки блокеру или блокера тогда ещё не было.
//
// Стало: завершение не запрещаем (влитый MR закрывает задачу, даже если кто-то
// забыл снять связь), но в ленте задачи остаётся строка «закрыта при открытом
// блокере AVA-…». Строка пишется в транзакции смены статуса: статус не
// сменился — следа нет.
//
// Блокер считается так же, как на доске (boards.ts:boardCardBlockers) и в
// диалоге браузера (board-cards.ts:blockersFromLinks): «A blocks B» и
// «B depends A» — один блокер для B; закрытые, удалённые и дубли не считаются.

import type pg from 'pg';
import { RECORD_OPEN_SQL } from '../record-open.js';

/** В строке ленты перечисляем не больше стольких ключей, остальные — числом. */
const KEYS_IN_TEXT = 5;

/**
 * Переход завершает задачу: конечный статус, но не отмена.
 * Отменить заблокированную задачу — обычное дело, предупреждать не о чем;
 * то же правило в браузере (board-cards.ts:isCompletingStatus).
 */
export function isCompletingTransition(
  typeKey: string | null | undefined,
  current: { active: boolean | null | undefined },
  target: { key: string; active: boolean | null | undefined },
): boolean {
  return typeKey === 'task' && current.active !== false && target.active === false && target.key !== 'cancelled';
}

/** Открытые блокеры записи, по возрастанию номера. */
export async function openBlockerIds(c: pg.PoolClient, acc: number, recordId: number): Promise<number[]> {
  const { rows } = await c.query<{ id: number | string }>(
    `SELECT r.id
       FROM (
         SELECT l.from_id AS other_id FROM record_links l WHERE l.to_id = $2 AND l.kind = 'blocks'
         UNION
         SELECT l.to_id AS other_id FROM record_links l WHERE l.from_id = $2 AND l.kind = 'depends'
       ) b
       JOIN records r ON r.id = b.other_id AND r.account_id = $1 AND r.deleted_at IS NULL
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id <> $2 AND ${RECORD_OPEN_SQL}
      ORDER BY r.id`,
    [acc, recordId],
  );
  return rows.map((row) => Number(row.id));
}

/** Строка ленты. Только ключи: названия чужих задач читатель ленты видеть не обязан. */
export function formatBlockedCloseText(blockerIds: readonly number[]): string {
  const keys = blockerIds.slice(0, KEYS_IN_TEXT).map((id) => `AVA-${id}`).join(', ');
  const rest = blockerIds.length - KEYS_IN_TEXT;
  const head = blockerIds.length === 1 ? 'закрыта при открытом блокере' : 'закрыта при открытых блокерах';
  return rest > 0 ? `${head} ${keys} и ещё ${rest}` : `${head} ${keys}`;
}

/**
 * Записать в ленту задачи, что её завершили при открытых блокерах.
 * Зовут все пути смены статуса после самой смены, в той же транзакции.
 * Возвращает номера блокеров; пустой список — следа нет.
 */
export async function logCloseWithOpenBlockers(
  c: pg.PoolClient, acc: number, recordId: number, actorId: number | null,
): Promise<number[]> {
  const blockerIds = await openBlockerIds(c, acc, recordId);
  if (!blockerIds.length) return blockerIds;
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [recordId, actorId, formatBlockedCloseText(blockerIds),
     JSON.stringify({ kind: 'blocker', action: 'closed_while_blocked', blockerIds })],
  );
  return blockerIds;
}
