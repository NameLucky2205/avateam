import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { pool, runWithAccount } from '../db.js';
import { createPlanner, runDuePlanner } from '../planners/model.js';
import { recordExtrasRouter } from '../routes/record-extras-routes.js';
import { testActorId, createTestTask } from '../../test/task-fixture.js';
import { deleteWorkflow, type WorkflowStep } from './model.js';
import { onDomainEvent } from './triggers.js';

const mark = `automation-${Date.now()}`;
const slow = { timeout: 60000 };
let actor: number;
beforeAll(async () => { actor = await runWithAccount(1, () => testActorId()); });
afterEach(async () => runWithAccount(1, async () => {
  await pool.query('DELETE FROM buttons WHERE label=$1', [mark]);
  await pool.query('DELETE FROM workflows WHERE name=$1 AND account_id=1', [mark]);
  await pool.query('DELETE FROM planners WHERE name=$1 AND account_id=1', [mark]);
  await pool.query('DELETE FROM records WHERE title LIKE $1 AND account_id=1', [mark + '%']);
}));

async function plannerSnapshot(title: string, daysOverdue: number) {
  const plan = await createPlanner({
    name: mark, objectTypeKey: 'task', createdBy: actor,
    template: { title, assigneeIds: [actor], dueOffsetDays: 2 },
    schedule: { freq: 'daily', interval: 1 },
    nextRunAt: new Date(Date.now() - daysOverdue * 86400000 - 5000).toISOString(),
  });
  return (await pool.query<Parameters<typeof runDuePlanner>[0]>(
    `SELECT p.*, 'task' AS object_type_key, p.next_run_at::text AS expected_at, p.updated_at::text AS revision
       FROM planners p WHERE id=$1`, [plan.id],
  )).rows[0]!;
}

async function rule(steps: WorkflowStep[]) {
  const trigger = { type: 'record_event', event: 'updated', objectTypeKey: mark };
  return (await pool.query<{ id: number }>(
    `INSERT INTO workflows (account_id,name,trigger,steps,created_by)
     VALUES (1,$1,$2,$3,$4) RETURNING id`, [mark, JSON.stringify(trigger), JSON.stringify(steps), actor],
  )).rows[0]!.id;
}

function press(recordId: number, buttonId: number) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const url = `/records/${recordId}/buttons/${buttonId}`;
    const req = {
      method: 'POST', url, originalUrl: '/api' + url, headers: {},
      auth: { userId: actor, role: 'owner', isStaff: true }, body: {},
    } as unknown as Request;
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(body: unknown) { resolve({ status, body }); },
    } as unknown as Response;
    recordExtrasRouter(req, res, err => reject(err ?? new Error('Маршрут не найден')));
  });
}

