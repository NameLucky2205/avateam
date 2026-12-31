import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';

vi.mock('../db.js', () => ({ pool: { query: vi.fn() }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../primary-account.js', () => ({ primaryAccountId: async () => 1 }));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: async () => ({}) }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => 'AND TRUE', isRecordAuditor: async () => false }));
vi.mock('../permissions.js', () => ({ can: vi.fn(async () => true) }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: vi.fn(async () => undefined) }));
vi.mock('./rostelecom.js', () => ({ rostelecomConfig: () => null }));

const { createCallBack, callOriginFor } = await import('./call-back.js');

const config = { clientId: 'id', signingKey: 'key', domain: 'pbx.example' };
const staff = { userId: 5, role: 'member', isStaff: true } as never;

function world() {
  const state = { now: new Date('2026-11-23T10:00:00.000Z'), email: 'anna@example.test' as string | null, sameEmail: 1,
    readable: true, objectTypeKey: 'ticket', canEdit: true, mayHandleTicket: true, phoneBelongs: true, auditor: false,
    recentMinute: 0, recentDay: 0, origins: [] as unknown[][],
    directory: { users: [{ extension: '101', login: 'anna', displayName: 'Анна', email: 'Anna@Example.test' }], groups: [] as Array<{ extension: string; name: string }> } };
  const db: Db = { query: (async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM record_assignees')) return { rows: state.auditor ? [{ ok: 1 }] : [] };
    if (sql.includes('FROM users')) return { rows: state.email ? [{ email: state.email, same: state.sameEmail }] : [] };
    if (sql.includes('FROM phone_call_origins')) return { rows: [{ minute: state.recentMinute, day: state.recentDay }] };
    if (sql.includes('INSERT INTO phone_call_origins')) { state.origins.push(params); return { rows: [] }; }
    if (sql.includes('phone_keys')) return { rows: state.phoneBelongs ? [{ ok: 1 }] : [] };
    if (sql.includes('FROM records r')) return { rows: state.readable ? [{ objectTypeKey: state.objectTypeKey }] : [] };
    throw new Error(`Неожиданный запрос: ${sql.slice(0, 60)}`);
  }) as Db['query'] };
  const usersInfo = vi.fn(async () => state.directory);
  const callBack = vi.fn(async (): Promise<{ sessionId: string | null }> => ({ sessionId: 'cb-1' }));
  const service = createCallBack({ config: () => config, accountId: async () => 1, primaryAccountId: async () => 1, db,
    createClient: () => ({ usersInfo, callBack }), now: () => state.now,
    canEditRecordType: async () => state.canEdit,
    assertMayHandleTicket: async () => {
      if (!state.mayHandleTicket) throw Object.assign(new Error('Обращение ведёт другой оператор'), { status: 403 });
    } });
  return { state, service, usersInfo, callBack };
}
const refusal = async (work: Promise<unknown>) => work.then(() => null, (e: { status?: number; message: string }) => ({ status: e.status, message: e.message }));

describe('звонок клиенту из карточки', () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => { w = world(); });

  it('АТС звонит на добавочный сотрудника; звонок запоминается за записью и сотрудником', async () => {
    expect(await w.service.start(staff, { recordId: 30, phone: '+7 (999) 123-45-67' })).toEqual({ sessionId: 'cb-1', extension: '101' });
    expect(w.callBack).toHaveBeenCalledWith({ phone: '79991234567', extension: '101' });
    expect(w.state.origins).toEqual([[1, 'pbx.example', 'cb-1', 5, 30, '101', '79991234567']]);
  });

  it('номер с добавочным («доб. 123», «ext. 45», «#123») нормализуется к основному номеру и проходит проверку (#731)', async () => {
    expect(await w.service.start(staff, { recordId: 30, phone: '+7 (495) 000-01-63 доб. 123' })).toEqual({ sessionId: 'cb-1', extension: '101' });
    expect(w.callBack).toHaveBeenCalledWith({ phone: '74950000163', extension: '101' });
    expect(w.state.origins[0]).toEqual([1, 'pbx.example', 'cb-1', 5, 30, '101', '74950000163']);
  });

  it('нет добавочного в АТС — 409 с причиной, АТС не тревожим', async () => {
    w.state.directory.users = [];
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 409 });
    expect(w.callBack).not.toHaveBeenCalled();
    expect(await w.service.availability(staff)).toMatchObject({ available: false, extension: null });
  });

  it.each([
    ['у сотрудника не указана почта', (s: ReturnType<typeof world>['state']) => { s.email = null; }],
    ['одна почта у двух сотрудников', (s: ReturnType<typeof world>['state']) => { s.sameEmail = 2; }],
    ['одна почта у двух абонентов АТС', (s: ReturnType<typeof world>['state']) => { s.directory.users.push({ ...s.directory.users[0]!, extension: '102' }); }],
    ['добавочный принадлежит группе', (s: ReturnType<typeof world>['state']) => { s.directory.groups.push({ extension: '101', name: 'Поддержка' }); }],
  ])('добавочный не подтверждён: %s', async (_name, breakIt) => {
    breakIt(w.state);
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 409 });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it('сотрудник с добавочным видит, что звонок доступен', async () => {
    expect(await w.service.availability(staff)).toEqual({ available: true, extension: '101', reason: null });
  });

  it('наблюдатель записи (record_assignees.role = auditor) звонить не может даже с ролью member или owner (#574)', async () => {
    w.state.auditor = true;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 403 });
    expect(await refusal(w.service.start({ userId: 5, role: 'owner', isStaff: true } as never, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 403 });
    expect(await w.service.availability(staff, 30)).toMatchObject({ available: false });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it.each(['+1 202 555 0100', '+44 20 7946 0958', '8 809 505 55 55 1', '1234567'])('зарубежный или неполный номер %s через АТС не набирается', async (phone) => {
    expect(await refusal(w.service.start(staff, { recordId: 30, phone }))).toMatchObject({ status: 400 });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it('слишком много звонков подряд — 429, АТС не тревожим', async () => {
    w.state.recentMinute = 5;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 429 });
    w.state.recentMinute = 0; w.state.recentDay = 200;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 429 });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it('АТС приняла звонок, но не назвала сессию — звонок начат, след сохранён без сессии', async () => {
    w.callBack.mockResolvedValueOnce({ sessionId: null });
    expect(await w.service.start(staff, { recordId: 30, phone: '79991234567' })).toEqual({ sessionId: null, extension: '101' });
    expect(w.state.origins[0]![2]).toBeNull();
  });

  it('клиент личного кабинета звонить не может', async () => {
    expect(await refusal(w.service.start({ userId: 9, role: 'member', isStaff: false } as never, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 403 });
    expect(await w.service.availability({ userId: 9, role: 'member', isStaff: false } as never)).toMatchObject({ available: false });
  });

  it('запись, которую сотрудник не видит, — отказ 404 даже для наблюдателя (без оракула существования)', async () => {
    w.state.readable = false;
    w.state.auditor = true;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 404 });
    expect(await w.service.availability(staff, 30)).toEqual({ available: false, extension: null, reason: null });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it('без права редактирования типа или на чужом обращении — 403, АТС не тревожим', async () => {
    w.state.canEdit = false;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 403 });
    expect(await w.service.availability(staff, 30)).toMatchObject({ available: false });

    w.state.canEdit = true;
    w.state.mayHandleTicket = false;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 403 });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it('номер не распознан или не принадлежит записи — 400, произвольный номер набрать нельзя', async () => {
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: 'abc' }))).toMatchObject({ status: 400 });
    w.state.phoneBelongs = false;
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79990000000' }))).toMatchObject({ status: 400 });
    expect(w.callBack).not.toHaveBeenCalled();
  });

  it('АТС недоступна — 502 без текста провайдера, след звонка не остаётся', async () => {
    w.callBack.mockRejectedValueOnce(new Error('секрет провайдера'));
    const answer = await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }));
    expect(answer).toMatchObject({ status: 502 });
    expect(answer!.message).not.toContain('секрет');
    expect(w.state.origins).toHaveLength(0);
  });

  it('справочник АТС недоступен — 502, а не «нет добавочного»', async () => {
    w.usersInfo.mockRejectedValueOnce(new Error('сеть'));
    expect(await refusal(w.service.start(staff, { recordId: 30, phone: '79991234567' }))).toMatchObject({ status: 502 });
  });
});

describe('привязка звонка АТС к записи, из которой он начат', () => {
  const origin = { recordId: 30, userId: 5, userName: 'Анна' };
  const db = (rows: unknown[]): Db & { calls: unknown[][] } => {
    const calls: unknown[][] = [];
    return { calls, query: (async (_sql: string, params: unknown[] = []) => { calls.push(params); return { rows }; }) as Db['query'] };
  };
  it('находит начатый звонок по сессии либо по добавочному и номеру клиента', async () => {
    const fake = db([origin]);
    expect(await callOriginFor(fake, 1, { domain: 'pbx.example', sessionId: 's', extension: '101', phone: '79991234567', startedAt: '2026-11-23T10:00:30.000Z' })).toEqual(origin);
    expect(fake.calls[0]).toEqual([1, 'pbx.example', 's', '101', '79991234567', '2026-11-23T10:00:30.000Z']);
  });
  it('без начатого звонка — обычный исходящий', async () => {
    expect(await callOriginFor(db([]), 1, { domain: 'pbx.example', sessionId: 's', extension: null, phone: '79991234567', startedAt: '2026-11-23T10:00:30.000Z' })).toBeNull();
  });
});
