// Проверка допустимости переноса карточки в колонку по графу переходов статусов
// и признак обязательного комментария перехода (GitLab #153).

import type { BoardCard, BoardColumn, BoardStatusTransitions } from '../api/boards';
import { i18n, t } from '@/i18n';

export interface ColumnDropCheck {
  allowed: boolean;
  requireComment: boolean;
  reason?: string;
}

export const FORBIDDEN_TRANSITION_HINT = i18n('Переход запрещён');

/**
 * Можно ли положить перетаскиваемую карточку в целевую колонку и нужен ли
 * комментарий перехода.
 *
 * Правила совпадают с серверной setStatusInTransaction:
 *   - без настроенного графа (hasGraph=false) разрешено всё;
 *   - второстепенное размещение (isPrimary=false) статус не меняет — разрешено;
 *   - колонка без statusKey статус не меняет — разрешено;
 *   - перестановка внутри своей колонки или в колонку того же статуса — разрешена;
 *   - иначе смотрим целевой statusKey в разрешённых переходах из card.statusKey.
 */
export function evaluateColumnDrop(
  card: Pick<BoardCard, 'columnId' | 'statusKey' | 'typeKey' | 'isPrimary'>,
  targetColumn: Pick<BoardColumn, 'id' | 'statusKey'>,
  transitions: BoardStatusTransitions | null | undefined,
): ColumnDropCheck {
  if (!transitions || !transitions.hasGraph) {
    return { allowed: true, requireComment: false };
  }
  if (card.isPrimary === false) {
    return { allowed: true, requireComment: false };
  }
  if (card.typeKey && card.typeKey !== 'task') {
    return { allowed: true, requireComment: false };
  }
  if (!targetColumn.statusKey) {
    return { allowed: true, requireComment: false };
  }
  if (card.columnId === targetColumn.id) {
    return { allowed: true, requireComment: false };
  }
  if (card.statusKey != null && card.statusKey === targetColumn.statusKey) {
    return { allowed: true, requireComment: false };
  }

  const allowedList = card.statusKey != null
    ? (transitions.byFromStatusKey[card.statusKey] ?? transitions.wildcard)
    : transitions.wildcard;
  const match = allowedList.find((t) => t.toStatusKey === targetColumn.statusKey);
  if (!match) {
    return { allowed: false, requireComment: false, reason: t(FORBIDDEN_TRANSITION_HINT) };
  }
  return { allowed: true, requireComment: match.requireComment };
}

/** Посчитать допустимость переноса для каждой колонки доски. */
export function allowedColumnsForCard(
  card: Pick<BoardCard, 'columnId' | 'statusKey' | 'typeKey' | 'isPrimary'>,
  columns: ReadonlyArray<Pick<BoardColumn, 'id' | 'statusKey'>>,
  transitions: BoardStatusTransitions | null | undefined,
): Map<number, ColumnDropCheck> {
  const result = new Map<number, ColumnDropCheck>();
  for (const col of columns) {
    result.set(col.id, evaluateColumnDrop(card, col, transitions));
  }
  return result;
}
