import { describe, it, expect } from 'vitest';
import { parseSchedule, isDue, type ScheduleSpec } from '../src/workflows/schedule.js';

/**
 * Разбор расписания workflow.
 *
 * Регресс: интерфейс подписывал поле «Расписание (cron)», объяснял формат
 * cron и подставлял по умолчанию '*&#47;5 * * * *', а движок принимал только
 * 'every 5 minutes' и '5m'. Нераспознанное расписание планировщик молча
 * пропускал — созданный точно по подсказке воркфлоу не запускался ни разу.
 *
 * Второй заход: время суток («каждый день в 9:00») раньше отвергалось честно,
 * но не работало вовсе. Теперь движок его держит — и не должен срабатывать
 * задним числом сразу после создания.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const interval = (ms: number): ScheduleSpec => ({ kind: 'interval', intervalMs: ms });

describe('cron-формы «каждые N»', () => {
  it('значение по умолчанию из интерфейса разбирается', () => {
    expect(parseSchedule('*/5 * * * *')).toEqual(interval(5 * MIN));
  });

  it('каждую минуту', () => {
    expect(parseSchedule('* * * * *')).toEqual(interval(MIN));
  });

  it('каждые N часов', () => {
    expect(parseSchedule('0 */2 * * *')).toEqual(interval(2 * HOUR));
  });

  it('лишние пробелы не мешают', () => {
    expect(parseSchedule('  */10   *  * * * ')).toEqual(interval(10 * MIN));
  });
});

describe('время суток', () => {
  it('каждый день в 9:00', () => {
    expect(parseSchedule('0 9 * * *')).toEqual(
      { kind: 'daily', hour: 9, minute: 0, daysOfWeek: null }
    );
  });

  it('«0 * * * *» — это каждый час, а не «в 0:00»', () => {
    // Час звёздочкой: точки времени тут нет, это ровно интервал в час.
    expect(parseSchedule('0 * * * *')).toEqual(interval(HOUR));
  });

  it('«каждый час в :30» не выдаётся за интервал', () => {
    // Движок считает интервалы и в :30 не попадёт — лучше внятный отказ,
    // чем молча сдвинутая минута.
    expect(parseSchedule('30 * * * *')).toBeNull();
  });

  it('по будням в 8:30 и по списку дней', () => {
    expect(parseSchedule('30 8 * * 1-5')).toEqual(
      { kind: 'daily', hour: 8, minute: 30, daysOfWeek: [1, 2, 3, 4, 5] }
    );
    expect(parseSchedule('0 12 * * 1,3,5')).toEqual(
      { kind: 'daily', hour: 12, minute: 0, daysOfWeek: [1, 3, 5] }
    );
  });

  it('воскресенье пишут и как 0, и как 7 — это один день', () => {
    expect(parseSchedule('0 12 * * 7')).toEqual(
      { kind: 'daily', hour: 12, minute: 0, daysOfWeek: [0] }
    );
  });
});

describe('формы, которые движок держать не может, — отвергаются', () => {
  it('день месяца и месяц не поддерживаются', () => {
    expect(parseSchedule('0 9 1 * *')).toBeNull();
    expect(parseSchedule('0 9 * 3 *')).toBeNull();
  });

  it('интервал по конкретным дням недели — не интервал', () => {
    // «каждые 5 минут по понедельникам» — это окно, а не интервал.
    expect(parseSchedule('*/5 * * * 1')).toBeNull();
  });

  it('мусор, вне диапазона и пустое', () => {
    expect(parseSchedule('каждые 5 минут')).toBeNull();
    expect(parseSchedule('*/0 * * * *')).toBeNull();
    expect(parseSchedule('0 25 * * *')).toBeNull();
    expect(parseSchedule('70 9 * * *')).toBeNull();
    expect(parseSchedule('0 9 * * 9')).toBeNull();
    expect(parseSchedule('')).toBeNull();
    expect(parseSchedule(undefined)).toBeNull();
  });
});

describe('прежние формы продолжают работать', () => {
  it('словесные и краткие', () => {
    expect(parseSchedule('every 5 minutes')).toEqual(interval(5 * MIN));
    expect(parseSchedule('every 2 hours')).toEqual(interval(2 * HOUR));
    expect(parseSchedule('15m')).toEqual(interval(15 * MIN));
    expect(parseSchedule('2h')).toEqual(interval(2 * HOUR));
    expect(parseSchedule('1d')).toEqual(interval(DAY));
  });

  it('чаще раза в минуту не бывает', () => {
    expect(parseSchedule('0m')).toBeNull();          // ноль — не интервал
    expect(parseSchedule('every 1 minute')).toEqual(interval(MIN));
  });
});

// Расписание считается в поясе аккаунта. Тесты идут в UTC, чтобы «девять утра»
// в проверке и «девять утра» в движке значили одно и то же независимо от того,
// где запущен прогон.
const TZ = 'UTC';

