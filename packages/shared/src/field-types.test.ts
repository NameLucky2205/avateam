import { describe, expect, it } from 'vitest';
import { isRetiredField, withoutRetiredFields } from './field-types';

describe('поле, выведенное из употребления', () => {
  it('признак — options.retired === true; скрытое в карточке — не то же самое', () => {
    expect(isRetiredField({ options: { retired: true, hidden: true } })).toBe(true);
    expect(isRetiredField({ options: { hidden: true } })).toBe(false);
    expect(isRetiredField({ options: { retired: 'true' } })).toBe(false);
    expect(isRetiredField({ options: null })).toBe(false);
    expect(isRetiredField({})).toBe(false);
  });

  it('описание типа теряет только такие поля и не мутирует исходное', () => {
    const ot = { key: 'project', fields: [{ key: 'start', options: {} }, { key: 'progress', options: { retired: true } }] };
    const shown = withoutRetiredFields(ot);
    expect(shown.fields.map((f) => f.key)).toEqual(['start']);
    expect(ot.fields).toHaveLength(2);
    const plain = { key: 'task', fields: [{ key: 'a', options: {} }] };
    expect(withoutRetiredFields(plain)).toBe(plain);
  });
});
