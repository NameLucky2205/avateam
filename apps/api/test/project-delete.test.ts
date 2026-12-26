import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { deleteEmptyProject, projectDeleteCheck } from '../src/dev/project-delete.js';
import { testActorId } from './task-fixture.js';

/**
 * GitLab #372 на живой базе: удалить можно только пустой проект. Задача в
 * Корзине тоже держит проект — её ещё можно восстановить.
 */
const MARK = `PDEL${Date.now()}`;
const SLOW = { timeout: 60000 };

let acc = 0;
let actor = 0;
let owner: Viewer;
const made: number[] = [];

async function record(typeKey: string, title: string, project: number | null = null): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, project_id)
     SELECT $1, id, $2, $3, $4 FROM object_types WHERE account_id = $1 AND key = $5 LIMIT 1 RETURNING id`,
    [acc, `${MARK} ${title}`, actor, project, typeKey])).rows[0].id);
  made.push(id);
  return id;
}

beforeAll(async () => {
  acc = await accountId();
  actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
}, SLOW.timeout);

afterAll(async () => {
  try {
    if (made.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [made]);
  } catch { /* уборка не должна ронять прогон */ }
});

describe('удаление проекта (GitLab #372)', () => {
  it('пустой проект уходит в Корзину, строка остаётся', SLOW, async () => {
    const id = await record('project', 'пустой');
    expect(await projectDeleteCheck(id)).toEqual({ tasks: 0, children: 0, releaseTasks: false });
    await deleteEmptyProject(id, owner);
    const row = (await pool.query('SELECT deleted_at FROM records WHERE id = $1', [id])).rows[0];
    expect(row.deleted_at).not.toBeNull();
  });

  it('проект с задачей не удаляется; задача в Корзине тоже держит проект', SLOW, async () => {
    const id = await record('project', 'с задачей');
    const task = await record('task', 'задача', id);
    await expect(deleteEmptyProject(id, owner)).rejects.toMatchObject({ status: 409 });
    await pool.query('UPDATE records SET deleted_at = now() WHERE id = $1', [task]);
    expect((await projectDeleteCheck(id)).tasks).toBe(1);
    await expect(deleteEmptyProject(id, owner)).rejects.toMatchObject({ status: 409 });
    const row = (await pool.query('SELECT deleted_at FROM records WHERE id = $1', [id])).rows[0];
    expect(row.deleted_at).toBeNull();
  });

  it('несуществующий и уже удалённый проект — 404', SLOW, async () => {
    await expect(deleteEmptyProject(2147483000, owner)).rejects.toMatchObject({ status: 404 });
    const id = await record('project', 'дважды');
    await deleteEmptyProject(id, owner);
    await expect(deleteEmptyProject(id, owner)).rejects.toMatchObject({ status: 404 });
  });
});
