import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { applyQualityFix, previewQualityFix } from '../src/data-quality.js';
import { createRecord, setStatus, updateRecord } from '../src/records.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `TASKDATES12-${Date.now()}`;
const EARLY = '2030-01-01T10:00:00.000Z';
const LATE = '2030-01-02T10:00:00.000Z';
let actorId: number;

async function task(name: string, dueAt: string, parentId?: number): Promise<number> {
  const row = await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${name}`, data: {}, assigneeIds: [actorId], dueAt, parentId,
  }, actorId);
  return Number(row.id);
}

beforeAll(async () => { actorId = await testActorId(); }, SLOW.timeout);

afterAll(async () => {
  await pool.query("UPDATE records SET parent_id = NULL WHERE title LIKE $1 || '%'", [MARK]);
  await pool.query("DELETE FROM records WHERE title LIKE $1 || '%'", [MARK]);
}, SLOW.timeout);

describe('GitLab #12 · срок подзадачи', () => {
  it('при создании и изменении сравнивает моменты времени, допускает равенство', SLOW, async () => {
    const parent = await task('родитель', EARLY);
    await expect(task('поздно', LATE, parent)).rejects.toMatchObject({ status: 400, code: 'subtask_due_after_parent' });
    const child = await task('точно в срок', '2030-01-01T19:00:00+09:00', parent);
    await expect(updateRecord(child, { dueAt: LATE }, actorId)).rejects.toMatchObject({ code: 'subtask_due_after_parent' });
    const rows = await pool.query('SELECT id, due_at FROM records WHERE parent_id=$1', [parent]);
    expect(rows.rows).toHaveLength(1);
    expect(Number(rows.rows[0].id)).toBe(child);
    expect(rows.rows[0].due_at.toISOString()).toBe(EARLY);
  });

  it('сверяет дедлайн с новым родителем и позволяет исправить обе даты одним запросом', SLOW, async () => {
    const child = await task('перенос', LATE);
    const parent = await task('новый родитель', EARLY);
    await expect(updateRecord(child, { parentId: parent }, actorId)).rejects.toMatchObject({ code: 'subtask_due_after_parent' });
    expect((await pool.query('SELECT parent_id FROM records WHERE id=$1', [child])).rows[0].parent_id).toBeNull();
    await updateRecord(child, { parentId: parent, dueAt: EARLY }, actorId);
    await updateRecord(child, { parentId: null, dueAt: LATE }, actorId);
  });

  it('не сдвигает срок родителя раньше открытых подзадач, пропускает закрытые и удалённые', SLOW, async () => {
    const parent = await task('сдвиг', LATE);
    const child = await task('открытая', LATE, parent);
    const trashed = await task('в корзине', LATE, parent);
    await pool.query('UPDATE records SET deleted_at=now() WHERE id=$1', [trashed]);
    await expect(updateRecord(parent, { dueAt: EARLY }, actorId)).rejects.toMatchObject({ code: 'parent_due_before_subtask' });
    await setStatus(child, 'done', actorId);
    await updateRecord(parent, { dueAt: EARLY }, actorId);
  });

  it('отменяет весь пакет центра качества, если после предпросмотра родителю сократили срок', SLOW, async () => {
    const viewer = { userId: actorId, role: 'owner' as const, isStaff: true };
    const first = await task('без родителя', LATE);
    const parent = await task('до массовой правки', LATE);
    const child = await task('в пакете', LATE, parent);
    const ids = [first, child];
    await pool.query('UPDATE records SET due_at=NULL WHERE id=ANY($1::bigint[])', [ids]);
    const preview = await previewQualityFix(viewer, 'missing_due', ids, { dueAt: LATE }) as { fingerprint: string };
    await updateRecord(parent, { dueAt: EARLY }, actorId);
    await expect(applyQualityFix(viewer, 'missing_due', ids, { dueAt: LATE }, preview.fingerprint))
      .rejects.toMatchObject({ status: 400, code: 'subtask_due_after_parent' });
    const check = await pool.query('SELECT due_at FROM records WHERE id=ANY($1::bigint[]) ORDER BY id', [ids]);
    expect(check.rows.map((r) => r.due_at)).toEqual([null, null]);
    const retry = await previewQualityFix(viewer, 'missing_due', ids, { dueAt: EARLY }) as { fingerprint: string };
    await expect(applyQualityFix(viewer, 'missing_due', ids, { dueAt: EARLY }, retry.fingerprint))
      .resolves.toEqual({ changed: 2 });
  });

  it('не позволяет пакетом поставить родителю срок раньше открытой подзадачи', SLOW, async () => {
    const viewer = { userId: actorId, role: 'owner' as const, isStaff: true };
    const parent = await task('срок отсутствует', LATE);
    const child = await task('подзадача со сроком', EARLY, parent);
    await pool.query('UPDATE records SET due_at=NULL WHERE id=$1', [parent]);
    const preview = await previewQualityFix(viewer, 'missing_due', [parent], { dueAt: EARLY }) as { fingerprint: string };
    await updateRecord(child, { dueAt: LATE }, actorId);
    await expect(applyQualityFix(viewer, 'missing_due', [parent], { dueAt: EARLY }, preview.fingerprint))
      .rejects.toMatchObject({ status: 400, code: 'parent_due_before_subtask' });
  });

  it('не ограничивает срок задачи датой родительского проекта', SLOW, async () => {
    const project = await createRecord({
      objectTypeKey: 'project', title: `${MARK} проект`, dueAt: EARLY, data: {}, assigneeIds: [],
    }, actorId);
    await task('из проекта', LATE, Number(project.id));
  });

  it('при параллельной правке родителя не записывает срок по устаревшим данным', SLOW, async () => {
    const parent = await task('блокировка', LATE);
    const child = await task('проверка блокировки', EARLY, parent);
    const other = await pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('UPDATE records SET due_at=$1 WHERE id=$2', [EARLY, parent]);
      await expect(updateRecord(child, { dueAt: LATE }, actorId)).rejects.toMatchObject({ status: 409 });
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
    await updateRecord(child, { dueAt: LATE }, actorId);
  });
});
