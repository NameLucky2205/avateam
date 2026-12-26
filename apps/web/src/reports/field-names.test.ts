import { describe, expect, it } from 'vitest';
import { fieldNameMap, fieldNameOf } from './field-names';

// Жучок №141: отчёт по сделкам подписывался названием поля договора.
describe('название поля в подписи отчёта', () => {
  const names = fieldNameMap([
    { key: 'deal', fields: [{ key: 'amount', name: 'Сумма сделки' }] },
    { key: 'contract', fields: [{ key: 'amount', name: 'Сумма договора' }, { key: 'kind', name: 'Вид договора' }] },
    null,
  ]);
  it('берётся из типа отчёта, а не из последнего загруженного', () => {
    expect(fieldNameOf(names, 'deal', 'amount')).toBe('Сумма сделки');
    expect(fieldNameOf(names, 'contract', 'amount')).toBe('Сумма договора');
  });
  it('отчёт по всем типам и неизвестное поле', () => {
    expect(fieldNameOf(names, null, 'kind')).toBe('Вид договора');
    expect(fieldNameOf(names, 'deal', 'kind')).toBe('Вид договора');
    expect(fieldNameOf(names, 'deal', 'zzz')).toBe('zzz');
  });
});
