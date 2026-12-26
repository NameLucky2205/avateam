import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { Role, SessionUser } from '../auth/sessions.js';
import { createAppLogsRouter, decodeCursor, encodeCursor, type AppLogsRouterDeps } from './routes.js';
import type { LogsDb } from './store.js';
import { currentAccountId } from '../db.js';

// Сохраняем настоящий requireRole и permission-context. Подменяется только
// таблица активных пользователей; fixture не зависит от случайного user #5 CI.
const authDb = vi.hoisted(() => ({ query: vi.fn(), users: new Map<string, { roleId: number | null; active: boolean | null; status: string }>() }));
vi.mock('../db.js', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const tenant = new AsyncLocalStorage<number>();
  return {
    pool: { query: authDb.query },
    currentAccountId: () => tenant.getStore() ?? null,
    runWithAccount: <T>(accountId: number, fn: () => T): T => tenant.run(accountId, fn),
  };
});

beforeEach(() => {
  authDb.users.clear();
  authDb.query.mockReset();
  authDb.query.mockImplementation(async (sql: string, params: number[]) => {
    expect(params[0]).toBe(currentAccountId());
    if (sql.includes('u.permission_role_id')) {
      const user = authDb.users.get(`${params[0]}:${params[1]}`);
      return { rows: user ? [user] : [] };
    }
    if (sql.includes('FROM permission_role_rules')) return { rows: [] };
    throw new Error('Unexpected authentication fixture query');
  });
});

// Маршрут «Журнала приложения»: права, фильтры, курсор, аккаунты. База логов
// подменена: тест смотрит, какой SQL и с какими параметрами ушёл бы в неё.

const PRIMARY = 1;

interface Captured { text: string; params: unknown[] }

function fakeDb(rows: Array<Record<string, unknown>> = []): { db: LogsDb; calls: Captured[] } {
  const calls: Captured[] = [];
  const db: LogsDb = {
    query: (async (text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    }) as LogsDb['query'],
  };
  return { db, calls };
}

function dbRow(id: number, ts: string): Record<string, unknown> {
  return {
    id, ts: new Date(ts), level: 50, module: 'mail', msg: `запись ${id}`, req_id: 'r', user_id: 3, account_id: 1,
    err_type: 'Error', err_message: 'boom', err_stack: 'stack', extra: { a: 1 },
  };
}

