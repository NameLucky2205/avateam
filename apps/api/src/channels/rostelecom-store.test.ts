import { beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import type { RostelecomCallEvent } from './rostelecom-state.js';

const state = vi.hoisted(() => ({
  account: 1,
  committed: new Map<string, Record<string, unknown>>(),
  pending: new Map<string, Record<string, unknown>>(),
  failAction: false,
  failEvent: false,
  locks: [] as unknown[][],
  origin: null as { recordId: number; userId: number; userName: string } | null,
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => state.account }));
vi.mock('../db.js', () => ({
  tx: async <T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
    state.pending = new Map(state.committed);
    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('pg_advisory_xact_lock')) { state.locks.push(params); return { rows: [] }; }
        if (sql.includes('INSERT INTO phone_call_events')) {
          if (state.failEvent) throw new Error('event insert failed');
          const key = params.slice(0, 4).join(':');
          if (state.pending.has(key)) return { rows: [] };
          state.pending.set(key, {
            account: params[0], domain: params[1], sessionId: params[2], eventKey: params[3], type: params[4], state: params[5],
            originalTimestamp: params[6], occurredAt: new Date(params[7] as string), receivedAt: params[8], fromNumber: params[9],
            requestNumber: params[10], fromPin: params[11], requestPin: params[12], disconnectReason: params[13], recordingAvailable: params[14],
          });
          return { rows: [{ event_key: params[3] }] };
        }
        if (sql.includes('FROM phone_call_events')) return { rows: [...state.pending.values()].filter((row) =>
          row.account === params[0] && row.domain === params[1] && row.sessionId === params[2]) };
        throw new Error('Unexpected query in event-store test');
      },
    } as unknown as pg.PoolClient;
    const result = await fn(client);
    state.committed = new Map(state.pending);
    return result;
  },
}));
vi.mock('./call-back.js', () => ({ callOriginFor: vi.fn(async () => state.origin) }));
vi.mock('./inbound.js', () => ({
  upsertPhoneCallInTransaction: vi.fn(async () => {
    if (state.failAction) throw new Error('action update failed');
    return null;
  }),
}));
import { recordRostelecomEvent } from './rostelecom-store.js';
import { upsertPhoneCallInTransaction } from './inbound.js';
const upsert = vi.mocked(upsertPhoneCallInTransaction);
const base: RostelecomCallEvent = {
  domain: 'example.rt.ru', sessionId: 'call-1', type: 'incoming', state: 'new',
  originalTimestamp: '2026-11-20 15:00:00', occurredAt: '2026-11-20T12:00:00.000Z', receivedAt: '2026-11-20T12:00:01.000Z',
  fromNumber: '+79140000001', requestNumber: 'sip:101@example.rt.ru', requestPin: '101', recordingAvailable: false,
};
const next = (state: RostelecomCallEvent['state'], seconds: number, patch: Partial<RostelecomCallEvent> = {}): RostelecomCallEvent => ({
  ...base, state, occurredAt: new Date(Date.parse(base.occurredAt) + seconds * 1000).toISOString(), ...patch,
});
beforeEach(() => {
  state.account = 1; state.committed.clear(); state.pending.clear(); state.failAction = false; state.failEvent = false; state.locks = []; state.origin = null;
  vi.clearAllMocks();
});

