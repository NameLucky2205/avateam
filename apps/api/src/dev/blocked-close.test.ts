// След «закрыта при открытом блокере» в ленте задачи: модульные проверки и
// проверки на PostgreSQL по всем путям завершения — общая смена статуса (её
// зовут REST /status, /batch и перенос на доске), MCP, вебхук GitLab, сценарий.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { pool, runWithAccount } from '../db.js';
import { addLink } from '../links.js';
import { createRecord, recordHistory, setStatus, type Viewer } from '../records.js';
import { moveForward } from '../integrations/gitlab.js';
import { findTool } from '../mcp/tools.js';
import { formatBlockedCloseText, isCompletingTransition, logCloseWithOpenBlockers } from './blocked-close.js';

const SLOW = { timeout: 60_000 };

describe('след закрытия при открытом блокере: правила без базы', () => {
  it('завершением считает переход открытой задачи в конечный статус, кроме отмены', () => {
    const open = { active: true };
    expect(isCompletingTransition('task', open, { key: 'done', active: false })).toBe(true);
    expect(isCompletingTransition('task', { active: null }, { key: 'released', active: false })).toBe(true);
    expect(isCompletingTransition('task', open, { key: 'cancelled', active: false })).toBe(false);
    expect(isCompletingTransition('task', open, { key: 'in_progress', active: true })).toBe(false);
    // Уже закрытая задача: «Выполнена» → «Отменена» и обратно завершением не считается.
    expect(isCompletingTransition('task', { active: false }, { key: 'done', active: false })).toBe(false);
    expect(isCompletingTransition('deal', open, { key: 'done', active: false })).toBe(false);
  });

  it('пишет один блокер в единственном числе, несколько — списком, длинный список сокращает', () => {
    expect(formatBlockedCloseText([61234])).toBe('закрыта при открытом блокере AVA-61234');
    expect(formatBlockedCloseText([5, 8])).toBe('закрыта при открытых блокерах AVA-5, AVA-8');
    expect(formatBlockedCloseText([1, 2, 3, 4, 5, 6, 7]))
      .toBe('закрыта при открытых блокерах AVA-1, AVA-2, AVA-3, AVA-4, AVA-5 и ещё 2');
  });

  it('без открытых блокеров в ленту ничего не пишет', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const ids = await logCloseWithOpenBlockers({ query } as unknown as pg.PoolClient, 1, 10, 7);
    expect(ids).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('с открытыми блокерами пишет системное действие от имени закрывшего', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: '8' }, { id: 9 }] }).mockResolvedValue({ rows: [] });
    const ids = await logCloseWithOpenBlockers({ query } as unknown as pg.PoolClient, 1, 10, 7);
    expect(ids).toEqual([8, 9]);
    const [sql, params] = query.mock.calls[1]!;
    expect(sql).toContain("'system'");
    expect(params.slice(0, 3)).toEqual([10, 7, 'закрыта при открытых блокерах AVA-8, AVA-9']);
    expect(JSON.parse(params[3])).toEqual({ kind: 'blocker', action: 'closed_while_blocked', blockerIds: [8, 9] });
  });
});

