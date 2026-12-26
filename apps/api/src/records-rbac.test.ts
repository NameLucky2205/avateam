import { afterAll, describe, it, expect } from 'vitest';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { getRecord, isRecordAuditor, type Viewer } from './records.js';
import { findTool } from './mcp/tools.js';

// TASK-70: закрыть дыры RBAC — auditor read-only на конкретной записи и
// project_id в видимости (memberScopeSql/canView). Живая БД, как permissions.test.ts:
// своя MARK-помеченная песочница (тип/команда/пользователи/записи), чистим в afterAll.

const MARK = `RBAC-${Date.now()}`;
const userIds: number[] = [];
const teamIds: number[] = [];
const recordIds: number[] = [];

async function makeObjectType(): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,'RBAC MARK','task') RETURNING id`,
    [acc, `${MARK}_type_${Math.random().toString(36).slice(2)}`]
  )).rows[0].id as number;
  return id;
}

async function makeUser(label: string): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1,$2,$3) RETURNING id`,
    [acc, `${MARK}_${label}_${Math.random().toString(36).slice(2, 8)}`, label]
  )).rows[0].id as number;
  userIds.push(id);
  return id;
}

async function makeTeam(): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO teams (account_id, name) VALUES ($1,$2) RETURNING id`,
    [acc, `${MARK}_team_${Math.random().toString(36).slice(2, 8)}`]
  )).rows[0].id as number;
  teamIds.push(id);
  return id;
}

async function makeRecord(
  ot: number, opts: { authorId?: number | null; teamId?: number | null; projectId?: number | null; title?: string } = {}
): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, team_id, project_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [acc, ot, opts.title ?? 'MARK record', opts.authorId ?? null, opts.teamId ?? null, opts.projectId ?? null]
  )).rows[0].id as number;
  recordIds.push(id);
  return id;
}

function viewerOf(userId: number): Viewer {
  return { userId, role: 'member', isStaff: true };
}

describe('records RBAC: участник ПРОЕКТА видит его задачи (project_id в видимости)', () => {
  it('member команды проекта видит задачу без общей команды/авторства/исполнительства', async () => {
    const otId = await makeObjectType();
    const projectAuthor = await makeUser('project-author');
    const projectTeamMember = await makeUser('project-team-member');
    const stranger = await makeUser('stranger');
    const teamId = await makeTeam();
    await pool.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2)', [teamId, projectTeamMember]);

    const projectId = await makeRecord(otId, { authorId: projectAuthor, teamId, title: 'MARK Project' });
    // Задача: другой автор, БЕЗ команды и БЕЗ исполнителей — единственная связь
    // с viewer'ом идёт через project_id → команда проекта.
    const taskId = await makeRecord(otId, { authorId: projectAuthor, projectId, title: 'MARK Task' });

    // ДО фикса это было null: memberScopeSql/canView не заглядывали в project_id.
    expect(await getRecord(taskId, viewerOf(projectTeamMember))).not.toBeNull();
    // Посторонний по-прежнему не видит — фикс не расширяет видимость сверх проекта.
    expect(await getRecord(taskId, viewerOf(stranger))).toBeNull();
  });
});

describe('records RBAC: auditor — только чтение на конкретной записи', () => {
  it('isRecordAuditor отличает auditor от обычного исполнителя той же записи', async () => {
    const ot = await makeObjectType();
    const auditorUser = await makeUser('auditor');
    const assigneeUser = await makeUser('assignee');
    const recId = await makeRecord(ot, { title: 'MARK Auditor Record' });
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'auditor')`, [recId, auditorUser]);
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')`, [recId, assigneeUser]);

    expect(await isRecordAuditor(recId, auditorUser)).toBe(true);
    expect(await isRecordAuditor(recId, assigneeUser)).toBe(false);
  });

  it('MCP update_record: auditor получает 403, обычный исполнитель — правит запись', async () => {
    const ot = await makeObjectType();
    const auditorUser = await makeUser('auditor-mcp');
    const assigneeUser = await makeUser('assignee-mcp');
    const recId = await makeRecord(ot, { title: 'MARK Before' });
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'auditor')`, [recId, auditorUser]);
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')`, [recId, assigneeUser]);

    const updateTool = findTool('update_record');
    expect(updateTool).not.toBeNull();

    // auditor: can(type,'member','edit') разрешает по дефолту (строки прав нет),
    // но роль auditor НА ЭТОЙ ЗАПИСИ должна перекрыть это 403'ей.
    await expect(
      updateTool!.handler({ id: recId, patch: { title: 'blocked' } }, viewerOf(auditorUser))
    ).rejects.toMatchObject({ status: 403 });

    // обычный исполнитель той же записи — правка проходит как раньше.
    const updated = await updateTool!.handler(
      { id: recId, patch: { title: 'allowed' } }, viewerOf(assigneeUser)
    ) as { title: string };
    expect(updated.title).toBe('allowed');
  });
});

afterAll(async () => {
  try {
    if (recordIds.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordIds]);
  } catch { /* ignore cleanup failure */ }
  try {
    if (teamIds.length) {
      await pool.query('DELETE FROM team_members WHERE team_id = ANY($1::bigint[])', [teamIds]);
      await pool.query('DELETE FROM teams WHERE id = ANY($1::bigint[])', [teamIds]);
    }
  } catch { /* ignore cleanup failure */ }
  try {
    if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [userIds]);
  } catch { /* ignore cleanup failure */ }
  try {
    await pool.query(`DELETE FROM object_types WHERE key LIKE $1 || '%'`, [MARK]);
  } catch { /* ignore cleanup failure */ }
  await pool.end();
});