/** Момент времени по «местным» (для TZ) дате и времени. */
const at = (y: number, m: number, d: number, h: number, min = 0): Date =>
  new Date(Date.UTC(y, m - 1, d, h, min, 0, 0));

describe('срок запуска', () => {
  const created = at(2030, 5, 6, 15, 0); // понедельник, 15:00

  it('интервал: ни разу не запускался — запускаем сейчас', () => {
    const spec = interval(HOUR);
    expect(isDue(spec, { lastRunAt: null, createdAt: created }, at(2030, 5, 6, 15, 1), TZ)).toBe(true);
  });

  it('интервал: ждём, пока пройдёт N', () => {
    const spec = interval(HOUR);
    const state = { lastRunAt: at(2030, 5, 6, 15, 0), createdAt: created };
    expect(isDue(spec, state, at(2030, 5, 6, 15, 59), TZ)).toBe(false);
    expect(isDue(spec, state, at(2030, 5, 6, 16, 0), TZ)).toBe(true);
  });

  it('время суток: не срабатывает задним числом сразу после создания', () => {
    // Заведён в 15:00 с расписанием «каждый день в 9:00»: девять утра сегодня
    // уже прошло, но запускать за прошедшее время нельзя.
    const spec = parseSchedule('0 9 * * *')!;
    const state = { lastRunAt: null, createdAt: created };
    expect(isDue(spec, state, at(2030, 5, 6, 15, 1), TZ)).toBe(false);
    expect(isDue(spec, state, at(2030, 5, 6, 23, 59), TZ)).toBe(false);
    // Назавтра в девять — срок наступил.
    expect(isDue(spec, state, at(2030, 5, 7, 9, 0), TZ)).toBe(true);
  });

  it('время суток: один раз в день, а не каждый тик', () => {
    const spec = parseSchedule('0 9 * * *')!;
    const state = { lastRunAt: at(2030, 5, 7, 9, 0), createdAt: created };
    expect(isDue(spec, state, at(2030, 5, 7, 9, 1), TZ)).toBe(false);
    expect(isDue(spec, state, at(2030, 5, 7, 23, 59), TZ)).toBe(false);
    expect(isDue(spec, state, at(2030, 5, 8, 9, 0), TZ)).toBe(true);
  });

  it('пропущенный тик не теряет запуск', () => {
    // Сервер молчал до 9:40 — расписание всё равно отрабатывает, а не ждёт суток.
    const spec = parseSchedule('0 9 * * *')!;
    const state = { lastRunAt: at(2030, 5, 6, 9, 0), createdAt: created };
    expect(isDue(spec, state, at(2030, 5, 7, 9, 40), TZ)).toBe(true);
  });

  it('время суток считается в поясе аккаунта, а не сервера', () => {
    // «Каждый день в 9:00» у московской компании — это 06:00 UTC. Сервер живёт
    // в UTC, и без пояса такой воркфлоу срабатывал бы в полдень по Москве.
    const spec = parseSchedule('0 9 * * *')!;
    const state = {
      lastRunAt: new Date('2030-05-06T06:00:00Z'),
      createdAt: new Date('2030-05-01T00:00:00Z'),
    };
    const msk = 'Europe/Moscow';

    // 05:59 UTC 7 мая — в Москве 08:59, ещё рано.
    expect(isDue(spec, state, new Date('2030-05-07T05:59:00Z'), msk)).toBe(false);
    // 06:00 UTC — ровно девять утра в Москве.
    expect(isDue(spec, state, new Date('2030-05-07T06:00:00Z'), msk)).toBe(true);
    // А по UTC девять утра того же дня наступит только к 09:00Z: воркфлоу,
    // отработавший в 09:00Z шестого, в 06:00Z седьмого ещё ждёт.
    const utcState = {
      lastRunAt: new Date('2030-05-06T09:00:00Z'),
      createdAt: new Date('2030-05-01T00:00:00Z'),
    };
    expect(isDue(spec, utcState, new Date('2030-05-07T06:00:00Z'), 'UTC')).toBe(false);
    expect(isDue(spec, utcState, new Date('2030-05-07T09:00:00Z'), 'UTC')).toBe(true);
  });

  it('дни недели: в выходные не срабатывает', () => {
    const spec = parseSchedule('30 8 * * 1-5')!; // по будням в 8:30
    const state = { lastRunAt: at(2030, 5, 10, 8, 30), createdAt: created }; // пятница
    expect(isDue(spec, state, at(2030, 5, 11, 12, 0), TZ)).toBe(false); // суббота
    expect(isDue(spec, state, at(2030, 5, 12, 12, 0), TZ)).toBe(false); // воскресенье
    expect(isDue(spec, state, at(2030, 5, 13, 8, 30), TZ)).toBe(true);  // понедельник
  });
});
