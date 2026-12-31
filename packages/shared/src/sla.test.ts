import { afterEach, describe, expect, it } from 'vitest';
import { EN_CATALOG } from './i18n/en';
import { registerLocaleCatalog, setDefaultLocale } from './i18n/core';
import {
  SLA_LEVEL_KEYS, addWorkingMinutes, canonicalSlaLevel, parseSlaSettings, slaSettingsError, slaMinutes, workingMinutesBetween,
} from './sla';

// Пн–Пт 09:00–18:00 по Москве (UTC+3, без перехода на летнее время).
const WORK = { timeZone: 'Europe/Moscow', days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };

describe('addWorkingMinutes — срок в рабочем времени', () => {
  it('без расписания — круглосуточно, как раньше', () => {
    expect(addWorkingMinutes('2026-10-14T10:00:00Z', 60, null)).toBe('2026-10-14T11:00:00.000Z');
  });

  it('внутри рабочего дня — просто прибавляем', () => {
    // Ср 14.10 12:00 МСК (09:00Z) + 60 мин = 13:00 МСК.
    expect(addWorkingMinutes('2026-10-14T09:00:00Z', 60, WORK)).toBe('2026-10-14T10:00:00.000Z');
  });

  it('конец дня переносит остаток на утро следующего рабочего дня', () => {
    // Ср 17:30 МСК + 60 мин: 30 мин сегодня, 30 — в чт с 09:00 → чт 09:30 МСК (06:30Z).
    expect(addWorkingMinutes('2026-10-14T14:30:00Z', 60, WORK)).toBe('2026-10-15T06:30:00.000Z');
  });

  it('обращение в выходные — отсчёт с понедельника 09:00', () => {
    // Сб 17.10 12:00 МСК + 60 мин → пн 19.10 10:00 МСК (07:00Z).
    expect(addWorkingMinutes('2026-10-17T09:00:00Z', 60, WORK)).toBe('2026-10-19T07:00:00.000Z');
  });

  it('ночью до начала дня — отсчёт с 09:00 того же дня', () => {
    // Чт 15.10 03:00 МСК (00:00Z) + 30 мин → чт 09:30 МСК.
    expect(addWorkingMinutes('2026-10-15T00:00:00Z', 30, WORK)).toBe('2026-10-15T06:30:00.000Z');
  });
});

describe('SLA при смене с окончанием на следующие сутки', () => {
  const night = { timeZone: 'Asia/Yakutsk', days: [5], from: '22:00', to: '06:00', overnight: true };

  it('требует явного выбора ночной смены и длительности меньше суток', () => {
    const settings = { schedule: night, levels: {} };
    expect(slaSettingsError(settings)).toBeNull();
    expect(parseSlaSettings(settings)).toEqual(settings);
    for (const change of [
      { overnight: undefined }, { overnight: false }, { overnight: 'true' }, { overnight: 1 },
      { from: '06:00' }, { from: '05:59' }, { to: '24:00' }, { to: '' },
    ]) {
      const bad = { schedule: { ...night, ...change }, levels: {} };
      expect(slaSettingsError(bad)).toBeTruthy();
      expect(parseSlaSettings(bad).schedule).toBeNull();
    }
    expect(parseSlaSettings({ schedule: { ...WORK, overnight: false } }).schedule).toEqual(WORK);
    expect(() => addWorkingMinutes('2026-12-11T13:00:00Z', 1, { ...night, overnight: false })).toThrow(RangeError);
  });

  it('учитывает субботнее утро пятничной смены, но не пятничное утро', () => {
    expect(addWorkingMinutes('2026-12-11T03:00:00+09:00', 60, night)).toBe('2026-12-11T14:00:00.000Z');
    expect(addWorkingMinutes('2026-12-12T03:00:00+09:00', 60, night)).toBe('2026-12-11T19:00:00.000Z');
    expect(addWorkingMinutes('2026-12-12T05:00:00+09:00', 60, night)).toBe('2026-12-11T21:00:00.000Z');
    expect(addWorkingMinutes('2026-12-12T05:00:30.100+09:00', 60, night)).toBe('2026-12-18T13:00:30.100Z');
    expect(addWorkingMinutes('2026-12-12T06:00:00+09:00', 60, night)).toBe('2026-12-18T14:00:00.000Z');
  });

  it('переходит через полночь, неделю и год по календарю начала смены', () => {
    const sunday = { ...night, days: [7], timeZone: 'UTC' };
    expect(addWorkingMinutes('2026-12-13T23:45:00Z', 30, sunday)).toBe('2026-12-14T00:15:00.000Z');
    expect(addWorkingMinutes('2026-12-14T00:00:00Z', 1, { ...sunday, to: '00:00' })).toBe('2026-12-20T22:01:00.000Z');
    expect(addWorkingMinutes('2027-01-01T04:30:00Z', 90, { ...sunday, days: [4] })).toBe('2027-01-01T06:00:00.000Z');
  });

  it('считает фактическую длину смены при переводе часов вперёд и назад', () => {
    const berlin = { ...night, days: [6], timeZone: 'Europe/Berlin' };
    expect(addWorkingMinutes('2026-03-28T21:00:00Z', 420, berlin)).toBe('2026-03-29T04:00:00.000Z');
    expect(addWorkingMinutes('2026-03-28T21:00:00Z', 421, berlin)).toBe('2026-04-04T20:01:00.000Z');
    expect(addWorkingMinutes('2026-10-24T20:00:00Z', 540, berlin)).toBe('2026-10-25T05:00:00.000Z');
    expect(addWorkingMinutes('2026-10-25T00:30:00Z', 60, berlin)).toBe('2026-10-25T01:30:00.000Z');
    expect(addWorkingMinutes('2026-03-28T21:00:00Z', 240, { ...berlin, to: '02:30' })).toBe('2026-03-29T01:00:00.000Z');
    const newYork = { ...berlin, timeZone: 'America/New_York', to: '02:30' };
    expect(addWorkingMinutes('2026-03-08T03:00:00Z', 241, newYork)).toBe('2026-03-15T02:01:00.000Z');
  });
});

