import type { Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { clientTimeZoneMiddleware, CLIENT_TIMEZONE_HEADER } from '../src/client-timezone.js';
import { buildDimension, formatDateLabel, runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import { drillDownRecords as drillDownRecordsInAccount } from '../src/reports-drill.js';
import type { Viewer } from '../src/records.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);
const drillDownRecords = withTestAccount(drillDownRecordsInAccount);

/**
 * GitLab #128: date_trunc в UTC отправлял сделки, созданные в 00:00–08:59 по
 * Asia/Yakutsk, во вчерашний день. В «Продажах по времени» и отчётах с
 * date-измерением бакеты должны резаться в поясе пользователя (личный →
 * организация → X-Time-Zone → UTC), а провал (drill-down) обязан попадать в ту
 * же группу.
 */
const SLOW = { timeout: 60_000 };
const MARK = `RTZ-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const YAKUTSK = 'Asia/Yakutsk';

let accountId = 0;
let dealTypeId = 0;
let userNoTz: Viewer;
let userYakutsk: Viewer;
const createdUsers: number[] = [];

async function withClientZone<T>(zone: string, fn: () => Promise<T>): Promise<T> {
  let result!: Promise<T>;
  const req = {
    get: (name: string) => (name.toLowerCase() === CLIENT_TIMEZONE_HEADER ? zone : undefined),
  } as Request;
  clientTimeZoneMiddleware(req, {} as Response, () => {
    result = fn();
  });
  return result;
}

async function createDeal(title: string, createdAt: string, amount: number): Promise<number> {
  const row = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, data, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
    [accountId, dealTypeId, `${MARK} ${title}`, JSON.stringify({ amount }), createdAt],
  )).rows[0] as { id: number };
  return Number(row.id);
}

const byMarkFilter = { logic: 'AND' as const, items: [{ field: 'title', op: 'contains' as const, value: MARK }] };

beforeAll(async () => {
  const ot = (await pool.query(
    `SELECT ot.id, ot.account_id AS "accountId" FROM object_types ot WHERE ot.key = 'deal' LIMIT 1`,
  )).rows[0] as { id: number; accountId: number };
  dealTypeId = Number(ot.id);
  accountId = Number(ot.accountId);

  const u1 = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind, timezone)
     VALUES ($1, $2, 'No TZ', 'owner', 'staff', NULL) RETURNING id`,
    [accountId, `${MARK}-notz`],
  )).rows[0] as { id: number };
  const u2 = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind, timezone)
     VALUES ($1, $2, 'Yakutsk TZ', 'owner', 'staff', $3) RETURNING id`,
    [accountId, `${MARK}-ykt`, YAKUTSK],
  )).rows[0] as { id: number };
  createdUsers.push(Number(u1.id), Number(u2.id));
  userNoTz = { userId: Number(u1.id), role: 'owner', isStaff: true };
  userYakutsk = { userId: Number(u2.id), role: 'owner', isStaff: true };

  // 2026-10-19T22:39:00Z = 20.10.2026 07:39 Asia/Yakutsk (в UTC ещё 19.10)
  await createDeal('утро-20-октября', '2026-10-19T22:39:00.000Z', 12_000);
  // 2026-10-18T15:30:00Z = пн 19.10.2026 00:30 Asia/Yakutsk (в UTC ещё вс 18.10 — прошлая неделя)
  await createDeal('понедельник-утро', '2026-10-18T15:30:00.000Z', 5_000);
  // 2026-10-31T16:00:00Z = 01.11.2026 01:00 Asia/Yakutsk (в UTC ещё октябрь)
  await createDeal('первое-ноября', '2026-10-31T16:00:00.000Z', 7_000);
}, SLOW.timeout);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  if (createdUsers.length) {
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [createdUsers]);
  }
}, SLOW.timeout);

describe('date_trunc и подписи дат отчётов в часовом поясе (GitLab #128)', () => {
  it('buildDimension строит AT TIME ZONE с параметром, formatDateLabel форматирует без сдвига', () => {
    const dim = buildDimension({ kind: 'date', dateGranularity: 'day' }, 0, 4);
    expect(dim.labelExpr).toBe("(date_trunc('day', r.created_at AT TIME ZONE $4) AT TIME ZONE $4)");
    expect(formatDateLabel(new Date('2026-10-19T15:00:00.000Z'), 'day', YAKUTSK)).toBe('20.10.2026');
    expect(formatDateLabel(new Date('2026-10-18T15:00:00.000Z'), 'week', YAKUTSK)).toBe('нед. 19.10');
    expect(formatDateLabel(new Date('2026-10-31T15:00:00.000Z'), 'month', YAKUTSK)).toBe('ноябрь 2026');
  });

  it('сделка 2026-10-19T22:39Z (20.10 07:39 Якутск) попадает в 20.10.2026 при личном поясе и при X-Time-Zone', SLOW, async () => {
    const cfg: ReportConfig = {
      objectTypeKey: 'deal',
      dimension: { kind: 'date', dateGranularity: 'day' },
      metric: { kind: 'sum', fieldKey: 'amount' },
      chartType: 'line',
      filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: `${MARK} утро-20-октября` }] },
    };

    // 1. Личный пояс пользователя — Asia/Yakutsk
    const byPersonal = await runReport(cfg, userYakutsk);
    expect(byPersonal.rows).toHaveLength(1);
    expect(byPersonal.rows[0]).toMatchObject({
      label: '20.10.2026',
      value: 12_000,
      key: '2026-10-19T15:00:00.000Z',
    });

    // 2. Личный пояс не задан, организация UTC, браузер шлёт X-Time-Zone: Asia/Yakutsk
    const byHeader = await withClientZone(YAKUTSK, () => runReport(cfg, userNoTz));
    expect(byHeader.rows).toHaveLength(1);
    expect(byHeader.rows[0]).toMatchObject({
      label: '20.10.2026',
      value: 12_000,
      key: '2026-10-19T15:00:00.000Z',
    });

    // 3. Провал в записи по ключу бакета находит ровно эту сделку
    const drill = await withClientZone(YAKUTSK, () =>
      drillDownRecords(cfg, userNoTz, undefined, byHeader.rows[0]!.key!, null));
    expect(drill.total).toBe(1);
    expect(drill.rows[0]?.title).toContain('утро-20-октября');

    // 4. В UTC та же сделка относится к 19.10.2026
    const byUtc = await runReport(cfg, userNoTz, { timeZone: 'UTC' });
    expect(byUtc.rows[0]?.label).toBe('19.10.2026');
  });

  it('неделя и месяц также режутся по локальному календарю Asia/Yakutsk', SLOW, async () => {
    const weekRes = await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'date', dateGranularity: 'week' },
      metric: { kind: 'sum', fieldKey: 'amount' },
      chartType: 'line',
      filter: {
        logic: 'AND',
        items: [{ field: 'title', op: 'contains', value: `${MARK} понедельник-утро` }],
      },
    }, userYakutsk);
    expect(weekRes.rows).toHaveLength(1);
    expect(weekRes.rows[0]).toMatchObject({ label: 'нед. 19.10', value: 5_000 });

    const monthRes = await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'date', dateGranularity: 'month' },
      metric: { kind: 'sum', fieldKey: 'amount' },
      chartType: 'line',
      filter: {
        logic: 'AND',
        items: [{ field: 'title', op: 'contains', value: `${MARK} первое-ноября` }],
      },
    }, userYakutsk);
    expect(monthRes.rows).toHaveLength(1);
    expect(monthRes.rows[0]).toMatchObject({ label: 'ноябрь 2026', value: 7_000 });
  });

  it('сводный отчёт с date-осью использует пояс пользователя', SLOW, async () => {
    const res = await runReport({
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      dimension2: { kind: 'date', dateGranularity: 'day' },
      metric: { kind: 'sum', fieldKey: 'amount' },
      chartType: 'table',
      filter: byMarkFilter,
    }, userYakutsk);
    expect(res.pivot!.columns.map((c) => c.label)).toEqual(['19.10.2026', '20.10.2026', '01.11.2026']);
    expect(res.pivot!.grandTotal).toBe(24_000);
  });
});
