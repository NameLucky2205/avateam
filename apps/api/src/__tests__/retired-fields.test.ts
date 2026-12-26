// Решение владельца 21.10.2026: «Прогресс, %» проекта — только расчёт по
// задачам. Поле выведено из употребления (options.retired, миграция 0212):
// ввод в него сервер не принимает, как у calc-поля, а хранимое значение не трогает.
import { describe, expect, it } from 'vitest';
import { stripCalcKeys } from '../calc.js';
import type { ObjectType } from '../metamodel.js';

const project = {
  id: 1, key: 'project', name: 'Проект', base: 'project', status_set_id: null, statuses: [],
  fields: [
    { id: 1, key: 'start', name: 'Старт', type: 'date', options: {}, set_name: 'Общий', position: 0 },
    { id: 2, key: 'progress', name: 'Прогресс, %', type: 'number', options: { hidden: true, retired: true }, set_name: 'Общий', position: 2 },
    { id: 3, key: 'score', name: 'Балл', type: 'calc', options: { formula: '1' }, set_name: 'Общий', position: 3 },
  ],
} as unknown as ObjectType;

describe('ввод в выведенное из употребления поле', () => {
  it('отрезается вместе с calc; остальные поля проходят, исходный объект цел', () => {
    const input = { start: '2026-10-21', progress: 40, score: 5 };
    expect(stripCalcKeys(project, input)).toEqual({ start: '2026-10-21' });
    expect(input).toEqual({ start: '2026-10-21', progress: 40, score: 5 });
  });

  it('поле просто скрытое в карточке (options.hidden) по-прежнему принимается', () => {
    const hiddenOnly = { ...project, fields: [{ ...project.fields[1]!, options: { hidden: true } }] } as ObjectType;
    expect(stripCalcKeys(hiddenOnly, { progress: 40 })).toEqual({ progress: 40 });
  });
});
