import { describe, expect, it } from 'vitest';
import { component, documentCharges } from './payroll-detail.js';
import { classifyType } from './bonus-rules.js';
import { periods } from './payroll-period.js';

const employee = 'e12526a2-0000-4000-abcd-000000000001';
const second = 'e12526a2-0000-4000-abcd-000000000002';
const person = 'e12526a2-0000-4000-abcd-000000000003';
const base = { LineNumber: '1', ФизическоеЛицо_Key: person };
const tax = { ...base, Налог: '120', НалогСПревышения: '7', НалогСПревышенияПоСтавке18: '1',
  НалогСПревышенияПоСтавке20: '2', НалогСПревышенияПоСтавке22: '0' };
const insurance = { ...base, ФФОМС: 7.32, ТФОМС: 0, ФСС: 1.09, ФССНесчастныеСлучаи: 0.79,
  ПФРДоПредельнойВеличины: 50, ПФРСПревышения: 0.80, ПФРПоСуммарномуТарифу: 0, ФиксРасчет: false };
const raw = { НДФЛ: [tax], Удержано: 132.35, Удержания: [{ LineNumber: '1', Сотрудник_Key: person, Результат: 2.35 }],
  Взносы: [insurance] };
function read(patch = {}) {
  return documentCharges({ ...raw, ...patch }, new Set([employee]), new Map([[employee, person]])).get(employee);
}

describe('Детали расчёта сотрудника', () => {
  it('показывает районные и северные надбавки отдельно от прочих начислений', () => {
    const note = classifyType({ title: 'Районные северные надбавки', archived: false, category: '',
      operation: '', predefined: '', incomeCategory: '', incomeCode: null });
    expect(component(note)).toBe('allowances');
    expect(component({ ...note, title: 'Оклад-АУП1' })).toBe('salary');
    expect(component({ ...note, title: 'Оплата по окладу (по дням)' })).toBe('salary');
  });
  it('сверяет исчисленный НДФЛ всех ставок и обычное удержание с шапкой в копейках', () => {
    expect(read()).toEqual({ incomeTax: 13000, withheld: 235, contributions: 6000 });
    expect(read({ Удержания: [{ LineNumber: 1, Сотрудник_Key: employee, Результат: 2.35 }] })).toEqual(read());
    expect(read({ НДФЛ: [tax, { ...tax, LineNumber: 2, Налог: '-130' }], Удержано: 12.35 }))
      .toEqual({ incomeTax: 1000, withheld: 235, contributions: 6000 });
  });
  it('отличает подтверждённое отсутствие сумм от отсутствующих разделов', () => {
    expect(() => documentCharges(raw, new Set(), new Map())).toThrow('Unallocated');
    expect(read({ Удержано: 0, Удержания: [], НДФЛ: [], Взносы: [] }))
      .toEqual({ incomeTax: 0, withheld: 0, contributions: 0 });
    expect(read({ Удержания: undefined, Взносы: undefined }))
      .toEqual({ incomeTax: null, withheld: null, contributions: null });
  });
  it('при дублировании, повреждении или расхождении удержаний по-прежнему видны только взносы', () => {
    for (const patch of [{ НДФЛ: [tax, tax] }, { НДФЛ: [{ ...tax, Налог: '120.00' }] }, { Удержано: 123 },
      { Удержания: [] }, { НДФЛ: [{ ...tax, ФизическоеЛицо_Key: second }] }]) {
      expect(read(patch)).toEqual({ incomeTax: null, withheld: null, contributions: 6000 });
    }
  });
  it('не прибавляет неоднозначные тарифы к уже подтверждённому взносу', () => {
    for (const rows of [[insurance, insurance], [{ ...insurance, ПФРПоСуммарномуТарифу: 10 }],
      [{ ...insurance, ФСС: 0.123 }], [{ ...insurance, ПФРСтраховая: 23 }]]) {
      expect(read({ Взносы: rows })).toEqual({ incomeTax: 13000, withheld: 235, contributions: null });
    }
  });
  it('проверяет получателей корректировок даже после неподдерживаемого тарифа', () => {
    const unmatched = new Set<'tax' | 'contributions'>();
    documentCharges({ ...raw, Взносы: [
      { ...insurance, ПФРСтраховая: 23 }, { ...insurance, LineNumber: 2, ФизическоеЛицо_Key: second },
    ] }, new Set([employee]), new Map([[employee, person]]), unmatched);
    expect([...unmatched]).toEqual(['contributions']);
  });
  it('не приписывает суммы нескольким трудовым договорам одного человека', () => {
    const charges = documentCharges(raw, new Set([employee, second]), new Map([[employee, person], [second, person]]));
    for (const row of charges.values()) expect(row).toEqual({ incomeTax: null, withheld: null, contributions: null });
  });
  it('сравнивает равные интервалы через границы года и ограничивает запрос 120 месяцами', () => {
    expect(periods('2025-12', '2026-02')).toEqual({
      current: ['2025-12', '2026-01', '2026-02'], prior: ['2025-09', '2025-10', '2025-11'],
    });
    expect(periods('2016-01', '2025-12').current).toHaveLength(120);
    expect(() => periods('2016-01', '2026-01')).toThrow();
    expect(() => periods('2026-02', '2026-01')).toThrow();
  });
});
