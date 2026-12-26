import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zonedDateStart, zonedTimeToInstant } from '@avateam/shared';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { getEvents, getEventsSnapshot } from '../src/calendar/model.js';
import { createRecord, type Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * GitLab #117 (жучок №137): задача со сроком только датой хранится 23:59 в
 * поясе и в календаре «Обзора» показывалась «23:59 QA-TEST …». Срок датой —
 * «весь день»; срок с выбранным временем остаётся со временем.
 */
const SLOW = { timeout: 60_000 };
const MARK = `CALTASK-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const ZONE = 'Asia/Yakutsk';
let viewer: Viewer;
const taskIds: number[] = [];

async function task(title: string, dueAt: Date): Promise<number> {
  const created = await createRecord(
    { objectTypeKey: 'task', title: `${MARK} ${title}`, data: {}, assigneeIds: [viewer.userId], dueAt: dueAt.toISOString() },
    await testActorId(),
  ) as { id: number };
  taskIds.push(Number(created.id));
  return Number(created.id);
}

beforeAll(async () => {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind, timezone) VALUES ($1, $2, 'Task all-day', 'member', 'staff', $3) RETURNING id`,
    [acc, MARK, ZONE],
  )).rows[0];
  viewer = { userId: Number(row.id), role: 'member', isStaff: true };
  await task('датой-2359', zonedTimeToInstant(ZONE, 2030, 10, 19, 23, 59));
  await task('датой-0000', zonedTimeToInstant(ZONE, 2030, 10, 19, 0, 0));
  await task('датой-1200z', new Date('2030-10-19T12:00:00.000Z'));
  await task('со временем', zonedTimeToInstant(ZONE, 2030, 10, 19, 15, 0));
}, SLOW.timeout);

afterAll(async () => {
  if (taskIds.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [taskIds]);
  if (viewer) await pool.query('DELETE FROM users WHERE id = $1', [viewer.userId]);
}, SLOW.timeout);

describe('задачи в календаре: срок датой — «весь день» (GitLab #117, #328)', () => {
  it('только 23:59 в поясе — allDay; 00:00 локального времени, 12:00 UTC (21:00 Якутск) и 15:00 — нет', SLOW, async () => {
    const from = zonedDateStart(ZONE, 2030, 10, 19);
    const to = zonedDateStart(ZONE, 2030, 10, 20);
    for (const events of [await getEvents(viewer, from, to, 'mine'), (await getEventsSnapshot(viewer, from, to, 'mine')).events]) {
      const mine = events.filter((e) => e.title.startsWith(MARK));
      expect(mine.find((e) => e.title.endsWith('датой-2359'))?.allDay).toBe(true);
      expect(mine.find((e) => e.title.endsWith('датой-0000'))?.allDay).toBe(false);
      expect(mine.find((e) => e.title.endsWith('датой-1200z'))?.allDay).toBe(false);
      expect(mine.find((e) => e.title.endsWith('со временем'))?.allDay).toBe(false);
    }
  });
});
