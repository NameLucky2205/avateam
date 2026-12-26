// GitLab #52 (жучок №208): повторный выбор того же статуса — не смена статуса.
//
// Было: тот же UPDATE, что и при настоящей смене, — срок SLA уезжал на новый
// лимит, sla_notified_at гас, и эскалация руководителям (helpdesk/escalation.ts
// требует «линии уже сообщили») молча отменялась. Живой прогон на базе —
// test/ticket-queue.test.ts; здесь — без базы, по запросам к соединению.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { withTestAccount } from '../../test/account-context.js';

// Транзакционные записи ниже заданы clientWith. Аутентификация использует
// отдельную активную учётку фикстуры, без обращения к живой БД и без обхода гейта.
vi.mock('../db.js', async (original) => {
  const actual = await original<typeof import('../db.js')>();
  return { ...actual, pool: { ...actual.pool, query: vi.fn(async (sql: string, params?: unknown[]) => {
    if ((sql.includes('u.permission_role_id') || /^SELECT role(?:,| FROM)/.test(sql.trim())) && params?.includes(5)) {
      return { rows: [{ roleId: null, active: null, status: 'active', role: 'admin', isStaff: true }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }) } };
});

vi.mock('../metamodel.js', async (orig) => ({ ...(await orig<object>()), accountId: vi.fn(async () => 1) }));

const { setStatusInTransaction: setStatusInAccount } = await import('../records.js');
const setStatusInTransaction = withTestAccount(setStatusInAccount);

const CURRENT = { status_id: 11, status_key: 'new', title: 'Обращение', data: { recurrence: { freq: 'daily', interval: 1 } },
  object_type_id: 3, team_id: null, due_at: null, status_set_id: 7, type_key: 'ticket' };

let sqlLog: string[] = [];

function clientWith(target: { id: number; key: string; active: boolean; timeLimit: number | null }): pg.PoolClient {
  return {
    query: vi.fn(async (sql: string) => {
      sqlLog.push(sql);
      if (sql.includes('FROM records r') && sql.includes('JOIN object_types ot')) return { rows: [CURRENT], rowCount: 1 };
      if (sql.includes('FROM statuses WHERE status_set_id')) return { rows: [{ ...target, name: 'Новое' }], rowCount: 1 };
      if (sql.includes('INSERT INTO domain_events')) return { rows: [{ id: 1 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }),
  } as unknown as pg.PoolClient;
}

const resetsSla = (): boolean => sqlLog.some((q) => q.includes('sla_notified_at=NULL'));

beforeEach(() => { sqlLog = []; });

describe('смена статуса на тот же самый', () => {
  it('не трогает срок SLA, флаг «линии сообщили» и время входа в статус', async () => {
    await setStatusInTransaction(clientWith({ id: 11, key: 'new', active: true, timeLimit: 60 }), 1, 'new', 5, { role: 'admin' });
    expect(resetsSla()).toBe(false);
    expect(sqlLog.some((q) => q.includes('status_since=now()'))).toBe(false);
    expect(sqlLog.some((q) => q.includes("'status_change'"))).toBe(false);
  });

  it('номер статуса строкой из драйвера — тоже «тот же статус»', async () => {
    const c = clientWith({ id: 11, key: 'new', active: true, timeLimit: 60 });
    vi.mocked(c.query).mockImplementation((async (sql: string) => {
      sqlLog.push(sql);
      if (sql.includes('FROM records r') && sql.includes('JOIN object_types ot')) return { rows: [{ ...CURRENT, status_id: '11' }], rowCount: 1 };
      if (sql.includes('FROM statuses WHERE status_set_id')) return { rows: [{ id: 11, key: 'new', name: 'Новое', active: true, timeLimit: 60 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }) as never);
    await setStatusInTransaction(c, 1, 'new', 5, { role: 'admin' });
    expect(resetsSla()).toBe(false);
  });

  it('повторное «Закрыто» у закрытой повторяющейся записи не плодит копию', async () => {
    const closed = { ...CURRENT, status_id: 15, status_key: 'closed' };
    const c = clientWith({ id: 15, key: 'closed', active: false, timeLimit: null });
    vi.mocked(c.query).mockImplementation((async (sql: string) => {
      sqlLog.push(sql);
      if (sql.includes('FROM records r') && sql.includes('JOIN object_types ot')) return { rows: [closed], rowCount: 1 };
      if (sql.includes('FROM statuses WHERE status_set_id')) return { rows: [{ id: 15, key: 'closed', name: 'Закрыто', active: false, timeLimit: null }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }) as never);
    await setStatusInTransaction(c, 1, 'closed', 5, { role: 'admin' });
    expect(sqlLog.some((q) => q.startsWith('INSERT INTO records'))).toBe(false);
  });

  it('настоящая смена — по-прежнему новый срок SLA и сброс флага', async () => {
    await setStatusInTransaction(clientWith({ id: 12, key: 'in_progress', active: true, timeLimit: 240 }), 1, 'in_progress', 5, { role: 'admin', silent: true });
    expect(resetsSla()).toBe(true);
  });
});

describe('служебный переход (GitLab #90: влитое обращение закрывается само)', () => {
  /** Процесс с графом переходов, в котором «Новое → Закрыто» нет. */
  function graphClient(): pg.PoolClient {
    return {
      query: vi.fn(async (sql: string) => {
        sqlLog.push(sql);
        if (sql.includes('FROM records r') && sql.includes('JOIN object_types ot')) return { rows: [{ ...CURRENT, data: {} }], rowCount: 1 };
        if (sql.includes('FROM statuses WHERE status_set_id')) return { rows: [{ id: 15, key: 'closed', name: 'Закрыто', active: false, timeLimit: null }], rowCount: 1 };
        if (sql.includes('SELECT 1 FROM status_transitions')) return { rows: [{}], rowCount: 1 };
        if (sql.includes('INSERT INTO domain_events')) return { rows: [{ id: 1 }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    } as unknown as pg.PoolClient;
  }

  it('человеку граф отказывает', async () => {
    await expect(setStatusInTransaction(graphClient(), 1, 'closed', 5, { role: 'member' }))
      .rejects.toMatchObject({ status: 400 });
  });

  it('служебный переход идёт мимо графа и гвардов ролей', async () => {
    await setStatusInTransaction(graphClient(), 1, 'closed', 5, { silent: true, system: true });
    expect(sqlLog.some((q) => q.includes('SET status_id=$1'))).toBe(true);
  });
});
