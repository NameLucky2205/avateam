import { describe, expect, it, vi } from 'vitest';
import { normalizeCall, processingFor, responseFor, type CommunicationFact } from './communication-response.js';
import { normalizeProviderCall, type ProviderCallFacts, type ProviderDirectory } from './rostelecom-client.js';

const modulePath = './rostelecom-enrichment.js';
const config = { domain: 'example.rt.ru', clientId: 'test-client', signingKey: 'test-key' };
const directory: ProviderDirectory = { users: [{ extension: '101', login: 'ivan', displayName: 'Иван', email: 'ivan@example.ru' }],
  groups: [{ extension: '199', name: 'Поддержка' }] };
function action(patch: Record<string, unknown> = {}) {
  return { id: 10, accountId: 1, type: 'call', channel: 'phone', direction: 'in', authorId: null,
    externalId: 'rostelecom:example.rt.ru:s1', payload: { from: { phone: '70000000000' }, custom: 'preserved',
      call: { provider: 'rostelecom', domain: config.domain, sessionId: 's1', outcome: 'unknown',
        fromNumber: '70000000000', requestNumber: '199', route: [{ state: 'end', targetExtension: '199' }] } }, ...patch };
}
async function harness(options: { acc?: number; row?: ReturnType<typeof action>; facts?: ProviderCallFacts; directoryFailure?: boolean } = {}) {
  const state = { now: new Date('2026-11-21T10:00:00Z'), acc: options.acc ?? 1, row: options.row ?? action(), underLock: false, updates: [] as Record<string, unknown>[], trace: [] as string[] };
  const callInfo = vi.fn().mockResolvedValue(options.facts ?? normalizeProviderCall({ state: 1, duration: 16,
    answering_pin: '', answering_sipuri: '', session_log: '0:ri:%D0%93%D0%BB%D0%B0%D0%B2%D0%BD%D0%BE%D0%B5%20%D0%BC%D0%B5%D0%BD%D1%8E%20AVA;16:dc:Normal;' }));
  const usersInfo = options.directoryFailure ? vi.fn().mockRejectedValue(new Error('unsafe provider details')) : vi.fn().mockResolvedValue(directory);
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('pg_advisory_xact_lock')) { state.underLock = true; state.trace.push('lock'); return { rows: [] }; }
    if (sql.includes('FROM users')) return { rows: [{ id: 7, name: 'Иван', surname: 'Петров', login: 'ivan', email: 'ivan@example.ru' }] };
    if (sql.includes('UPDATE record_actions')) {
      expect(state.underLock).toBe(true); state.trace.push('update');
      const call = JSON.parse(String(params[2])); state.updates.push(call); state.row.payload.call = call;
      return { rows: [{ id: 10 }], rowCount: 1 };
    }
    state.trace.push(state.underLock ? 'reread' : 'read'); return { rows: [state.row] };
  });
  const { createRostelecomEnricher } = await import(modulePath);
  const api = createRostelecomEnricher({ config: () => config, accountId: async () => state.acc,
    primaryAccountId: async () => 1, db: { query }, transaction: async (fn: (client: { query: typeof query }) => Promise<unknown>) => {
      state.underLock = false; try { return await fn({ query }); } finally { state.underLock = false; }
    }, createClient: () => ({ callInfo, usersInfo }), now: () => state.now });
  return { api, state, query, callInfo, usersInfo };
}