describe('Фиксация автоматизаций в PostgreSQL', () => {
  it.each([0, 3])('два обработчика одного срока при отставании на %i дней', slow, days => runWithAccount(1, async () => {
    const title = mark + '-plan-' + days;
    const row = await plannerSnapshot(title, days);
    const result = await Promise.all([runDuePlanner(row), runDuePlanner(row)]);
    expect(result.filter(Boolean)).toHaveLength(1);
    expect((await pool.query('SELECT id FROM records WHERE title=$1', [title])).rows).toHaveLength(1);
    const { rows } = await pool.query('SELECT next_run_at FROM planners WHERE id=$1', [row.id]);
    // После #505 просроченный планировщик сдвигает следующий запуск строго в будущее,
    // а не догоняет каждый пропущенный день лавиной дубликатов.
    const nextMs = rows[0].next_run_at.getTime();
    expect(nextMs).toBeGreaterThan(Date.now() - 5000);
    expect(nextMs).toBeGreaterThan(row.next_run_at.getTime() + days * 86400000);
    expect(nextMs).toBeLessThanOrEqual(Date.now() + 86400000 + 3600000);
  }));

  it('ошибка создания сохраняет срок и назначает повтор', slow, () => runWithAccount(1, async () => {
    const row = await plannerSnapshot(mark + '-fail', 0);
    expect(await runDuePlanner({ ...row, template: { title: mark, assigneeIds: [-1] } })).toBe(false);
    const { rows } = await pool.query('SELECT * FROM planners WHERE id=$1', [row.id]);
    expect(rows[0]).toMatchObject({ next_run_at: row.next_run_at, last_run_at: null, failed_attempts: 1 });
    expect(rows[0].retry_at.getTime()).toBeGreaterThan(rows[0].last_failed_at.getTime());
    await pool.query('UPDATE planners SET retry_at=now() WHERE id=$1', [row.id]);
    expect(await runDuePlanner(row)).toBe(true);
  }));

  it('повтор события после создания подзадач не дублирует ни одно из двух правил', slow, () => runWithAccount(1, async () => {
    const task = await createTestTask(mark + '-parent') as { id: number };
    const ids: number[] = [];
    for (const suffix of ['a', 'b']) {
      ids.push(await rule([{
        id: 'step', type: 'create_record', config: {
          objectTypeKey: 'task', title: mark + '-' + suffix, parentFromTrigger: true,
          assigneeIds: [actor], dueAt: new Date(Date.now() + 86400000).toISOString(),
        },
      }]));
    }
    const event = () => onDomainEvent(1, 'record.updated', { objectTypeKey: mark, recordId: task.id }, String(task.id));
    expect(await event()).toBe(true);
    expect(await event()).toBe(true);
    expect((await pool.query('SELECT id FROM records WHERE parent_id=$1', [task.id])).rows).toHaveLength(2);
    expect((await pool.query('SELECT id FROM workflow_runs WHERE workflow_id=ANY($1)', [ids])).rows).toHaveLength(2);
  }));

  it('конкурентная доставка и повтор после сбоя второго шага не повторяют первый', slow, () => runWithAccount(1, async () => {
    const task = await createTestTask(mark + '-partial') as { id: number };
    const id = await rule([
      { id: 'first', type: 'add_comment', config: { text: mark } },
      { id: 'fail', type: 'set_field', config: {} },
    ]);
    const event = () => onDomainEvent(1, 'record.updated', { objectTypeKey: mark, recordId: task.id }, String(task.id));
    expect(await Promise.all([event(), event()])).toEqual([false, false]);
    expect(await event()).toBe(false);
    const runs = await pool.query('SELECT status, step_log FROM workflow_runs WHERE workflow_id=$1', [id]);
    expect(runs.rows).toMatchObject([{ status: 'failed', step_log: [{ status: 'success' }, { status: 'failed' }] }]);
    expect((await pool.query('SELECT id FROM record_actions WHERE record_id=$1 AND text=$2', [task.id, mark])).rows).toHaveLength(1);
  }));

  it('скрывает детали шага при ошибке кнопки, блокирует удаление и отключённое правило', slow,
    () => runWithAccount(1, async () => {
      const task = await createTestTask(mark + '-button') as { id: number };
      const id = await rule([
        { id: 'fail', type: 'set_field', config: {} },
        { id: 'skip', type: 'add_comment', config: { text: mark } },
      ]);
      const button = (await pool.query(
        `INSERT INTO buttons (object_type_id,label,workflow_id)
         SELECT object_type_id,$1,$2 FROM records WHERE id=$3 RETURNING id`, [mark, id, task.id],
      )).rows[0].id;
      const response = await press(task.id, button);
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ runId: expect.any(Number), status: 'failed', steps: [
        { stepId: 'fail', status: 'failed' }, { stepId: 'skip', status: 'skipped' },
      ] });
      expect(JSON.stringify(response.body)).not.toContain('fieldKey');
      await expect(deleteWorkflow({ userId: actor, role: 'owner', isStaff: true }, id)).rejects.toMatchObject({ status: 409 });
      await pool.query('UPDATE workflows SET active=false WHERE id=$1', [id]);
      expect(await press(task.id, button)).toMatchObject({ status: 409, body: { statusApplied: false } });
      await pool.query('UPDATE buttons SET workflow_id=NULL WHERE id=$1', [button]);
      expect(await press(task.id, button)).toMatchObject({ status: 409, body: { statusApplied: false } });
    }));
});
