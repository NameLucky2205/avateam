// Порядок статей вики среди соседей — чистая логика без базы.
//
// Жучок №80 (задача №60673): статью нельзя было поднять выше или поставить
// между соседями — перетаскивание умело только «вложить внутрь». Порядок
// соседей задаёт колонка position; здесь — как он пересчитывается при переносе.

/**
 * Новый порядок соседей после того, как узел встал перед beforeId.
 *
 * siblings — текущие соседи на новом месте в их порядке, сам узел может быть
 * среди них (перестановка внутри родителя) или нет (пришёл из другой ветки).
 * beforeId = null — в конец. Сосед, которого нет в списке, — null: его
 * успели перенести или удалить, и ставить «наугад» хуже, чем переспросить.
 */
export function placeAmongSiblings(
  siblings: readonly number[], id: number, beforeId: number | null
): number[] | null {
  // «Перед собой» — значит остаться на месте, но только если место здесь же.
  if (beforeId === id) return siblings.includes(id) ? [...siblings] : null;
  const rest = siblings.filter((s) => s !== id);
  if (beforeId == null) return [...rest, id];
  const at = rest.indexOf(beforeId);
  if (at < 0) return null;
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}