describe('уточнение РТК из доверенного системного звонка', () => {
  it('реальный ответ IVR state=1/duration=16 сохраняет ожидание ответа сотрудника', async () => {
    const h = await harness(); await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ outcome: 'answered', answerEvidence: 'pbx', durationSeconds: 16,
      ivrSelection: null, ivrSelectionAvailable: false, enrichmentStatus: 'available',
      providerLog: [{ code: 'ri', value: 'Главное меню AVA' }, { code: 'dc', value: 'Normal' }] });
    const source: CommunicationFact = { actionId: 10, accountId: 1, recordId: 20, channel: 'phone', direction: 'in',
      externalId: h.state.row.externalId, occurredAt: '2026-11-21T10:00:00Z', payload: h.state.row.payload };
    const response = responseFor(source, []);
    expect(response.status).toBe('unknown'); expect(processingFor(source, response, [])).toBe('needs_reply');
  });
  it.each([
    { acc: 2 }, { row: action({ authorId: 3 }) }, { row: action({ type: 'comment' }) },
    { row: action({ externalId: 'rostelecom:other.rt.ru:s1' }) },
    { row: action({ payload: { call: { sessionId: 's1', provider: 'other' } } }) },
  ])('не запрашивает провайдера для чужого аккаунта или недоверенного действия: %j', async (options) => {
    const h = await harness(options); await h.api.refreshAction(10);
    expect(h.callInfo).not.toHaveBeenCalled(); expect(h.usersInfo).not.toHaveBeenCalled(); expect(h.state.updates).toHaveLength(0);
  });
  it('под блокировкой перечитывает маршрут и сохраняет клиента и посторонние метаданные', async () => {
    const h = await harness(); h.callInfo.mockImplementation(async () => {
      h.state.row = action(); h.state.row.payload.call.route.push({ state: 'connected', targetExtension: '101' });
      return normalizeProviderCall({ state: 1, answering_pin: '101', duration: 23 });
    });
    await h.api.refreshAction(10);
    expect(h.state.trace).toEqual(['read', 'lock', 'reread', 'update']);
    expect(h.state.row.payload).toMatchObject({ from: { phone: '70000000000' }, custom: 'preserved' });
    expect(h.state.updates.at(-1)).toMatchObject({ answerEvidence: 'operator', answeredBy: { extension: '101', displayName: 'Иван', employeeId: 7 },
      route: [{ state: 'end', targetName: 'Поддержка' }, { state: 'connected', targetName: 'Иван' }] });
    expect(h.query.mock.calls.find(([sql]) => sql.includes('pg_advisory'))?.[1]).toEqual([0x70686f6e, '1:rostelecom:example.rt.ru:s1']);
  });
  it('сбой API виден и не заменяет первый подтверждённый ответ сотрудника', async () => {
    const row = action(); Object.assign(row.payload.call, { outcome: 'answered', answerEvidence: 'operator', answeredBy: { extension: '102', displayName: 'Первый' } });
    const h = await harness({ row }); h.callInfo.mockRejectedValue(new Error('secret request/signing key'));
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ outcome: 'answered', answerEvidence: 'operator', answeredBy: { extension: '102' }, enrichmentStatus: 'unavailable' });
    expect(JSON.stringify(h.state.updates)).not.toContain('secret request');
  });
  it('сбой справочника не превращает номер группы в доказательство ответа', async () => {
    const h = await harness({ directoryFailure: true, facts: normalizeProviderCall({ state: 1, answering_pin: '199' }) });
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ answerEvidence: 'pbx', enrichmentStatus: 'unavailable' });
  });
  it('успешное позднее уточнение не заменяет первого оператора другим', async () => {
    const row = action(); Object.assign(row.payload.call, { outcome: 'answered', answerEvidence: 'operator',
      answeredBy: { extension: '102', displayName: 'Первый', employeeId: 8 }, answeredAt: '2026-11-21T09:59:40Z' });
    const h = await harness({ row, facts: normalizeProviderCall({ state: 1, answering_pin: '101' }) });
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ answerEvidence: 'operator', answeredBy: { extension: '102', displayName: 'Первый', employeeId: 8 },
      answeredAt: '2026-11-21T09:59:40Z' });
  });
  it('уточняет имя первого оператора, не теряя ранее подтверждённый ответ', async () => {
    const row = action(); Object.assign(row.payload.call, { outcome: 'answered', answerEvidence: 'operator',
      answeredBy: { extension: '101', displayName: null, employeeId: null, employeeName: null } });
    const h = await harness({ row, facts: normalizeProviderCall({ state: 1, answering_pin: '101' }) });
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ answeredBy: { extension: '101', displayName: 'Иван', employeeId: 7, employeeName: 'Иван Петров' } });
  });
  it('не привязывает сотрудника ERP при неоднозначном совпадении email', async () => {
    const h = await harness({ facts: normalizeProviderCall({ state: 1, answering_pin: '101' }) });
    const original = h.query.getMockImplementation()!;
    h.query.mockImplementation(async (sql,params) => sql.includes('FROM users') ? { rows: [{ id: 7 }, { id: 8 }] } as never : original(sql,params));
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ answerEvidence: 'operator', answeredBy: { extension: '101', displayName: 'Иван', employeeId: null } });
  });
  it.each(['client','agent'])('совпадение email у %s не назначает его сотрудником ERP', async (kind) => {
    const h = await harness({ facts: normalizeProviderCall({ state: 1, answering_pin: '101' }) });
    const original = h.query.getMockImplementation()!;
    const candidate = { id: 99, name: 'Внешний', surname: 'Пользователь', login: kind, kind, active: true };
    h.query.mockImplementation(async (sql,params) => {
      if (!sql.includes('FROM users')) return original(sql,params);
      // Model the actual users.kind predicate; email alone would select this non-staff account.
      const staffOnly = /kind\s*=\s*'staff'/.test(sql);
      return { rows: staffOnly && candidate.kind !== 'staff' ? [] : [candidate] } as never;
    });
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ answerEvidence: 'operator',
      answeredBy: { extension: '101', displayName: 'Иван', employeeId: null, employeeName: null } });
  });
  it('исторический ответ заблокированного сотрудника остаётся сопоставленным', async () => {
    const h = await harness({ facts: normalizeProviderCall({ state: 1, answering_pin: '101' }) });
    const original = h.query.getMockImplementation()!;
    const candidate = { id: 7, name: 'Иван', surname: 'Петров', login: 'ivan', kind: 'staff', active: false };
    h.query.mockImplementation(async (sql,params) => {
      if (!sql.includes('FROM users')) return original(sql,params);
      return { rows: /active\s*=\s*(?:true|TRUE)/.test(sql) ? [] : [candidate] } as never;
    });
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ answeredBy: { employeeId: 7, employeeName: 'Иван Петров' } });
  });
  it('через минуту обновляет call_info, сохраняя справочник пять минут и разделяя сессии', async () => {
    const h = await harness(); await h.api.refreshAction(10);
    h.state.now = new Date('2026-11-21T10:01:01Z'); await h.api.refreshAction(10);
    expect(h.callInfo).toHaveBeenCalledTimes(2); expect(h.usersInfo).toHaveBeenCalledOnce();
    h.state.row.externalId = 'rostelecom:example.rt.ru:s2'; h.state.row.payload.call.sessionId = 's2';
    delete (h.state.row.payload.call as Record<string,unknown>).providerCheckedAt;
    await h.api.refreshAction(10); expect(h.callInfo).toHaveBeenCalledTimes(3); expect(h.usersInfo).toHaveBeenCalledOnce();
    h.state.now = new Date('2026-11-21T10:05:01Z'); await h.api.refreshAction(10);
    expect(h.callInfo).toHaveBeenCalledTimes(4); expect(h.usersInfo).toHaveBeenCalledTimes(2);
  });
  it('кэш и общий in-flight подавляют повторные запросы только в основном аккаунте и домене', async () => {
    const h = await harness(); let resolve!: (facts: ProviderCallFacts) => void;
    h.callInfo.mockImplementation(() => new Promise<ProviderCallFacts>((done) => { resolve = done; }));
    const first = h.api.refreshAction(10); const second = h.api.refreshAction(10);
    await vi.waitFor(() => expect(h.callInfo).toHaveBeenCalledOnce());
    resolve(normalizeProviderCall({ state: 1 })); await Promise.all([first, second]);
    await h.api.refreshAction(10); expect(h.callInfo).toHaveBeenCalledOnce(); expect(h.usersInfo).toHaveBeenCalledOnce();
    h.state.acc = 2; await h.api.refreshAction(10); expect(h.callInfo).toHaveBeenCalledOnce();
  });
});

