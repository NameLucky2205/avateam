import express from 'express';
import { type Server } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { financeRouter } from './routes.js';
import { ZodError } from 'zod';

const deps = vi.hoisted(() => ({
  payroll: vi.fn(), report: vi.fn(), set: vi.fn(), review: vi.fn(), today: vi.fn(async () => '2026-01-21'),
}));
vi.mock('./bdr-report.js', () => ({ localDay: deps.today }));
vi.mock('./accounting-payroll.js', () => ({ accountingPayrollReport: deps.payroll }));
vi.mock('./control-report.js', () => ({ controlReport: deps.report }));
vi.mock('./payroll-classification.js', async importOriginal => ({
  ...await importOriginal<typeof import('./payroll-classification.js')>(),
  payrollLabels: async () => new Map(), setPayrollLabel: deps.set,
}));
vi.mock('./control-review.js', async importOriginal => ({
  ...await importOriginal<typeof import('./control-review.js')>(),
  controlReviews: async () => ({}), saveReview: deps.review,
}));

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = {
    userId: 7, accountId: Number(req.headers.account ?? 3), role: req.headers.role ?? 'member',
    login: 'admin', isStaff: req.headers.external !== '1',
  } as never;
  next();
});
app.use('/api', financeRouter);
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.sendStatus(error instanceof ZodError ? 400 : 500);
});

