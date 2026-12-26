import { describe, expect, it } from 'vitest';
import {
  bigramDice,
  computeSimilarityPct,
  createDuplicateFinder,
  findDuplicateCandidates,
  normalizeIntakeText,
  tokenJaccard,
  tokenizeIntakeText,
} from './intake-similarity.js';

describe('intake-similarity: поиск возможных дублей (#354, #157)', () => {
  it('нормализует кириллицу, ё→е, пунктуацию и регистр', () => {
    expect(normalizeIntakeText('  «Ошибка: Выгрузка счёта №12!» ')).toBe('ошибка выгрузка счета 12');
    expect(normalizeIntakeText('---')).toBe('');
  });

  it('токенизация отбрасывает стоп-слова, но сохраняет однобуквенные при отсутствии других', () => {
    expect([...tokenizeIntakeText(normalizeIntakeText('Ошибка в выгрузке счетов по клиенту'))]).toEqual([
      'ошибка', 'выгрузке', 'счетов', 'клиенту',
    ]);
    expect([...tokenizeIntakeText(normalizeIntakeText('a b'))]).toEqual(['a', 'b']);
  });

  it('возвращает 100% для одинаковых после нормализации заголовков и 0% для пустых', () => {
    expect(computeSimilarityPct('Починить выгрузку счёта', '  «починить   выгрузку счета!» ')).toBe(100);
    expect(computeSimilarityPct('', 'Задача')).toBe(0);
    expect(computeSimilarityPct('Задача', '   ')).toBe(0);
  });

  it('уверенно находит кириллические падежи и близкие формулировки (>= 50%)', () => {
    const pct = computeSimilarityPct(
      'Ошибка при выгрузке счёта в PDF',
      'Ошибка выгрузки счетов в PDF',
    );
    expect(pct).toBeGreaterThanOrEqual(50);
    expect(pct).toBeLessThan(100);
  });

  it('отсекает несвязанные задачи (< 35%)', () => {
    const pct = computeSimilarityPct(
      'Настроить интеграцию с Telegram-ботом',
      'Починить календарь встреч на мобильном',
    );
    expect(pct).toBeLessThan(35);
    expect(tokenJaccard(new Set(['a']), new Set(['b']))).toBe(0);
    expect(bigramDice('abc', 'xyz')).toBe(0);
  });

  it('findDuplicateCandidates исключает саму запись, фильтрует по порогу и сортирует по % убывания', () => {
    const source = { id: 10, title: 'Падает экспорт отчёта по сделкам в Excel' };
    const candidates = [
      { id: 10, title: 'Падает экспорт отчёта по сделкам в Excel' },
      { id: 11, title: 'Падает экспорт отчета по сделкам в Excel' },
      { id: 12, title: 'Экспорт отчёта по сделкам падает с ошибкой 500' },
      { id: 13, title: 'Поправить верстку кнопки входа в мобильной версии' },
      { id: 14, title: 'Сломался экспорт отчёта по сделкам' },
    ];

    const hints = findDuplicateCandidates(source, candidates, { minPct: 35, limit: 3 });
    expect(hints.map((h) => h.item.id)).not.toContain(10);
    expect(hints.map((h) => h.item.id)).not.toContain(13);
    expect(hints[0]?.item.id).toBe(11);
    expect(hints[0]?.similarityPct).toBe(100);
    expect(hints.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < hints.length; i += 1) {
      expect(hints[i - 1]!.similarityPct).toBeGreaterThanOrEqual(hints[i]!.similarityPct);
    }
  });

  it('поиск по индексу даёт ту же оценку, что сравнение пары, и не зависит от порядка вызовов', () => {
    const titles = [
      'Ошибка при выгрузке счёта в PDF', 'Ошибка выгрузки счетов в PDF', 'Плагин Outlook: вечный спиннер',
      'Плагин Outlook — спиннер не исчезает', 'ааа ааа аааа', 'а', '---', 'Кнопка «Сохранить» серая', 'a b',
    ];
    const pool = titles.map((title, i) => ({ id: i + 1, title }));
    const find = createDuplicateFinder(pool);
    for (const source of pool) {
      const expected = pool
        .filter((c) => c.id !== source.id)
        .map((c) => ({ id: c.id, pct: computeSimilarityPct(source.title, c.title) }))
        .filter((c) => c.pct >= 1)
        .sort((x, y) => y.pct - x.pct || y.id - x.id);
      const got = find(source, { minPct: 1, limit: 50 }).map((h) => ({ id: h.item.id, pct: h.similarityPct }));
      expect(got).toEqual(expected);
    }
  });
});
