import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createRecord } from '../src/records.js';
import { handlePush } from '../src/integrations/gitlab.js';
import { testActorId } from './task-fixture.js';

/**
 * Вебхук GitLab трогает только задачи (аудит 16.10.2026): «#53362» в коммите
 * писал комментарий в договор.
 */
const SLOW = { timeout: 60000 };
const MARK = `GLREF${Date.now()}`;
const records: number[] = [];
let task = 0;
let deal = 0;

beforeAll(async () => {
  const actor = await testActorId();
  task = Number((await createRecord({ objectTypeKey: 'task', title: `${MARK} задача`, assigneeIds: [actor], dueAt: '2026-12-31T09:00:00Z' }, actor)).id);
  deal = Number((await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, data: { next_action: 'Проверить документы' }, assigneeIds: [actor] }, actor)).id);
  records.push(task, deal);
});

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
}, 60000);

describe('Вебхук GitLab: ссылки только на задачи (живая база)', () => {
  it('номер GitLab в скобках не оставляет следа у одноимённой задачи ERP', SLOW, async () => {
    const snapshot = async () => (await pool.query(
      `SELECT r.status_id, (SELECT count(*) FROM record_actions a
        WHERE a.record_id = r.id AND a.type = 'comment') AS comments FROM records r WHERE r.id = $1`,
      [task],
    )).rows[0];
    const before = await snapshot();
    const result = await handlePush({
      object_kind: 'push', ref: 'refs/heads/main', project: { name: 'avateam' },
      commits: [{ id: `${Date.now().toString(16)}abcdef0123456790`, message: `Правка (#${task})`, author: { name: 'Тест' } }],
    });
    expect(result.touched).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('коммит со ссылкой на задачу и на сделку — тронута только задача', SLOW, async () => {
    const result = await handlePush({
      object_kind: 'push', ref: 'refs/heads/main', project: { name: 'avateam' },
      commits: [{ id: `${Date.now().toString(16)}abcdef0123456789`, message: `Правка для AVA-${task} и AVA-${deal}`, author: { name: 'Тест' } }],
    });
    expect(result.touched.map(t => t.recordId)).toEqual([task]);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
    const dealActions = (await pool.query(`SELECT count(*)::int AS n FROM record_actions WHERE record_id = $1 AND type = 'comment'`, [deal])).rows[0].n;
    expect(dealActions).toBe(0);
  });
});