it('публичные детали сохраняют ограниченный типизированный протокол, время проверки и начала', () => {
  const call = normalizeCall({ sessionId: 's1', providerLog: [{ elapsedSeconds: 0, code: 'ri', value: 'Главное меню AVA', secret: 'drop' },
    { elapsedSeconds: -1, code: 'bad', value: 'drop' }], providerLogTruncated: true,
    providerCheckedAt: '2026-11-21T10:00:00Z', startedAt: '2026-11-21T09:59:44Z' });
  expect(call).toMatchObject({ providerLog: [{ elapsedSeconds: 0, code: 'ri', value: 'Главное меню AVA' }], providerLogTruncated: true,
    providerCheckedAt: '2026-11-21T10:00:00.000Z', startedAt: '2026-11-21T09:59:44.000Z' });
  expect(JSON.stringify(call)).not.toContain('secret');
});

describe('причина отказа АТС для разбора неполадок', () => {
  it('сохраняет метод и код, но не текст провайдера', async () => {
    const { providerFailure } = await import('./rostelecom-enrichment.js');
    expect(providerFailure('call_info', new Error('РТК: HTTP 429'))).toBe('call_info: РТК: HTTP 429');
    expect(providerFailure('users_info', new Error('API РТК отклонил запрос (код -1)'))).toBe('users_info: API РТК отклонил запрос (код -1)');
    expect(providerFailure('users_info', new Error('РТК не передал справочник сотрудников'))).toBe('users_info: РТК не передал справочник сотрудников');
    expect(providerFailure('call_info', Object.assign(new Error('секрет b3f1 и ключ подписи'), { name: 'TimeoutError' }))).toBe('call_info: TimeoutError');
    expect(providerFailure('call_info', Object.assign(new Error('connect ECONNRESET 10.0.0.1'), { code: 'ECONNRESET' }))).toBe('call_info: ECONNRESET');
    expect(providerFailure('call_info', 'строка с секретом')).toBe('call_info: ошибка');
  });
});

