// «Прогресс» проекта — только расчёт по задачам (решение владельца 21.10.2026).
import { describe, test, expect } from 'vitest';
import { autoProgressText, isProjectProgressField, projectProgressLabel } from './project-progress';

describe('прогресс проекта в карточке', () => {
  test('доля закрытых задач словами', () => {
    expect(projectProgressLabel({ total: 10, closed: 3, percent: 30 })).toBe('30 % · закрыто 3 из 10 задач');
  });

  test('задач нет — так и пишем; расчёт неизвестен — прочерк, а не 0 %', () => {
    expect(projectProgressLabel({ total: 0, closed: 0, percent: null })).toBe('задач нет');
    expect(projectProgressLabel(null)).toBe('—');
    expect(autoProgressText(null)).toBeNull();
  });

  test('бывшее ручное поле «Прогресс» — только у проекта', () => {
    expect(isProjectProgressField('project', 'progress')).toBe(true);
    expect(isProjectProgressField('task', 'progress')).toBe(false);
    expect(isProjectProgressField('project', 'end')).toBe(false);
  });
});
