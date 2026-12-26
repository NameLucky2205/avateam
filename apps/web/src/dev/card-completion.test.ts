import { describe, expect, test } from 'vitest';
import { completeStep, uncompleteStep } from './card-completion';

/*
 * Жучок №217 (QA, 19.10.2026): на «Тест доске» автоперенос выключен, а кружок
 * «Выполнить задачу» всё равно увозил карточку из «Бэклога» в «Готово».
 * Выключенный тумблер — только смена статуса, карточка стоит на месте.
 */
const backlog = { id: 1, name: 'Бэклог', stage: 'backlog', statusKey: 'new' };
const inWork = { id: 2, name: 'В работе', stage: 'active', statusKey: 'in_progress' };
const review = { id: 3, name: 'На проверке', stage: 'active', statusKey: 'review' };
const done = { id: 4, name: 'Готово', stage: 'done', statusKey: 'done' };
const columns = [backlog, inWork, review, done];

describe('выполнить задачу кружком', () => {
  test('автоперенос включён — карточка едет в «Готово»', () => {
    expect(completeStep(columns, true)).toEqual({ kind: 'move', column: done });
  });

  test('автоперенос выключен — только статус «Готово», без переноса', () => {
    expect(completeStep(columns, false)).toEqual({ kind: 'status', statusKey: 'done' });
  });

  test('у колонки «Готово» нет статуса — выполненная задача получает done', () => {
    const bare = [backlog, { ...done, statusKey: null }];
    expect(completeStep(bare, false)).toEqual({ kind: 'status', statusKey: 'done' });
  });

  test('колонки со стадией «Готово» нет — шага нет', () => {
    expect(completeStep([backlog, inWork], false)).toBeNull();
    expect(completeStep([backlog, inWork], true)).toBeNull();
  });
});

describe('вернуть задачу в работу кружком', () => {
  test('автоперенос включён — карточка едет в рабочую колонку', () => {
    expect(uncompleteStep(columns, true, done.id)).toEqual({ kind: 'move', column: inWork });
  });

  test('выключен, карточка в «Бэклоге» — статус колонки, карточка на месте', () => {
    expect(uncompleteStep(columns, false, backlog.id)).toEqual({ kind: 'status', statusKey: 'new' });
  });

  test('выключен, карточка «На проверке» — статус проверки', () => {
    expect(uncompleteStep(columns, false, review.id)).toEqual({ kind: 'status', statusKey: 'review' });
  });

  test('выключен, карточка в «Готово» — статус рабочей колонки', () => {
    expect(uncompleteStep(columns, false, done.id)).toEqual({ kind: 'status', statusKey: 'in_progress' });
  });

  test('рабочей колонки нет — возвращаем в бэклог', () => {
    expect(uncompleteStep([backlog, done], true, done.id)).toEqual({ kind: 'move', column: backlog });
  });

  test('ни рабочей, ни бэклога — шага нет', () => {
    expect(uncompleteStep([done], false, done.id)).toBeNull();
  });
});
