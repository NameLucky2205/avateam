// Шаг пути задачи на экране «Моя работа» (GitLab #388).
import { describe, expect, it } from 'vitest';
import { isHandedOver, isOnProd, workPath, type PathCode, type PathInput } from './my-work-path.js';

const NO_CODE: PathCode = { stages: null, reached: null, live: false, endsOnProd: false, delivered: [] };
const SCHEME: PathCode = { ...NO_CODE, stages: ['Тест', 'Прод'], endsOnProd: true };
const at = (over: Partial<PathInput>): PathInput => ({ open: true, statusKey: 'new', columnStage: 'backlog', code: NO_CODE, ...over });
/** Имя текущего шага. */
const step = (over: Partial<PathInput>): string => {
  const { steps, current } = workPath(at(over));
  return steps[current]!;
};

describe('шаг пути', () => {
  it.each([
    ['new', 'backlog', 'К работе'],
    ['in_progress', 'active', 'В работе'],
    ['in_progress', 'waiting', 'В работе'],
    ['review', 'review', 'На проверке'],
    // Колонка без своего статуса: задача «в работе», но уже стоит на проверке.
    ['in_progress', 'review', 'На проверке'],
    // Статус двинули, а карточка осталась в бэклоге.
    ['in_progress', 'backlog', 'В работе'],
    [null, null, 'К работе'],
  ])('статус %s, колонка %s → %s', (statusKey, columnStage, expected) => {
    expect(step({ statusKey, columnStage })).toBe(expected);
  });

  it('без кода и схемы путь кончается на «Готово»', () => {
    expect(workPath(at({ open: false, statusKey: 'done', columnStage: 'done' })))
      .toEqual({ steps: ['К работе', 'В работе', 'На проверке', 'Готово'], current: 3 });
  });

  it('этапы берутся из схемы выкладки проекта', () => {
    const review = { statusKey: 'review', columnStage: 'review' };
    expect(workPath(at({ ...review, code: SCHEME })).steps).toEqual(['К работе', 'В работе', 'На проверке', 'Тест', 'Прод']);
    expect(step({ ...review, code: SCHEME })).toBe('На проверке');
    expect(step({ ...review, code: { ...SCHEME, reached: 'Тест' } })).toBe('Тест');
    expect(step({ ...review, code: { ...SCHEME, live: true } })).toBe('Прод');
  });

  it('вернули на доработку — «В работе», хотя код уже на тесте или проде', () => {
    const working = { statusKey: 'in_progress', columnStage: 'active' };
    expect(step({ ...working, code: { ...SCHEME, reached: 'Тест' } })).toBe('В работе');
    expect(step({ ...working, code: { ...SCHEME, live: true } })).toBe('В работе');
  });

  it('без схемы показывает только те стенды, о которых сообщил GitLab', () => {
    const review = { statusKey: 'review', columnStage: 'review' };
    expect(workPath(at({ ...review, code: { ...NO_CODE, delivered: ['prod'] } }))).toMatchObject({ steps: expect.arrayContaining(['На проде']), current: 3 });
    expect(step({ ...review, code: { ...NO_CODE, delivered: ['test'] } })).toBe('На тесте');
    expect(step({ ...review, code: { ...NO_CODE, delivered: ['stand-7'] } })).toBe('На проверке');
  });

  it('закрыли без выкладки — «Готово», а не вечное «На проверке»', () => {
    expect(step({ open: false, statusKey: 'done', columnStage: 'done', code: SCHEME })).toBe('Готово');
  });
});

describe('доехало до прода', () => {
  it('схема без прода и неполная выкладка — ещё не прод', () => {
    expect(isOnProd({ ...SCHEME, live: true })).toBe(true);
    expect(isOnProd({ ...SCHEME, live: true, endsOnProd: false })).toBe(false);
    expect(isOnProd({ ...SCHEME, delivered: ['prod'] })).toBe(false);
    expect(isOnProd({ ...NO_CODE, delivered: ['prod'] })).toBe(true);
    expect(isOnProd(NO_CODE)).toBe(false);
  });

  it('работа сдана — на проверке или закрыта', () => {
    expect(isHandedOver(at({ statusKey: 'in_progress', columnStage: 'active' }))).toBe(false);
    expect(isHandedOver(at({ statusKey: 'review' }))).toBe(true);
    expect(isHandedOver(at({ open: false, statusKey: 'done' }))).toBe(true);
  });
});
