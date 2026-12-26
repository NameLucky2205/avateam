/**
 * WIP-лимит колонки соблюдается при переносе, а не только подсвечивается.
 *
 * Было (GitLab #107, жучок №149): лимит «В работе» = 1 рисовал счётчик «3/1»
 * красным — и всё. Карточку переносили в полную колонку из карточки задачи,
 * перетаскиванием и быстрым добавлением, тост отвечал «Задача перенесена».
 * Лимит, который ничего не ограничивает, — подпись, а не правило.
 *
 * Стало: перенос в колонку, где карточек уже столько, сколько разрешает лимит,
 * сервер отклоняет 409 с кодом wip_limit и словами «в колонке уже N при
 * пределе M». Интерфейс спрашивает человека и повторяет перенос с согласием
 * (`overWip`). Лимит мягкий: работа бывает срочной, и запрет на
 * перетаскивании выглядел бы поломкой (domain.md). Жёсткий режим — отдельное
 * решение владельца продукта, флага режима у колонки пока нет.
 *
 * Проверка — только для действий человека (перенос, быстрое добавление).
 * Перенос незавершённого при закрытии спринта и раскладку агентов через MCP
 * не останавливаем: спросить там некого.
 */

import type { Db } from '../db.js';
import { t } from '@avateam/shared';

export const WIP_LIMIT_CODE = 'wip_limit';

export interface WipColumn {
  id: number;
  name: string;
  wipLimit: number | null;
}

/** Окажется ли колонка сверх лимита, если положить в неё ещё одну карточку. */
export function exceedsWip(limit: number | null, cardsAlready: number): boolean {
  return limit != null && limit > 0 && cardsAlready >= limit;
}

/** Отказ с объяснением: 409 — запрос верный, но против правила колонки. */
export function wipConflict(column: WipColumn, cardsAlready: number): Error {
  return Object.assign(
    new Error(t('В колонке «{v0}» уже {v1} при пределе {v2}. Положить сверх предела?', { v0: column.name, v1: cardsAlready, v2: column.wipLimit })),
    { status: 409, code: WIP_LIMIT_CODE, wipLimit: column.wipLimit, cards: cardsAlready },
  );
}

/**
 * Есть ли место в колонке для записи. recordId — переносимая карточка: если
 * она уже в колонке (перестановка внутри), её не считаем.
 */
export async function assertWipRoom(db: Db, column: WipColumn, recordId: number | null): Promise<void> {
  if (column.wipLimit == null || column.wipLimit <= 0) return;
  const row = (await db.query(
    `SELECT count(*)::int AS n
       FROM record_locations l
       JOIN records r ON r.id = l.record_id AND r.deleted_at IS NULL
      WHERE l.column_id = $1 AND ($2::bigint IS NULL OR l.record_id <> $2::bigint)`,
    [column.id, recordId],
  )).rows[0] as { n: number } | undefined;
  const cards = Number(row?.n ?? 0);
  if (exceedsWip(column.wipLimit, cards)) throw wipConflict(column, cards);
}