let server: Server | null = null;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function start(
  auth: { role: Role; accountId?: number; permissionRoleId?: number; status?: string; missing?: boolean } | null,
  deps: Partial<AppLogsRouterDeps> = {},
): Promise<string> {
  if (auth && !auth.missing) authDb.users.set(`${auth.accountId ?? PRIMARY}:5`, {
    roleId: auth.permissionRoleId ?? null, active: auth.permissionRoleId == null ? null : true, status: auth.status ?? 'active',
  });
  const app = express();
  app.use((req, _res, next) => {
    if (auth) {
      const user: SessionUser = {
        sessionId: 1, accountId: auth.accountId ?? PRIMARY, userId: 5, login: 'u', name: 'U', role: auth.role, isStaff: true,
      };
      req.auth = user;
    }
    next();
  });
  app.use('/api/app-logs', createAppLogsRouter({
    db: () => fakeDb().db,
    primaryAccountId: async () => PRIMARY,
    retentionDays: () => 30,
    minLevel: () => 'info',
    stats: () => ({ queued: 2, dropped: 0, written: 10, failing: false }),
    warn: () => {},
    ...deps,
  }));
  app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: 'Запрос отклонён' });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/app-logs`;
}

describe('права', () => {
  it('без входа — 401', async () => {
    const base = await start(null);
    expect((await fetch(base)).status).toBe(401);
  });

  it('участнику и руководителю — 403 на каждый маршрут', async () => {
    for (const role of ['member', 'manager', 'auditor'] as Role[]) {
      const base = await start({ role });
      for (const path of ['', '/status', '/modules']) {
        const res = await fetch(`${base}${path}`);
        expect(res.status, `${role} ${path}`).toBe(403);
      }
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('администратору и владельцу — 200', async () => {
    for (const role of ['admin', 'owner'] as Role[]) {
      const base = await start({ role });
      expect((await fetch(base)).status).toBe(200);
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('дополнительная роль администратора запрещает доступ ко всем маршрутам до чтения базы логов', async () => {
    const { db, calls } = fakeDb();
    const base = await start({ role: 'admin', accountId: 38, permissionRoleId: 9 }, { db: () => db });
    for (const path of ['', '/status', '/modules']) expect((await fetch(`${base}${path}`)).status).toBe(403);
    expect(calls).toHaveLength(0);
    const lookups = authDb.query.mock.calls.filter(([sql]) => String(sql).includes('u.permission_role_id'));
    expect(lookups).toHaveLength(3);
    for (const [, params] of lookups) expect(params).toEqual([38, 5]);
  });

  it.each([{ missing: true }, { status: 'blocked' }])('отказывает несуществующему или неактивному пользователю: %j', async unavailable => {
    const { db, calls } = fakeDb();
    const base = await start({ role: 'admin', ...unavailable }, { db: () => db });
    expect((await fetch(base)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });
});

describe('фильтры', () => {
  it('уровень, модуль, текст, номер запроса и период уходят в WHERE параметрами', async () => {
    // Arrange
    const { db, calls } = fakeDb();
    const base = await start({ role: 'admin' }, { db: () => db });
    const qs = new URLSearchParams({
      level: 'warn', module: 'mail', q: '50%_off', reqId: 'abc',
      from: '2026-10-01T00:00:00.000Z', to: '2026-10-16T00:00:00.000Z', limit: '20',
    });
    // Act
    const res = await fetch(`${base}?${qs}`);
    // Assert
    expect(res.status).toBe(200);
    const { text, params } = calls[0]!;
    expect(text).toContain('level >= $1');
    expect(text).toContain('module = $2');
    expect(text).toContain('req_id = $3');
    expect(text).toContain('ts >= $4');
    expect(text).toContain('ts < $5');
    expect(text).toContain('(msg ILIKE $6 OR err_message ILIKE $6)');
    expect(text).not.toContain('account_id =');
    expect(params).toEqual([40, 'mail', 'abc', '2026-10-01T00:00:00.000Z', '2026-10-16T00:00:00.000Z', '%50\\%\\_off%', 21]);
  });

  it('без фильтров — без WHERE, предел по умолчанию 100', async () => {
    const { db, calls } = fakeDb();
    const base = await start({ role: 'owner' }, { db: () => db });
    await fetch(`${base}?module=&q=`);
    expect(calls[0]!.text).not.toContain('WHERE');
    expect(calls[0]!.params).toEqual([101]);
  });

  it('неверные параметры — 400 с понятной причиной, в базу не ходит', async () => {
    const { db, calls } = fakeDb();
    const base = await start({ role: 'admin' }, { db: () => db });
    const cases: Array<[string, string]> = [
      ['level=verbose', 'уровень'],
      ['from=вчера', 'дата'],
      ['limit=5000', 'limit'],
      ['from=2026-10-16T00:00:00Z&to=2026-10-01T00:00:00Z', 'раньше'],
      ['cursor=bm9wZQ', 'курсор'],
      ['sql=1', 'Неизвестный параметр'],
    ];
    for (const [query, needle] of cases) {
      const res = await fetch(`${base}?${query}`);
      expect(res.status, query).toBe(400);
      expect(((await res.json()) as { error: string }).error, query).toContain(needle);
    }
    expect(calls).toHaveLength(0);
  });
});

describe('курсор', () => {
  it('есть ещё строки — отдаёт курсор по последней, он ведёт дальше по (ts, id)', async () => {
    // Arrange: limit=2, база вернула 3 строки — значит есть следующая страница
    const { db, calls } = fakeDb([
      dbRow(30, '2026-10-16T10:00:03Z'), dbRow(20, '2026-10-16T10:00:02Z'), dbRow(10, '2026-10-16T10:00:01Z'),
    ]);
    const base = await start({ role: 'admin' }, { db: () => db });
    // Act
    const first = await (await fetch(`${base}?limit=2`)).json() as { items: Array<{ id: number; err: unknown; ts: string }>; nextCursor: string };
    await fetch(`${base}?limit=2&cursor=${first.nextCursor}`);
    // Assert
    expect(first.items.map((i) => i.id)).toEqual([30, 20]);
    expect(first.items[0]).toMatchObject({ ts: '2026-10-16T10:00:03.000Z', err: { type: 'Error', message: 'boom', stack: 'stack' } });
    expect(decodeCursor(first.nextCursor)).toEqual({ ts: '2026-10-16T10:00:02.000Z', id: 20 });
    expect(calls[1]!.text).toContain('(ts, id) < ($1::timestamptz, $2::bigint)');
    expect(calls[1]!.params).toEqual(['2026-10-16T10:00:02.000Z', 20, 3]);
  });

  it('последняя страница — nextCursor null', async () => {
    const { db } = fakeDb([dbRow(1, '2026-10-16T10:00:00Z')]);
    const base = await start({ role: 'admin' }, { db: () => db });
    const body = await (await fetch(`${base}?limit=5`)).json() as { nextCursor: string | null };
    expect(body.nextCursor).toBeNull();
  });

  it('кодирование туда и обратно', () => {
    const c = { ts: '2026-10-16T10:00:00.123Z', id: 42 };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor('мусор')).toBeNull();
  });
});

describe('аккаунты', () => {
  it('администратор другого аккаунта видит только свой аккаунт — и в списке, и в модулях', async () => {
    const { db, calls } = fakeDb();
    const base = await start({ role: 'admin', accountId: 38 }, { db: () => db });
    await fetch(`${base}?level=error`);
    await fetch(`${base}/modules`);
    expect(calls[0]!.text).toContain('account_id = $1');
    expect(calls[0]!.params[0]).toBe(38);
    expect(calls[1]!.text).toContain('account_id = $2');
    expect(calls[1]!.params).toEqual([30, 38]);
  });
});

describe('журнал не подключён или недоступен', () => {
  it('без DATABASE_URL_LOGS: статус configured=false, список — 503 с объяснением', async () => {
    const base = await start({ role: 'admin' }, { db: () => null, stats: () => null });
    const status = await (await fetch(`${base}/status`)).json();
    expect(status).toEqual({ configured: false, minLevel: 'info', retentionDays: 30, queued: 0, dropped: 0, failing: false });
    const res = await fetch(base);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain('DATABASE_URL_LOGS');
  });

  it('база логов упала — 503 и предупреждение в stderr-канал, без текста драйвера наружу', async () => {
    const warnings: string[] = [];
    const db: LogsDb = { query: (async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:5544'); }) as LogsDb['query'] };
    const base = await start({ role: 'admin' }, { db: () => db, warn: (m) => warnings.push(m) });
    const res = await fetch(base);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('ECONNREFUSED');
    expect(warnings[0]).toContain('ECONNREFUSED');
  });
});
