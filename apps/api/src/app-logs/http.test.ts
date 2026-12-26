import { describe, it, expect, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { multistream, pino } from 'pino';
import pinoHttp from 'pino-http';
import { httpLogSerializers } from '../security/log-redact.js';
import { logMixin } from '../logger.js';
import { genReqId, logContextMiddleware } from './http.js';
import { makeLineSink } from './runtime.js';
import type { LogRow } from './log-row.js';

// Сквозная проверка связки из server.ts: pino-http + сериализаторы log-redact +
// контекст запроса + поток в базу. Без базы: «база» — массив строк, которые
// ушли бы в app_logs.

const SESSION = 'session-token-7f3a9c';
const WEBHOOK_SECRET = 'webhook-secret-90e1';

let server: Server | null = null;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function run(): Promise<{ stdout: string[]; rows: LogRow[] }> {
  const stdout: string[] = [];
  const rows: LogRow[] = [];
  const logger = pino({ level: 'info', mixin: logMixin }, multistream([
    { level: 'info', stream: { write: (s: string) => { stdout.push(s); } } },
    { level: 'info', stream: makeLineSink((r) => rows.push(r)) },
  ]));
  const moduleLog = logger.child({ module: 'mail' });

  const app = express();
  app.use(pinoHttp({ logger, serializers: httpLogSerializers, genReqId }));
  app.use((req, _res, next) => {
    req.auth = { sessionId: 1, accountId: 1, userId: 7, login: 'u', name: 'U', role: 'admin', isStaff: true };
    next();
  });
  app.use(logContextMiddleware);
  app.get('/api/inbound/max', async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 5)); // контекст переживает await
    moduleLog.warn({ mailboxId: 3 }, 'ящик не ответил');
    res.send('ok');
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server!.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  await fetch(`http://127.0.0.1:${port}/api/inbound/max?secret=${WEBHOOK_SECRET}`, {
    headers: { authorization: `Bearer ${SESSION}` },
  });
  await new Promise((resolve) => setTimeout(resolve, 20)); // запись доступа пишется на finish
  return { stdout, rows };
}

describe('журнал запроса', () => {
  it('в базу идёт то же, что в stdout, — уже без секретов', async () => {
    const { stdout, rows } = await run();
    expect(rows).toHaveLength(2);
    expect(stdout).toHaveLength(2);
    for (const text of [JSON.stringify(rows), stdout.join('')]) {
      expect(text).not.toContain(SESSION);
      expect(text).not.toContain(WEBHOOK_SECRET);
    }
  });

  it('запись модуля внутри запроса знает номер запроса, пользователя и аккаунт', async () => {
    const { rows } = await run();
    const moduleRow = rows.find((r) => r.module === 'mail')!;
    const accessRow = rows.find((r) => r.msg === 'request completed')!;
    expect(moduleRow).toMatchObject({ level: 40, msg: 'ящик не ответил', user_id: 7, account_id: 1, extra: { mailboxId: 3 } });
    expect(moduleRow.req_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(accessRow.req_id).toBe(moduleRow.req_id);
    expect(accessRow.user_id).toBe(7);
    expect(accessRow.extra).toMatchObject({ req: { method: 'GET' }, res: { statusCode: 200 } });
  });

  it('номера запросов не повторяются (UUID, а не счётчик с нуля)', () => {
    const a = genReqId({} as never);
    const b = genReqId({} as never);
    expect(a).not.toBe(b);
    expect(genReqId({ id: 'keep' } as never)).toBe('keep');
  });
});

describe('logMixin', () => {
  it('вне запроса — пустой объект, и каждый раз новый', () => {
    const first = logMixin();
    expect(first).toEqual({});
    expect(logMixin()).not.toBe(first);
  });
});
