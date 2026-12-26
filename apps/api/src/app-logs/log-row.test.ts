import { describe, it, expect } from 'vitest';
import { MAX_EXTRA_CHARS, rowsToJson, toLogRow } from './log-row.js';
import { readAppLogsConfig } from './config.js';
import { makeLineSink } from './runtime.js';
import type { LogRow } from './log-row.js';

// Запись pino → строка базы логов. Без базы.

const T = Date.UTC(2026, 9, 16, 10, 0, 0);

describe('toLogRow', () => {
  it('раскладывает поля по столбцам, остальное — в extra', () => {
    // Act
    const row = toLogRow({
      level: 50, time: T, pid: 1, hostname: 'h', module: 'mail', msg: 'не отправлено',
      reqId: 'r-1', userId: 7, accountId: 1,
      err: { type: 'Error', message: 'ECONNRESET', stack: 'Error: ECONNRESET\n at x', code: 'ECONNRESET' },
      mailboxId: 3,
    });
    // Assert
    expect(row).toEqual({
      ts: '2026-10-16T10:00:00.000Z', level: 50, module: 'mail', msg: 'не отправлено',
      req_id: 'r-1', user_id: 7, account_id: 1,
      err_type: 'Error', err_message: 'ECONNRESET', err_stack: 'Error: ECONNRESET\n at x',
      extra: { mailboxId: 3, errDetails: { code: 'ECONNRESET' } },
    });
  });

  it('HTTP-запись: в базу идут метод, адрес, статус, IP и браузер — без остальных заголовков', () => {
    // Act
    const row = toLogRow({
      level: 30, time: T, msg: 'request completed', responseTime: 12,
      req: {
        id: 'uuid-1', method: 'GET', url: '/api/records', remoteAddress: '127.0.0.1',
        headers: { authorization: '[REDACTED]', cookie: '[REDACTED]', 'user-agent': 'Mozilla/5.0', 'x-real-ip': '10.0.0.7', accept: '*/*' },
      },
      res: { statusCode: 200, headers: { 'set-cookie': '[REDACTED]', 'content-type': 'application/json' } },
    })!;
    // Assert
    expect(row.req_id).toBe('uuid-1');
    expect(row.extra).toEqual({
      responseTime: 12,
      req: { id: 'uuid-1', method: 'GET', url: '/api/records', remoteAddress: '127.0.0.1', userAgent: 'Mozilla/5.0', realIp: '10.0.0.7' },
      res: { statusCode: 200 },
    });
    expect(JSON.stringify(row)).not.toContain('authorization');
    expect(JSON.stringify(row)).not.toContain('set-cookie');
  });

  it('Referer чистится от ?token=/?secret= тем же правилом, что url запроса', () => {
    const row = toLogRow({
      level: 30, time: T, msg: 'request completed',
      req: { id: 'u', method: 'GET', url: '/api/me', headers: { referer: 'https://erp.example/invite?token=tok-55&x=1' } },
    })!;
    expect(JSON.stringify(row)).not.toContain('tok-55');
    expect((row.extra.req as { referer: string }).referer).toBe('https://erp.example/invite?token=[REDACTED]&x=1');
  });

  it('обрезка не рвёт эмодзи пополам', () => {
    const row = toLogRow({ level: 30, time: T, msg: `${'a'.repeat(7_999)}😀хвост` })!;
    expect(row.msg.endsWith('a…')).toBe(true);
    expect(JSON.stringify(row)).not.toMatch(/\\ud[89a-f]/i);
  });

  it('err строкой (`{ err: e.message }`) — текст ошибки, без типа и стека', () => {
    const row = toLogRow({ level: 40, time: T, err: 'planfact недоступен' })!;
    expect(row).toMatchObject({ err_type: null, err_message: 'planfact недоступен', err_stack: null, msg: 'planfact недоступен' });
  });

  it('мусор вместо полей не роняет разбор', () => {
    const row = toLogRow({ level: 'x', time: 'не время', userId: -5, accountId: 'abc', module: 42, msg: null })!;
    expect(row.level).toBe(30);
    expect(Number.isNaN(Date.parse(row.ts))).toBe(false);
    expect(row).toMatchObject({ user_id: null, account_id: null, module: '42', msg: '' });
  });

  it('не объект — не запись', () => {
    expect(toLogRow(null)).toBeNull();
    expect(toLogRow('строка')).toBeNull();
    expect(toLogRow([1, 2])).toBeNull();
  });

  it('огромные поля обрезаются: сообщение, стек и extra', () => {
    const row = toLogRow({
      level: 50, time: T, msg: 'м'.repeat(20_000),
      err: { type: 'Error', message: 'e', stack: 's'.repeat(50_000) },
      payload: 'x'.repeat(100_000),
    })!;
    expect(row.msg.length).toBeLessThanOrEqual(8_001);
    expect(row.err_stack!.length).toBeLessThanOrEqual(16_001);
    expect(row.extra).toMatchObject({ truncated: true });
    expect(JSON.stringify(row.extra).length).toBeLessThan(MAX_EXTRA_CHARS + 100);
  });
});

