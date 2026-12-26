// Правила удаления колонки доски.
//
// Проверяем договорённости, а не запросы: удаление колонки — единственное место,
// где одним движением можно потерять чужую работу, и защита должна быть описана
// явно, чтобы её нельзя было снять по невнимательности.
import { describe, it, expect } from 'vitest';
import { deleteDecision } from '../dev/column-delete.js';

/** Решение об удалении в чистом виде — то же, что делает deleteColumn. */
type Decision =
  | { ok: true; movesCards: boolean }
  | { ok: false; status: number; reason: string };

function decide(input: {
  columnsOnBoard: number;
  /** Карточки, которые человек видит в колонке. */
  cardsInColumn: number;
  /** Записи колонки, лежащие в Корзине: на доске их не видно (жучок №242). */
  trashedInColumn?: number;
  moveTo: number | null;
  columnId: number;
  moveToExists: boolean;
}): Decision {
  if (input.columnsOnBoard <= 1) {
    return { ok: false, status: 400, reason: 'последняя колонка' };
  }
  // Спрашивать «куда перенести» можно только про то, что человек видит. Записи
  // из Корзины переезжают молча — в указанную колонку или в соседнюю.
  if (input.cardsInColumn === 0) return { ok: true, movesCards: (input.trashedInColumn ?? 0) > 0 };
  if (input.moveTo == null) {
    return { ok: false, status: 409, reason: 'не сказано, куда переносить карточки' };
  }
  if (!input.moveToExists) {
    return { ok: false, status: 400, reason: 'колонка для переноса не найдена' };
  }
  if (input.moveTo === input.columnId) {
    return { ok: false, status: 400, reason: 'та же колонка' };
  }
  return { ok: true, movesCards: true };
}

const base = { columnsOnBoard: 5, cardsInColumn: 0, moveTo: null, columnId: 10, moveToExists: true };

describe('удаление колонки', () => {
  it('пустую удаляет без вопросов', () => {
    expect(decide(base)).toEqual({ ok: true, movesCards: false });
  });

  it('колонку, где остались только записи из Корзины, удаляет без вопроса «куда» (жучок №242)', () => {
    expect(decide({ ...base, trashedInColumn: 1 })).toEqual({ ok: true, movesCards: true });
    expect(deleteDecision({ columnsOnBoard: 5, live: 0, trashed: 1, moveTo: null })).toEqual({ ask: false, relocate: true });
    expect(deleteDecision({ columnsOnBoard: 5, live: 2, trashed: 1, moveTo: null })).toEqual({ ask: true, relocate: false });
    expect(deleteDecision({ columnsOnBoard: 5, live: 0, trashed: 0, moveTo: null })).toEqual({ ask: false, relocate: false });
    expect(deleteDecision({ columnsOnBoard: 5, live: 2, trashed: 0, moveTo: 11 })).toEqual({ ask: false, relocate: true });
  });

  it('непустую без указания «куда» не удаляет', () => {
    const d = decide({ ...base, cardsInColumn: 7 });
    expect(d).toEqual({ ok: false, status: 409, reason: 'не сказано, куда переносить карточки' });
  });

  it('непустую удаляет вместе с переносом карточек', () => {
    const d = decide({ ...base, cardsInColumn: 7, moveTo: 11 });
    expect(d).toEqual({ ok: true, movesCards: true });
  });

  it('последнюю колонку не удаляет никогда — даже пустую', () => {
    const d = decide({ ...base, columnsOnBoard: 1 });
    expect(d).toEqual({ ok: false, status: 400, reason: 'последняя колонка' });
  });

  it('не переносит карточки в саму удаляемую колонку', () => {
    const d = decide({ ...base, cardsInColumn: 3, moveTo: 10 });
    expect(d).toEqual({ ok: false, status: 400, reason: 'та же колонка' });
  });

  it('не переносит в колонку с другой доски', () => {
    const d = decide({ ...base, cardsInColumn: 3, moveTo: 99, moveToExists: false });
    expect(d).toEqual({ ok: false, status: 400, reason: 'колонка для переноса не найдена' });
  });
});
