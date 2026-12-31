import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { withTestAccount } from '../../test/account-context.js';

const slaMocks = vi.hoisted(() => ({
  applyTicketDeadline: vi.fn(async () => undefined),
  resumeTicketDeadline: vi.fn(async () => ({ deadlineAt: '2026-10-13T10:00:00.000Z', warningAt: '2026-10-13T09:45:00.000Z' })),
}));

vi.mock('../helpdesk/sla.js', () => slaMocks);
vi.mock('../db.js', async (original) => {
  const actual = await original<typeof import('../db.js')>();
  return {
    ...actual,
    pool: {
      ...actual.pool,
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if ((sql.includes('u.permission_role_id') || /^SELECT role(?:,| FROM)/.test(sql.trim())) && params?.includes(5)) {
          return { rows: [{ roleId: null, active: null, status: 'active', role: 'admin', isStaff: true }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    },
  };
});
vi.mock('../metamodel.js', async (orig) => ({ ...(await orig<object>()), accountId: vi.fn(async () => 1) }));

const { setStatusInTransaction: setStatusInAccount } = await import('../records.js');
const setStatusInTransaction = withTestAccount(setStatusInAccount);

const WAITING_TICKET = {
  status_id: 13,
  status_key: 'waiting',
  status_active: true,
  status_position: 3,
  title: 'Обращение на паузе',
  data: {},
  object_type_id: 3,
  team_id: null,
  due_at: null,
  parent_id: null,
  sla_deadline_at: new Date('2026-10-13T08:00:00.000Z'),
  sla_warning_at: new Date('2026-10-13T07:45:00.000Z'),
  sla_paused_at: new Date('2026-10-12T14:00:00.000Z'),
  sla_paused_seconds: 0,
  status_set_id: 7,
  type_key: 'ticket',
};

let sqlLog: string[] = [];

function clientFor(opts: {
  priorFromKey: string | null;
  target: { id: number; key: string; name: string; active: boolean; timeLimit: number | null };
}): pg.PoolClient {
  return {
    query: vi.fn(async (sql: string) => {
      sqlLog.push(sql);
      if (sql.includes('FROM records r') && sql.includes('JOIN object_types ot')) {
        return { rows: [WAITING_TICKET], rowCount: 1 };
      }
      if (sql.includes('FROM statuses WHERE status_set_id')) {
        return { rows: [{ ...opts.target, position: 2, outcome: null }], rowCount: 1 };
      }
      if (sql.includes("payload->>'toKey' = 'waiting'")) {
        return opts.priorFromKey != null
          ? { rows: [{ fromKey: opts.priorFromKey, fromId: 11 }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.includes('RETURNING updated_at AS "resumedAt"')) {
        return { rows: [{ resumedAt: new Date('2026-10-13T07:00:00.000Z') }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO domain_events')) {
        return { rows: [{ id: 1 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }),
  } as unknown as pg.PoolClient;
}

beforeEach(() => {
  sqlLog = [];
  vi.clearAllMocks();
});

describe('setStatusInTransaction — выход обращения из waiting (#469)', () => {
  it('in_progress → waiting → in_progress возобновляет SLA через resumeTicketDeadline (без сырого календарного сдвига)', async () => {
    const c = clientFor({
      priorFromKey: 'in_progress',
      target: { id: 12, key: 'in_progress', name: 'В работе', active: true, timeLimit: 240 },
    });

    await setStatusInTransaction(c, 42, 'in_progress', 5, { role: 'admin', silent: true });

    expect(slaMocks.resumeTicketDeadline).toHaveBeenCalledWith(c, 1, 42, {
      pausedAt: WAITING_TICKET.sla_paused_at,
      resumedAt: new Date('2026-10-13T07:00:00.000Z'),
      deadlineAt: WAITING_TICKET.sla_deadline_at,
      warningAt: WAITING_TICKET.sla_warning_at,
    });
    expect(slaMocks.applyTicketDeadline).not.toHaveBeenCalled();
    // Сырой календарный сдвиг sla_deadline_at + make_interval(...) больше не используется.
    expect(sqlLog.some((q) => q.includes('sla_deadline_at = sla_deadline_at + make_interval'))).toBe(false);
  });

  it('new → waiting → in_progress применяет новый лимит статуса in_progress через applyTicketDeadline, а не оставляет лимит new', async () => {
    const c = clientFor({
      priorFromKey: 'new',
      target: { id: 12, key: 'in_progress', name: 'В работе', active: true, timeLimit: 240 },
    });

    await setStatusInTransaction(c, 42, 'in_progress', 5, { role: 'admin', silent: true });

    expect(slaMocks.resumeTicketDeadline).not.toHaveBeenCalled();
    expect(slaMocks.applyTicketDeadline).toHaveBeenCalledWith(c, 1, 42);
    expect(sqlLog.some((q) => q.includes('sla_paused_at = NULL'))).toBe(true);
  });

  it('waiting → resolved (закрытый статус) снимает паузу и вызывает applyTicketDeadline', async () => {
    const c = clientFor({
      priorFromKey: 'in_progress',
      target: { id: 15, key: 'resolved', name: 'Решено', active: false, timeLimit: null },
    });

    await setStatusInTransaction(c, 42, 'resolved', 5, { role: 'admin', silent: true });

    expect(slaMocks.resumeTicketDeadline).not.toHaveBeenCalled();
    expect(slaMocks.applyTicketDeadline).toHaveBeenCalledWith(c, 1, 42);
  });
});
