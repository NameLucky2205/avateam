// Новая задача GitLab попадает в проект своего репозитория, когда бот интеграции
// этого проекта не видит (GitLab #403). Обработчик и права настоящие, база живая.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord } from '../src/records.js';
import { canAccessProject } from '../src/dev/project-access.js';
import { handleIssueEvent, type GitlabIssueEvent } from '../src/integrations/gitlab-issue.js';
import { integrationActor } from '../src/integrations/gitlab.js';
import { testActorId } from './task-fixture.js';

const MARK = `issue-project-${crypto.randomUUID()}`;
const SLOW = { timeout: 60_000 };
let acc: number;
const projects: number[] = [];
const repos: number[] = [];

async function projectWithRepo(name: string, mode: 'all' | 'private'): Promise<{ projectId: number; path: string }> {
  const owner = await testActorId();
  const project = await createRecord({ objectTypeKey: 'project', title: `${MARK} ${name}`, projectVisibility: { mode, userIds: [] } }, owner);
  const projectId = Number(project.id);
  projects.push(projectId);
  const path = `${MARK}/${name}`;
  const { rows } = await bypassQuery<{ id: string }>(
    `INSERT INTO git_repos (account_id, base_url, project_path) VALUES ($1, 'https://git.test', $2) RETURNING id`, [acc, path]);
  repos.push(Number(rows[0]!.id));
  await bypassQuery('INSERT INTO project_repos (project_id, repo_id, account_id) VALUES ($1,$2,$3)', [projectId, rows[0]!.id, acc]);
  return { projectId, path };
}

const issue = (path: string, action: string, state: string): GitlabIssueEvent => ({
  object_kind: 'issue',
  user: { username: `${MARK}-никто` },
  project: { path_with_namespace: path },
  object_attributes: { iid: 7, title: `${MARK} задача`, description: 'что случилось', action, state },
} as GitlabIssueEvent);

const tasksOf = async (projectId: number) => (await pool.query<{ id: string; key: string }>(
  `SELECT r.id, s.key FROM records r JOIN object_types ot ON ot.id = r.object_type_id LEFT JOIN statuses s ON s.id = r.status_id
    WHERE r.account_id = $1 AND r.project_id = $2 AND ot.key = 'task' AND r.deleted_at IS NULL`, [acc, projectId])).rows;

beforeAll(async () => { acc = await accountId(); }, 60_000);

afterAll(async () => {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM records WHERE account_id=$1 AND project_id = ANY($2::bigint[])', [acc, projects]);
  const tasks = rows.map((r) => r.id);
  await bypassQuery('DELETE FROM git_issue_links WHERE account_id=$1 AND record_id = ANY($2::bigint[])', [acc, tasks]);
  await bypassQuery('DELETE FROM project_repos WHERE account_id=$1 AND project_id = ANY($2::bigint[])', [acc, projects]);
  await bypassQuery('DELETE FROM git_repos WHERE account_id=$1 AND id = ANY($2::bigint[])', [acc, repos]);
  await bypassQuery('DELETE FROM records WHERE account_id=$1 AND id = ANY($2::bigint[])', [acc, tasks]);
  await bypassQuery('DELETE FROM records WHERE account_id=$1 AND id = ANY($2::bigint[])', [acc, projects]);
  await pool.end();
}, 60_000);

describe('задача GitLab в проекте, которого бот не видит', () => {
  it.each(['all', 'private'] as const)('видимость проекта %s: задача одна, стоит в проекте и ждёт разбора', SLOW, (mode) => runWithAccount(acc, async () => {
    const { projectId, path } = await projectWithRepo(mode, mode);
    // Смысл теста в этом условии: у бота прав на проект нет.
    expect(await canAccessProject(projectId, { userId: await integrationActor(), role: 'member', isStaff: false })).toBe(false);

    const opened = await handleIssueEvent(issue(path, 'open', 'opened'));
    expect(opened).toMatchObject({ outcome: 'created', created: true });
    const tasks = await tasksOf(projectId);
    expect(tasks.map((t) => Number(t.id))).toEqual([opened.recordId]);
    const triage = await pool.query('SELECT state FROM dev_intake_state WHERE record_id=$1', [opened.recordId]);
    expect(triage.rows[0]?.state).toBe('open');

    // Повтор доставки и закрытие попадают в ту же задачу.
    expect(await handleIssueEvent(issue(path, 'open', 'opened'))).toMatchObject({ created: false, recordId: opened.recordId });
    await handleIssueEvent(issue(path, 'close', 'closed'));
    expect(await tasksOf(projectId)).toEqual([{ id: tasks[0]!.id, key: 'done' }]);
  }));
});
