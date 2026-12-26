import { describe, expect, test } from 'vitest';
import { closedInOpenColumn, closedStatusBadge, isClosedCard } from './board-closed';

/*
 * Жучок №134: отменённая задача в «Бэклоге» выглядела рабочей — колонка
 * молчала о статусе. Колонку не двигаем (решение владельца, жучок №75), но
 * карточка обязана сказать, что задача закрыта.
 */
const backlog = { id: 1, stage: 'backlog', statusKey: 'new' };
const done = { id: 4, stage: 'done', statusKey: 'done' };
/** Колонка из переноса Weeek: стадия «Готово», а статус у неё «в работе». */
const weeekDone = { id: 5, stage: 'done', statusKey: 'in_progress' };

const cancelled = { statusKey: 'cancelled', statusName: 'Отменена', statusActive: false };
const finished = { statusKey: 'done', statusName: 'Выполнена', statusActive: false };
const working = { statusKey: 'in_progress', statusName: 'В работе', statusActive: true };

describe('закрытая задача на доске', () => {
  test('отменённая в «Бэклоге» — закрыта, хотя колонка рабочая', () => {
    expect(isClosedCard(cancelled, backlog)).toBe(true);
  });

  test('рабочая задача в «Готово» — закрыта колонкой, как и раньше', () => {
    expect(isClosedCard(working, done)).toBe(true);
  });

  test('рабочая в рабочей колонке — открыта; без статуса — тоже открыта', () => {
    expect(isClosedCard(working, backlog)).toBe(false);
    expect(isClosedCard({ statusKey: null, statusActive: null }, backlog)).toBe(false);
  });

  test('старый ответ без признака активности: ключ «done» всё равно закрывает', () => {
    expect(isClosedCard({ statusKey: 'done', statusActive: null }, backlog)).toBe(true);
  });
});

describe('подпись статуса на карточке', () => {
  test('отменённая в «Бэклоге» подписана «Отменена»', () => {
    expect(closedStatusBadge(cancelled, backlog)).toBe('Отменена');
  });

  test('выполненная в «Готово» без подписи — колонка уже сказала то же', () => {
    expect(closedStatusBadge(finished, done)).toBeNull();
  });

  test('отменённая в «Готово» подписана: «сделали» и «отменили» — разные исходы', () => {
    expect(closedStatusBadge(cancelled, done)).toBe('Отменена');
  });

  test('выполненная в «Готово» из переноса (статус колонки «в работе») — без подписи', () => {
    expect(closedStatusBadge(finished, weeekDone)).toBeNull();
  });

  test('рабочая задача подписи не получает', () => {
    expect(closedStatusBadge(working, backlog)).toBeNull();
  });

  test('конечный статус без имени — «Закрыта», а не пустая плашка', () => {
    expect(closedStatusBadge({ statusKey: 'x', statusName: ' ', statusActive: false }, backlog)).toBe('Закрыта');
  });
});

describe('ложная загрузка колонки', () => {
  const cards = [
    { columnId: 1, ...cancelled },
    { columnId: 1, ...finished },
    { columnId: 1, ...working },
    { columnId: 4, ...finished },
  ];

  test('в «Бэклоге» считаются закрытые задачи этой колонки', () => {
    expect(closedInOpenColumn(cards, backlog)).toBe(2);
  });

  test('в «Готово» закрытые на своём месте — ноль', () => {
    expect(closedInOpenColumn(cards, done)).toBe(0);
  });
});
