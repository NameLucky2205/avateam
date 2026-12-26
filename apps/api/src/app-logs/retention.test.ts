import { describe, it, expect } from 'vitest';
import { appLogsRuntime } from './runtime.js';
import { sweepAppLogs } from './retention.js';
import { purgeOldLogs, type LogsDb } from './store.js';
import { appLogsEnabled, logMixin } from '../logger.js';

// Уборка журнала и поведение без DATABASE_URL_LOGS. Без базы.

describe('без DATABASE_URL_LOGS', () => {
  it('журнал в базе не поднимается, уборка ничего не делает', async () => {
    expect(process.env.DATABASE_URL_LOGS ?? '').toBe('');
    expect(appLogsRuntime()).toBeNull();
    await expect(sweepAppLogs()).resolves.toBe(0);
  });

  it('логгер как прежде: журнал в базе выключен', () => {
    expect(appLogsEnabled).toBe(false);
    expect(logMixin()).toEqual({});
  });
});

describe('purgeOldLogs', () => {
  it('удаляет порциями, пока порция полная, и передаёт срок хранения', async () => {
    // Arrange: 10 000 + 10 000 + 7 — три захода
    const counts = [10_000, 10_000, 7];
    const params: unknown[][] = [];
    const db: LogsDb = {
      query: (async (_text: string, p: unknown[] = []) => {
        params.push(p);
        return { rowCount: counts.shift() ?? 0, rows: [], command: 'DELETE', oid: 0, fields: [] };
      }) as LogsDb['query'],
    };
    // Act
    const total = await purgeOldLogs(db, 30);
    // Assert
    expect(total).toBe(20_007);
    expect(params).toEqual([[30, 10_000], [30, 10_000], [30, 10_000]]);
  });
});
