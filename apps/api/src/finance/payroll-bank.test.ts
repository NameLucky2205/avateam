import { describe, expect, it } from 'vitest';
import { payrollBank } from './payroll-bank.js';

const rub = 'aaaaaaaa-0000-4000-8000-000000000001';
const employee = 'bbbbbbbb-0000-4000-8000-000000000002';
const person = 'cccccccc-0000-4000-8000-000000000003';
const other = 'dddddddd-0000-4000-8000-000000000004';
const zero = '00000000-0000-0000-0000-000000000000';
const directory = new Map([[employee, person]]);
const direct = {
  Ref_Key: 'eeeeeeee-0000-4000-8000-000000000005', Date: '2024-12-01T00:00:00', Posted: true, DeletionMark: false,
  ВидОперации: 'ПеречислениеЗаработнойПлатыРаботнику', СуммаДокумента: 0.1, ВалютаДокумента_Key: rub,
  Контрагент_Type: 'StandardODATA.Catalog_ФизическиеЛица', Контрагент: person.toUpperCase(),
};

describe('зарплатные списания 1С:Бухгалтерии', () => {
  it('суммирует в копейках за весь период, оставляет ведомость только в итоге банка', () => {
    const result = payrollBank([
      direct, { ...direct, Ref_Key: other, Date: '2025-01-31T23:59:59', СуммаДокумента: 0.2 },
      { ...direct, Ref_Key: 'ffffffff-0000-4000-8000-000000000006', ВидОперации: 'ПеречислениеЗП', СуммаДокумента: 42 },
    ], '2024-12', '2025-01', directory, rub.toUpperCase());
    expect(result.bankPaid).toBe(4230);
    expect(result.paid).toEqual(new Map([[employee, 30]]));
  });

  it('не заменяет отсутствие документов нулём', () => {
    const result = payrollBank([], '2024-12', '2024-12', directory, '');
    expect(result.bankPaid).toBeNull();
    expect(result.paid.size).toBe(0);
    expect(result.warnings).toHaveLength(1);
  });

  it('не назначает платёж сотруднику, если одно физлицо соответствует нескольким сотрудникам', () => {
    const ambiguous = new Map([[employee, person], [other, person.toUpperCase()]]);
    const result = payrollBank([direct], '2024-12', '2024-12', ambiguous, rub);
    expect(result.bankPaid).toBe(10);
    expect(result.paid.size).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings.join(' ')).not.toMatch(/bbbbbbbb|cccccccc|dddddddd/i);
  });

  it('при неизвестных получателях сохраняет итог и только подтверждённые выплаты', () => {
    for (const change of [{ Контрагент: null }, { Контрагент: zero }, { Контрагент: other },
      { Контрагент_Type: 'Catalog_ФизическиеЛица' }, { Контрагент_Type: 'StandardODATA.Catalog_Контрагенты' }]) {
      const row = { ...direct, Ref_Key: other, ФизическоеЛицо_Key: person, Сотрудник_Key: employee, ...change };
      const result = payrollBank([row, direct], '2024-12', '2024-12', directory, rub);
      expect(result.bankPaid).toBe(20);
      expect(result.paid).toEqual(new Map([[employee, 10]]));
      expect(result.warnings).toHaveLength(1);
    }
  });

  it('отклоняет весь набор при дубликате, неверной дате, шапке, валюте или сумме', () => {
    for (const change of [
      { Ref_Key: direct.Ref_Key.toUpperCase() }, { Ref_Key: zero }, { Ref_Key: 'bad' },
      { Posted: false }, { DeletionMark: true }, { ВидОперации: 'ОплатаПоставщику' },
      { Date: '2024-11-30' }, { Date: '2025-02-01' }, { Date: '2024-12-32' }, { Date: '2025-01-01oops' },
      { ВалютаДокумента_Key: other }, { ВалютаДокумента_Key: zero }, { СуммаДокумента: -1 },
      { СуммаДокумента: 1.234 }, { СуммаДокумента: Infinity }, { СуммаДокумента: Number.MAX_SAFE_INTEGER },
    ]) {
      const row = { ...direct, Ref_Key: other, ...change };
      expect(() => payrollBank([direct, row], '2024-12', '2025-01', directory, rub)).toThrow(/^Invalid 1C payroll bank/);
    }
    const large = { ...direct, СуммаДокумента: 50_000_000_000_000 };
    expect(() => payrollBank([large, { ...large, Ref_Key: other }], '2024-12', '2024-12', directory, rub)).toThrow();
    expect(() => payrollBank([direct], '2024-12', '2024-12', directory, '')).toThrow();
    expect(() => payrollBank([], '2025-01', '2024-12', directory, rub)).toThrow();
    expect(() => payrollBank([], '2024-12', '2024-13', directory, rub)).toThrow();
  });
});
