import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, listRecords, recordReadScopeSql, type Viewer } from '../src/records.js';
import { readScopeOf } from '../src/dev/project-access.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * Аудит скорости 22.10.2026 на живой базе: видимость проектов считается
 * списками один раз на запрос (readScopeOf) вместо рекурсивных обходов в
 * каждом запросе — а отбирать участник обязан ровно то же самое.
 *
 * Участник M: закрытый чужой проект P1 (его задача T1 скрыта, хотя M в ней
 * исполнитель), проект P2 с выданным M доступом (его задача T2 видна, хотя M
 * к ней не причастен), задача T4 без проекта, где M исполнитель, и чужая T3.
 */
const MARK = `RSCOPE${Date.now()}`;
const SLOW = { timeout: 60000 };

let acc = 0;
let actor = 0;
let stranger = 0;
let memberId = 0;
let member: Viewer;
let closedProject = 0;
let grantedProject = 0;
const tasks: Record<'t1' | 't2' | 't3' | 't4', number> = { t1: 0, t2: 0, t3: 0, t4: 0 };

async function user(login: string, name: string): Promise<number> {
  return Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1,$2,$3,'member') RETURNING id`,
    [acc, `${MARK}-${login}`, name])).rows[0].id);
}

async function project(title: string): Promise<number> {
  return Number((await pool.query(`INSERT INTO records (account_id, object_type_id, title, author_id)
      SELECT $1, id, $2, $3 FROM object_types WHERE account_id=$1 AND key='project' LIMIT 1 RETURNING id`,
  [acc, `${MARK} ${title}`, actor])).rows[0].id);
}

async function task(title: string, assignee: number, projectId: number | null): Promise<number> {
  const id = (await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${title}`, data: {}, assigneeIds: [assignee], dueAt: TEST_DUE_AT,
  }, actor)).id;
  if (projectId != null) await pool.query('UPDATE records SET project_id=$2 WHERE id=$1', [id, projectId]);
  return id;
}

beforeAll(async () => {
  acc = await accountId();
  actor = await testActorId();
  // Владелец закрытого проекта обязателен (0121, project_access_closed_owner).
  stranger = await user('stranger', 'Чужой владелец');
  memberId = await user('member', 'Участник');
  member = { userId: memberId, role: 'member', isStaff: true };
  closedProject = await project('закрытый проект');
  grantedProject = await project('проект с доступом');
  await pool.query('INSERT INTO project_access(project_id, account_id, owner_id, mode) VALUES ($1,$2,$3,$4)',
    [closedProject, acc, stranger, 'private']);
  await pool.query('INSERT INTO project_access(project_id, account_id, owner_id, mode) VALUES ($1,$2,$3,$4)',
    [grantedProject, acc, stranger, 'selected']);
  await pool.query('INSERT INTO project_access_users(project_id, user_id, account_id) VALUES ($1,$2,$3)',
    [grantedProject, memberId, acc]);
  tasks.t1 = await task('в закрытом проекте', memberId, closedProject);
  tasks.t2 = await task('в проекте с доступом', actor, grantedProject);
  tasks.t3 = await task('чужая', actor, null);
  tasks.t4 = await task('своя', memberId, null);
});

afterAll(async () => {
  try {
    const ids = [...Object.values(tasks), closedProject, grantedProject].filter(Boolean);
    await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [ids]);
    await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [ids]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [Object.values(tasks).filter(Boolean)]);
    await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [[closedProject, grantedProject]]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[closedProject, grantedProject]]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [[stranger, memberId]]);
  } catch {
    /* ignore cleanup failure */
  }
});

describe('видимость проектов списками — то же, что обходы в запросе', () => {
  it('списки участника: закрытый проект скрыт со своей задачей, выданный — допущен', SLOW, async () => {
    const scope = await readScopeOf(member);
    expect(scope.hiddenIds).toEqual(expect.arrayContaining([closedProject, tasks.t1]));
    expect(scope.hiddenIds).not.toContain(tasks.t2);
    expect(scope.memberProjectIds).toEqual(expect.arrayContaining([grantedProject, tasks.t2]));
    expect(scope.memberProjectIds).not.toContain(tasks.t1);
    // Администратору список допущенных не нужен: его видимость — только закрытые проекты.
    expect((await readScopeOf({ userId: actor, role: 'owner', isStaff: true })).memberProjectIds).toBeUndefined();
  });

  it('участник видит одно и то же с обходами и со списками', SLOW, async () => {
    const ids = [...Object.values(tasks), closedProject, grantedProject];
    const visible = async (viewer: Viewer, precomputed: boolean) => {
      const params: unknown[] = [ids];
      const scope = recordReadScopeSql(viewer, params, precomputed ? await readScopeOf(viewer) : {});
      return (await pool.query(`SELECT r.id FROM records r WHERE r.id=ANY($1::bigint[]) ${scope} ORDER BY r.id`, params))
        .rows.map(row => Number(row.id));
    };
    expect(await visible(member, true)).toEqual(await visible(member, false));
    expect(await visible(member, true)).toEqual([grantedProject, tasks.t2, tasks.t4].sort((a, b) => a - b));
    const owner: Viewer = { userId: actor, role: 'owner', isStaff: true };
    expect(await visible(owner, true)).toEqual(await visible(owner, false));
  });

  it('справочник и список задач участника — без закрытого проекта и с выданным', SLOW, async () => {
    const rows = await listRecords('task', member, { taskScope: 'all', q: MARK, limit: 50 });
    expect(rows.map((r: { id: number }) => Number(r.id)).sort((a: number, b: number) => a - b))
      .toEqual([tasks.t2, tasks.t4].sort((a, b) => a - b));
  });
});
