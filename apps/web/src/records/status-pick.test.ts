import { describe, expect, it } from 'vitest';
import { listedStatuses, pickableStatuses } from './status-pick';

const statuses = [
  { key: 'new', name: 'Новая' },
  { key: 'in_progress', name: 'В работе' },
  { key: 'legacy_proc', name: 'Устаревший процесс', archived: true },
  { key: 'article', name: 'Актуальная статья', archived: true },
];

describe('архивные статусы из Planfix не предлагаются (жучок №116, п. 4)', () => {
  it('в выборе статуса архивных нет', () => {
    expect(pickableStatuses(statuses).map((s) => s.key)).toEqual(['new', 'in_progress']);
  });

  it('текущий статус записи остаётся в выборе, даже архивный: иначе он пропал бы из поля', () => {
    expect(pickableStatuses(statuses, 'legacy_proc').map((s) => s.key)).toEqual(['new', 'in_progress', 'legacy_proc']);
  });

  it('в фильтре и на канбане архивный статус виден, только если у записей он есть', () => {
    expect(listedStatuses(statuses, new Set(['new'])).map((s) => s.key)).toEqual(['new', 'in_progress']);
    expect(listedStatuses(statuses, new Set(['article'])).map((s) => s.key)).toEqual(['new', 'in_progress', 'article']);
  });

  it('статусы без признака (старый сервер) — как раньше, все', () => {
    const plain = [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }];
    expect(pickableStatuses(plain)).toEqual(plain);
    expect(listedStatuses(plain, new Set())).toEqual(plain);
  });
});
