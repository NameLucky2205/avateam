import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';

const state = vi.hoisted(() => ({
  account: 1,
  saved: new Set<string>(),
  pending: null as string | null,
  failAppend: false,
  openTicket: true,
  queries: [] as { sql: string; params: unknown[] }[],
}));

vi.mock('../metamodel.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../metamodel.js')>(),
  accountId: async () => state.account,
}));
vi.mock('../db.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../db.js')>(),
  tx: async <T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
    state.pending = null;
    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        state.queries.push({ sql, params });
        if (sql.includes('SELECT a.id FROM record_actions')) {
          return { rows: state.saved.has(`${params[0]}:${params[1]}`) ? [{ id: 30 }] : [] };
        }
        if (sql.includes('SELECT id, status_set_id FROM object_types')) return { rows: [{ id: 1, status_set_id: null }] };
        if (/^\s*INSERT INTO records/.test(sql)) return { rows: [{ id: 40 }] };
        if (sql.includes('SELECT id FROM records')) return { rows: [{ id: 10 }] };
        if (sql.includes('SELECT r.id FROM records r')) return { rows: state.openTicket ? [{ id: 20 }] : [] };
        if (sql.includes('INSERT INTO record_actions')) {
          if (state.failAppend) throw new Error('append failed');
          state.pending = `${state.account}:${params[4]}`;
          return { rows: [{ id: 30 }] };
        }
        return { rows: [] };
      },
    } as unknown as pg.PoolClient;
    try {
      const result = await fn(client);
      if (state.pending) state.saved.add(state.pending);
      return result;
    } finally {
      state.pending = null;
    }
  },
}));
vi.mock('../events.js', () => ({ emit: vi.fn() }));
vi.mock('../helpdesk/queue.js', () => ({ onClientMessage: vi.fn(), routeNewTicket: vi.fn() }));
vi.mock('./helpdesk.js', () => ({
  resolveTicketType: vi.fn().mockResolvedValue({ id: 2, statusSetId: null, isTicket: true }),
  resolveSla: vi.fn(),
}));

import { ingestPhoneCall, type InboundPhoneCall } from './inbound.js';
import { onClientMessage, routeNewTicket } from '../helpdesk/queue.js';
import { resolveSla } from './helpdesk.js';

const message: InboundPhoneCall = {
  channel: 'phone', externalId: 'rostelecom:example.rt.ru:session-1',
  from: { phone: '79141234567' }, text: 'Входящий звонок завершён.',
  call: { provider: 'rostelecom', sessionId: 'session-1', direction: 'incoming',
    eventAt: '2026-11-03T10:20:30.000Z', fromNumber: '+79141234567', requestNumber: '101',
    recordingAvailable: false },
};

beforeEach(() => {
  state.account = 1;
  state.saved.clear();
  state.pending = null;
  state.failAppend = false;
  state.openTicket = true;
  state.queries.length = 0;
  vi.clearAllMocks();
});

describe('идемпотентный приём звонка в транзакции', () => {
  it('повтор доставки одной сессии не создаёт второе действие', async () => {
    expect(await ingestPhoneCall(message)).toMatchObject({ contactId: 10, recordId: 20, actionId: 30 });
    expect(await ingestPhoneCall(message)).toBeNull();
    expect(state.queries.filter((q) => q.sql.includes('INSERT INTO record_actions'))).toHaveLength(1);
    expect(state.queries[0]!.sql).toContain('pg_advisory_xact_lock');
    expect(state.queries[1]!.params).toEqual([1, message.externalId]);
    expect(onClientMessage).toHaveBeenCalledOnce();
  });

  it('одинаковая сессия в другом аккаунте не подавляется', async () => {
    await ingestPhoneCall(message);
    state.account = 2;
    expect(await ingestPhoneCall(message)).not.toBeNull();
    expect(state.saved.size).toBe(2);
    const locks = state.queries.filter((q) => q.sql.includes('pg_advisory_xact_lock'));
    expect(locks[0]!.params[1]).not.toEqual(locks[1]!.params[1]);
  });

  it('после сбоя запись можно принять повторно', async () => {
    state.failAppend = true;
    await expect(ingestPhoneCall(message)).rejects.toThrow('append failed');
    expect(state.saved.size).toBe(0);
    state.failAppend = false;
    expect(await ingestPhoneCall(message)).not.toBeNull();
    expect(state.saved.size).toBe(1);
  });

  it('исходящий звонок пишет call/out и не выдаёт за новое сообщение клиента', async () => {
    await ingestPhoneCall({ ...message, call: { ...message.call, direction: 'outbound' } });
    const insert = state.queries.find((q) => q.sql.includes('INSERT INTO record_actions'))!;
    expect(insert.params.slice(0, 5)).toEqual([20, 'call', 'out', 'phone', message.externalId]);
    expect(JSON.parse(insert.params[6] as string).call.direction).toBe('outbound');
    expect(onClientMessage).not.toHaveBeenCalled();
  });
});

describe('исходящий звонок без открытого обращения клиента (GitLab #297)', () => {
  const outbound: InboundPhoneCall = { ...message, call: { ...message.call, direction: 'outbound' } };

  it('ложится в ленту контакта: обращение со сроком ответа не заводится', async () => {
    state.openTicket = false;
    expect(await ingestPhoneCall(outbound)).toEqual({ contactId: 10, recordId: 10, actionId: 30, created: false });
    const insert = state.queries.find((q) => q.sql.includes('INSERT INTO record_actions'))!;
    expect(insert.params.slice(0, 5)).toEqual([10, 'call', 'out', 'phone', message.externalId]);
    expect(state.queries.some((q) => /^\s*INSERT INTO records/.test(q.sql))).toBe(false);
    expect(resolveSla).not.toHaveBeenCalled();
    expect(onClientMessage).not.toHaveBeenCalled();
    expect(routeNewTicket).not.toHaveBeenCalled();
  });

  it('не дозвонились — тоже без обращения', async () => {
    state.openTicket = false;
    const missed = { ...outbound, call: { ...outbound.call, outcome: 'not_answered' as const } };
    expect(await ingestPhoneCall(missed)).toMatchObject({ recordId: 10, created: false });
    expect(state.queries.some((q) => /^\s*INSERT INTO records/.test(q.sql))).toBe(false);
  });

  it('входящий без открытого обращения по-прежнему заводит обращение', async () => {
    state.openTicket = false;
    vi.mocked(resolveSla).mockResolvedValue({ level: 'Базовый', needsCompany: true });
    expect(await ingestPhoneCall(message)).toMatchObject({ recordId: 40, created: true });
    expect(state.queries.some((q) => /^\s*INSERT INTO records/.test(q.sql))).toBe(true);
  });
});

describe('обогащение существующего звонка', () => {
  it('позднее событие меняет только метаданные звонка, не создавая второго обращения', async () => {
    const { upsertPhoneCallInTransaction } = await import('./inbound.js');
    const query = vi.fn(async (sql: string) => ({ rows: sql.includes('SELECT a.id') ? [{ id: 30 }] : [] }));
    const client = { query } as unknown as pg.PoolClient;
    const enriched = { ...message, call: { ...message.call, outcome: 'answered' as const, answerEvidence: 'operator' as const } };
    await upsertPhoneCallInTransaction(client, 1, enriched);
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1]! as unknown as [string, unknown[]];
    expect(sql).toContain('jsonb_set');
    expect(sql).toContain('r.account_id=$1');
    expect(params.slice(0, 2)).toEqual([1, 30]);
    expect(JSON.parse(params[2] as string)).toMatchObject({ outcome: 'answered' });
  });
});
