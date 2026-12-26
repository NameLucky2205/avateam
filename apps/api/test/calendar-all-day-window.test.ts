import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zonedDateStart, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { connectAccount, getEvents } from '../src/calendar/model.js';
import type { Viewer } from '../src/records.js';

const SLOW = { timeout: 60_000 };
const MARK = `CALDATE-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const CASES = [
  { timeZone: 'America/Los_Angeles', year: 2030, month: 10, day: 6 },
  { timeZone: 'Asia/Yakutsk', year: 2030, month: 10, day: 6 },
  { timeZone: 'America/Los_Angeles', year: 2030, month: 3, day: 10 },
  { timeZone: 'America/Santiago', year: 2026, month: 9, day: 6 },
];
let viewer: Viewer;
let calendarId: number;
let originalDemo: string | undefined;

beforeAll(async () => {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind) VALUES ($1, $2, 'All-day test', 'member', 'staff') RETURNING id`,
    [acc, MARK],
  )).rows[0];
  viewer = { userId: row.id, role: 'member', isStaff: true };
  calendarId = (await connectAccount(viewer, { provider: 'ics', name: MARK })).id;
  originalDemo = process.env.CALENDAR_DEMO;
  process.env.CALENDAR_DEMO = '1';

  for (const [index, c] of CASES.entries()) {
    for (const offset of [-1, 0, 1]) {
      const startAt = new Date(Date.UTC(c.year, c.month - 1, c.day + offset));
      const endAt = new Date(Date.UTC(c.year, c.month - 1, c.day + offset + 1));
      await pool.query(
        `INSERT INTO calendar_events (account_id, owner_user_id, calendar_account_id, title, start_at, end_at, all_day)
         VALUES ($1, $2, $3, $4, $5, $6, true)`,
        [acc, viewer.userId, calendarId, `${MARK}-${index}-date-${offset}`, startAt, endAt],
      );
    }
    await pool.query(
      `INSERT INTO calendar_events (account_id, owner_user_id, calendar_account_id, title, start_at, end_at, all_day)
       VALUES ($1, $2, $3, $4, $5, $6, false)`,
      [acc, viewer.userId, calendarId, `${MARK}-${index}-timed`,
        zonedTimeToInstant(c.timeZone, c.year, c.month, c.day, 12),
        zonedTimeToInstant(c.timeZone, c.year, c.month, c.day, 13)],
    );
  }
}, SLOW.timeout);

afterAll(async () => {
  if (originalDemo === undefined) delete process.env.CALENDAR_DEMO;
  else process.env.CALENDAR_DEMO = originalDemo;
  if (!viewer) return;
  await pool.query('DELETE FROM calendar_accounts WHERE id = $1', [calendarId]);
  await pool.query('DELETE FROM users WHERE id = $1', [viewer.userId]);
}, SLOW.timeout);

describe('all-day внешнего календаря на границе местных суток', () => {
  for (const [index, c] of CASES.entries()) {
    it(`${c.timeZone}: DATE ${c.month}/${c.day} попадает в свой день, даты запаса не попадают`, SLOW, async () => {
      await pool.query('UPDATE users SET timezone = $2 WHERE id = $1', [viewer.userId, c.timeZone]);
      const from = zonedDateStart(c.timeZone, c.year, c.month, c.day);
      const to = zonedDateStart(c.timeZone, c.year, c.month, c.day + 1);
      const events = await getEvents(viewer, from, to, 'mine');
      const ownCase = events.filter((event) => event.title.startsWith(`${MARK}-${index}-`));
      expect(ownCase.map((event) => event.title)).toEqual(expect.arrayContaining([`${MARK}-${index}-date-0`, `${MARK}-${index}-timed`]));
      expect(ownCase.map((event) => event.title)).not.toContain(`${MARK}-${index}-date--1`);
      expect(ownCase.map((event) => event.title)).not.toContain(`${MARK}-${index}-date-1`);
      const allDay = ownCase.find((event) => event.allDay)!;
      expect(allDay.startAt).toBe(from.toISOString());
      expect(allDay.endAt).toBe(to.toISOString());
      expect(zonedParts(new Date(allDay.startAt), c.timeZone)).toMatchObject({ month: c.month, day: c.day, hour: c.timeZone === 'America/Santiago' ? 1 : 0 });
      expect(ownCase.find((event) => !event.allDay)?.startAt)
        .toBe(zonedTimeToInstant(c.timeZone, c.year, c.month, c.day, 12).toISOString());
    });
  }

  it('пропущенная DATE не срывает остальные внешние события', SLOW, async () => {
    await pool.query('UPDATE users SET timezone = $2 WHERE id = $1', [viewer.userId, 'Pacific/Apia']);
    const acc = await accountId();
    await pool.query(
      `INSERT INTO calendar_events (account_id, owner_user_id, calendar_account_id, title, start_at, all_day)
       VALUES ($1, $2, $3, $4, '2011-12-30T00:00:00Z', true),
              ($1, $2, $3, $5, '2011-12-31T00:00:00Z', true)`,
      [acc, viewer.userId, calendarId, `${MARK}-skipped-date`, `${MARK}-next-valid-date`],
    );
    const events = await getEvents(viewer, new Date('2011-12-29T00:00:00Z'), new Date('2012-01-02T00:00:00Z'), 'mine');
    expect(events.map((event) => event.title)).not.toContain(`${MARK}-skipped-date`);
    expect(events.map((event) => event.title)).toContain(`${MARK}-next-valid-date`);
  });
});
