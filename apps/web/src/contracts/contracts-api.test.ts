import { beforeEach, describe, expect, it, vi } from 'vitest';
const { req } = vi.hoisted(() => ({ req: vi.fn().mockResolvedValue({}) }));
vi.mock('../http', () => ({ req }));
import { contractFilename, contractsApi, failureOf } from './contracts-api';
beforeEach(() => req.mockClear());

describe('запросы типовых договоров', () => {
  it('реестр: пустые фильтры в адрес не попадают, заданные — попадают', async () => {
    await contractsApi.list({ kind: null, status: null, q: '  ', limit: 50, offset: 0 });
    expect(req.mock.calls[0]![0]).toBe('/api/contracts?limit=50');
    await contractsApi.list({ kind: 'nda', status: 'historical', q: ' Ромашка ', limit: 50, offset: 100 });
    const url = new URL(req.mock.calls[1]![0], 'https://example.invalid');
    expect(Object.fromEntries(url.searchParams)).toEqual({ kind: 'nda', status: 'historical', q: 'Ромашка', limit: '50', offset: '100' });
  });

  it('проверка по ИНН шлёт КПП, только когда он выбран, и counterpartyId из карточки (#551); создание — POST с телом', async () => {
    await contractsApi.party('7707083893');
    expect(req.mock.calls[0]![0]).toBe('/api/contracts/party?inn=7707083893');
    await contractsApi.party('7707083893', '770701001');
    expect(req.mock.calls[1]![0]).toBe('/api/contracts/party?inn=7707083893&kpp=770701001');
    await contractsApi.party('7707083893', null, undefined, 50);
    expect(req.mock.calls[2]![0]).toBe('/api/contracts/party?inn=7707083893&counterpartyId=50');
    await contractsApi.create({ kind: 'partner', inn: '7707083893' });
    expect(req.mock.calls[3]![0]).toBe('/api/contracts');
    expect(req.mock.calls[3]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ kind: 'partner', inn: '7707083893' }) });
  });

  it('отказ сервера отдаёт код ответа и словесный код, а имя файла — без косой черты из номера', () => {
    expect(failureOf(Object.assign(new Error('Нельзя'), { status: 409, code: 'party_inactive' }))).toEqual({ status: 409, code: 'party_inactive', message: 'Нельзя' });
    expect(failureOf('обрыв')).toEqual({ status: null, code: null, message: 'Не получилось. Повторите попытку.' });
    expect(contractFilename('NDA', '01-06/2026')).toBe('NDA № 01-06-2026.docx');
  });
});
