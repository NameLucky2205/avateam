import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { financeRouter } from '../finance/routes.js';
import { canSeeFinance } from '../finance/config.js';
import * as approval from '../finance/plan-control.js';
import { pool } from '../db.js';

// Гейт финансов обязан закрывать ТОЛЬКО свои маршруты.
//
// financeRouter смонтирован как app.use('/api', financeRouter), поэтому его
// middleware видит каждый запрос к /api/*. Пока гейт стоял без пути, любой
// не-владелец получал 403 на всём, что смонтировано ниже: календарь, привязки,
// ERP, /api/users, права типов, безопасность и админка. Владелец проходил гейт
// и ничего не замечал — на боевом это выглядело как «у администраторов пропал
// раздел Админ».

const app = express();
// Подделываем сессию: роль приходит заголовком, как будто её положил requireAuth.
app.use((req, _res, next) => {
  req.auth = {
    userId: Number(req.headers['x-test-user'] ?? 1), accountId: Number(req.headers['x-test-account'] ?? 1), role: String(req.headers['x-test-role'] ?? 'admin'),
    login: String(req.headers['x-test-login'] ?? 'admin'), isStaff: req.headers['x-test-external'] !== '1',
  } as never;
  next();
});
app.use('/api', financeRouter);
app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.sendStatus(err.status ?? 400);
});
app.get('/api/admin/users', (_req, res) => { res.json({ ok: true }); });

let server: Server;
let base = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
});

