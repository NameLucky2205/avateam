import { describe, expect, test } from 'vitest';
import { boardFullName, boardLabels } from './board-labels';

/*
 * Жучок №166: в «Отчётах» несколько «Разработка» и «Бэклог» подряд — какую
 * выбрать, было не понять. Одноимённым — проект, совпал и он — номер.
 */
describe('подписи досок в отчётах', () => {
  test('уникальное имя — как есть', () => {
    const labels = boardLabels([{ id: 1, name: 'Management + Development', projectName: 'Проектный офис' }]);
    expect(labels.get(1)).toBe('Management + Development');
  });

  test('одноимённые — с проектом; регистр и пробелы не делают их разными', () => {
    const labels = boardLabels([
      { id: 1, name: 'Разработка', projectName: 'AVATEAM' },
      { id: 2, name: 'разработка ', projectName: 'Dogma' },
    ]);
    expect(labels.get(1)).toBe('AVATEAM · Разработка');
    expect(labels.get(2)).toBe('Dogma · разработка ');
  });

  test('доска без проекта подписана «Без проекта»', () => {
    const labels = boardLabels([{ id: 1, name: 'Бэклог', projectName: null }, { id: 2, name: 'Бэклог', projectName: 'X' }]);
    expect(labels.get(1)).toBe('Без проекта · Бэклог');
  });

  test('совпали и имя, и проект — добавляем номер доски', () => {
    const labels = boardLabels([{ id: 5, name: 'Final', projectName: 'X' }, { id: 9, name: 'Final', projectName: 'X' }]);
    expect(labels.get(5)).toBe('X · Final · №5');
    expect(labels.get(9)).toBe('X · Final · №9');
  });

  test('полное имя для подсказки — с проектом, если он есть', () => {
    expect(boardFullName({ id: 1, name: 'Final', projectName: 'X' })).toBe('X · Final');
    expect(boardFullName({ id: 1, name: 'Final', projectName: null })).toBe('Final');
  });
});