describe('slaMinutes — лимит по уровню клиента и статусу', () => {
  const settings = parseSlaSettings({ levels: { Приоритетный: { new: 15, in_progress: 120 } } });

  it('уровень задан — его лимит; не задан — лимит статуса', () => {
    expect(slaMinutes(settings, 'Приоритетный', 'new', 60)).toBe(15);
    expect(slaMinutes(settings, 'Базовый', 'new', 60)).toBe(60);
    expect(slaMinutes(settings, 'Приоритетный', 'waiting', null)).toBeNull();
  });

  it('мусор в настройке — расписания нет, уровней нет', () => {
    expect(parseSlaSettings({ schedule: { timeZone: 'нет такого', days: [9], from: 'x' }, levels: 'x' }))
      .toEqual({ schedule: null, levels: {} });
  });
});

describe('канонические ключи уровней SLA и совместимость с EN-алиасами (#770)', () => {
  afterEach(() => {
    setDefaultLocale('ru');
  });

  it('SLA_LEVEL_KEYS содержит стабильные канонические ключи, а canonicalSlaLevel приводит EN/RU алиасы', () => {
    expect(SLA_LEVEL_KEYS).toEqual(['Приоритетный', 'Стандартный', 'Базовый']);
    expect(canonicalSlaLevel('Priority')).toBe('Приоритетный');
    expect(canonicalSlaLevel('priority')).toBe('Приоритетный');
    expect(canonicalSlaLevel('Standard')).toBe('Стандартный');
    expect(canonicalSlaLevel('Basic')).toBe('Базовый');
    expect(canonicalSlaLevel('Приоритетный')).toBe('Приоритетный');
    expect(canonicalSlaLevel('Стандартный')).toBe('Стандартный');
    expect(canonicalSlaLevel('Базовый')).toBe('Базовый');
    expect(canonicalSlaLevel('VIP')).toBe('VIP');
    // Безопасность от Object.prototype ключей
    expect(canonicalSlaLevel('toString')).toBe('toString');
    expect(canonicalSlaLevel('constructor')).toBe('constructor');
  });

  it('parseSlaSettings нормализует унаследованные EN-ключи уровней в канонические с приоритетом канонических', () => {
    expect(parseSlaSettings({
      levels: {
        Priority: { new: 15, in_progress: 120 },
        Standard: { new: 30 },
        Basic: { new: 60 },
      },
    })).toEqual({
      schedule: null,
      levels: {
        Приоритетный: { new: 15, in_progress: 120 },
        Стандартный: { new: 30 },
        Базовый: { new: 60 },
      },
    });

    expect(parseSlaSettings({
      levels: {
        Priority: { new: 99, in_progress: 120 },
        Приоритетный: { new: 10 },
      },
    }).levels).toEqual({
      Приоритетный: { new: 10, in_progress: 120 },
    });
  });

  it('slaMinutes находит лимиты и по каноническим, и по EN-алиасным ключам в обе стороны', () => {
    const legacyRaw = { schedule: null, levels: { Priority: { new: 15 }, Standard: { in_progress: 90 }, Basic: { new: 40 } } };
    expect(slaMinutes(legacyRaw, 'Приоритетный', 'new', 60)).toBe(15);
    expect(slaMinutes(legacyRaw, 'Стандартный', 'in_progress', 240)).toBe(90);
    expect(slaMinutes(legacyRaw, 'Базовый', 'new', 60)).toBe(40);

    const canonical = { schedule: null, levels: { Приоритетный: { new: 15 }, Базовый: { in_progress: 180 } } };
    expect(slaMinutes(canonical, 'Priority', 'new', 60)).toBe(15);
    expect(slaMinutes(canonical, 'Basic', 'in_progress', 240)).toBe(180);
    expect(slaMinutes(canonical, 'toString', 'new', 60)).toBe(60);
    expect(slaMinutes(canonical, 'Priority', 'waiting', null)).toBeNull();
  });

  it('slaSettingsError в EN-локали переводит каноническое название уровня в тексте ошибки', () => {
    registerLocaleCatalog('en', EN_CATALOG);
    setDefaultLocale('en');
    const err = slaSettingsError({ schedule: null, levels: { Приоритетный: { new: -1 } } });
    expect(err).toContain('Priority');
    expect(err).not.toContain('Приоритетный');
  });
});

