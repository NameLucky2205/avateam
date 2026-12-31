import { afterEach, describe, expect, it, vi } from 'vitest';
import { pool } from '../db.js';
import { planOnecParties, previewOnecParties, type OnecPartySourceRow } from './onec-parties.js';

afterEach(() => vi.restoreAllMocks());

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

  it('разделяет суммы счетов по валютам и не складывает USD/EUR в рубли (#580)', () => {
    const plan = planOnecParties([
      source({
        inn: '7700000016',
        invoiced: null,
        invoiced_by_currency: [
          { currency: 'USD', amount: '250.50' },
          { currency: 'RUB', amount: '15000.00' },
        ],
      }),
      source({
        inn: '7700000023',
        invoiced: null,
        invoiced_by_currency: [{ currency: 'EUR', amount: 400 }],
      }),
      source({
        inn: '7700000030',
        invoiced: '1200.00',
        invoiced_by_currency: [{ currency: 'RUB', amount: '1200.00' }],
      }),
      source({
        inn: '7700000047',
        invoiced: null,
        invoiced_by_currency: [{ currency: null, amount: '300' }],
      }),
    ]);

    expect(plan.create[0]).toMatchObject({
      inn: '7700000016',
      invoiced: null,
      invoicedByCurrency: [{ currency: 'RUB', amount: 15000 }, { currency: 'USD', amount: 250.5 }],
    });
    expect(plan.create[1]).toMatchObject({
      inn: '7700000023',
      invoiced: null,
      invoicedByCurrency: [{ currency: 'EUR', amount: 400 }],
    });
    expect(plan.create[2]).toMatchObject({
      inn: '7700000030',
      invoiced: 1200,
      invoicedByCurrency: [{ currency: 'RUB', amount: 1200 }],
    });
    expect(plan.create[3]).toMatchObject({
      inn: '7700000047',
      invoiced: null,
      invoicedByCurrency: [{ currency: null, amount: 300 }],
    });
  });

  it('SQL sourceRows группирует суммы счетов по (inn, currency) и не складывает разные валюты (#580)', async () => {
    const querySpy = vi.spyOn(pool, 'query').mockImplementation(async (sql: unknown) => {
      const text = String(sql);
      if (text.includes('FROM accounts')) return { rows: [{ id: 1 }], rowCount: 1 } as never;
      if (text.includes('FROM object_types')) return { rows: [{ id: 10 }], rowCount: 1 } as never;
      if (text.includes('FROM object_permissions')) return { rows: [{ can_create: true }], rowCount: 1 } as never;
      return {
        rows: [{
          inn: '7700000016',
          name: 'Мультивалюта',
          full_name: 'ООО «Мультивалюта»',
          kpps: ['770001001'],
          contracts: 1,
          invoices: 2,
          invoiced: null,
          invoiced_by_currency: [{ currency: 'RUB', amount: 1000 }, { currency: 'USD', amount: 50 }],
          last_at: '2026-12-20',
          cards: 0,
        }],
        rowCount: 1,
      } as never;
    });

    const preview = await previewOnecParties({ userId: 7, role: 'owner', isStaff: true }, 12);
    const sourceSql = querySpy.mock.calls.map((c) => String(c[0])).find((s) => s.includes('currency_sums'))!;
    expect(sourceSql).toBeDefined();
    expect(sourceSql).toContain('GROUP BY inn, currency');
    expect(sourceSql).toContain("jsonb_build_object('currency', currency, 'amount', total)");
    expect(preview.create[0]).toMatchObject({
      inn: '7700000016',
      invoiced: null,
      invoicedByCurrency: [{ currency: 'RUB', amount: 1000 }, { currency: 'USD', amount: 50 }],
    });
  });
});
