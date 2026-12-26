import { describe, expect, it } from 'vitest';
import { normalizedDuplicateValues, possibleDuplicateGroups } from './duplicates.js';
const record = (id: number, title: string, data: Record<string, unknown> = {}, objectTypeKey = 'counterparty') => ({ id, title, data, objectTypeKey });
describe('возможные дубли (#60752)', () => {
  it('находит один набор по нескольким нормализованным признакам', () => {
    const groups = possibleDuplicateGroups([record(1, 'ООО «Пример»', { phone: '+7 (914) 123-45-67', email: 'Sales@Example.com' }), record(2, 'Пример', { phone: '8 914 123 45 67', email: 'sales@example.com' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.reasons).toHaveLength(4);
  });
  it('не объединяет разные типы и не считает публичный домен почты компанией', () => {
    expect(possibleDuplicateGroups([record(1, 'Один', { email: 'one@gmail.com' }), record(2, 'Два', { email: 'two@gmail.com' }), record(3, 'Один', {}, 'contact')])).toEqual([]);
  });
  it('учитывает ИНН организаций и физлиц после нормализации, не выводит сами значения', () => {
    const groups = possibleDuplicateGroups([
      record(1, 'Север', { inn: '7707 083 893' }), record(2, 'Юг', { inn: 7707083893 }),
      record(3, 'Восток', { inn: '5001-00732259' }, 'contact'), record(4, 'Запад', { inn: '500100732259' }, 'contact'),
    ]);
    expect(groups.map(g => g.records.map(r => r.id))).toEqual([[1, 2], [3, 4]]);
    expect(groups.map(g => g.reasons)).toEqual([['Совпадает ИНН'], ['Совпадает ИНН']]);
    expect(JSON.stringify(groups)).not.toContain('7707083893');
    for (const inn of ['0000000000', '7707083894', '770708389', '7707083893x', '5001007322590']) {
      expect(normalizedDuplicateValues(record(1, 'М', { inn }))).toEqual([]);
    }
  });
  it('учитывает разные домены сайта и почты, но не считает одну карточку дублем самой себя', () => {
    const first = record(1, 'А', { email: 'admin@team.example', website: 'https://other.example' });
    const second = record(2, 'Б', { email: 'info@team.example', site: 'www.team.example' });
    expect(possibleDuplicateGroups([first, second])[0]?.records.map(r => r.id)).toEqual([1, 2]);
    expect(possibleDuplicateGroups([second])).toEqual([]);
    expect(normalizedDuplicateValues(record(3, 'В', { email: 'x@gmail.com', site: 'not a url' }))).toEqual([
      { key: 'email:x@gmail.com', reason: 'Совпадает email' },
    ]);
  });
  it('нормализует домен сайта и не использует пустые значения', () => {
    expect(normalizedDuplicateValues(record(1, 'А', { website: 'https://www.example.com/path' }))).toEqual([{ key: 'domain:example.com', reason: 'Совпадает домен' }]);
  });
});
