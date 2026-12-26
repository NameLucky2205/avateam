import { describe, expect, it } from 'vitest';
import { verificationPatch, verifyParty } from './party-verify.js';

const found = {
  value: 'ООО "МЦ "СЕВЕРМЕД"',
  data: {
    inn: '7700000016', kpp: '770001001', ogrn: '1027700000019',
    name: { full_with_opf: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "СЕВЕРМЕД"' },
    address: { unrestricted_value: '101000, г Москва, ул Примерная, д 1' },
    management: { name: 'Новикова Анна Петровна', post: 'ГЕНЕРАЛЬНЫЙ ДИРЕКТОР', start_date: Date.UTC(2024, 4, 2) },
    state: { status: 'ACTIVE', registration_date: Date.UTC(2014, 7, 7), actuality_date: Date.UTC(2026, 9, 1), liquidation_date: null },
  },
};

describe('сверка реквизитов с реестром', () => {
  it('сравнивает без учёта кавычек и регистра и показывает смену руководителя', () => {
    const result = verifyParty({
      legal_name: 'Общество с ограниченной ответственностью «Севермед»', kpp: '770001001',
      ceo: 'Иванова Елена Сергеевна', ogrn: '',
    }, found, '2026-10-09T00:00:00Z');
    expect(result).toMatchObject({ status: 'Действующая', active: true, registeredAt: '2014-08-07',
      actualAt: '2026-10-01', ceoPost: 'ГЕНЕРАЛЬНЫЙ ДИРЕКТОР', ceoSince: '2024-05-02', liquidatedAt: null });
    const byKey = Object.fromEntries(result.fields.map(f => [f.key, f.result]));
    expect(byKey).toEqual({ legal_name: 'match', kpp: 'match', ogrn: 'filled', legal_address: 'filled', ceo: 'differs' });
  });

  it('ликвидированная организация не считается действующей', () => {
    const closed = { ...found, data: { ...found.data, state: { status: 'LIQUIDATED', liquidation_date: Date.UTC(2025, 0, 15) } } };
    expect(verifyParty({}, closed)).toMatchObject({ active: false, status: 'Ликвидирована', liquidatedAt: '2025-01-15' });
  });

  it('заполняет пустое, а расхождение меняет только по явному выбору', () => {
    const verification = verifyParty({ ceo: 'Старый Руководитель' }, found, '2026-10-09T00:00:00Z');
    const keep = verificationPatch(found, verification, []);
    expect(keep).toMatchObject({ party_status: 'Действующая', kpp: '770001001' });
    expect(keep).not.toHaveProperty('ceo');
    expect(verificationPatch(found, verification, ['ceo'])).toMatchObject({ ceo: 'Новикова Анна Петровна' });
  });
});
