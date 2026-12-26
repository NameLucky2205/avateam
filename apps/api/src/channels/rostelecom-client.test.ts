import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const modulePath = './rostelecom-client.ts';
const implementation = await import(modulePath).catch(() => null);
const config = { domain: 'example.rt.ru', clientId: 'a'.repeat(32), signingKey: 'b'.repeat(32) };
const api = () => {
  expect(typeof implementation?.createRostelecomApiClient).toBe('function');
  return implementation!;
};
const answer = (info: object) => vi.fn().mockResolvedValue({ status: 200, text: JSON.stringify({ result: 0, info }) });

describe('подробности звонка из проверенного API Ростелекома', () => {
  it('подтверждает сотрудника только по справочнику пользователей, а не групп', async () => {
    const lib = api();
    const facts = lib.normalizeProviderCall({ state: 1, answering_pin: '101' });
    const user = { extension: '101', login: 'operator', displayName: 'Оператор', email: null };
    expect(lib.identifyProviderAnswerer(facts, { users: [user], groups: [] }, config.domain)).toMatchObject({ answerEvidence: 'operator', answeredBy: { displayName: 'Оператор', employeeId: null } });
    expect(lib.identifyProviderAnswerer(facts, { users: [user], groups: [{ extension: '101', name: 'Группа' }] }, config.domain).answerEvidence).toBe('pbx');
    expect(lib.identifyProviderAnswerer(facts, { users: [user, user], groups: [] }, config.domain).answerEvidence).toBe('pbx');
    expect(lib.identifyProviderAnswerer({ ...facts, voicemail: true }, { users: [user], groups: [] }, config.domain).answerEvidence).toBe('pbx');
  });

  it('SIP-имя сопоставляет только внутри своего домена', () => {
    const lib = api();
    const directory = { users: [{ extension: '101', login: 'operator', displayName: 'Оператор', email: null }], groups: [] };
    expect(lib.identifyProviderAnswerer(lib.normalizeProviderCall({ state: 1, answering_sipuri: 'sip:operator@example.rt.ru' }), directory, config.domain).answerEvidence).toBe('operator');
    expect(lib.identifyProviderAnswerer(lib.normalizeProviderCall({ state: 1, answering_sipuri: 'sip:operator@other.rt.ru' }), directory, config.domain).answerEvidence).toBe('pbx');
  });

  it('получает пользователей и группы отдельно для маршрута', async () => {
    const transport = vi.fn().mockResolvedValue({ status: 200, text: JSON.stringify({ result: 0, users: [{ pin: '101', name: 'operator', display_name: 'Оператор', email: 'operator@example.test' }], groups: [{ pin: '199', name: 'Поддержка' }] }) });
    const result = await api().createRostelecomApiClient(config, { transport }).usersInfo();
    expect(result).toEqual({ users: [{ extension: '101', login: 'operator', displayName: 'Оператор', email: 'operator@example.test' }], groups: [{ extension: '199', name: 'Поддержка' }] });
    expect(transport.mock.calls[0]![0]).toBe('https://api.cloudpbx.rt.ru/users_info');
  });

  it('не делает запрос с пустой сессией и без реквизитов', async () => {
    const transport = answer({});
    expect(() => api().createRostelecomApiClient({ ...config, signingKey: '' }, { transport })).toThrow();
    await expect(api().createRostelecomApiClient(config, { transport }).callInfo('')).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(['https://other.test/call_info', 'http://api.cloudpbx.rt.ru/call_info', 'https://api.cloudpbx.rt.ru/users_info/x', 'https://api.cloudpbx.rt.ru/set_user'])('запрещает адрес или метод вне разрешённого списка: %s', async url => {
    await expect(api().rostelecomApiTransport(url, { method: 'POST', headers: {}, body: '{}' }, AbortSignal.timeout(100))).rejects.toThrow('Недопустимый метод');
  });

  it.each(['not-json', '{"result":0}', '{"result":0,"info":[]}'])('не скрывает неверную структуру ответа', async text => {
    const transport = vi.fn().mockResolvedValue({ status: 200, text });
    await expect(api().createRostelecomApiClient(config, { transport }).callInfo('s')).rejects.toThrow();
  });

  it('подписывает точное тело для официального read-only метода', async () => {
    const transport = answer({ state: 2, duration: 0, session_log: '' });
    const result = await api().createRostelecomApiClient(config, { transport }).callInfo('session-1');
    const [url, init] = transport.mock.calls[0]!;
    expect(url).toBe('https://api.cloudpbx.rt.ru/call_info');
    expect(JSON.parse(init.body)).toEqual({ domain: config.domain, session_id: 'session-1' });
    expect(init.headers['X-Client-Sign']).toBe(createHash('sha256').update(config.clientId).update(init.body).update(config.signingKey).digest('hex'));
    expect(result).toMatchObject({ outcome: 'missed', outcomeSource: 'call_info', answerEvidence: 'unknown', durationSeconds: 0 });
  });

  it('соединение с меню не выдаёт за ответ сотрудника', async () => {
    const transport = answer({ direction: 1, state: 1, duration: 16, start_call_date: '1795178073', answering_pin: '', answering_sipuri: '', session_log: '0:el:70000000000;3:ri:%D0%9C%D0%B5%D0%BD%D1%8E;19:cd:70000000000;' });
    const result = await api().createRostelecomApiClient(config, { transport }).callInfo('session-1');
    expect(result).toMatchObject({ outcome: 'answered', answerEvidence: 'pbx', answeredBy: null, durationSeconds: 16, ivrSelectionAvailable: false, ivrSelection: null });
    expect(result.providerLog[1]).toEqual({ elapsedSeconds: 3, code: 'ri', value: 'Меню' });
    expect(result.startedAt).toBe(new Date(1795178073_000).toISOString());
  });

  it('без справочника сотрудников сохраняет добавочный только как неподтверждённого участника', async () => {
    const result = await api().createRostelecomApiClient(config, { transport: answer({ state: 1, answering_pin: '101', answering_sipuri: 'sip:operator@example.rt.ru' }) }).callInfo('session-2');
    expect(result).toMatchObject({ answerEvidence: 'pbx', answeredBy: { extension: '101', employeeId: null, employeeName: null } });
  });

  it('голосовая почта не считается ответом сотрудника', async () => {
    expect(await api().createRostelecomApiClient(config, { transport: answer({ state: 1, answering_pin: '101', is_voicemail: true }) }).callInfo('s')).toMatchObject({ voicemail: true, answerEvidence: 'pbx' });
  });

  it.each([302, 401, 503])('HTTP %s не подменяет успешным результатом', async status => {
    const transport = vi.fn().mockResolvedValue({ status, text: '{}' });
    await expect(api().createRostelecomApiClient(config, { transport }).callInfo('s')).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('не раскрывает ключ в ошибке провайдера', async () => {
    const transport = vi.fn().mockResolvedValue({ status: 200, text: JSON.stringify({ result: 403, resultMessage: config.signingKey }) });
    await expect(api().createRostelecomApiClient(config, { transport }).callInfo('s')).rejects.not.toThrow(config.signingKey);
  });

  it('неизвестный статус и отсутствующая длительность остаются неизвестными', async () => {
    expect(await api().createRostelecomApiClient(config, { transport: answer({ state: 7 }) }).callInfo('s')).toMatchObject({ outcome: 'unknown', durationSeconds: null });
  });

  it('сохраняет неизвестные коды маршрута без выдуманных цифр IVR', async () => {
    const result = await api().createRostelecomApiClient(config, { transport: answer({ state: 1, session_log: '0:unknown:a:b;bad;3:ri:%ZZ;' }) }).callInfo('s');
    expect(result.providerLog).toEqual([{ elapsedSeconds: 0, code: 'unknown', value: 'a:b' }, { elapsedSeconds: 3, code: 'ri', value: '%ZZ' }]);
    expect(result.ivrSelectionAvailable).toBe(false);
  });
});

describe('запись разговора и обратный звонок', () => {
  const client = (transport: ReturnType<typeof vi.fn>) => api().createRostelecomApiClient(config, { transport });
  const reply = (body: object) => vi.fn().mockResolvedValue({ status: 200, text: JSON.stringify(body) });
  const link = 'https://api.cloudpbx.rt.ru/records_new_scheme/record/download/hash/1';

  it('запрашивает ссылку на запись по сессии и подписывает запрос', async () => {
    const transport = reply({ result: '0', resultMessage: 'ok', url: link });
    expect(await client(transport).getRecord('sess-1')).toBe(link);
    const [url, init] = transport.mock.calls[0]!;
    expect(url).toBe('https://api.cloudpbx.rt.ru/get_record');
    expect(JSON.parse(init.body)).toEqual({ domain: config.domain, session_id: 'sess-1' });
    expect(init.headers['X-Client-Sign']).toBe(createHash('sha256').update(config.clientId + init.body + config.signingKey).digest('hex'));
  });

  it('ссылку на посторонний адрес не принимает', async () => {
    await expect(client(reply({ result: 0, url: 'https://evil.example/x' })).getRecord('s')).rejects.toThrow();
    await expect(client(reply({ result: 0, url: '' })).getRecord('s')).rejects.toThrow();
    await expect(client(reply({ result: '-1', resultMessage: 'нет записи' })).getRecord('s')).rejects.toThrow();
  });

  it('обратный звонок: добавочный сотрудника и номер клиента в E.164, в ответе сессия', async () => {
    // В руководстве РТК пример успешного call_back приходит с result "1": успех — это сессия в ответе.
    const transport = reply({ result: '1', resultMessage: 'Операция выполнена успешно', session_id: 'cb-1' });
    expect(await client(transport).callBack({ phone: '79991234567', extension: '101' })).toEqual({ sessionId: 'cb-1' });
    const [url, init] = transport.mock.calls[0]!;
    expect(url).toBe('https://api.cloudpbx.rt.ru/call_back');
    expect(JSON.parse(init.body)).toEqual({ domain: config.domain, request_number: '+79991234567', from_pin: '101' });
  });

  it('отказ АТС не выдаётся за начатый звонок; успех без сессии — только при result 0', async () => {
    await expect(client(reply({ result: '-1', resultMessage: config.signingKey })).callBack({ phone: '79991234567', extension: '101' })).rejects.not.toThrow(config.signingKey);
    await expect(client(reply({ result: '1' })).callBack({ phone: '79991234567', extension: '101' })).rejects.toThrow();
    expect(await client(reply({ result: 0 })).callBack({ phone: '79991234567', extension: '101' })).toEqual({ sessionId: null });
  });

  it.each([['', '101'], ['12345', '101'], ['79991234567', ''], ['79991234567', 'abc'], ['7999123456789012', '101']])(
    'не отправляет в АТС номер %j с добавочным %j', async (phone, extension) => {
      const transport = reply({ result: 0, session_id: 'x' });
      await expect(client(transport).callBack({ phone, extension })).rejects.toThrow();
      expect(transport).not.toHaveBeenCalled();
    });

  it('старые методы принимают result и числом, и строкой', async () => {
    const transport = vi.fn().mockResolvedValue({ status: 200, text: JSON.stringify({ result: '0', info: { state: 1 } }) });
    expect((await client(transport).callInfo('s')).outcome).toBe('answered');
  });
});