let server: Server;
let url = '';
beforeAll(async () => {
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      url = 'http://127.0.0.1:' + (typeof addr === 'object' && addr ? addr.port : 0) + '/api/finance/';
      resolve();
    });
  });
});
afterAll(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
beforeEach(() => {
  vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '3');
  vi.stubEnv('ONEC_ACCOUNT_ID', '3');
  vi.stubEnv('ONEC_USERNAME', 'example');
  vi.stubEnv('ONEC_PASSWORD', 'example');
  vi.stubEnv('ONEC_BASE_URL', 'https://1cfresh.com/a/sbm/101/odata/standard.odata/');
  vi.stubEnv('ONEC_ACCOUNTING_BASE_URL', 'https://1cfresh.com/a/ea/123/odata/standard.odata/');
  vi.stubEnv('FINANCE_OWNER_USER_ID', '7');
  vi.stubEnv('FINANCE_ALLOWED_LOGINS', 'admin');
  vi.stubEnv('FINANCE_PAYROLL_LOGINS', undefined);
  vi.stubEnv('FINANCE_CONTROL_REVIEW_LOGINS', undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const request = (path: string, headers: Record<string, string> = {}, payload?: unknown) =>
  fetch(url + path, { method: payload === undefined ? 'GET' : 'PUT', headers: { ...headers, 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload) });
const owner = { role: 'owner' };
const review = { month: '2025-10', id: 'a'.repeat(64), status: 'done', comment: 'Сверено', version: null };
const change = { month: '2025-10', code: 'aaaaaaaaaaaa', classification: 'bonus', previous: null };

describe('персональный доступ к контролю и начислениям', () => {
  it('проверяет допуски до обращения к 1С и не раскрывает данные другому аккаунту', async () => {
    expect((await request('access')).status).toBe(403);
    expect((await request('payroll')).status).toBe(403);
    expect((await request('control/review', {}, review)).status).toBe(403);
    vi.stubEnv('FINANCE_PAYROLL_LOGINS', 'admin');
    vi.stubEnv('FINANCE_CONTROL_REVIEW_LOGINS', 'admin');
    expect((await request('payroll', { ...owner, external: '1' })).status).toBe(403);
    expect((await request('payroll/classification', {}, change)).status).toBe(403);
    expect((await request('payroll.xlsx')).status).toBe(403);
    for (const path of ['payroll', 'payroll.xlsx', 'control', 'access']) {
      expect((await request(path, { ...owner, account: '4' })).status).toBe(403);
    }
    vi.stubEnv('FINANCE_OWNER_USER_ID', undefined);
    expect((await request('payroll', owner)).status).toBe(403);
    expect(deps.today).not.toHaveBeenCalled();
    expect(deps.payroll).not.toHaveBeenCalled();
    expect(deps.report).not.toHaveBeenCalled();
  });

  it('даёт владельцу доступ к начислениям и не кэширует ответ', async () => {
    expect(await (await request('access', owner)).json()).toEqual({ canReadPayroll: true, canReview: true });
    expect((await request('payroll?month=2026-13', owner)).status).toBe(400);
    expect((await request('payroll?month=2025-10&source=unf', owner)).status).toBe(400);
    deps.payroll.mockResolvedValueOnce({ month: '2025-12' });
    const res = await request('payroll', owner);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.json()).toMatchObject({ canClassify: true });
    expect(deps.payroll).toHaveBeenCalledWith(expect.objectContaining({ source: process.env.ONEC_ACCOUNTING_BASE_URL }),
      '2025-12', expect.any(Map), '2025-12', '2026-01-21');
    deps.payroll.mockRejectedValueOnce(new Error('private data'));
    const fail = await request('payroll', owner);
    expect(fail.status).toBe(502);
    expect(await fail.text()).not.toContain('private data');
  });

  it('проверяет границы периода до чтения и отдаёт книгу только владельцу без кэширования', async () => {
    for (const query of ['from=2025-03', 'month=2026-03&from=2026-04', 'month=2026-03&from=2016-03',
      'month=2025-01&source=unf', 'month=2025-01&from=2024-00']) {
      expect((await request('payroll.xlsx?' + query, owner)).status).toBe(400);
    }
    expect(deps.payroll).not.toHaveBeenCalled();
    deps.payroll.mockResolvedValueOnce({ month: '2025-03', from: '2025-01', previousMonth: '2024-12', previousFrom: '2024-10',
      totals: {}, rows: [], types: [], warnings: [], trend: [], documents: { payroll: 0, bonus: 0 }, asOf: '2026-02-01T00:00:00Z' });
    const res = await request('payroll.xlsx?from=2025-01&month=2025-03', owner);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('content-disposition')).toContain('payroll-2025-01_2025-03.xlsx');
    expect(res.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 2).toString()).toBe('PK');
    expect(deps.payroll).toHaveBeenCalledWith(expect.anything(), '2025-03', expect.any(Map), '2025-01', '2026-01-21');
  });

  it('владелец классифицирует только вид из итоговых начислений запрошенного месяца', async () => {
    deps.payroll.mockResolvedValueOnce({ types: [{ kind: 'contract', code: change.code }] })
      .mockResolvedValueOnce({ types: [{ kind: 'payroll', code: change.code }] });
    deps.set.mockResolvedValueOnce({ ok: true });
    expect((await request('payroll/classification', owner, change)).status).toBe(409);
    expect((await request('payroll/classification', owner, change)).status).toBe(200);
    expect(deps.set).toHaveBeenCalledTimes(1);
    expect(deps.set).toHaveBeenCalledWith(change, 7);
  });

  it('не сохраняет отметку для чужого вопроса и не принимает сумму из клиента', async () => {
    vi.stubEnv('FINANCE_CONTROL_REVIEW_LOGINS', 'admin');
    deps.report.mockResolvedValueOnce({ findings: [{ id: review.id }] });
    const report = await request('control?month=2025-10', owner);
    expect(report.headers.get('cache-control')).toContain('no-store');
    expect(await report.json()).toMatchObject({ canReview: true, reviews: {} });
    expect((await request('control/review', owner, { ...review, amount: 5 })).status).toBe(400);
    expect((await request('control/review', owner, { ...review, id: 'b'.repeat(64) })).status).toBe(409);
    deps.review.mockResolvedValueOnce({ status: 'done' });
    expect((await request('control/review', owner, review)).status).toBe(200);
    expect(deps.review).toHaveBeenCalledTimes(1);
    expect(deps.report).toHaveBeenCalledTimes(1);
  });

  it('при ненастроенной 1С возвращает 200 без 502/503 для JSON-ручек и 503 для payroll.xlsx (W4-01 / C2C-03)', async () => {
    vi.stubEnv('ONEC_ACCOUNTING_BASE_URL', undefined);
    vi.stubEnv('ONEC_BASE_URL', undefined);
    const ctrl = await request('control?month=2025-10', owner);
    expect(ctrl.status).toBe(200);
    expect(await ctrl.json()).toMatchObject({ configured: false, findings: [], recurring: [], warnings: [expect.stringContaining('не настроено')] });
    expect(deps.report).not.toHaveBeenCalled();

    const items = await request('money-plan/items', owner);
    expect(items.status).toBe(200);
    expect(await items.json()).toEqual({ configured: false, items: [], message: 'Подключение к 1С не настроено' });

    const articles = await request('bdr/articles', owner);
    expect(articles.status).toBe(200);
    expect(await articles.json()).toEqual({ configured: false, articles: [], message: 'Подключение к 1С не настроено' });

    const bank = await request('accounting-bank?month=2025-10', owner);
    expect(bank.status).toBe(200);
    expect(bank.headers.get('cache-control')).toContain('no-store');
    expect(await bank.json()).toMatchObject({
      configured: false,
      message: 'Подключение к 1С не настроено',
      source: 'accounting',
      month: '2025-10',
      totals: [],
      rows: [],
      partyNamesIncomplete: false,
    });

    const payroll = await request('payroll?month=2025-10', owner);
    expect(payroll.status).toBe(200);
    expect(payroll.headers.get('cache-control')).toContain('no-store');
    expect(await payroll.json()).toMatchObject({
      configured: false,
      message: 'Подключение к 1С не настроено',
      source: 'accounting',
      from: '2025-10',
      month: '2025-10',
      previousFrom: '2025-09',
      previousMonth: '2025-09',
      rows: [],
      types: [],
      warnings: ['Подключение к 1С не настроено'],
      canClassify: false,
    });
    expect(deps.payroll).not.toHaveBeenCalled();

    // Бинарный экспорт .xlsx при ненастроенной 1С по-прежнему не отдаёт JSON 200.
    const xlsx = await request('payroll.xlsx?month=2025-10', owner);
    expect(xlsx.status).toBe(503);
  });
});
