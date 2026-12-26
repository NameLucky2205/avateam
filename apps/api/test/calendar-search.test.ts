import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { createMeeting, searchMeetings } from '../src/calendar/model.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * «Поиск везде» находит свои встречи календаря (жучок №151): встреча
 * «QA-TEST … (событие)» на 20.10 в палитре не находилась вовсе.
 */
const MARK = `CALSEARCH${Date.now()}`;
const SLOW = { timeout: 60000 };

let viewer: Viewer;
const meetingIds: number[] = [];

beforeAll(async () => {
  const userId = await testActorId();
  viewer = { userId, role: 'owner', isStaff: true };
  for (const title of [`${MARK} планёрка`, `${MARK} 100% готово`, `${MARK} 1000 готово`]) {
    const meeting = await createMeeting(viewer, {
      title, startAt: '2031-05-20T06:00:00.000Z', endAt: '2031-05-20T07:00:00.000Z',
    });
    meetingIds.push(Number(meeting.id.split(':')[1]));
  }
});

afterAll(async () => {
  await pool.query('DELETE FROM calendar_events WHERE id = ANY($1::bigint[])', [meetingIds]);
});

describe('поиск встреч календаря', () => {
  it('находит свою встречу по слову из названия', SLOW, async () => {
    const hits = await searchMeetings(`${MARK} планёрка`, viewer);
    expect(hits.map((h) => h.title)).toEqual([`${MARK} планёрка`]);
    expect(hits[0]?.startAt).toBe('2031-05-20T06:00:00.000Z');
  });

  it('чужие встречи не находит', SLOW, async () => {
    const stranger: Viewer = { userId: -1, role: 'owner', isStaff: true };
    expect(await searchMeetings(MARK, stranger)).toEqual([]);
  });

  it('«%» ищется буквально, а не как «что угодно»', SLOW, async () => {
    const hits = await searchMeetings(`${MARK} 100%`, viewer);
    expect(hits.map((h) => h.title)).toEqual([`${MARK} 100% готово`]);
  });

  it('пустой запрос — пусто, без похода в базу', SLOW, async () => {
    expect(await searchMeetings('   ', viewer)).toEqual([]);
  });
});
