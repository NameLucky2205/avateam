import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createRecord, setStatus, type Viewer } from '../src/records.js';
import { projectTaskProgress } from '../src/project-progress.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * GitLab #29 (жучок №154): «Прогресс, %» проекта не считался по задачам —
 * у всех проектов стоял прочерк.
 */
const SLOW = { timeout: 60000 };
const MARK = `PROGRESS-${Date.now()}`;
let viewer: Viewer;
let projectId: number;
let otherTask: number;

async function task(title: string, inProject: boolean): Promise<number> {
  const rec = await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${title}`, assigneeIds: [viewer.userId], dueAt: TEST_DUE_AT, data: {},
    ...(inProject ? { projectId } : {}),
  }, viewer.userId) as { id: number };
  return Number(rec.id);
}

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  projectId = Number((await createRecord({ objectTypeKey: 'project', title: `${MARK} проект`, data: {}, assigneeIds: [] }, viewer.userId) as { id: number }).id);
}, SLOW.timeout);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
}, SLOW.timeout);

describe('прогресс проекта по задачам', () => {
  it('без задач — percent null, а не 0', async () => {
    expect(await projectTaskProgress(projectId, viewer)).toEqual({ total: 0, closed: 0, percent: null });
  }, SLOW.timeout);

  it('закрыта одна из трёх — 33 %; задачи вне проекта и в Корзине не в счёт', async () => {
    const a = await task('a', true);
    await task('b', true);
    await task('c', true);
    const trashed = await task('d', true);
    otherTask = await task('чужая', false);
    await setStatus(a, 'done', viewer.userId);
    await setStatus(otherTask, 'done', viewer.userId);
    await pool.query('UPDATE records SET deleted_at = now() WHERE id = $1', [trashed]);
    expect(await projectTaskProgress(projectId, viewer)).toEqual({ total: 3, closed: 1, percent: 33 });
  }, SLOW.timeout);

  it('не проект — null (маршрут ответит 404)', async () => {
    expect(await projectTaskProgress(otherTask, viewer)).toBeNull();
  }, SLOW.timeout);
});
