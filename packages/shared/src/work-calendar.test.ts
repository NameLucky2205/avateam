import { describe, expect, it } from 'vitest';
import { addWorkingDays, isWorkingDay, workingDaysInYear } from './work-calendar';

describe('производственный календарь РФ', () => {
  it('число рабочих дней совпадает с официальным календарём пятидневки', () => {
    expect(workingDaysInYear(2024)).toBe(248);
    expect(workingDaysInYear(2025)).toBe(247);
    expect(workingDaysInYear(2026)).toBe(247);
    expect(workingDaysInYear(2027)).toBe(247);
  });

  it('праздники и переносы — выходные, рабочие субботы — рабочие', () => {
    expect(isWorkingDay('2026-01-09')).toBe(false); // перенос с 3 января
    expect(isWorkingDay('2026-01-12')).toBe(true);
    expect(isWorkingDay('2026-03-09')).toBe(false); // 8 марта в воскресенье
    expect(isWorkingDay('2026-12-31')).toBe(false); // перенос с 4 января
    expect(isWorkingDay('2025-11-01')).toBe(true); // рабочая суббота
    expect(isWorkingDay('2024-12-28')).toBe(true);
    expect(isWorkingDay('2027-02-20')).toBe(true);
    expect(isWorkingDay('2027-02-22')).toBe(false);
    expect(isWorkingDay('2026-10-17')).toBe(false); // обычная суббота
    expect(isWorkingDay('2026-10-16')).toBe(true);
  });

  it('год вне таблицы — по ТК: праздник в выходной сдвигается на будний, январские нет', () => {
    // 2028: 23 февраля — среда, 8 марта — среда, 1 мая — понедельник,
    // 9 мая — вторник, 12 июня — понедельник, 4 ноября — суббота → 6 ноября.
    expect(isWorkingDay('2028-02-23')).toBe(false);
    expect(isWorkingDay('2028-11-06')).toBe(false);
    expect(isWorkingDay('2028-11-07')).toBe(true);
    expect(isWorkingDay('2028-01-10')).toBe(true); // январские в выходной не переносятся
  });

  it('addWorkingDays: сам день счёта не считается', () => {
    expect(addWorkingDays('2026-10-16', 5)).toBe('2026-10-23'); // пт → пт
    expect(addWorkingDays('2026-10-12', 5)).toBe('2026-10-19'); // пн → пн
    expect(addWorkingDays('2026-10-17', 1)).toBe('2026-10-19'); // счёт в субботу
    expect(addWorkingDays('2026-10-16', 0)).toBe('2026-10-16');
  });

  it('addWorkingDays перескакивает праздники и переносы', () => {
    // 29.12.2025 (пн): 30.12 — 1, 31.12 — выходной, 1–11.01 — каникулы, 12.01 — 2 … 15.01 — 5.
    expect(addWorkingDays('2025-12-29', 5)).toBe('2026-01-15');
    // 30.04.2026 (чт): 1–3 мая выходные, 4–8 мая — пять рабочих дней.
    expect(addWorkingDays('2026-04-30', 5)).toBe('2026-05-08');
    // 31.10.2025 (пт): 1.11 — рабочая суббота, 3–4.11 выходные, 5,6,7,10.11.
    expect(addWorkingDays('2025-10-31', 5)).toBe('2025-11-10');
  });

  it('мусорный ввод — ошибка, а не тихо неверная дата', () => {
    expect(() => addWorkingDays('16.10.2026', 5)).toThrow();
    expect(() => addWorkingDays('2026-02-30', 5)).toThrow();
    expect(() => addWorkingDays('2026-10-16', -1)).toThrow();
    expect(() => addWorkingDays('2026-10-16', 1.5)).toThrow();
  });

  /**
   * Жучок №221: срок считается тысячам счетов на каждый запрос входного экрана,
   * поэтому готовые сроки запоминаются. Запомненный ответ обязан совпадать с
   * обходом календаря по дням, а мусор — падать и после удачных вызовов.
   */
  it('запомненный срок совпадает с подсчётом по дням, мусор по-прежнему ошибка', () => {
    const naive = (date: string, days: number): string => {
      let t = Date.parse(`${date}T00:00:00Z`);
      for (let left = days; left > 0;) {
        t += 86_400_000;
        if (isWorkingDay(new Date(t).toISOString().slice(0, 10))) left -= 1;
      }
      return new Date(t).toISOString().slice(0, 10);
    };
    for (let t = Date.UTC(2025, 11, 1); t <= Date.UTC(2027, 0, 31); t += 86_400_000) {
      const date = new Date(t).toISOString().slice(0, 10);
      for (const days of [0, 1, 5, 10]) {
        const first = addWorkingDays(date, days);
        expect(first).toBe(naive(date, days));
        expect(addWorkingDays(date, days)).toBe(first);
      }
    }
    expect(() => addWorkingDays('2026-10-16', 1.5)).toThrow();
    expect(() => addWorkingDays('2026-02-30', 5)).toThrow();
  });
});
