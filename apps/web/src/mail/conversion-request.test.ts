// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MailConvertInput } from '../api';

const { convert, currentUser } = vi.hoisted(() => ({ convert: vi.fn(), currentUser: { value: { id: 8 } } }));
vi.mock('../api', () => ({ api: { mail: { convert } } }));
vi.mock('../auth', () => ({ currentUser }));

const body: MailConvertInput = {
  target: 'contract', title: 'Договор на поставку', contactName: 'Анна',
  contactEmail: 'client@example.org', number: 'ABC-123', amount: 9876543,
};
const request = async () => (await import('./conversion-request')).conversionRequest();
const keys = () => convert.mock.calls.map(([, data]) => data.requestKey);
const failure = () => convert.mockRejectedValueOnce(new Error('Связь прервана'));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  sessionStorage.clear();
  currentUser.value.id = 8;
  convert.mockReset();
});

describe('повтор создания записи из письма', () => {
  it('сохраняет только отпечаток, ключ и срок до отправки, восстанавливает после перезагрузки', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    convert.mockReturnValueOnce(pending);
    const first = (await request())(17, body);
    await vi.waitFor(() => expect(convert).toHaveBeenCalledOnce());
    const stored = sessionStorage.getItem(sessionStorage.key(0)!)!;
    expect(JSON.parse(stored)).toEqual([{
      hash: expect.stringMatching(/^[0-9a-f]{64}$/), key: keys()[0], expires: expect.any(Number),
    }]);
    vi.resetModules();
    const retry = await request();
    await retry(17, body);
    expect(keys()[1]).toBe(keys()[0]);
    expect(sessionStorage.length).toBe(0);
    await retry(17, body);
    expect(keys()[2]).not.toBe(keys()[0]);
    finish(); await first;
  });

  it('различает сотрудника, письмо и изменённые поля, помнит несколько попыток', async () => {
    failure();
    await expect((await request())(17, body)).rejects.toThrow('Связь');
    currentUser.value.id = 9;
    await (await request())(17, body);
    currentUser.value.id = 8;
    await (await request())(18, body);
    await (await request())(17, { ...body, amount: 0 });
    await (await request())(17, body);
    expect(new Set(keys().slice(0, 4)).size).toBe(4);
    expect(keys()[4]).toBe(keys()[0]);
  });

  it('через сутки начинает новую команду', async () => {
    failure();
    await expect((await request())(17, body)).rejects.toThrow('Связь');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001);
    await (await request())(17, body);
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('сохраняет повтор в памяти при запрете sessionStorage', async () => {
    vi.stubGlobal('sessionStorage', { getItem() { throw new Error('закрыто'); } });
    failure();
    await expect((await request())(17, body)).rejects.toThrow('Связь');
    await (await request())(17, body);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it('без WebCrypto повторяет в текущей форме и не пишет реквизиты в хранилище', async () => {
    vi.stubGlobal('crypto', undefined);
    const send = await request();
    failure();
    await expect(send(17, body)).rejects.toThrow('Связь');
    expect(sessionStorage.length).toBe(0);
    await send(17, body);
    expect(keys()[1]).toBe(keys()[0]);
  });
});