describe('гейт раздела «Финансы»', () => {
  const owner = { userId: 7, accountId: 1, role: 'owner', login: 'admin', isStaff: true };
  it('требует настроенные идентификаторы, текущую роль, логин и тип учётки', () => {
    vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '1');
    vi.stubEnv('FINANCE_OWNER_USER_ID', '7');
    try {
      expect(canSeeFinance(owner)).toBe(true);
      expect(canSeeFinance(undefined)).toBe(false);
      for (const change of [{ userId: 1 }, { accountId: 38 }, { role: 'admin' }, { role: 'member' },
        { login: 'new-owner' }, { isStaff: false }]) {
        expect(canSeeFinance({ ...owner, ...change })).toBe(false);
      }
      for (const invalid of [undefined, '', '0', '-1', '7,8', '7e0', '7.0', '9007199254740993']) {
        vi.stubEnv('FINANCE_OWNER_USER_ID', invalid);
        expect(canSeeFinance(owner)).toBe(false);
      }
      vi.stubEnv('FINANCE_OWNER_USER_ID', '7');
      vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', undefined);
      expect(canSeeFinance(owner)).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it('проверяет отдельные списки согласования до запроса к плану даже для владельца', async () => {
    const read = vi.spyOn(approval, 'planControl').mockResolvedValue({ kind: 'bdr', year: 2027, months: [] });
    const dbQuery = vi.spyOn(pool, 'query').mockImplementation((async () => ({ rows: [] })) as never);
    const load = (role: string, account = 1) => fetch(base + '/api/finance/plan-control?kind=bdr&year=2027', {
      headers: { 'x-test-role': role, 'x-test-account': String(account) },
    });
    try {
      vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '1');
      vi.stubEnv('FINANCE_OWNER_USER_ID', '1');
      vi.stubEnv('FINANCE_ALLOWED_LOGINS', 'admin');
      vi.stubEnv('FINANCE_PLAN_EDIT_LOGINS', '');
      vi.stubEnv('FINANCE_PLAN_CONTROL_LOGINS', 'controller');
      vi.stubEnv('FINANCE_PLAN_APPROVE_LOGINS', ' , ');
      expect((await load('owner')).status).toBe(403);
      vi.stubEnv('FINANCE_PLAN_APPROVE_LOGINS', 'another');
      expect((await load('owner', 2)).status).toBe(403);
      expect(read).not.toHaveBeenCalled();
      // В режиме single_owner второй owner/admin не проходит canSeeFinance → hasOtherApprover = false (без deadlock периода).
      dbQuery.mockResolvedValueOnce({
        rows: [{ id: 2, role: 'owner', login: 'another', is_staff: true }],
      } as never);
      expect((await load('owner')).status).toBe(200);
      expect(read).toHaveBeenLastCalledWith({ kind: 'bdr', year: 2027 },
        { userId: 1, edit: true, approve: false, control: false, hasOtherApprover: false });
      vi.stubEnv('FINANCE_PLAN_APPROVE_LOGINS', ' Admin ');
      expect((await load('member')).status).toBe(403);
      expect(read).toHaveBeenCalledTimes(1);
      dbQuery.mockResolvedValueOnce({ rows: [] } as never);
      expect((await load('owner')).status).toBe(200);
      expect(read).toHaveBeenLastCalledWith({ kind: 'bdr', year: 2027 },
        { userId: 1, edit: true, approve: true, control: false, hasOtherApprover: false });
      // В режиме owners второй пользователь должен пройти И canSeeFinance, И FINANCE_PLAN_APPROVE_LOGINS.
      vi.stubEnv('FINANCE_ACCESS_MODE', 'owners');
      vi.stubEnv('FINANCE_ALLOWED_LOGINS', 'admin,cfo');
      vi.stubEnv('FINANCE_PLAN_APPROVE_LOGINS', 'admin,cfo');
      vi.stubEnv('FINANCE_PLAN_CONTROL_LOGINS', 'admin,controller');
      // Другой admin без допуска в FINANCE_ALLOWED_LOGINS или не из APPROVE_LOGINS → false.
      dbQuery.mockResolvedValueOnce({
        rows: [
          { id: 2, role: 'admin', login: 'other-admin', is_staff: true },
          { id: 3, role: 'owner', login: 'second-owner', is_staff: true },
          { id: 4, role: 'admin', login: 'cfo', is_staff: false },
        ],
      } as never);
      expect((await load('owner')).status).toBe(200);
      expect(read).toHaveBeenLastCalledWith({ kind: 'bdr', year: 2027 },
        { userId: 1, edit: true, approve: true, control: true, hasOtherApprover: false });
      // Активный staff-admin cfo проходит и canSeeFinance, и FINANCE_PLAN_APPROVE_LOGINS → true.
      dbQuery.mockResolvedValueOnce({
        rows: [{ id: 5, role: 'admin', login: 'cfo', is_staff: true }],
      } as never);
      expect((await load('owner')).status).toBe(200);
      expect(read).toHaveBeenLastCalledWith({ kind: 'bdr', year: 2027 },
        { userId: 1, edit: true, approve: true, control: true, hasOtherApprover: true });
    } finally {
      dbQuery.mockRestore();
      read.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('не трогает чужие маршруты: администратор доходит до админки', async () => {
    const r = await fetch(`${base}/api/admin/users`, { headers: { 'x-test-role': 'admin' } });

    expect(r.status).toBe(200);
  });

  it('не трогает чужие маршруты и для рядового сотрудника', async () => {
    const r = await fetch(`${base}/api/admin/users`, { headers: { 'x-test-role': 'member' } });

    expect(r.status).toBe(200);
  });

  it('закрывает отчёты и операции другим владельцам и всем прежним спискам разрешений', async () => {
    vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '1');
    vi.stubEnv('FINANCE_OWNER_USER_ID', '1');
    for (const name of ['ALLOWED', 'PLAN_EDIT', 'PLAN_FILL', 'PLAN_CONTROL', 'PLAN_APPROVE', 'CONTROL_REVIEW', 'PAYROLL']) {
      vi.stubEnv('FINANCE_' + name + '_LOGINS', 'admin,tester');
    }
    const headers = { 'x-test-role': 'owner' };
    try {
      const own = await fetch(base + '/api/finance/access', { headers });
      expect(own.status).toBe(200);
      expect(own.headers.get('cache-control')).toContain('no-store');
      expect(await own.json()).toEqual({ canReadPayroll: true, canReview: true });
      const others: Record<string, string>[] = [
        { ...headers, 'x-test-user': '2' }, { ...headers, 'x-test-login': 'tester' },
        { ...headers, 'x-test-account': '38' }, { ...headers, 'x-test-external': '1' },
        { 'x-test-role': 'admin' }, { 'x-test-role': 'member', 'x-test-login': 'tester' },
      ];
      for (const other of others) {
        const response = await fetch(base + '/api/finance/overview', { headers: other });
        expect(response.status).toBe(403);
        expect(await response.text()).not.toMatch(/admin|tester|1С|логин/);
      }
      for (const [method, path] of [
        ['GET', 'plan-control'], ['POST', 'plan-control'], ['GET', 'access'], ['GET', 'bdr'], ['GET', 'money'], ['GET', 'money/details'], ['GET', 'money-plan'],
        ['GET', 'debts'], ['GET', 'liquidity'], ['GET', 'calendar'], ['GET', 'accounting-bank'],
        ['GET', 'control'], ['GET', 'payroll'], ['GET', 'onec-sources'], ['GET', 'bdr/articles'], ['GET', 'money-plan/items'],
        ['PUT', 'payroll/classification'], ['PUT', 'control/review'], ['PUT', 'bdr/plan'], ['PUT', 'money-plan/cell'],
        ['POST', 'bdr/plan/fill'], ['POST', 'money-plan/fill'],
      ] as const) {
        const response = await fetch(base + '/api/finance/' + path, { method, headers: others[0] });
        expect(response.status, path).toBe(403);
      }
    } finally { vi.unstubAllEnvs(); }
  });

  it('не показывает выписку БП посторонним и не заменяет её УНФ, если БП не подключена', async () => {
    vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '1');
    vi.stubEnv('FINANCE_OWNER_USER_ID', '1');
    vi.stubEnv('ONEC_ACCOUNT_ID', '1');
    vi.stubEnv('ONEC_BASE_URL', 'https://1cfresh.com/a/sbm/123/odata/standard.odata/');
    vi.stubEnv('ONEC_ACCOUNTING_BASE_URL', undefined);
    vi.stubEnv('ONEC_USERNAME', 'test');
    vi.stubEnv('ONEC_PASSWORD', 'test');
    const url = base + '/api/finance/accounting-bank?month=2025-10';
    try {
      for (const [role, account] of [['admin', '1'], ['member', '1'], ['owner', '38']] as const) {
        expect((await fetch(url, { headers: { 'x-test-role': role, 'x-test-account': account } })).status).toBe(403);
      }
      const owner = await fetch(url, { headers: { 'x-test-role': 'owner' } });
      expect(owner.status).toBe(200);
      expect(owner.headers.get('cache-control')).toContain('no-store');
      const bodyText = await owner.text();
      expect(bodyText).not.toMatch(/1cfresh|ONEC_|test|УНФ/);
      expect(JSON.parse(bodyText)).toMatchObject({
        configured: false,
        message: 'Подключение к 1С не настроено',
        source: 'accounting',
        month: '2025-10',
        totals: [],
        rows: [],
        partyNamesIncomplete: false,
      });
    } finally { vi.unstubAllEnvs(); }
  });

  it('по запросу владельца читает только БП и не выдаёт частичную выписку при сбое', async () => {
    vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '1');
    vi.stubEnv('FINANCE_OWNER_USER_ID', '1');
    vi.stubEnv('ONEC_ACCOUNT_ID', '1');
    vi.stubEnv('ONEC_USERNAME', 'test');
    vi.stubEnv('ONEC_PASSWORD', 'test');
    vi.stubEnv('ONEC_BASE_URL', 'https://1cfresh.com/a/sbm/123/odata/standard.odata/');
    const accounting = 'https://1cfresh.com/a/ea/456/odata/standard.odata/';
    vi.stubEnv('ONEC_ACCOUNTING_BASE_URL', accounting);
    const request = fetch;
    const url = base + '/api/finance/accounting-bank?month=2025-10';
    const transport = vi.fn(async (input: URL) => {
      if (!input.href.startsWith(accounting) || !input.pathname.endsWith('/$count')) throw new Error('Wrong source');
      return new Response('0');
    });
    vi.stubGlobal('fetch', transport);
    try {
      const empty = await request(url, { headers: { 'x-test-role': 'owner' } });
      expect(empty.status).toBe(200);
      expect(await empty.json()).toMatchObject({ month: '2025-10', source: 'accounting', rows: [], totals: [] });
      transport.mockResolvedValueOnce(new Response('private response', { status: 401 }));
      const failure = await request(url, { headers: { 'x-test-role': 'owner' } });
      expect(failure.status).toBe(502);
      expect(await failure.text()).not.toMatch(/private response|1cfresh|totals|rows/);
      expect(transport.mock.calls.every(([u]) => u.href.startsWith(accounting))).toBe(true);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('источники БДР в 1С закрыты для администратора и сотрудника без разрешения', async () => {
    for (const role of ['admin', 'member']) {
      const r = await fetch(`${base}/api/finance/onec-sources`, { headers: { 'x-test-role': role } });
      expect(r.status).toBe(403);
    }
  });

  it('БДР проверяет доступ до обращения к 1С и базе', async () => {
    for (const role of ['admin', 'member']) {
      for (const [method, path] of [['GET', '/api/finance/bdr'], ['GET', '/api/finance/bdr/articles'], ['PUT', '/api/finance/bdr/plan'], ['GET', '/api/finance/money'], ['GET', '/api/finance/overview?fresh=1'], ['GET', '/api/finance/money/details?from=2026-01&to=2026-02&section=income'], ['GET', '/api/finance/debts'], ['GET', '/api/finance/calendar?weeks=13'], ['GET', '/api/finance/liquidity'], ['GET', '/api/finance/money-plan'], ['PUT', '/api/finance/money-plan/cell'], ['POST', '/api/finance/money-plan/fill'], ['GET', '/api/finance/money-plan/items'], ['POST', '/api/finance/bdr/plan/fill']]) {
        const r = await fetch(`${base}${path}`, {
          method, headers: { 'x-test-role': role, 'content-type': 'application/json' },
          body: method === 'PUT' ? '{}' : undefined,
        });
        expect([role, path, r.status]).toEqual([role, path, 403]);
      }
    }
  });
});