describe('след закрытия при открытом блокере: PostgreSQL', () => {
  const tag = `blocked-close-362-${Date.now()}`;
  const createdRecordIds: number[] = [];
  let owner: Viewer;
  let projectId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const row = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!row) throw new Error('В тестовой БД не найден активный owner');
      owner = { userId: Number(row.id), role: 'owner', isStaff: true };
      const project = await createRecord(
        { objectTypeKey: 'project', title: `Проект ${tag}`, data: {}, assigneeIds: [owner.userId] },
        owner.userId,
      );
      projectId = Number(project.id);
      createdRecordIds.push(projectId);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      if (!createdRecordIds.length) return;
      await pool.query('DELETE FROM notifications WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
      await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [createdRecordIds]);
      await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
      await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
      await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
    });
  }, SLOW.timeout);

  async function makeTask(title: string): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task', title: `${title} ${tag}`, statusKey: 'new', projectId,
        dueAt: '2026-12-30T10:00:00.000Z', data: {}, assigneeIds: [owner.userId],
      },
      owner.userId,
    );
    const id = Number(rec.id);
    createdRecordIds.push(id);
    return id;
  }

  /** Заблокированная задача: один блокер связью «блокирует», второй — «зависит от». */
  async function makeBlocked(): Promise<{ task: number; blockers: number[] }> {
    const first = await makeTask('Блокер 1');
    const second = await makeTask('Блокер 2');
    const task = await makeTask('Заблокированная');
    await addLink(first, task, 'blocks', owner);
    await addLink(task, second, 'depends', owner);
    return { task, blockers: [first, second] };
  }

  async function traces(recordId: number): Promise<Array<{ text: string; authorId: number | null; payload: Record<string, unknown> }>> {
    return (await pool.query(
      `SELECT text, author_id AS "authorId", payload FROM record_actions
        WHERE record_id = $1 AND type = 'system' AND payload->>'kind' = 'blocker' ORDER BY id`,
      [recordId],
    )).rows.map((r) => ({ ...r, authorId: r.authorId == null ? null : Number(r.authorId) }));
  }

  it('общая смена статуса оставляет след с обоими блокерами, он виден в «Истории»', async () => {
    await runWithAccount(1, async () => {
      const { task, blockers } = await makeBlocked();
      await setStatus(task, 'done', owner.userId, { role: 'owner' });
      const found = await traces(task);
      expect(found).toHaveLength(1);
      expect(found[0]!.text).toBe(`закрыта при открытых блокерах AVA-${blockers[0]}, AVA-${blockers[1]}`);
      expect(found[0]!.authorId).toBe(owner.userId);
      expect(found[0]!.payload).toMatchObject({ action: 'closed_while_blocked', blockerIds: blockers });
      const history = await recordHistory(task, owner);
      expect(history.some((h) => h.kind === 'blocker' && h.text === found[0]!.text)).toBe(true);
    });
  }, SLOW.timeout);

  it('задача без блокера и задача с уже закрытым блокером следа не получают', async () => {
    await runWithAccount(1, async () => {
      const free = await makeTask('Свободная');
      await setStatus(free, 'done', owner.userId, { role: 'owner' });
      expect(await traces(free)).toEqual([]);

      const blocker = await makeTask('Закрытый блокер');
      const task = await makeTask('Разблокированная');
      await addLink(blocker, task, 'blocks', owner);
      await setStatus(blocker, 'done', owner.userId, { role: 'owner' });
      await setStatus(task, 'done', owner.userId, { role: 'owner' });
      expect(await traces(task)).toEqual([]);
    });
  }, SLOW.timeout);

  it('отмена заблокированной задачи и переход между открытыми статусами следа не оставляют', async () => {
    await runWithAccount(1, async () => {
      const { task } = await makeBlocked();
      await setStatus(task, 'in_progress', owner.userId, { role: 'owner' });
      await setStatus(task, 'cancelled', owner.userId, { role: 'owner' });
      expect(await traces(task)).toEqual([]);
    });
  }, SLOW.timeout);

  it('повторное завершение после возврата в работу оставляет новый след, тот же статус — нет', async () => {
    await runWithAccount(1, async () => {
      const { task } = await makeBlocked();
      await setStatus(task, 'done', owner.userId, { role: 'owner' });
      await setStatus(task, 'done', owner.userId, { role: 'owner' });
      expect(await traces(task)).toHaveLength(1);
      await setStatus(task, 'in_progress', owner.userId, { role: 'owner' });
      await setStatus(task, 'done', owner.userId, { role: 'owner' });
      expect(await traces(task)).toHaveLength(2);
    });
  }, SLOW.timeout);

  it('MCP set_status не запрещает завершение и оставляет след', async () => {
    await runWithAccount(1, async () => {
      const { task, blockers } = await makeBlocked();
      await findTool('set_status')!.handler({ recordId: task, statusKey: 'done' }, owner);
      const found = await traces(task);
      expect(found).toHaveLength(1);
      expect(found[0]!.payload).toMatchObject({ blockerIds: blockers });
    });
  }, SLOW.timeout);

  it('вебхук GitLab (служебный переход) не запрещает завершение и оставляет след', async () => {
    await runWithAccount(1, async () => {
      const { task } = await makeBlocked();
      expect(await moveForward(task, 'done', owner.userId)).toBe('done');
      expect(await traces(task)).toHaveLength(1);
    });
  }, SLOW.timeout);
});
