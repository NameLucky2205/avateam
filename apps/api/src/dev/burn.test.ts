// Сгорание восстанавливается по журналу переносов. Проверяем именно это:
// карточка, закрытая в середине спринта, должна поднимать линию с того дня,
// а не с последнего — иначе по графику нельзя отличить ровную работу от
// аврала перед сдачей.
import { describe, it, expect } from 'vitest';
import { buildBurn } from './boards.js';

const DONE = new Set([4]);
const at = (iso: string): Date => new Date(iso);

describe('buildBurn', () => {
  it('поднимает линию с того дня, когда карточку закрыли', () => {
    const burn = buildBurn(
      [
        { recordId: 1, at: at('2026-08-11T10:00:00Z'), columnId: 2 },
        { recordId: 1, at: at('2026-08-13T15:00:00Z'), columnId: 4 },
      ],
      new Map([[1, 5]]), DONE, '2026-08-11', '2026-08-15',
    );
    expect(burn.map((p) => p.done)).toEqual([0, 0, 5, 5, 5]);
    expect(burn[0]?.date).toBe('2026-08-11');
  });

  it('учитывает возврат карточки из готового обратно в работу', () => {
    const burn = buildBurn(
      [
        { recordId: 1, at: at('2026-08-11T09:00:00Z'), columnId: 4 },
        { recordId: 1, at: at('2026-08-12T09:00:00Z'), columnId: 2 },
      ],
      new Map([[1, 3]]), DONE, '2026-08-11', '2026-08-13',
    );
    expect(burn.map((p) => p.done)).toEqual([3, 0, 0]);
  });

  it('без оценки карточка не добавляет очков', () => {
    const burn = buildBurn(
      [{ recordId: 7, at: at('2026-08-11T09:00:00Z'), columnId: 4 }],
      new Map(), DONE, '2026-08-11', '2026-08-12',
    );
    expect(burn.map((p) => p.done)).toEqual([0, 0]);
  });

  it('будущие дни спринта не рисуются как прошедшие', () => {
    /*
     * Линия тянулась до конца спринта горизонтально: дни, которые ещё не
     * наступили, выглядели как «уже посчитано, дальше ничего не изменится».
     * Данных за них нет, и показывать их нельзя.
     */
    const today = new Date();
    const iso = (d: Date): string => d.toISOString().slice(0, 10);
    const start = new Date(today.getTime() - 2 * 24 * 3600 * 1000);
    const end = new Date(today.getTime() + 10 * 24 * 3600 * 1000);

    const burn = buildBurn(
      [{ recordId: 1, at: start, columnId: 4 }],
      new Map([[1, 3]]), DONE, iso(start), iso(end),
    );

    expect(burn.length).toBeGreaterThan(0);
    expect(burn[burn.length - 1]!.date).toBe(iso(today));
    expect(burn.some((p) => p.date > iso(today))).toBe(false);
  });

  it('без переносов графика нет', () => {
    expect(buildBurn([], new Map(), DONE, '2026-08-11', '2026-08-12')).toEqual([]);
  });
});

/*
 * Жучок №214: сутки графика — по календарю организации, а не UTC. В Якутске
 * (UTC+9) карточку, закрытую 13.08 в 08:30 по местному (12.08 23:30 UTC),
 * график относил к 12.08.
 */
describe('buildBurn в поясе организации', () => {
  const closedAt = at('2026-08-12T23:30:00Z');
  const moves = [
    { recordId: 1, at: at('2026-08-11T01:00:00Z'), columnId: 2 },
    { recordId: 1, at: closedAt, columnId: 4 },
  ];
  const later = at('2026-09-01T00:00:00Z');

  it('UTC: закрытие 12.08 23:30Z — день 12.08', () => {
    const burn = buildBurn(moves, new Map([[1, 5]]), DONE, '2026-08-11', '2026-08-14', 'UTC', later);
    expect(burn.map((p) => p.done)).toEqual([0, 5, 5, 5]);
  });

  it('Якутск: то же закрытие — уже 13.08 по местному', () => {
    const burn = buildBurn(moves, new Map([[1, 5]]), DONE, '2026-08-11', '2026-08-14', 'Asia/Yakutsk', later);
    expect(burn.map((p) => [p.date, p.done])).toEqual([
      ['2026-08-11', 0], ['2026-08-12', 0], ['2026-08-13', 5], ['2026-08-14', 5],
    ]);
  });

  it('«сегодня» — местное: в 08:30 по Якутску 13.08 уже наступило', () => {
    const burn = buildBurn(moves, new Map([[1, 5]]), DONE, '2026-08-11', '2026-08-31', 'Asia/Yakutsk', closedAt);
    expect(burn[burn.length - 1]!.date).toBe('2026-08-13');
    const utc = buildBurn(moves, new Map([[1, 5]]), DONE, '2026-08-11', '2026-08-31', 'UTC', closedAt);
    expect(utc[utc.length - 1]!.date).toBe('2026-08-12');
  });
});
