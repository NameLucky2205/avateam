import { describe, expect, it } from 'vitest';
import { planOnecParties, type OnecPartySourceRow } from './onec-parties.js';

/**
 * План «Завести клиентов из 1С» без базы: строки — то, что отдаёт запрос по
 * договорам и счетам 1С, сгруппированным по ИНН, вместе с числом карточек ERP
 * с этим ИНН.
 */
function source(patch: Partial<OnecPartySourceRow> = {}): OnecPartySourceRow {
  return { inn: '7700000016', name: 'Север', full_name: 'ООО «Север»', kpps: ['770001001'], contracts: 1, invoices: 2,
    invoiced: '1500.00', last_at: '2026-10-01', cards: 0, ...patch };
}

describe('план заведения клиентов из 1С', () => {
  it('ИНН без карточки в ERP заводится карточкой с названием, КПП и полным наименованием', () => {
    const plan = planOnecParties([source()]);
    expect(plan.create).toEqual([{ inn: '7700000016', title: 'Север', kpp: '770001001', legalName: 'ООО «Север»',
      contracts: 1, invoices: 2, invoiced: 1500, lastAt: '2026-10-01' }]);
    expect(plan.duplicates).toEqual([]);
  });

  it('ИНН, у которого уже есть карточка, не трогает; две и больше — показывает дублем отдельно', () => {
    const plan = planOnecParties([source({ inn: '1435000001', cards: 1 }), source({ inn: '1435000002', cards: 3 })]);
    expect(plan.create).toEqual([]);
    expect(plan.existing).toBe(1);
    expect(plan.duplicates).toEqual([{ inn: '1435000002', title: 'Север', cards: 3 }]);
  });

  it('без названия из 1С карточку не заводит: пустая карточка хуже, чем никакой', () => {
    const plan = planOnecParties([source({ name: null, full_name: null })]);
    expect(plan.create).toEqual([]);
    expect(plan.unnamed).toEqual(['7700000016']);
  });

  it('у филиалов с разными КПП КПП не выбирает, а полное наименование совпадающее с кратким не дублирует', () => {
    const plan = planOnecParties([source({ kpps: ['770001001', '770002001'], full_name: 'Север' })]);
    expect(plan.create[0]).toMatchObject({ kpp: null, legalName: null });
  });

  it('берёт полное наименование, если краткого нет; неверный ИНН отбрасывает', () => {
    const plan = planOnecParties([source({ name: '  ' }), source({ inn: '12345', cards: 0 })]);
    expect(plan.create.map(item => [item.inn, item.title])).toEqual([['7700000016', 'ООО «Север»']]);
  });
});
