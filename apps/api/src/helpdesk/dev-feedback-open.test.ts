// Чистые unit-тесты GitLab #570 (без PG): «Ждут клиенты» и уведомления об
// исправлении используют единое определение RECORD_OPEN_SQL — исключают
// обращения-дубли и закрытые импортированные обращения Planfix.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';

const mocks = vi.hoisted(() => ({
  notifyMany: vi.fn(async () => undefined),
}));

vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));

import {
  notifyTicketsOnDevFix,
  openWaitingTicketExistsSql,
  recordOpenSqlFor,
  waitingTicketCountsForTasks,
} from './dev-feedback.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GitLab #570: исключение дублей и закрытых обращений Planfix в dev-feedback', () => {
  it('recordOpenSqlFor адаптирует RECORD_OPEN_SQL к алиасам без коллизии с внешним r/s', () => {
    const sql = recordOpenSqlFor('tk', 'tk_s');
    expect(sql).toContain("dl.from_id = tk.id AND dl.kind = 'duplicate'");
    expect(sql).toContain('COALESCE(tk_s.active');
    expect(sql).toContain("tk.data->'_planfixStatus'->>'name'");
    expect(sql).toContain("tk.data->'_planfixStatus'->'isActive' IS DISTINCT FROM 'false'::jsonb");
    expect(sql).not.toMatch(/\br\./);
    expect(sql).not.toMatch(/\bs\./);
  });

  it('openWaitingTicketExistsSql проверяет дубли и _planfixStatus, не затеняя внешний алиас r', () => {
    const sqlForR = openWaitingTicketExistsSql('r', '$1');
    expect(sqlForR).toContain("r.data->>'sourceTicketId' = tk.id::text");
    expect(sqlForR).toContain('tk_rl.to_id = r.id');
    expect(sqlForR).toContain("dl.from_id = tk.id AND dl.kind = 'duplicate'");
    expect(sqlForR).toContain("COALESCE(tk_s.active,");
    expect(sqlForR).toContain("tk.data->'_planfixStatus'->'isActive' IS DISTINCT FROM 'false'::jsonb");
    expect(sqlForR).not.toContain('tk_s.active IS DISTINCT FROM false');

    const sqlForWr = openWaitingTicketExistsSql('wr', '$1');
    expect(sqlForWr).toContain("wr.data->>'sourceTicketId' = tk.id::text");
    expect(sqlForWr).toContain('tk_rl.to_id = wr.id');
  });

  it('waitingTicketCountsForTasks применяет RECORD_OPEN_SQL в обеих ветках (sourceTicketId и record_links)', async () => {
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [{ taskId: '101', cnt: 2 }] }));
    const db = { query } as unknown as pg.Pool;

    const counts = await waitingTicketCountsForTasks(1, [101, 102], db);
    expect(counts.get(101)).toBe(2);
    expect(counts.get(102)).toBeUndefined();
    expect(query).toHaveBeenCalledOnce();

    const [sql, params] = query.mock.calls[0]!;
    expect(params).toEqual([1, [101, 102]]);
    const duplicateChecks = sql.match(/dl\.from_id = tk\.id AND dl\.kind = 'duplicate'/g) ?? [];
    const planfixChecks = sql.match(/tk\.data->'_planfixStatus'->'isActive' IS DISTINCT FROM 'false'::jsonb/g) ?? [];
    expect(duplicateChecks).toHaveLength(2);
    expect(planfixChecks).toHaveLength(2);
    expect(sql).toContain('JOIN records task ON task.id = x.task_id AND task.account_id = $1');
    expect(sql).not.toContain('tk_s.active IS DISTINCT FROM false');
  });

  it('recordOpenSqlFor и openWaitingTicketExistsSql отклоняют невалидные SQL-алиасы и плейсхолдеры', () => {
    expect(() => recordOpenSqlFor('tk; DROP TABLE records', 'tk_s')).toThrow(/Invalid SQL alias/);
    expect(() => recordOpenSqlFor('tk', '1bad')).toThrow(/Invalid SQL alias/);
    expect(() => recordOpenSqlFor('', 'tk_s')).toThrow(/Invalid SQL alias/);
    expect(() => openWaitingTicketExistsSql('r; --', '$1')).toThrow(/Invalid SQL alias/);
    expect(() => openWaitingTicketExistsSql('r', '1')).toThrow(/Invalid SQL parameter/);
    expect(() => openWaitingTicketExistsSql('r', '$1 OR 1=1')).toThrow(/Invalid SQL parameter/);
    expect(() => openWaitingTicketExistsSql('r', '')).toThrow(/Invalid SQL parameter/);
  });

  it('waitingTicketCountsForTasks не делает запрос при пустом списке задач', async () => {
    const query = vi.fn();
    const db = { query } as unknown as pg.Pool;
    expect(await waitingTicketCountsForTasks(1, [], db)).toEqual(new Map());
    expect(query).not.toHaveBeenCalled();
  });

  it('notifyTicketsOnDevFix фильтрует дубли и закрытые обращения Planfix и не шлёт ложных уведомлений', async () => {
    const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [], rowCount: 0 }));
    const client = { query, release: vi.fn() } as unknown as pg.PoolClient;

    const count = await notifyTicketsOnDevFix({
      accountId: 1,
      taskId: 500,
      taskTitle: 'Исправление экспорта',
      version: '2.5.0',
      trigger: 'prod_deploy',
      actorId: 9,
      client,
    });

    expect(count).toBe(0);
    expect(mocks.notifyMany).not.toHaveBeenCalled();

    const selectCall = query.mock.calls.find(([sql]) => String(sql).includes('WITH linked AS'));
    expect(selectCall).toBeDefined();
    const sql = String(selectCall![0]);
    expect(sql).toContain("dl.from_id = tk.id AND dl.kind = 'duplicate'");
    expect(sql).toContain('COALESCE(s.active,');
    expect(sql).toContain("tk.data->'_planfixStatus'->'isActive' IS DISTINCT FROM 'false'::jsonb");
    expect(sql).not.toContain('s.active IS DISTINCT FROM false');
    expect(query.mock.calls.some(([s]) => String(s).includes('INSERT INTO record_actions'))).toBe(false);
  });

  it('notifyTicketsOnDevFix уведомляет ответственного открытого обращения и пишет dev_fix_notified', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('WITH linked AS')) {
        return {
          rows: [{ id: '77', title: 'Не выгружается PDF', authorId: '3', takenBy: null, assigneeIds: ['12'] }],
          rowCount: 1,
        };
      }
      if (sql.includes("payload->>'kind' = 'dev_fix_notified'")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    });
    const client = { query, release: vi.fn() } as unknown as pg.PoolClient;

    const count = await notifyTicketsOnDevFix({
      accountId: 1,
      taskId: 500,
      taskTitle: 'Исправление экспорта',
      version: '2.5.0',
      trigger: 'prod_deploy',
      actorId: 9,
      client,
    });

    expect(count).toBe(1);
    expect(mocks.notifyMany).toHaveBeenCalledWith(
      1,
      [12],
      'dev_fix_released',
      expect.stringContaining('2.5.0'),
      77,
      client,
    );
    expect(query.mock.calls.some(([s]) => String(s).includes('INSERT INTO record_actions'))).toBe(true);
  });
});
