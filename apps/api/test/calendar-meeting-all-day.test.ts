import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { zonedDateStart, zonedParts } from '@avateam/shared';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createMeeting, getEvents } from '../src/calendar/model.js';
import type { Viewer } from '../src/records.js';

/**
 * GitLab #110 (жучок №214): встреча «весь день» 20.10, созданная в Якутске,
 * после смены пояса на Москву показывалась 19.10 — хранился момент «00:00
 * Якутска». Теперь хранится дата, и в любом поясе событие — 20.10.
 */
const SLOW = { timeout: 60_000 };
const MARK = `CALMEET-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let viewer: Viewer;

async function setZone(zone: string): Promise<void> {
  await pool.query('UPDATE users SET timezone = $2 WHERE id = $1', [viewer.userId, zone]);
}

beforeAll(async () => {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind, timezone) VALUES ($1, $2, 'Meeting all-day', 'member', 'staff', 'Asia/Yakutsk') RETURNING id`,
    [acc, MARK],
  )).rows[0];
  viewer = { userId: Number(row.id), role: 'member', isStaff: true };
}, SLOW.timeout);

afterAll(async () => {
  if (!viewer) return;
  const meetings = (await pool.query('DELETE FROM calendar_events WHERE owner_user_id = $1 RETURNING crm_record_id', [viewer.userId])).rows;
  const crmIds = meetings.flatMap(row => row.crm_record_id == null ? [] : [Number(row.crm_record_id)]);
  if (crmIds.length) await pool.query('DELETE FROM records WHERE id=ANY($1::bigint[])', [crmIds]);
  await pool.query('DELETE FROM users WHERE id = $1', [viewer.userId]);
}, SLOW.timeout);

describe('встреча «весь день» не уезжает при смене пояса (GitLab #110)', () => {
  it('создана в Якутске на 20.10 — в Москве и в Якутске она 20.10', SLOW, async () => {
    await setZone('Asia/Yakutsk');
    // Клиент присылает 00:00 своей даты в поясе календаря — как MeetingDialog.
    const created = await createMeeting(viewer, {
      title: `${MARK} весь день`, startAt: zonedDateStart('Asia/Yakutsk', 2026, 10, 20).toISOString(), allDay: true,
    });
    expect(zonedParts(new Date(created.startAt), 'Asia/Yakutsk')).toMatchObject({ month: 10, day: 20, hour: 0 });
    const stored = (await pool.query('SELECT start_at FROM calendar_events WHERE id = $1', [Number(created.id.split(':')[1])])).rows[0];
    expect(new Date(stored.start_at).toISOString()).toBe('2026-10-20T00:00:00.000Z');

    for (const zone of ['Europe/Moscow', 'Asia/Yakutsk', 'America/New_York']) {
      await setZone(zone);
      const events = await getEvents(viewer, zonedDateStart(zone, 2026, 10, 20), zonedDateStart(zone, 2026, 10, 21), 'mine');
      const mine = events.find((e) => e.title === `${MARK} весь день`);
      expect(mine, zone).toBeDefined();
      expect(zonedParts(new Date(mine!.startAt), zone), zone).toMatchObject({ month: 10, day: 20, hour: 0, minute: 0 });
    }
  });

  it('сохранённая по-старому (00:00 Якутска) показывается своей датой и в Москве', SLOW, async () => {
    const acc = await accountId();
    await pool.query(
      `INSERT INTO calendar_events (account_id, owner_user_id, calendar_account_id, title, start_at, all_day)
       VALUES ($1, $2, NULL, $3, '2026-10-21T15:00:00Z', true)`,
      [acc, viewer.userId, `${MARK} старая`],
    );
    await setZone('Europe/Moscow');
    const events = await getEvents(viewer, zonedDateStart('Europe/Moscow', 2026, 10, 22), zonedDateStart('Europe/Moscow', 2026, 10, 23), 'mine');
    expect(events.map((e) => e.title)).toContain(`${MARK} старая`);
  });
});

describe('встреча через полночь видна и в окне следующих суток (GitLab #109)', () => {
  it('20.10 23:30 — 21.10 00:30 по Якутску попадает в окно 21.10', SLOW, async () => {
    await setZone('Asia/Yakutsk');
    await createMeeting(viewer, {
      title: `${MARK} через полночь`,
      startAt: '2026-10-20T14:30:00.000Z', endAt: '2026-10-20T15:30:00.000Z', allDay: false,
    });
    const day21 = await getEvents(viewer, zonedDateStart('Asia/Yakutsk', 2026, 10, 21), zonedDateStart('Asia/Yakutsk', 2026, 10, 22), 'mine');
    expect(day21.map((e) => e.title)).toContain(`${MARK} через полночь`);
    const day22 = await getEvents(viewer, zonedDateStart('Asia/Yakutsk', 2026, 10, 22), zonedDateStart('Asia/Yakutsk', 2026, 10, 23), 'mine');
    expect(day22.map((e) => e.title)).not.toContain(`${MARK} через полночь`);
  });
});
