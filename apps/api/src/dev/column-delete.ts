/**
 * Решение об удалении колонки доски в чистом виде.
 *
 * «Живые» карточки — те, что человек видит на доске. Записи в Корзине на доске
 * не показываются, но их размещение остаётся: раньше они входили в общий счёт,
 * и пустую на вид колонку нельзя было удалить — «в колонке 1 карточка» (жучок
 * №242). Спрашивать «куда перенести» можно только про видимое; размещения
 * записей из Корзины переезжают молча, чтобы восстановленная запись осталась
 * на доске, а не пропала вместе с колонкой.
 */
export interface ColumnDeleteInput {
  columnsOnBoard: number;
  live: number;
  trashed: number;
  moveTo: number | null;
}

export interface ColumnDeleteDecision {
  /** Нужен ответ человека: куда перенести видимые карточки. */
  ask: boolean;
  /** Есть размещения, которые надо перенести перед удалением. */
  relocate: boolean;
}

export function deleteDecision(input: ColumnDeleteInput): ColumnDeleteDecision {
  if (input.live > 0 && input.moveTo == null) return { ask: true, relocate: false };
  return { ask: false, relocate: input.live + input.trashed > 0 };
}

/** «1 карточка», «3 карточки», «7 карточек». */
export function cardsWord(n: number): string {
  const d = n % 10;
  const h = n % 100;
  if (d === 1 && h !== 11) return `${n} карточка`;
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return `${n} карточки`;
  return `${n} карточек`;
}
