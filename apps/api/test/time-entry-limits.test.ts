import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { addTimeEntry, updateTimeEntry } from '../src/time.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Учёт времени (QA 19.10.2026): GitLab #84 — запись на будущий день и 30 ч за
 * день принимались молча; GitLab #85 — POST принимал примечание любой длины,
 * а PATCH отказывал ему же («at most 500»).
 */
const SLOW = { timeout: 60000 };
const MARK = `TIMELIM-${Date.now()}`;
/** День в прошлом, где у тестового владельца заведомо нет чужих часов. */
const DAY = '2001-02-03';
let actorId: number;
let recordId: number;

beforeAll(async () => {
  actorId = await testActorId();
  recordId = Number(((await createTestTask(`${MARK} задача`)) as { id: number }).id);
  await pool.query('DELETE FROM time_entries WHERE user_id = $1 AND spent_on = $2::date', [actorId, DAY]);
}, SLOW.timeout);

afterAll(async () => {
  await pool.query('DELETE FROM time_entries WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
}, SLOW.timeout);

describe('пределы учёта времени', () => {
  it('будущий день — 400', async () => {
    await expect(addTimeEntry(recordId, actorId, 60, 'вперёд', { spentOn: '2099-01-01', actorId }))
      .rejects.toMatchObject({ status: 400 });
  }, SLOW.timeout);

  it('третья запись по 10 ч за один день — 400, первые две приняты', async () => {
    await addTimeEntry(recordId, actorId, 600, 'раз', { spentOn: DAY, actorId });
    const second = await addTimeEntry(recordId, actorId, 600, 'два', { spentOn: DAY, actorId });
    await expect(addTimeEntry(recordId, actorId, 600, 'три', { spentOn: DAY, actorId }))
      .rejects.toThrow(/больше суток/);
    // Правка своей же записи считает сумму без её прежних минут: 10 → 14 ч — ровно сутки.
    const edited = await updateTimeEntry(actorId, 'owner', second.id, { minutes: 14 * 60 });
    expect(edited.minutes).toBe(14 * 60);
    await expect(updateTimeEntry(actorId, 'owner', second.id, { minutes: 14 * 60 + 1 }))
      .rejects.toMatchObject({ status: 400 });
  }, SLOW.timeout);

  it('без дня — сегодняшний день в поясе вносящего, а не CURRENT_DATE базы', async () => {
    const entry = await addTimeEntry(recordId, actorId, 5, '', { actorId });
    expect(entry.spentOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }, SLOW.timeout);

  it('примечание длиннее 500 — 400 и при создании, и при правке; 500 — можно', async () => {
    await expect(addTimeEntry(recordId, actorId, 5, 'я'.repeat(600), { spentOn: DAY, actorId }))
      .rejects.toThrow(/не длиннее 500/);
    const ok = await addTimeEntry(recordId, actorId, 5, 'я'.repeat(500), { spentOn: '2001-02-04', actorId });
    expect(ok.note).toHaveLength(500);
    await expect(updateTimeEntry(actorId, 'owner', ok.id, { note: 'я'.repeat(501) }))
      .rejects.toMatchObject({ status: 400 });
  }, SLOW.timeout);
});
