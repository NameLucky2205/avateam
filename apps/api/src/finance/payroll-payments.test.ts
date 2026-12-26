import { describe, expect, it } from 'vitest';
import type { PayrollPosting } from '../integrations/onec-payroll-ledger.js';
import { matchPayments } from './payroll-payments.js';

const key = (n: number) => 'aaabbccc-0000-4000-8000-' + String(n).padStart(12, '0');
const date = '2025-11-03', organization = key(1), person = key(2), other = key(3);
const zero = '00000000-0000-0000-0000-000000000000';
const statement = (n: number, amount: number) => ({
  LineNumber: String(n), СуммаПлатежа: amount, Ведомость: key(50 + n),
  Ведомость_Type: 'StandardODATA.Document_ВедомостьНаВыплатуЗарплатыВБанк',
});
const bulk = {
  Ref_Key: key(4).toUpperCase(), DeletionMark: false, Posted: true, Date: date + 'T09:00:00',
  Организация_Key: organization.toUpperCase(), ВидОперации: 'ПеречислениеЗП', СуммаДокумента: 0.3,
  ПлатежнаяВедомость: key(51), ПеречислениеЗаработнойПлаты: [statement(1, 0.1), statement(2, 0.2)],
};
const direct = {
  ...bulk, Ref_Key: key(5), ВидОперации: 'ПеречислениеЗаработнойПлатыРаботнику',
  Контрагент_Type: 'StandardODATA.Catalog_ФизическиеЛица', Контрагент: person.toUpperCase(),
};
const posting = (recorder: string, line: number, who: string, amount: number): PayrollPosting =>
  ({ recorder, line, person: who, date, organization, amount });
const single = posting(key(5), 1, person, 30);
const group = [posting(key(4), 1, person, 7), posting(key(4), 2, other, 11), posting(key(4), 3, person, 12)];

describe('распределение зарплатных списаний по проводкам', () => {
  it('сводит строки одного получателя внутри списания, не удваивает ведомость из шапки и игнорирует чужую проводку', () => {
    const result = matchPayments([bulk, direct], [...group, single, posting(key(6), 1, person, 30)], 60);
    expect(result).toMatchObject({
      matched: 60, unallocated: 0, matchedDocuments: 2, statementDocuments: 1, statements: 2, direct: 30, byStatement: 30,
    });
    expect(result.people.get(person)).toEqual([
      { date, kind: 'statement', amount: 19, statements: 2 }, { date, kind: 'direct', amount: 30, statements: 0 },
    ]);
    expect(result.people.get(other)).toEqual([{ date, kind: 'statement', amount: 11, statements: 2 }]);
  });

  it('не делит прямой перевод между разными лицами, даже если итог совпал', () => {
    const split = posting(key(5), 2, other, 1);
    const first = { ...single, amount: 29 };
    expect(matchPayments([direct], [first, split], 30).matched).toBe(0);
    expect(matchPayments([direct], [first, { ...split, person }], 30).people.get(person))
      .toEqual([{ date, kind: 'direct', amount: 30, statements: 0 }]);
    for (const change of [{ Контрагент_Type: 'Catalog_ФизическиеЛица' }, { Контрагент: other }, { Контрагент: zero }]) {
      expect(matchPayments([{ ...direct, ...change }], [single], 30).unallocated).toBe(30);
    }
  });

  it('отклоняет списание целиком при ошибке в любой проводке, сохраняя другие списания', () => {
    for (const change of [{ amount: 8 }, { organization: key(9) }, { date: '2025-11-04' }, { line: 2 }, { recorder: key(6) }]) {
      const result = matchPayments([bulk, direct], [{ ...group[0]!, ...change }, ...group.slice(1), single], 60);
      expect(result).toMatchObject({ matched: 30, unallocated: 30, matchedDocuments: 1, byStatement: 0, statements: 0 });
      expect(result.people.has(other)).toBe(false);
    }
    expect(matchPayments([bulk], [], 30).matched).toBe(0);
    expect(matchPayments([{ ...bulk, Организация_Key: zero }], group, 30).matched).toBe(0);
  });

  it('требует полную проверенную расшифровку по ведомостям в копейках', () => {
    const line = statement(1, 0.3);
    for (const lines of [
      undefined, [], [statement(1, 0.301)], [statement(1, 0.2)], [statement(1, -0.2), statement(2, 0.5)],
      [{ ...line, Ведомость: zero }], [{ ...line, Ведомость_Type: '' }],
      [statement(1, 0.1), { ...statement(2, 0.2), LineNumber: '1' }],
      [statement(1, 0.1), { ...statement(2, 0.2), Ведомость: key(51).toUpperCase() }],
    ]) {
      const doc = { ...bulk, ПеречислениеЗаработнойПлаты: lines };
      expect(matchPayments([doc], group, 30).unallocated).toBe(30);
    }
  });

  it('оставляет оба списания по повторной ведомости на сверку независимо от порядка', () => {
    const second = { ...bulk, Ref_Key: key(6), ПеречислениеЗаработнойПлаты: [{ ...statement(2, 0.3), Ведомость: key(52).toUpperCase() }] };
    for (const docs of [[bulk, second], [second, bulk]]) {
      const result = matchPayments(docs, [...group, posting(key(6), 1, person, 30)], 60);
      expect(result).toMatchObject({ matched: 0, unallocated: 60, statements: 0 });
      expect(result.people.size).toBe(0);
    }
  });
});