describe('повторное уточнение звонка фоном', () => {
  it('счётчик попыток растёт при отказе АТС и обнуляется при успехе', async () => {
    const h = await harness();
    h.callInfo.mockRejectedValueOnce(new Error('РТК не передал сведения о звонке'));
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ enrichmentStatus: 'unavailable', enrichmentAttempts: 1,
      enrichmentError: 'call_info: РТК не передал сведения о звонке' });
    h.state.now = new Date(h.state.now.getTime() + 3 * 60_000);
    await h.api.refreshAction(10);
    expect(h.state.updates.at(-1)).toMatchObject({ enrichmentStatus: 'available', enrichmentAttempts: 0, enrichmentError: null });
  });

  it('прогон берёт только звонки без сведений, не чаще раза в две минуты и не больше шести попыток', async () => {
    const h = await harness();
    h.query.mockImplementationOnce((async () => ({ rows: [] })) as never);
    expect(await h.api.retryUnavailable()).toBe(0);
    const [sql, params] = h.query.mock.calls[0]! as unknown as [string, unknown[]];
    expect(sql).toContain("enrichmentStatus'='unavailable'");
    expect(params[0]).toBe(1);
    expect(params[1]).toBe('rostelecom:example.rt.ru:%');
    expect(params[3]).toBe(6);
    expect(params[4]).toBe(new Date(h.state.now.getTime() - 2 * 60_000).toISOString());
    expect(h.callInfo).not.toHaveBeenCalled();
  });

  it('найденный звонок уточняется заново', async () => {
    const h = await harness();
    h.query.mockImplementationOnce((async () => ({ rows: [{ id: 10 }] })) as never);
    expect(await h.api.retryUnavailable()).toBe(1);
    expect(h.callInfo).toHaveBeenCalledOnce();
    expect(h.state.updates.at(-1)).toMatchObject({ enrichmentStatus: 'available' });
  });

  it('в чужом аккаунте прогон ничего не делает', async () => {
    const h = await harness({ acc: 2 });
    expect(await h.api.retryUnavailable()).toBe(0);
    expect(h.query).not.toHaveBeenCalled();
  });
});
