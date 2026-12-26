// Срок задачи из спринта (№60681, решение владельца 16.10.2026).
//
// Чистое вычисление: каким становится срок задачи при постановке на доску с
// датой окончания и при переносе незавершённой задачи в следующий спринт.
// Запись в базу и историю — в test/sprint-due-board.test.ts (живая база).
import { describe, expect, it } from 'vitest';
import { localDay, sprintDueFor, sprintEndInstant } from '../dev/sprint-due.js';

const TZ = 'Europe/Moscow';
const NOW = new Date('2026-10-16T09:00:00.000Z');
const END = '2026-10-31';
/** 31.10.2026 23:59 по Москве. */
const END_AT = '2026-10-31T20:59:00.000Z';

const due = (input: Partial<Parameters<typeof sprintDueFor>[0]>) =>
  sprintDueFor({ currentDue: null, endsOn: END, timeZone: TZ, now: NOW, ...input })?.toISOString() ?? null;

describe('конец спринта', () => {
  it('23:59 последнего дня в поясе организации', () => {
    expect(sprintEndInstant(END, TZ)?.toISOString()).toBe(END_AT);
    expect(sprintEndInstant(END, 'Asia/Vladivostok')?.toISOString()).toBe('2026-10-31T13:59:00.000Z');
  });

  it('мусор вместо даты — нет конца спринта, а не падение', () => {
    expect(sprintEndInstant('31.10.2026', TZ)).toBeNull();
    expect(due({ endsOn: 'завтра' })).toBeNull();
  });

  it('день считается в поясе: 21:30 UTC 31.10 — по Москве уже 1 ноября', () => {
    expect(localDay(new Date('2026-10-31T21:30:00.000Z'), TZ)).toBe('2026-11-01');
    expect(localDay(new Date('2026-10-31T20:30:00.000Z'), TZ)).toBe('2026-10-31');
  });
});

describe('постановка на доску', () => {
  it('у доски нет даты окончания — срок не трогаем', () => {
    expect(due({ endsOn: null })).toBeNull();
    expect(due({ endsOn: null, currentDue: '2030-01-01T00:00:00.000Z' })).toBeNull();
  });

  it('срок пуст — конец спринта', () => {
    expect(due({ currentDue: null })).toBe(END_AT);
  });

  it('срок позже конца спринта — конец спринта', () => {
    expect(due({ currentDue: '2026-11-15T15:00:00.000Z' })).toBe(END_AT);
    // 1 ноября 00:30 по Москве — уже следующий день, хотя в UTC ещё 31-е.
    expect(due({ currentDue: '2026-10-31T21:30:00.000Z' })).toBe(END_AT);
  });

  it('срок раньше конца спринта или в последний день — не трогаем', () => {
    expect(due({ currentDue: '2026-10-20T15:00:00.000Z' })).toBeNull();
    expect(due({ currentDue: '2026-10-31T15:00:00.000Z' })).toBeNull();
    expect(due({ currentDue: END_AT })).toBeNull();
  });

  it('прошедший срок при обычной постановке не трогаем: просрочка остаётся видна', () => {
    expect(due({ currentDue: '2026-10-10T15:00:00.000Z' })).toBeNull();
  });
});

describe('перенос незавершённой задачи при закрытии спринта', () => {
  const NEXT = '2026-11-14';
  const NEXT_AT = '2026-11-14T20:59:00.000Z';
  const carry = (currentDue: string | null) =>
    due({ currentDue, endsOn: NEXT, carriedFromEndsOn: END });

  it('срок был концом старого спринта — конец нового', () => {
    expect(carry(END_AT)).toBe(NEXT_AT);
    // Тот же день, но другое время (срок ставили до правила) — тоже автоматический.
    expect(carry('2026-10-31T12:00:00.000Z')).toBe(NEXT_AT);
  });

  it('срок уже прошёл — конец нового спринта', () => {
    expect(carry('2026-10-10T15:00:00.000Z')).toBe(NEXT_AT);
  });

  it('срок свой, будущий и в пределах нового спринта — не трогаем', () => {
    expect(carry('2026-11-05T15:00:00.000Z')).toBeNull();
  });

  it('срок пуст или позже конца нового спринта — конец нового', () => {
    expect(carry(null)).toBe(NEXT_AT);
    expect(carry('2026-12-01T15:00:00.000Z')).toBe(NEXT_AT);
  });

  it('у нового спринта нет даты окончания — срок не трогаем', () => {
    expect(due({ currentDue: END_AT, endsOn: null, carriedFromEndsOn: END })).toBeNull();
  });
});

/*
 * Жучок №214 (QA, 19.10.2026): доска 175 «октябрь 2026», спринт 01–31.10.2026.
 * Ожидали 31.10.2026 23:59 по Якутску, получили «01 нояб. 2026» — 23:59 UTC,
 * потому что пояс организации остался умолчанием Etc/UTC. Расчёт обязан
 * идти в поясе организации — каким бы он ни был.
 */
describe('конец спринта в поясе организации (жучок №214)', () => {
  const YAKUTSK = 'Asia/Yakutsk';

  it('Якутск: 31.10.2026 23:59 местного = 14:59 UTC', () => {
    expect(sprintEndInstant(END, YAKUTSK)?.toISOString()).toBe('2026-10-31T14:59:00.000Z');
  });

  it('организация на UTC: 23:59 UTC — по Якутску это уже 01.11 08:59', () => {
    const utcEnd = sprintEndInstant(END, 'Etc/UTC')!;
    expect(utcEnd.toISOString()).toBe('2026-10-31T23:59:00.000Z');
    expect(localDay(utcEnd, YAKUTSK)).toBe('2026-11-01');
  });

  it('пустой срок в Якутске — конец спринта по Якутску', () => {
    expect(due({ timeZone: YAKUTSK })).toBe('2026-10-31T14:59:00.000Z');
  });

  it('срок, поставленный по UTC, при новой постановке в Якутске подтягивается к концу спринта', () => {
    // 31.10 23:59 UTC — по Якутску 01.11, позже конца спринта.
    expect(due({ timeZone: YAKUTSK, currentDue: '2026-10-31T23:59:00.000Z' })).toBe('2026-10-31T14:59:00.000Z');
  });

  it('срок 31.10 18:00 по Якутску — в пределах спринта, не трогаем', () => {
    expect(due({ timeZone: YAKUTSK, currentDue: '2026-10-31T09:00:00.000Z' })).toBeNull();
  });

  it('пояс не влияет на календарный день спринта: 1 ноября по Якутску — уже не октябрь', () => {
    expect(localDay(new Date('2026-10-31T15:30:00.000Z'), YAKUTSK)).toBe('2026-11-01');
    expect(localDay(new Date('2026-10-31T14:30:00.000Z'), YAKUTSK)).toBe('2026-10-31');
  });
});
