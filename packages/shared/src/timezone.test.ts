import { describe, it, expect } from 'vitest';
import {
  zonedParts, zonedDayStart, zonedDateStart, zonedTimeToInstant, zonedWeekday, isValidTimezone,
  isUnsetTimezone, resolveUserTimeZone,
} from './timezone';

/**
 * Часовой пояс аккаунта.
 *
 * Сервер живёт в UTC, а компания — нет. Пока «сегодня» считалось по часам
 * сервера, задача со сроком в 01:00 по Москве попадала во вчерашний день, а
 * расписание «каждый день в 9:00» срабатывало в полдень.
 *
 * Отдельно проверяем переход на летнее время: наивный пересчёт через один
 * сдвиг уезжает там на час.
 */
const MSK = 'Europe/Moscow';   // круглый год UTC+3, перехода нет
const BERLIN = 'Europe/Berlin'; // UTC+1 зимой, UTC+2 летом

describe('местное время', () => {
  it('раскладывает момент по местным часам', () => {
    // 2030-03-10T22:30Z — это уже 11 марта 01:30 в Москве.
    const p = zonedParts(new Date('2030-03-10T22:30:00Z'), MSK);
    expect({ ...p, second: 0 }).toEqual({
      year: 2030, month: 3, day: 11, hour: 1, minute: 30, second: 0,
    });
  });

  it('полночь — это ноль часов, а не двадцать четыре', () => {
    expect(zonedParts(new Date('2030-03-10T21:00:00Z'), MSK).hour).toBe(0);
  });

  it('начало суток — местная полночь, а не UTC-полночь', () => {
    const start = zonedDayStart(new Date('2030-03-10T22:30:00Z'), MSK);
    // Местная полночь 11 марта в Москве = 10 марта 21:00 UTC.
    expect(start.toISOString()).toBe('2030-03-10T21:00:00.000Z');
  });

  it('местное время → момент времени', () => {
    expect(zonedTimeToInstant(MSK, 2030, 5, 6, 9, 0).toISOString())
      .toBe('2030-05-06T06:00:00.000Z');
  });

  it('день недели считается по местному календарю', () => {
    // По UTC это ещё воскресенье, по Москве — уже понедельник.
    expect(zonedWeekday(new Date('2030-03-10T22:00:00Z'), 'UTC')).toBe(0);
    expect(zonedWeekday(new Date('2030-03-10T22:00:00Z'), MSK)).toBe(1);
  });
});

describe('переход на летнее время', () => {
  it('девять утра остаётся девятью и до, и после перевода стрелок', () => {
    // Берлин переводит часы в последнее воскресенье марта (2030 — 31 марта).
    const winter = zonedTimeToInstant(BERLIN, 2030, 3, 30, 9, 0);
    const summer = zonedTimeToInstant(BERLIN, 2030, 4, 1, 9, 0);

    expect(zonedParts(winter, BERLIN).hour).toBe(9);
    expect(zonedParts(summer, BERLIN).hour).toBe(9);
    // И это разные сдвиги от UTC: 08:00Z зимой против 07:00Z летом.
    expect(winter.toISOString()).toBe('2030-03-30T08:00:00.000Z');
    expect(summer.toISOString()).toBe('2030-04-01T07:00:00.000Z');
  });

  it('начало суток в день перевода — по-прежнему местная полночь', () => {
    const start = zonedDayStart(new Date('2030-03-31T12:00:00Z'), BERLIN);
    expect(start.toISOString()).toBe('2030-03-30T23:00:00.000Z');
    expect(zonedParts(start, BERLIN).hour).toBe(0);
  });
});

describe('проверка пояса', () => {
  it('известные пояса проходят, выдуманные — нет', () => {
    expect(isValidTimezone('Europe/Moscow')).toBe(true);
    expect(isValidTimezone('UTC')).toBe(true);
    expect(isValidTimezone('Луна/Море_Спокойствия')).toBe(false);
  });
});

describe('первый существующий момент календарных суток', () => {
  it.each([
    ['America/Los_Angeles', 2030, 10, 6, '2030-10-06T07:00:00.000Z'],
    ['Asia/Yakutsk', 2030, 10, 6, '2030-10-05T15:00:00.000Z'],
    ['America/Los_Angeles', 2030, 3, 10, '2030-03-10T08:00:00.000Z'],
  ])('%s сохраняет полночь в обычный день и при переводе после полуночи', (tz, year, month, day, expected) => {
    expect(zonedDateStart(tz, year, month, day).toISOString()).toBe(expected);
  });

  it('Сантьяго начинает день в 01:00, когда полуночь пропущена', () => {
    const start = zonedDateStart('America/Santiago', 2026, 9, 6);
    expect(start.toISOString()).toBe('2026-09-06T04:00:00.000Z');
    expect(zonedParts(start, 'America/Santiago')).toMatchObject({ year: 2026, month: 9, day: 6, hour: 1 });
    expect(zonedParts(new Date(start.getTime() - 1), 'America/Santiago').day).toBe(5);
  });

  it('повторная полночь Гаваны выбирает начало первого часа, а не повторенного', () => {
    expect(zonedDateStart('America/Havana', 2026, 11, 1).toISOString()).toBe('2026-11-01T04:00:00.000Z');
  });

  it('полностью пропущенный день Апиа не переносится на соседние сутки', () => {
    expect(() => zonedDateStart('Pacific/Apia', 2011, 12, 30)).toThrow('не существует');
  });

  it('невозможная дата и неизвестный пояс дают явный отказ', () => {
    expect(() => zonedDateStart('UTC', 2026, 2, 30)).toThrow(RangeError);
    expect(() => zonedDateStart('Unknown/Timezone', 2026, 9, 6)).toThrow(RangeError);
  });
});

describe('выбор пояса пользователя (жучки №204, №206, №210)', () => {
  it('UTC и его синонимы — пояс организации, который так и не настроили', () => {
    for (const tz of ['UTC', 'Etc/UTC', 'Etc/GMT', 'GMT']) expect(isUnsetTimezone(tz)).toBe(true);
    expect(isUnsetTimezone('Asia/Yakutsk')).toBe(false);
  });

  it('личный пояс главнее всего', () => {
    expect(resolveUserTimeZone({ personal: 'Europe/Moscow', organization: 'Asia/Yakutsk', client: 'Asia/Tokyo' }))
      .toBe('Europe/Moscow');
  });

  it('настроенный пояс организации главнее браузера', () => {
    expect(resolveUserTimeZone({ personal: null, organization: 'Asia/Yakutsk', client: 'Europe/Moscow' }))
      .toBe('Asia/Yakutsk');
  });

  it('организация на умолчании UTC — пояс браузера, как в интерфейсе', () => {
    expect(resolveUserTimeZone({ personal: null, organization: 'UTC', client: 'Asia/Yakutsk' })).toBe('Asia/Yakutsk');
  });

  it('без браузера (MCP, фоновые задачи) и с неизвестным поясом браузера — организация', () => {
    expect(resolveUserTimeZone({ personal: null, organization: 'UTC', client: null })).toBe('UTC');
    expect(resolveUserTimeZone({ personal: null, organization: 'UTC', client: 'Mars/Olympus' })).toBe('UTC');
  });
});
