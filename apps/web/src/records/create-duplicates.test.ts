import { describe, expect, it } from 'vitest';
import { exactDuplicates, normalizedTitle } from './create-duplicates';

describe('дубль при создании контрагента (жучок №171)', () => {
  it('то же название без учёта регистра, кавычек и «ё» — дубль', () => {
    expect(normalizedTitle('ООО «Ромашка»')).toBe(normalizedTitle('ооо ромашка'));
    const hits = [
      { id: 60731, title: 'Demo Bot — удалить (клиент)', data: {} },
      { id: 5, title: 'Demo Bot — удалить (клиент) 2', data: {} },
    ];
    expect(exactDuplicates(hits, 'demo bot удалить клиент', '')).toEqual([
      { id: 60731, title: 'Demo Bot — удалить (клиент)', inn: null },
    ]);
  });

  it('тот же ИНН — дубль, даже с другим названием', () => {
    const hits = [{ id: 7, title: 'ГБУ «Центр»', data: { inn: '7707083893' } }];
    expect(exactDuplicates(hits, 'Государственное бюджетное учреждение', '7707083893')).toEqual([
      { id: 7, title: 'ГБУ «Центр»', inn: '7707083893' },
    ]);
  });

  it('похожее, но другое название — не дубль', () => {
    expect(exactDuplicates([{ id: 1, title: 'Ромашка-Сервис', data: {} }], 'Ромашка', '')).toEqual([]);
  });
});

describe('запись «На удаление» дублем не предлагается (жучок №211, п. 5)', () => {
  it('помеченную к удалению не предлагаем открыть вместо новой', () => {
    const hits = [
      { id: 60737, title: 'QA-TEST клиент', data: {}, deleteRequestedAt: '2026-10-18T23:10:05.455Z' },
      { id: 5379, title: 'QA-TEST клиент', data: {}, deleteRequestedAt: null },
    ];
    expect(exactDuplicates(hits, 'QA-TEST клиент', '').map((h) => h.id)).toEqual([5379]);
  });
});
