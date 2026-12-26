import { describe, expect, it, vi } from 'vitest';
import { assertBoardNameFree, assertBoardRenameFree } from './board-name.js';

// GitLab #146: одинаковые имена рабочих досок в одном проекте больше не заводятся.
describe('имя доски в проекте — одно', () => {
  const db = (taken: boolean) => ({ query: vi.fn(async () => ({ rows: taken ? [{ '?column?': 1 }] : [] })) });

  it('свободное имя — проходит; сверка без регистра и пробелов, среди рабочих досок того же проекта', async () => {
    const free = db(false);
    await expect(assertBoardNameFree(free as never, 1, 7, '  Разработка ', 12)).resolves.toBeUndefined();
    const [sql, params] = free.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('lower(btrim(name)) = lower(btrim($3::text))');
    expect(sql).toContain('project_id IS NOT DISTINCT FROM $2::bigint');
    expect(sql).toContain('archived_at IS NULL AND closed_at IS NULL');
    expect(params).toEqual([1, 7, '  Разработка ', 12]);
  });

  it('занятое в проекте — 409 с понятным текстом', async () => {
    await expect(assertBoardNameFree(db(true) as never, 1, 7, 'Разработка'))
      .rejects.toMatchObject({ status: 409, message: 'В проекте уже есть доска «Разработка» — назовите новую иначе' });
  });

  it('занятое среди досок без проекта — так и сказано', async () => {
    await expect(assertBoardNameFree(db(true) as never, 1, null, 'Тест доска'))
      .rejects.toMatchObject({ status: 409, message: 'Доска «Тест доска» без проекта уже есть — назовите новую иначе' });
  });
});

describe('переименование и перенос доски', () => {
  it('ничего из имени и проекта не меняется — в базу не ходим', async () => {
    const q = { query: vi.fn() };
    await assertBoardRenameFree(q as never, 1, 5, {});
    expect(q.query).not.toHaveBeenCalled();
  });

  it('перенос в другой проект — имя сверяется с досками того проекта, саму доску не считаем', async () => {
    const q = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ name: 'Бэклог', projectId: 3 }] })
      .mockResolvedValueOnce({ rows: [] }) };
    await assertBoardRenameFree(q as never, 1, 5, { projectId: 9 });
    expect(q.query.mock.calls[1]![1]).toEqual([1, 9, 'Бэклог', 5]);
  });

  it('переименование в занятое имя своего проекта — 409', async () => {
    const q = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ name: 'Старое', projectId: 3 }] })
      .mockResolvedValueOnce({ rows: [{}] }) };
    await expect(assertBoardRenameFree(q as never, 1, 5, { name: 'Баги' })).rejects.toMatchObject({ status: 409 });
    expect(q.query.mock.calls[1]![1]).toEqual([1, 3, 'Баги', 5]);
  });
});