describe('точность графика на границах рабочего дня', () => {
  const schedule = { ...WORK, timeZone: 'Asia/Yakutsk' };
  it('пятница — ровно до конца смены и с остатком до понедельника', () => {
    expect(addWorkingMinutes('2026-12-11T08:00:00Z', 60, schedule)).toBe('2026-12-11T09:00:00.000Z');
    expect(addWorkingMinutes('2026-12-11T08:00:30.100Z', 60, schedule)).toBe('2026-12-14T00:00:30.100Z');
    expect(addWorkingMinutes('2026-12-11T08:00:30Z', 61, schedule)).toBe('2026-12-14T00:01:30.000Z');
  });
  it('не обрезает редко работающий график на четырёхсотом дне', () => {
    expect(addWorkingMinutes('2026-12-14T00:00:00Z', 1800, { ...schedule, days: [1], to: '09:30' }))
      .toBe('2028-01-31T00:30:00.000Z');
  });
  it('весенний перевод часов сокращает доступный интервал', () => {
    expect(addWorkingMinutes('2026-03-29T00:00:00Z', 121, { timeZone: 'Europe/Berlin', days: [7], from: '01:00', to: '04:00' }))
      .toBe('2026-04-04T23:01:00.000Z');
  });
  it('ошибки записи отклоняются, валидные настройки проходят', () => {
    for (const change of [{days: []}, {timeZone: 'Asi/Yakutsk'}, {from: '22:00', to: '06:00'}]) {
      expect(slaSettingsError({ schedule: {...schedule, ...change}, levels: {} })).toBeTruthy();
    }
    for (const value of [0, 50000, 1.5, 'abc', null]) {
      expect(slaSettingsError({ levels: { Базовый: { new: value } } })).toBeTruthy();
    }
    expect(slaSettingsError({ schedule: null, levels: {} })).toBeNull();
    expect(slaSettingsError({ schedule, levels: { Базовый: { new: 30 } } })).toBeNull();
  });
});

describe('производственный календарь РФ в SLA (праздники и переносы)', () => {
  it('пропускает официальный праздник РФ (4 ноября 2026 — среда) и переносит срок на следующий рабочий день', () => {
    // Вт 03.11.2026 17:30 МСК (14:30Z) + 60 мин: 30 мин во вт, 04.11 — праздник (День народного единства),
    // оставшиеся 30 мин начинаются в чт 05.11.2026 09:00 МСК → 09:30 МСК (06:30Z).
    expect(addWorkingMinutes('2026-11-03T14:30:00Z', 60, WORK)).toBe('2026-11-05T06:30:00.000Z');
  });

  it('пропускает новогодние каникулы 2026 (1–9 января) и переносит на первый рабочий день 12 января', () => {
    // 02.01.2026 12:00 МСК (09:00Z) + 60 мин → Пн 12.01.2026 10:00 МСК (07:00Z).
    expect(addWorkingMinutes('2026-01-02T09:00:00Z', 60, WORK)).toBe('2026-01-12T07:00:00.000Z');
  });

  it('учитывает перенесённую рабочую субботу (20.02.2027) и перенесённый выходной (22–23.02.2027)', () => {
    // Пт 19.02.2027 17:30 МСК (14:30Z) + 60 мин → Сб 20.02.2027 рабочая, 09:30 МСК (06:30Z).
    expect(addWorkingMinutes('2027-02-19T14:30:00Z', 60, WORK)).toBe('2027-02-20T06:30:00.000Z');
    // Сб 20.02.2027 17:30 МСК (14:30Z) + 60 мин → Вс 21, Пн 22 и Вт 23 выходные → Ср 24.02.2027 09:30 МСК (06:30Z).
    expect(addWorkingMinutes('2027-02-20T14:30:00Z', 60, WORK)).toBe('2027-02-24T06:30:00.000Z');
  });

  it('при явном holidays: false считает праздники обычными буднями', () => {
    expect(addWorkingMinutes('2026-11-03T14:30:00Z', 60, { ...WORK, holidays: false }))
      .toBe('2026-11-04T06:30:00.000Z');
  });
});