describe('транзакционный технический журнал РТК', () => {
  it('промежуточное событие сохраняет без бизнес-действия; конец вызывает один upsert', async () => {
    await recordRostelecomEvent(base);
    expect(state.committed.size).toBe(1);
    expect(upsert).not.toHaveBeenCalled();
    await recordRostelecomEvent(next('end', 30));
    expect(state.committed.size).toBe(2);
    expect(upsert).toHaveBeenCalledOnce();
    expect(upsert.mock.calls[0]![2]).toMatchObject({ externalId: 'rostelecom:example.rt.ru:call-1', from: { phone: '79140000001' }, call: { outcome: 'missed' } });
  });
  it('исходящий, начатый из карточки, ложится в ту же запись с именем сотрудника', async () => {
    state.origin = { recordId: 30, userId: 5, userName: 'Анна' };
    const out = { type: 'outbound' as const, fromNumber: 'sip:101@example.rt.ru', fromPin: '101', requestNumber: '+79140000001', requestPin: undefined };
    await recordRostelecomEvent(next('new', 0, out));
    await recordRostelecomEvent(next('end', 20, out));
    expect(upsert.mock.calls[0]![2]).toMatchObject({ originRecordId: 30, call: { direction: 'outbound', initiatedBy: { id: 5, name: 'Анна' } } });
  });
  it('входящий звонок с начатым из карточки не связывается', async () => {
    state.origin = { recordId: 30, userId: 5, userName: 'Анна' };
    await recordRostelecomEvent(base);
    await recordRostelecomEvent(next('end', 30));
    expect(upsert.mock.calls[0]![2]).not.toHaveProperty('originRecordId');
    expect(upsert.mock.calls[0]![2].call).not.toHaveProperty('initiatedBy');
  });
  it('повтор той же доставки не дублирует журнал и действие', async () => {
    const end = next('end', 30);
    await recordRostelecomEvent(end);
    await recordRostelecomEvent({ ...end, receivedAt: '2026-11-20T13:00:00.000Z' });
    expect(state.committed.size).toBe(1);
    expect(upsert).toHaveBeenCalledOnce();
  });
  it('поздний connected обновляет ту же внешнюю сессию, не подменяя клиента', async () => {
    await recordRostelecomEvent(next('end', 30));
    expect(upsert.mock.calls[0]![2].call.outcome).toBe('unknown');
    await recordRostelecomEvent(next('connected', 5));
    expect(upsert.mock.calls[1]![2]).toMatchObject({ externalId: 'rostelecom:example.rt.ru:call-1', from: { phone: '79140000001' }, call: { outcome: 'answered' } });
    await recordRostelecomEvent(next('connected', 10, { type: 'internal', fromPin: '101', requestPin: '102', fromNumber: 'sip:101@example.rt.ru', requestNumber: 'sip:102@example.rt.ru' }));
    expect(upsert.mock.calls[2]![2].from.phone).toBe('79140000001');
    expect(upsert.mock.calls[2]![2].call.route).toHaveLength(3);
  });
  it('внутренний звонок остаётся техническим событием и не создаёт клиента', async () => {
    await recordRostelecomEvent(next('end', 30, { type: 'internal' }));
    expect(state.committed.size).toBe(1);
    expect(upsert).not.toHaveBeenCalled();
  });
  it('сбой записи бизнес-действия откатывает событие и позволяет повторить доставку', async () => {
    state.failAction = true;
    await expect(recordRostelecomEvent(next('end', 30))).rejects.toThrow('action update failed');
    expect(state.committed.size).toBe(0);
    state.failAction = false;
    await recordRostelecomEvent(next('end', 30));
    expect(state.committed.size).toBe(1);
    expect(upsert).toHaveBeenCalledTimes(2);
  });
  it('сбой самого журнала не вызывает бизнес-действие', async () => {
    state.failEvent = true;
    await expect(recordRostelecomEvent(next('end', 30))).rejects.toThrow('event insert failed');
    expect(state.committed.size).toBe(0);
    expect(upsert).not.toHaveBeenCalled();
  });
  it('одинаковые сессии разных аккаунтов изолированы и имеют разные блокировки', async () => {
    await recordRostelecomEvent(next('end', 30));
    state.account = 2;
    await recordRostelecomEvent(next('end', 30));
    expect(state.committed.size).toBe(2);
    expect(state.locks[0]![1]).not.toEqual(state.locks[1]![1]);
    expect(upsert.mock.calls.map((call) => call[1])).toEqual([1, 2]);
  });
});
