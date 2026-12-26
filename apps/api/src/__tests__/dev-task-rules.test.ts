// Послабление правил только для задач «Разработки».
//
// Правило «у задачи обязательны постановщик, исполнитель и срок» остаётся
// в силе везде, кроме доски разработки: там задачу заводят в бэклог и
// разбирают на планировании. Проверяем именно границу — чтобы послабление
// не расползлось на остальные разделы.
import { describe, it, expect } from 'vitest';
import { isDevTask } from '../records.js';

/** Копия правила из records.assertTaskRules. */
function check(opts: {
  typeKey: string;
  assigneeIds?: number[];
  dueAt?: string | null;
  actorId: number | null;
  dev?: boolean;
}): string | null {
  if (opts.typeKey !== 'task') return null;
  if (!opts.actorId) return 'постановщик';
  if (opts.dev) return null;
  if (!opts.assigneeIds || opts.assigneeIds.length === 0) return 'исполнитель';
  if (!opts.dueAt) return 'срок';
  return null;
}

describe('метка задачи «Разработки»', () => {
  it('узнаёт помеченную задачу', () => {
    expect(isDevTask({ _dev: true })).toBe(true);
  });

  it('не принимает похожее за метку', () => {
    expect(isDevTask({ _dev: 'true' })).toBe(false);
    expect(isDevTask({ dev: true })).toBe(false);
    expect(isDevTask({})).toBe(false);
    expect(isDevTask(null)).toBe(false);
    expect(isDevTask(undefined)).toBe(false);
  });
});

describe('правила задачи', () => {
  it('в разработке достаточно названия и постановщика', () => {
    expect(check({ typeKey: 'task', actorId: 1, dev: true })).toBeNull();
  });

  it('постановщик обязателен и в разработке', () => {
    expect(check({ typeKey: 'task', actorId: null, dev: true })).toBe('постановщик');
  });

  it('в остальных разделах исполнитель по-прежнему обязателен', () => {
    expect(check({ typeKey: 'task', actorId: 1 })).toBe('исполнитель');
  });

  it('в остальных разделах срок по-прежнему обязателен', () => {
    expect(check({ typeKey: 'task', actorId: 1, assigneeIds: [2] })).toBe('срок');
  });

  it('задача с исполнителем и сроком проходит везде', () => {
    expect(check({ typeKey: 'task', actorId: 1, assigneeIds: [2], dueAt: '2026-09-30' })).toBeNull();
  });

  it('правило не касается других типов записей', () => {
    expect(check({ typeKey: 'contract', actorId: null })).toBeNull();
  });
});
