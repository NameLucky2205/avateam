import { describe, it, expect } from 'vitest';
import { listSearchGroup } from './list-search';

describe('поиск в списке записей (жучок №186)', () => {
  it('номер записи ищется как номер — и записи, и на доске', () => {
    const g = listSearchGroup('60740')!;
    expect(g.logic).toBe('OR');
    expect(g.items.slice(0, 2)).toEqual([
      { field: 'id', op: 'eq', value: 60740 },
      { field: 'seq', op: 'eq', value: 60740 },
    ]);
    // текст тоже ищется: «2025» бывает и в названии
    expect(g.items).toContainEqual({ field: 'title', op: 'contains', value: '60740' });
  });
  it('«#60740» — тоже номер', () => {
    expect(listSearchGroup('#60740')!.items[0]).toEqual({ field: 'id', op: 'eq', value: 60740 });
  });
  it('слово — только текст, без условий по номеру', () => {
    const g = listSearchGroup('Оттестировать')!;
    expect(g.items.some((i) => 'field' in i && (i.field === 'id' || i.field === 'seq'))).toBe(false);
  });
  it('очень длинное число — не номер (сервер не примет за bigint)', () => {
    const g = listSearchGroup('1234567890123456789')!;
    expect(g.items.some((i) => 'field' in i && i.field === 'id')).toBe(false);
  });
  it('пусто — без условия', () => {
    expect(listSearchGroup('   ')).toBeNull();
  });
  it('номер договора из карточки — «120/26» (GitLab #126)', () => {
    const g = listSearchGroup('120/26')!;
    expect(g.items).toContainEqual({ field: 'data.number', op: 'contains', value: '120/26' });
    expect(g.items.some((i) => 'field' in i && i.field === 'id')).toBe(false);
  });
});