describe('workingMinutesBetween — остаток рабочих минут для паузы SLA (#469)', () => {
  it('без расписания возвращает календарные минуты и 0 при end <= start', () => {
    expect(workingMinutesBetween('2026-10-14T10:00:00Z', '2026-10-14T11:30:00Z', null)).toBe(90);
    expect(workingMinutesBetween('2026-10-14T11:00:00Z', '2026-10-14T10:00:00Z', null)).toBe(0);
    expect(workingMinutesBetween('2026-10-14T10:00:00Z', '2026-10-14T10:00:00Z', WORK)).toBe(0);
  });

  it('считает рабочие минуты через ночь, выходные и праздники РФ без включения нерабочего времени', () => {
    // Пн 16:00 МСК (13:00Z) + 240 мин → Вт 11:00 МСК (08:00Z). Пауза в Пн 17:00 МСК (14:00Z) → остаток 180 мин.
    const deadline = addWorkingMinutes('2026-10-12T13:00:00Z', 240, WORK);
    expect(deadline).toBe('2026-10-13T08:00:00.000Z');
    expect(workingMinutesBetween('2026-10-12T14:00:00Z', deadline, WORK)).toBe(180);

    // Через выходные: Пт 17:00 МСК (14:00Z) до Пн 10:00 МСК (07:00Z) = 60 + 60 = 120 мин.
    expect(workingMinutesBetween('2026-10-16T14:00:00Z', '2026-10-19T07:00:00Z', WORK)).toBe(120);

    // Через праздник 4 ноября 2026: Вт 03.11 17:30 МСК (14:30Z) до Чт 05.11 09:30 МСК (06:30Z) = 60 мин.
    expect(workingMinutesBetween('2026-11-03T14:30:00Z', '2026-11-05T06:30:00Z', WORK)).toBe(60);

    // Перенесённая рабочая суббота 20.02.2027: Пт 19.02 17:30 МСК → Сб 20.02 09:30 МСК = 60 мин.
    expect(workingMinutesBetween('2027-02-19T14:30:00Z', '2027-02-20T06:30:00Z', WORK)).toBe(60);
  });

  it('корректно считает ночные смены и перевод часов (DST)', () => {
    const berlin = { timeZone: 'Europe/Berlin', days: [6], from: '22:00', to: '06:00', overnight: true };
    // Весенний перевод часов: смена 7 часов = 420 мин.
    expect(workingMinutesBetween('2026-03-28T21:00:00Z', '2026-03-29T04:00:00Z', berlin)).toBe(420);
    // Осенний перевод часов: смена 9 часов = 540 мин.
    expect(workingMinutesBetween('2026-10-24T20:00:00Z', '2026-10-25T05:00:00Z', berlin)).toBe(540);
  });

  it('обратим к addWorkingMinutes с точностью до миллисекунды', () => {
    const start = '2026-10-16T14:15:30.250Z';
    const end = addWorkingMinutes(start, 185.5, WORK);
    const diff = workingMinutesBetween(start, end, WORK);
    expect(diff).toBeCloseTo(185.5, 6);
    expect(addWorkingMinutes(start, diff, WORK)).toBe(end);
  });

  it('бросает RangeError при некорректной дате или графике', () => {
    expect(() => workingMinutesBetween('not-a-date', '2026-10-14T10:00:00Z', WORK)).toThrow(RangeError);
    expect(() => workingMinutesBetween('2026-10-14T10:00:00Z', '2026-10-14T11:00:00Z', { ...WORK, days: [] })).toThrow(RangeError);
  });
});
