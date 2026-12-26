// Роли участников проекта на живой базе (GitLab #397): сохраняются, читаются для
// смотрящего и НЕ меняют ни доступ, ни права. Чистые правила — dev/project-roles.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROJECT_ROLES } from '@avateam/shared';
import { pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { addAssignee, removeAssignee, rightsOfViewer, type Viewer } from '../records.js';
import { canAccessProject, saveProjectVisibility } from '../dev/project-access.js';
import { myProjectRoles, projectMembers, saveMemberRoles } from '../dev/project-roles.js';

const SLOW = { timeout: 60000 };
const MARK = `PROJROLES${Date.now()}`;
const ALL = PROJECT_ROLES.map((role) => role.key);
const users: number[] = [];
const projects: number[] = [];
let owner: Viewer;
let member: Viewer;
let observer: Viewer;
let outsider: Viewer;
let first = 0;
let second = 0;

async function person(login: string): Promise<Viewer> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, $2, 'member') RETURNING id`,
    [await accountId(), `${MARK}-${login}`])).rows[0].id);
  users.push(id);
  return { userId: id, role: 'member', isStaff: true };
}
async function project(title: string): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id)
     SELECT $1, ot.id, $2, $3 FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'project' RETURNING id`,
    [await accountId(), `${MARK} ${title}`, owner.userId])).rows[0].id);
  projects.push(id);
  return id;
}
/**
 * Проверка прав берёт аккаунт из контекста, который в приложении задаёт обработка
 * запроса. Без него она падает с ошибкой и про роли ничего не говорит.
 */
const inAccount = (check: () => Promise<void>) => async () => runWithAccount(await accountId(), check);
const rolesOf = async (projectId: number, viewer: Viewer) =>
  (await projectMembers(projectId)).find((m) => m.userId === viewer.userId)?.roles;

beforeAll(async () => {
  owner = await person('owner');
  member = await person('member');
  observer = await person('observer');
  outsider = await person('outsider');
  first = await project('первый');
  second = await project('второй');
  for (const id of [first, second]) await addAssignee(id, member.userId, 'participant', owner.userId);
  await addAssignee(first, observer.userId, 'auditor', owner.userId);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [projects]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [projects]);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('хранение и чтение', () => {
  it('у одного человека разные роли в разных проектах; «мои роли» отдают их смотрящему', SLOW, inAccount(async () => {
    await saveMemberRoles(first, member.userId, { roles: ['team_lead', 'developer'] }, owner.userId);
    await saveMemberRoles(second, member.userId, { roles: ['qa'] }, owner.userId);
    expect(await rolesOf(first, member)).toEqual(['developer', 'team_lead']);
    expect(await myProjectRoles(member)).toEqual([
      { projectId: second, projectName: `${MARK} второй`, roles: ['qa'] },
      { projectId: first, projectName: `${MARK} первый`, roles: ['developer', 'team_lead'] },
    ]);
    expect(await myProjectRoles(outsider)).toEqual([]);
  }));

  it('замена и снятие ролей; в ленте проекта остаётся след, повтор без изменений — без следа', SLOW, inAccount(async () => {
    await saveMemberRoles(second, member.userId, { roles: ['cto'] }, owner.userId);
    await saveMemberRoles(second, member.userId, { roles: ['cto'] }, owner.userId);
    expect(await rolesOf(second, member)).toEqual(['cto']);
    const log = async () => (await pool.query<{ text: string }>(
      `SELECT text FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'project_roles' ORDER BY id`, [second])).rows.map((r) => r.text);
    expect((await log()).filter((text) => text.endsWith(': CTO'))).toHaveLength(1);
    await saveMemberRoles(second, member.userId, { roles: [] }, owner.userId);
    expect(await rolesOf(second, member)).toEqual([]);
    expect((await log()).at(-1)).toMatch(/сняты$/);
  }));

  it('роль — только у участника; снятый с проекта исчезает и из «моих ролей», вернулся — роли с ним', SLOW, inAccount(async () => {
    await expect(saveMemberRoles(first, outsider.userId, { roles: ['qa'] }, owner.userId)).rejects.toMatchObject({ status: 409 });
    await saveMemberRoles(second, member.userId, { roles: ['devops'] }, owner.userId);
    await removeAssignee(second, member.userId, undefined, owner.userId);
    expect((await myProjectRoles(member)).map((r) => r.projectId)).toEqual([first]);
    await addAssignee(second, member.userId, 'participant', owner.userId);
    expect((await myProjectRoles(member)).find((r) => r.projectId === second)?.roles).toEqual(['devops']);
  }));
});

describe('роль не меняет права', () => {
  it('все роли сразу не прибавляют и не отнимают ни одного права', SLOW, inAccount(async () => {
    const snapshot = async () => ({
      member: await rightsOfViewer(first, member),
      observer: await rightsOfViewer(first, observer),
      access: await Promise.all([member, observer, outsider].map((v) => canAccessProject(first, v))),
    });
    await saveMemberRoles(first, member.userId, { roles: [] }, owner.userId);
    const before = await snapshot();
    // Опора сравнения: участник проект видит и права у обоих есть, это не сплошные отказы.
    expect(before.access[0]).toBe(true);
    expect(before.member).not.toBeNull();
    expect(before.observer).not.toBeNull();
    for (const viewer of [member, observer]) await saveMemberRoles(first, viewer.userId, { roles: ALL }, owner.userId);
    expect(await snapshot()).toEqual(before);
  }));

  it('роль не открывает закрытый проект, и «мои роли» его не выдают', SLOW, inAccount(async () => {
    await saveMemberRoles(first, member.userId, { roles: ['cto'] }, owner.userId);
    expect(await canAccessProject(first, member)).toBe(true);
    await saveProjectVisibility(pool, first, await accountId(), owner.userId, { mode: 'private', userIds: [] });
    expect(await canAccessProject(first, member)).toBe(false);
    expect((await myProjectRoles(member)).map((r) => r.projectId)).not.toContain(first);
  }));
});
