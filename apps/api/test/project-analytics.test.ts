// Недельная шкала аналитики проектов.
//
// Ошибка здесь тихая и обидная: сдвиг на день перекладывает события в соседнюю
// неделю, и график «создано/закрыто» врёт, не падая. Особенно на границах —
// воскресенье и понедельник, — где легко получить неделю вперёд.
import { describe, it, expect } from 'vitest';
import { weekKeys } from '../src/dev/project-analytics.js';

/** Понедельник 7 сентября 2026, среда 9-го, воскресенье 13-го. */
const MONDAY = new Date(Date.UTC(2026, 8, 7, 10, 0, 0));
const WEDNESDAY = new Date(Date.UTC(2026, 8, 9, 23, 30, 0));
const SUNDAY = new Date(Date.UTC(2026, 8, 13, 22, 0, 0));

describe('weekKeys', () => {
  it('отдаёт запрошенное число недель, старые слева', () => {
    const keys = weekKeys(4, WEDNESDAY);

    expect(keys).toEqual(['2026-08-17', '2026-08-24', '2026-08-31', '2026-09-07']);
  });

  it('последняя неделя — понедельник текущей, а не сегодняшний день', () => {
    expect(weekKeys(1, WEDNESDAY)).toEqual(['2026-09-07']);
  });

  it('в понедельник текущая неделя — сам этот понедельник', () => {
    // Граница: сдвиг на 7 дней здесь дал бы неделю назад.
    expect(weekKeys(1, MONDAY)).toEqual(['2026-09-07']);
  });

  it('в воскресенье неделя ещё та же — по ISO неделя кончается воскресеньем', () => {
    expect(weekKeys(1, SUNDAY)).toEqual(['2026-09-07']);
  });

  it('соседние ключи отстоят ровно на семь дней', () => {
    const keys = weekKeys(12, SUNDAY);

    const gaps = keys.slice(1).map((k, i) => (Date.parse(k) - Date.parse(keys[i]!)) / 86_400_000);
    expect(new Set(gaps)).toEqual(new Set([7]));
    expect(keys).toHaveLength(12);
  });

  it('все ключи — понедельники', () => {
    const days = weekKeys(9, WEDNESDAY).map((k) => new Date(`${k}T00:00:00Z`).getUTCDay());

    expect(new Set(days)).toEqual(new Set([1]));
  });
});
