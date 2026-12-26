import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { suggestParty, findPartyByInn, suggestBank, dadataConfigured } from '../src/integrations/dadata.js';

/**
 * Подсказки DaData: разбор ответа и понятные отказы.
 *
 * Сеть не трогаем — подменяем fetch: тесты не должны тратить чужой суточный
 * лимит запросов и падать оттого, что у сборочной машины нет интернета.
 */

const PARTY_RESPONSE = {
  suggestions: [
    {
      value: 'ООО "РОМАШКА"',
      data: {
        inn: '7707083893', kpp: '770701001', ogrn: '1027700132195', type: 'LEGAL',
        name: { short_with_opf: 'ООО "РОМАШКА"', full_with_opf: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "РОМАШКА"' },
        address: { value: 'г Москва, ул Тверская, д 1' },
        management: { name: 'Иванов Иван Иванович' },
        state: { status: 'LIQUIDATED' },
      },
    },
  ],
};

const KEY = 'DADATA_API_KEY';
let savedKey: string | undefined;

function mockFetch(status: number, payload: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), {
    status, headers: { 'Content-Type': 'application/json' },
  })));
}

beforeEach(() => {
  savedKey = process.env[KEY];
  process.env[KEY] = 'test-token';
});

afterEach(() => {
  if (savedKey === undefined) delete process.env[KEY]; else process.env[KEY] = savedKey;
  vi.unstubAllGlobals();
});

describe('подсказки DaData', () => {
  it('организация разбирается в реквизиты карточки', async () => {
    mockFetch(200, PARTY_RESPONSE);

    const [party] = await suggestParty('ромашка');

    expect(party).toMatchObject({
      value: 'ООО "РОМАШКА"',
      inn: '7707083893',
      kpp: '770701001',
      ogrn: '1027700132195',
      address: 'г Москва, ул Тверская, д 1',
      ceo: 'Иванов Иван Иванович',
      kind: 'legal',
    });
    expect(party?.fullName).toContain('ОБЩЕСТВО С ОГРАНИЧЕННОЙ');
  });

  it('статус из ЕГРЮЛ переводится словами карточки', async () => {
    mockFetch(200, PARTY_RESPONSE);

    const [party] = await suggestParty('ромашка');

    expect(party?.status).toBe('Ликвидирована');
  });

  it('незнакомый статус не выдумывается: поле остаётся пустым', async () => {
    mockFetch(200, {
      suggestions: [{ value: 'ООО "НЕЧТО"', data: { state: { status: 'НЕПОНЯТНО' } } }],
    });

    const [party] = await suggestParty('нечто');

    expect(party?.status).toBeNull();
  });

  it('поиск по ИНН отдаёт все КПП: выбирает человек', async () => {
    mockFetch(200, {
      suggestions: [
        { value: 'ООО "РОМАШКА"', data: { inn: '7707083893', kpp: '770701001' } },
        { value: 'ООО "РОМАШКА"', data: { inn: '7707083893', kpp: '540501001' } },
      ],
    });

    const found = await findPartyByInn('7707083893');

    expect(found.map((p) => p.kpp)).toEqual(['770701001', '540501001']);
  });

  it('банк отдаёт БИК и корр. счёт — без них платёжку не заполнить', async () => {
    mockFetch(200, {
      suggestions: [{
        value: 'АО "БАНК"',
        data: { bic: '044525225', correspondent_account: '30101810400000000225', address: { value: 'г Москва' } },
      }],
    });

    const [bank] = await suggestBank('044525225');

    expect(bank).toMatchObject({ bic: '044525225', correspondentAccount: '30101810400000000225' });
  });

  it('без ключа — понятный отказ 503, а не падение', async () => {
    delete process.env[KEY];
    expect(dadataConfigured()).toBe(false);

    await expect(suggestParty('ромашка')).rejects.toMatchObject({ status: 503 });
  });

  it('отклонённый ключ объясняется, а не приходит пятисоткой', async () => {
    mockFetch(403, { message: 'Forbidden' });

    await expect(suggestParty('ромашка')).rejects.toMatchObject({ status: 502 });
  });

  it('исчерпанный лимит виден как 429', async () => {
    mockFetch(429, { message: 'Too many requests' });

    await expect(suggestParty('ромашка')).rejects.toMatchObject({ status: 429 });
  });
});
