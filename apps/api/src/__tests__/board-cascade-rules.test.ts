import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import {
  AUTO_CLOSE_PARENT_COMMENT,
  maybeAutoCloseParent,
  primaryBoardCascadeRules,
} from '../record-cascade.js';

describe('board cascade rules — unit (GitLab #334)', () => {
  const query = vi.fn();
  const client = { query } as unknown as pg.PoolClient;

  beforeEach(() => {
    query.mockReset();
  });

  it('primaryBoardCascadeRules возвращает false/false, когда карточка не на доске', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    expect(await primaryBoardCascadeRules(client, 10)).toEqual({
      autoCloseParent: false,
      autoCloseChildren: false,
    });
  });

  it('primaryBoardCascadeRules читает флаги первичной доски с ORDER BY is_primary DESC, id ASC', async () => {
    query.mockResolvedValueOnce({ rows: [{ autoCloseParent: true, autoCloseChildren: false }] });
    const rules = await primaryBoardCascadeRules(client, 10);
    expect(rules).toEqual({ autoCloseParent: true, autoCloseChildren: false });
    expect(String(query.mock.calls[0]?.[0])).toContain('ORDER BY rl.is_primary DESC, rl.id ASC');
  });

  it('maybeAutoCloseParent защищается от циклов через visited', async () => {
    const transitionParent = vi.fn();
    const closed = await maybeAutoCloseParent(client, {
      accountId: 1,
      parentId: 100,
      triggerChildId: 101,
      actorId: 5,
      visited: new Set([100, 101]),
      transitionParent,
    });
    expect(closed).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(transitionParent).not.toHaveBeenCalled();
  });

  it('maybeAutoCloseParent защищается от чрезмерной глубины дерева', async () => {
    const transitionParent = vi.fn();
    const deepVisited = new Set(Array.from({ length: 16 }, (_, i) => i + 1));
    const closed = await maybeAutoCloseParent(client, {
      accountId: 1,
      parentId: 999,
      triggerChildId: 16,
      actorId: 5,
      visited: deepVisited,
      transitionParent,
    });
    expect(closed).toBe(false);
    expect(query).not.toHaveBeenCalled();
    expect(transitionParent).not.toHaveBeenCalled();
  });

  it('maybeAutoCloseParent не закрывает родителя, если все подзадачи отменены (doneCount = 0)', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: 100, typeKey: 'task', statusSetId: 1, statusActive: true }] })
      .mockResolvedValueOnce({ rows: [{ autoCloseParent: true, autoCloseChildren: false }] })
      .mockResolvedValueOnce({ rows: [{ openCount: 0, doneCount: 0 }] });

    const transitionParent = vi.fn();
    const closed = await maybeAutoCloseParent(client, {
      accountId: 1,
      parentId: 100,
      triggerChildId: 101,
      actorId: 5,
      visited: new Set([101]),
      transitionParent,
    });
    expect(closed).toBe(false);
    expect(transitionParent).not.toHaveBeenCalled();
  });

  it.each([
    ['block', 'allow', true],
    ['allow', 'block', false],
  ] as const)('учитывает правило чек-листа типа %s и проекта %s', async (typeRule, projectRule, allowed) => {
    query
      .mockResolvedValueOnce({ rows: [{
        id: 100, typeKey: 'task', projectId: 7, statusSetId: 1, statusActive: true,
        checklist: [{ text: 'Проверить', done: false }],
      }] })
      .mockResolvedValueOnce({ rows: [{ autoCloseParent: true }] })
      .mockResolvedValueOnce({ rows: [{ openCount: 0, doneCount: 1 }] })
      .mockResolvedValueOnce({ rows: [{ value: {
        types: { task: { children: 'confirm', checklist: typeRule } },
        projects: { 7: { children: 'confirm', checklist: projectRule } },
      } }] })
      .mockResolvedValueOnce({ rows: [{ key: 'done', active: false }] })
      .mockResolvedValueOnce({ rows: [] });
    const transitionParent = vi.fn();
    const closed = await maybeAutoCloseParent(client, {
      accountId: 4, parentId: 100, triggerChildId: 101, actorId: 5, visited: new Set([101]), transitionParent,
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('account_settings'), [4, 'tasks.completionPolicies']);
    expect(closed).toBe(allowed);
    expect(transitionParent).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(query.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO record_actions'))).toBe(allowed);
  });

  it('maybeAutoCloseParent переводит родителя в done и пишет системный комментарий при 0 открытых и >= 1 готовой', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: 100, typeKey: 'task', statusSetId: 1, statusActive: true }] })
      .mockResolvedValueOnce({ rows: [{ autoCloseParent: true, autoCloseChildren: false }] })
      .mockResolvedValueOnce({ rows: [{ openCount: 0, doneCount: 1 }] })
      .mockResolvedValueOnce({
        rows: [
          { key: 'new', active: true },
          { key: 'done', active: false },
          { key: 'cancelled', active: false },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const transitionParent = vi.fn(async () => undefined);
    const visited = new Set([101]);
    const closed = await maybeAutoCloseParent(client, {
      accountId: 1,
      parentId: 100,
      triggerChildId: 101,
      actorId: 5,
      visited,
      transitionParent,
    });

    expect(closed).toBe(true);
    expect(transitionParent).toHaveBeenCalledTimes(1);
    expect(transitionParent).toHaveBeenCalledWith(100, 'done', new Set([101, 100]));
    // Исходный Set не мутируется
    expect(visited.has(100)).toBe(false);
    const insertCall = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(insertCall).toBeTruthy();
    expect(insertCall?.[1]).toEqual([
      100,
      5,
      AUTO_CLOSE_PARENT_COMMENT,
      JSON.stringify({ kind: 'cascade', action: 'auto_closed_parent', triggerChildId: 101 }),
    ]);
  });
});