describe('rowsToJson', () => {
  const row = (msg: string): LogRow => toLogRow({ level: 30, time: T, msg })!;

  it('вырезает нулевой символ, который jsonb не принимает', () => {
    const json = rowsToJson([row('a\u0000b')]);
    expect(json).not.toContain('\\u0000');
    expect(JSON.parse(json)[0].msg).toBe('ab');
  });

  it('одинокую половинку суррогатной пары меняет на «�», целую пару не трогает', () => {
    const json = rowsToJson([row(`x\ud83dy 😀`)]);
    expect(JSON.parse(json)[0].msg).toBe('x\ufffdy 😀');
  });

  it('буквальный текст «\\u0000» в сообщении не трогает', () => {
    const json = rowsToJson([row('путь C:\\u0000\\x')]);
    expect(JSON.parse(json)[0].msg).toBe('путь C:\\u0000\\x');
  });
});

describe('makeLineSink', () => {
  it('битая строка не бросает и ничего не кладёт', () => {
    const rows: LogRow[] = [];
    const sink = makeLineSink((r) => rows.push(r));
    expect(() => sink.write('{не json')).not.toThrow();
    sink.write(`${JSON.stringify({ level: 30, time: T, msg: 'ok' })}\n`);
    expect(rows.map((r) => r.msg)).toEqual(['ok']);
  });
});

describe('readAppLogsConfig', () => {
  it('без DATABASE_URL_LOGS журнал в базе выключен, остальное — по умолчанию', () => {
    expect(readAppLogsConfig({})).toEqual({
      url: null, minLevel: 'info', retentionDays: 30, batchSize: 200, flushIntervalMs: 1500, queueMax: 5000,
    });
  });

  it('читает env, неверный уровень — info, срок хранения в пределах 1…365', () => {
    const cfg = readAppLogsConfig({
      DATABASE_URL_LOGS: ' postgres://u@h/avateam_logs ', LOG_DB_LEVEL: 'WARN', LOG_DB_RETENTION_DAYS: '9999',
    });
    expect(cfg).toMatchObject({ url: 'postgres://u@h/avateam_logs', minLevel: 'warn', retentionDays: 365 });
    expect(readAppLogsConfig({ LOG_DB_LEVEL: 'verbose', LOG_DB_RETENTION_DAYS: 'abc' }))
      .toMatchObject({ minLevel: 'info', retentionDays: 30 });
    expect(readAppLogsConfig({ LOG_DB_RETENTION_DAYS: '0' }).retentionDays).toBe(1);
  });

  it('пустая строка DATABASE_URL_LOGS — то же, что не задан', () => {
    expect(readAppLogsConfig({ DATABASE_URL_LOGS: '  ' }).url).toBeNull();
  });
});
