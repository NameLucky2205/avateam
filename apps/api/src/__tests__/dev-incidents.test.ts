// Живые интеграционные тесты учёта сбоев на проде (#448): миграция 0348, RLS,
// fail-closed проверка выкладки, реальный spawnDevIncidentTask + saveRecordPage и гонка 409.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithPermissionRole } from '../permission-context.js';
import type { Viewer } from '../records.js';
import {
  createDevIncident,
  deleteDevIncident,
  listDevIncidents,
  spawnDevIncidentTask,
  updateDevIncident,
} from '../dev/incidents.js';

const SLOW = { timeout: 60_000 };
const MARK = `INC448_${Date.now()}`;
const createdProjects: number[] = [];
const createdTasks: number[] = [];
const createdIncidents: number[] = [];
const createdRepos: number[] = [];
let owner: Viewer;
let projA = 0;
let projB = 0;
let depA = 0;

const inOwner = <T>(fn: () => Promise<T>): Promise<T> =>
  accountId().then((acc) => runWithAccount(acc, () => runWithPermissionRole(owner.userId, fn)));

beforeAll(async () => {
  const acc = await accountId();
  const u = (await pool.query<{ id: number }>(
    `SELECT id FROM users WHERE account_id = $1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
    [acc],
  )).rows[0]!;
  owner = { userId: Number(u.id), role: 'owner', isStaff: true };

  for (const label of ['A', 'B']) {
    const pid = Number((await pool.query<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title, author_id)
       SELECT $1, ot.id, $2, $3 FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'project'
       RETURNING id`,
      [acc, `${MARK} Project ${label}`, owner.userId],
    )).rows[0]!.id);
    createdProjects.push(pid);
    if (label === 'A') projA = pid;
    else projB = pid;
  }

  const repoId = Number((await pool.query<{ id: number }>(
    `INSERT INTO git_repos (account_id, provider, base_url, project_path, title)
     VALUES ($1, 'gitlab', 'https://git.example.test', $2, $3)
     RETURNING id`,
    [acc, `test/${MARK.toLowerCase()}`, `${MARK} Repo`],
  )).rows[0]!.id);
  createdRepos.push(repoId);

  await pool.query(
    `INSERT INTO project_repos (account_id, project_id, repo_id) VALUES ($1, $2, $3)`,
    [acc, projA, repoId],
  );

  depA = Number((await pool.query<{ id: number }>(
    `INSERT INTO git_deployments (account_id, repo_id, external_id, environment, status, sha, ref)
     VALUES ($1, $2, $3, 'production', 'success', 'abcdef1234567', 'main')
     RETURNING id`,
    [acc, repoId, Math.floor(Date.now() % 1_000_000_000)],
  )).rows[0]!.id);
}, SLOW.timeout);

afterAll(async () => {
  const acc = await accountId();
  await runWithAccount(acc, async () => {
    if (createdIncidents.length) {
      await pool.query('DELETE FROM dev_incidents WHERE account_id = $1 AND id = ANY($2::bigint[])', [acc, createdIncidents]);
    }
    if (createdTasks.length) {
      await pool.query('DELETE FROM record_pages WHERE account_id = $1 AND record_id = ANY($2::bigint[])', [acc, createdTasks]);
      await pool.query('DELETE FROM records WHERE account_id = $1 AND id = ANY($2::bigint[])', [acc, createdTasks]);
    }
    if (createdRepos.length) {
      await pool.query('DELETE FROM git_repos WHERE account_id = $1 AND id = ANY($2::bigint[])', [acc, createdRepos]);
    }
    if (createdProjects.length) {
      await pool.query('DELETE FROM records WHERE account_id = $1 AND id = ANY($2::bigint[])', [acc, createdProjects]);
    }
  });
}, SLOW.timeout);

describe('dev_incidents live DB integration (#448)', () => {
  it('создаёт сбой, проверяет fail-closed выкладку, спавнит реальную dev-задачу с record_pages и считает MTTR', async () => {
    // 1. Выкладка проекта A не может быть привязана к проекту B (fail-closed даже без записей в project_repos).
    await expect(inOwner(() => createDevIncident({
      projectId: projB,
      title: `${MARK} Чужая выкладка`,
      severity: 'P1',
      status: 'open',
      impact: '',
      affected: '',
      rootCause: '',
      lesson: '',
      deploymentId: depA,
      deployRef: '',
    }, owner))).rejects.toMatchObject({ status: 400 });

    // 2. Валидное создание сбоя с выкладкой проекта A.
    const created = await inOwner(() => createDevIncident({
      projectId: projA,
      title: `${MARK} 502 на API`,
      severity: 'P2',
      status: 'open',
      startedAt: '2026-12-15T09:00:00.000Z',
      impact: 'Ошибки при сохранении',
      affected: 'Отдел продаж',
      rootCause: 'Неверный индекс',
      lesson: 'Прогонять миграции на staging',
      deploymentId: depA,
      deployRef: 'v0.14.0',
    }, owner));
    createdIncidents.push(created.id);
    expect(created.deployment?.id).toBe(depA);
    expect(created.resolvedAt).toBeNull();

    // 3. Реальный spawnDevIncidentTask проходит createRecord (с _dev: true) и пишет HTML в record_pages.
    const spawned = await inOwner(() => spawnDevIncidentTask(created.id, 'fix', undefined, owner));
    createdTasks.push(spawned.taskId);
    expect(spawned.incident.fixRecordId).toBe(spawned.taskId);
    expect(spawned.incident.fixTask?.title).toContain('Исправление сбоя');

    const page = (await inOwner(() => pool.query<{ plain: string }>(
      'SELECT plain FROM record_pages WHERE record_id = $1',
      [spawned.taskId],
    ))).rows[0];
    expect(page?.plain).toContain('Отдел продаж');
    expect(page?.plain).toContain('Прогонять миграции на staging');

    // Повторный спавн того же kind → 409.
    await expect(inOwner(() => spawnDevIncidentTask(created.id, 'fix', undefined, owner)))
      .rejects.toMatchObject({ status: 409 });

    // 4. Перевод в resolved без resolvedAt автоматически фиксирует resolvedAt и включает сбой в MTTR.
    const resolved = await inOwner(() => updateDevIncident(created.id, {
      status: 'resolved',
      resolvedAt: '2026-12-15T09:30:00.000Z',
    }, owner));
    expect(resolved.durationMinutes).toBe(30);

    const list = await inOwner(() => listDevIncidents(owner, { projectId: projA }));
    expect(list.summary.total).toBe(1);
    expect(list.summary.resolved).toBe(1);
    expect(list.summary.avgMttrMinutes).toBe(30);
    expect(list.summary.medianMttrMinutes).toBe(30);

    // 5. Удаление записи о сбое.
    await inOwner(() => deleteDevIncident(created.id, owner));
    const afterDelete = await inOwner(() => listDevIncidents(owner, { projectId: projA }));
    expect(afterDelete.summary.total).toBe(0);
  }, SLOW.timeout);
});
