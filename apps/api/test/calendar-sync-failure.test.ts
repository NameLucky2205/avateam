import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import { pool } from '../src/db.js';
import {
  connectAccount, deleteAccount, listAccounts, createMeeting, getEvents,
} from '../src/calendar/model.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

vi.mock('../src/security/outbound-http.js', async (original) => ({
  ...await original<typeof import('../src/security/outbound-http.js')>(),
  safeOutboundFetch: vi.fn(async () => { throw new TypeError('fetch failed'); }),
}));

/**
 * Отказ внешнего календаря.
 *
 * Регресс: события собирались через Promise.all по всем подключениям, и один
 * недостижимый CalDAV/ICS (или протухший токен) ронял ВЕСЬ экран календаря —
 * вместе с задачами и встречами, которые лежат в нашей же базе. Пользователь
 * видел «fetch failed» и не мог понять, какое подключение сломано.
 *
 * Сломанное подключение — публичный ICS с подменённым сетевым отказом.
 * Сеть тесту не нужна; SSRF-защита проверяется отдельно, без её отключения.
 */
const MARK = `CALFAIL-${Date.now()}`;
const UNREACHABLE_ICS = 'https://calendar.example.invalid/nonexistent.ics';
const FROM = new Date('2031-03-01T00:00:00.000Z');
const TO = new Date('2031-04-01T00:00:00.000Z');

let viewer: Viewer;
let brokenId: number;
let meetingId: number;

beforeAll(async () => {
  const userId = await testActorId();
  viewer = { userId, role: 'owner', isStaff: true };

  brokenId = (await connectAccount(viewer, {
    provider: 'ics',
    name: `${MARK}-битый`,
    url: UNREACHABLE_ICS,
  })).id;

  const meeting = await createMeeting(viewer, {
    title: `${MARK}-встреча`,
    startAt: '2031-03-10T09:00:00.000Z',
    endAt: '2031-03-10T10:00:00.000Z',
  });
  meetingId = Number(meeting.id.split(':')[1]);
});

afterAll(async () => {
  await pool.query('DELETE FROM calendar_events WHERE id = $1', [meetingId]);
  await pool.query('DELETE FROM calendar_accounts WHERE name LIKE $1 || $2', [MARK, '%']);
});

describe('недоступный внешний календарь', () => {
  it('не уносит с собой встречи и задачи', async () => {
    const events = await getEvents(viewer, FROM, TO, 'mine');
    const titles = events.map((e) => e.title);
    expect(titles).toContain(`${MARK}-встреча`);
  });

  it('оставляет причину отказа на самом подключении', async () => {
    await getEvents(viewer, FROM, TO, 'mine');

    const broken = (await listAccounts(viewer)).find((a) => a.id === brokenId);
    // Не 'fetch failed' из недр undici, а причина, понятная человеку.
    expect(broken?.lastError).toBe('сервер календаря недоступен');
    expect(broken?.lastSyncAt).toBeNull(); // ни одной успешной синхронизации не было
  });

  it('исправное подключение отмечается успешным и без ошибки', async () => {
    // Подключение без кред работает на офлайн-моке — успешный опрос.
    const ok = await connectAccount(viewer, { provider: 'caldav', name: `${MARK}-рабочий` });
    await getEvents(viewer, FROM, TO, 'mine');

    const fresh = (await listAccounts(viewer)).find((a) => a.id === ok.id);
    expect(fresh?.lastError).toBeNull();
    expect(fresh?.lastSyncAt).not.toBeNull();

    await deleteAccount(viewer, ok.id);
  });
});
