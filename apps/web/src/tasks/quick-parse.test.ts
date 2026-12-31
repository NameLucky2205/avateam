import { describe, it, expect } from 'vitest';
import { parseQuickAdd } from './quick-parse';

// Fixed reference moment: Wednesday, 2026-06-24 10:00:00 local time.
const NOW = new Date(2026, 5, 24, 10, 0, 0, 0);

/**
 * Parse a `dueAt` ISO string back into local wall-clock components.
 * Keeps assertions timezone-independent: we built the ISO with a local offset,
 * so `new Date(iso)` yields the same wall-clock instant in the test runtime.
 */
function localParts(iso: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const d = new Date(iso);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes()
  };
}

describe('parseQuickAdd - relative days', () => {
  it('recognizes "завтра" as a plain YYYY-MM-DD date-only deadline (#328)', () => {
    // Arrange
    const input = 'Купить молоко завтра';

    // Act
    const result = parseQuickAdd(input, NOW);

    // Assert
    expect(result.title).toBe('Купить молоко');
    expect(result.dueAt).toBe('2026-06-25');
    expect(result.tokens).toContainEqual({ text: 'завтра', kind: 'date' });
  });

  it('recognizes "сегодня" as a plain YYYY-MM-DD date-only deadline (#328)', () => {
    // Arrange
    const input = 'Отчёт сегодня';

    // Act
    const result = parseQuickAdd(input, NOW);

    // Assert
    expect(result.title).toBe('Отчёт');
    expect(result.dueAt).toBe('2026-06-24');
  });

  it('recognizes "послезавтра" as a plain YYYY-MM-DD date-only deadline (#328)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Встреча послезавтра', NOW);

    // Assert
    expect(result.title).toBe('Встреча');
    expect(result.dueAt).toBe('2026-06-26');
  });

  it('recognizes "вчера" (past date allowed) as plain YYYY-MM-DD', () => {
    // Arrange & Act
    const result = parseQuickAdd('Заметка вчера', NOW);

    // Assert
    expect(result.title).toBe('Заметка');
    expect(result.dueAt).toBe('2026-06-23');
  });
});

describe('parseQuickAdd - weekdays', () => {
  it('"в пятницу" picks the nearest upcoming Friday as plain YYYY-MM-DD', () => {
    // Arrange & Act (Wed 24 -> Fri 26)
    const result = parseQuickAdd('Демо в пятницу', NOW);

    // Assert
    expect(result.title).toBe('Демо');
    expect(result.dueAt).toBe('2026-06-26');
  });

  it('"в среду" rolls to next week when today is that weekday', () => {
    // Arrange & Act (today is Wed 24 -> nearest future Wed is 1 (next week))
    const result = parseQuickAdd('Планёрка в среду', NOW);

    // Assert
    expect(result.title).toBe('Планёрка');
    expect(result.dueAt).toBe('2026-07-01');
  });

  it('"следующий понедельник" is a week beyond the nearest Monday', () => {
    // Arrange & Act (nearest Mon = 29 Jun; next = 6 Jul)
    const result = parseQuickAdd('Ретро следующий понедельник', NOW);

    // Assert
    expect(result.title).toBe('Ретро');
    expect(result.dueAt).toBe('2026-07-06');
  });

  it('"след вторник" (short form) is a week beyond the nearest Tuesday', () => {
    // Arrange & Act (nearest Tue = 30 Jun; next = 7 Jul)
    const result = parseQuickAdd('Звонок след вторник', NOW);

    // Assert
    expect(result.title).toBe('Звонок');
    expect(result.dueAt).toBe('2026-07-07');
  });

  it('"во вторник" parses cleanly without leaving dangling "во" in the title', () => {
    // Wed 24 -> nearest Tue = 30 Jun
    const result = parseQuickAdd('Созвон во вторник', NOW);

    expect(result.title).toBe('Созвон');
    expect(result.dueAt).toBe('2026-06-30');
  });

  it('"в следующую пятницу" parses cleanly without leaving dangling "в" in the title', () => {
    // Wed 24 -> nearest Fri = 26 Jun; next Fri = 3 Jul
    const result = parseQuickAdd('Демо в следующую пятницу', NOW);

    expect(result.title).toBe('Демо');
    expect(result.dueAt).toBe('2026-07-03');
  });
});

describe('parseQuickAdd - parts of day', () => {
  it('"утром" sets 09:00; rolls to tomorrow because 09:00 already passed', () => {
    // Arrange & Act (now is 10:00, so 09:00 today is in the past -> tomorrow)
    const result = parseQuickAdd('Пробежка утром', NOW);

    // Assert
    expect(result.title).toBe('Пробежка');
    const parts = localParts(result.dueAt as string);
    expect(parts.day).toBe(25);
    expect(parts.hour).toBe(9);
    expect(parts.minute).toBe(0);
    expect(result.tokens).toContainEqual({ text: 'утром', kind: 'time' });
  });

  it('"вечером" sets 18:00; "завтра вечером" combines date + time', () => {
    // Arrange & Act
    const result = parseQuickAdd('Ужин завтра вечером', NOW);

    // Assert
    expect(result.title).toBe('Ужин');
    const parts = localParts(result.dueAt as string);
    expect(parts.day).toBe(25);
    expect(parts.hour).toBe(18);
  });

  it('"в обед" sets 13:00', () => {
    // Arrange & Act
    const result = parseQuickAdd('Перерыв в обед', NOW);

    // Assert
    expect(result.title).toBe('Перерыв');
    expect(localParts(result.dueAt as string).hour).toBe(13);
  });

  it('"днём" sets 14:00', () => {
    // Arrange & Act
    const result = parseQuickAdd('Звонок днём', NOW);

    // Assert
    expect(localParts(result.dueAt as string).hour).toBe(14);
  });
});

describe('parseQuickAdd - explicit time', () => {
  it('"в 18:00" with no date uses today (time still ahead)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Созвон в 18:00', NOW);

    // Assert
    expect(result.title).toBe('Созвон');
    const parts = localParts(result.dueAt as string);
    expect(parts.day).toBe(24);
    expect(parts.hour).toBe(18);
    expect(parts.minute).toBe(0);
  });

  it('"в 9" with no date rolls to tomorrow because 09:00 already passed', () => {
    // Arrange & Act (now is 10:00, so 09:00 is in the past)
    const result = parseQuickAdd('Зарядка в 9', NOW);

    // Assert
    expect(result.title).toBe('Зарядка');
    const parts = localParts(result.dueAt as string);
    expect(parts.day).toBe(25);
    expect(parts.hour).toBe(9);
    expect(parts.minute).toBe(0);
  });

  it('dotted "18.30" is NOT misparsed as time (colon ":" is required)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Митинг 18.30', NOW);

    // Assert
    expect(result.title).toBe('Митинг 18.30');
    expect(result.dueAt).toBeNull();
    expect(result.tokens).toEqual([]);
  });

  it('bare "18:00" without "в" is recognized', () => {
    // Arrange & Act
    const result = parseQuickAdd('Дедлайн 18:00', NOW);

    // Assert
    expect(result.title).toBe('Дедлайн');
    expect(localParts(result.dueAt as string).hour).toBe(18);
  });
});

describe('parseQuickAdd - relative offsets', () => {
  it('"через 2 часа" adds two hours to now', () => {
    // Arrange & Act (10:00 -> 12:00 same day)
    const result = parseQuickAdd('Перезвонить через 2 часа', NOW);

    // Assert
    expect(result.title).toBe('Перезвонить');
    const parts = localParts(result.dueAt as string);
    expect(parts.day).toBe(24);
    expect(parts.hour).toBe(12);
    expect(parts.minute).toBe(0);
  });

  it('"через 30 минут" adds thirty minutes', () => {
    // Arrange & Act (10:00 -> 10:30)
    const result = parseQuickAdd('Напомнить через 30 минут', NOW);

    // Assert
    expect(result.title).toBe('Напомнить');
    const parts = localParts(result.dueAt as string);
    expect(parts.hour).toBe(10);
    expect(parts.minute).toBe(30);
  });

  it('"через 3 дня" adds three days', () => {
    // Arrange & Act (24 -> 27)
    const result = parseQuickAdd('Проверить через 3 дня', NOW);

    // Assert
    expect(result.title).toBe('Проверить');
    expect(localParts(result.dueAt as string).day).toBe(27);
  });

  it('"через неделю" adds seven days', () => {
    // Arrange & Act (24 -> 1 Jul)
    const result = parseQuickAdd('Ревью через неделю', NOW);

    // Assert
    expect(result.title).toBe('Ревью');
    expect(localParts(result.dueAt as string).day).toBe(1);
    expect(localParts(result.dueAt as string).month).toBe(7);
  });
});

describe('parseQuickAdd - numeric dates', () => {
  it('"DD.MM" uses the current year as plain YYYY-MM-DD (never 00:00 or 12:00 UTC)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Платёж 15.08', NOW);

    // Assert
    expect(result.title).toBe('Платёж');
    expect(result.dueAt).toBe('2026-08-15');
  });

  it('"DD.MM.YYYY" without time returns plain YYYY-MM-DD and is never misparsed as time', () => {
    const result = parseQuickAdd('QA-TEST 12.12.2026 без времени', NOW);
    expect(result.title).toBe('QA-TEST без времени');
    expect(result.dueAt).toBe('2026-12-12');
    expect(result.tokens).toEqual([{ text: '12.12.2026', kind: 'date' }]);
  });

  it('"QA-TEST 11.12 без времени" returns plain YYYY-MM-DD without time', () => {
    const dec11 = new Date(2026, 11, 11, 10, 0, 0, 0);
    const result = parseQuickAdd('QA-TEST 11.12 без времени', dec11);
    expect(result.title).toBe('QA-TEST без времени');
    expect(result.dueAt).toBe('2026-12-11');
    expect(result.tokens).toEqual([{ text: '11.12', kind: 'date' }]);
  });

  it('"QA-TEST 11.12 без времени 12.12.2026" prefers full DD.MM.YYYY and NEVER parses 12.12 as time 12:12', () => {
    const dec11 = new Date(2026, 11, 11, 10, 0, 0, 0);
    const result = parseQuickAdd('QA-TEST 11.12 без времени 12.12.2026', dec11);
    expect(result.title).toBe('QA-TEST 11.12 без времени');
    expect(result.dueAt).toBe('2026-12-12');
    expect(result.tokens).toEqual([{ text: '12.12.2026', kind: 'date' }]);
  });

  it('second date in title is never torn apart by time regex ("Задача 11.12.2026 и 12.12.2026")', () => {
    const dec11 = new Date(2026, 11, 11, 10, 0, 0, 0);
    const result = parseQuickAdd('Задача 11.12.2026 и 12.12.2026', dec11);
    expect(result.title).toBe('Задача и 12.12.2026');
    expect(result.dueAt).toBe('2026-12-11');
    expect(result.tokens).toEqual([{ text: '11.12.2026', kind: 'date' }]);
  });

  it('dotted version like 1.2.3 does not block "завтра"', () => {
    const result = parseQuickAdd('Релиз 1.2.3 завтра', NOW);
    expect(result.title).toBe('Релиз 1.2.3');
    expect(result.dueAt).toBe('2026-06-25');
  });

  it('"DD.MM.YYYY HH:MM" parses full date and time', () => {
    // Arrange & Act
    const result = parseQuickAdd('Релиз 03.09.2027 14:30', NOW);

    // Assert
    expect(result.title).toBe('Релиз');
    expect(localParts(result.dueAt as string)).toEqual({
      year: 2027,
      month: 9,
      day: 3,
      hour: 14,
      minute: 30
    });
  });
});

describe('parseQuickAdd - priority', () => {
  it('"!важно" maps to high priority (1)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Срочная задача !важно', NOW);

    // Assert
    expect(result.title).toBe('Срочная задача');
    expect(result.priority).toBe(1);
    expect(result.tokens).toContainEqual({ text: '!важно', kind: 'priority' });
  });

  it('lone "!" maps to high priority (1)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Позвонить !', NOW);

    // Assert
    expect(result.title).toBe('Позвонить');
    expect(result.priority).toBe(1);
  });

  it('"!!" maps to medium priority (2)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Задача !!', NOW);

    // Assert
    expect(result.title).toBe('Задача');
    expect(result.priority).toBe(2);
  });

  it('"!!!" maps to high priority (1)', () => {
    // Arrange & Act
    const result = parseQuickAdd('Задача !!!', NOW);

    // Assert
    expect(result.priority).toBe(1);
  });
});

describe('parseQuickAdd - tags', () => {
  it('recognizes a single Cyrillic tag', () => {
    // Arrange & Act
    const result = parseQuickAdd('Позвонить маме #семья', NOW);

    // Assert
    expect(result.title).toBe('Позвонить маме');
    expect(result.tags).toEqual(['семья']);
    expect(result.tokens).toContainEqual({ text: '#семья', kind: 'tag' });
  });

  it('recognizes multiple tags in order of appearance', () => {
    // Arrange & Act
    const result = parseQuickAdd('Багфикс #work #urgent_2', NOW);

    // Assert
    expect(result.title).toBe('Багфикс');
    expect(result.tags).toEqual(['work', 'urgent_2']);
  });

  it('keeps hyphenated tags intact without leaving a tail in the title (#615)', () => {
    const res = parseQuickAdd('Проверить релиз завтра 15:00 #QA-TEST !важно', NOW);
    expect(res.title).toBe('Проверить релиз');
    expect(res.tags).toEqual(['QA-TEST']);
    expect(res.priority).toBe(1);
    expect(localParts(res.dueAt as string)).toMatchObject({ year: 2026, month: 6, day: 25, hour: 15, minute: 0 });

    const multi = parseQuickAdd('Исправить #bug-fix и #срочно-проверка-2', NOW);
    expect(multi.title).toBe('Исправить и');
    expect(multi.tags).toEqual(['bug-fix', 'срочно-проверка-2']);

    const start = parseQuickAdd('#QA-TEST', NOW);
    expect(start.title).toBe('');
    expect(start.tags).toEqual(['QA-TEST']);

    const invalid = parseQuickAdd('Задача #- #-test #tail-', NOW);
    expect(invalid.tags).toEqual([]);
    expect(invalid.title).toBe('Задача #- #-test #tail-');
  });

  it('does not strip URL fragments or mid-word # as tags (#697)', () => {
    const urlOnly = parseQuickAdd('QA-TEST открыть https://example.com/#docs', NOW);
    expect(urlOnly.title).toBe('QA-TEST открыть https://example.com/#docs');
    expect(urlOnly.tags).toEqual([]);
    expect(urlOnly.dueAt).toBeNull();

    const urlAndTag = parseQuickAdd('Открыть https://example.com/page?a=1#section-2 #work', NOW);
    expect(urlAndTag.title).toBe('Открыть https://example.com/page?a=1#section-2');
    expect(urlAndTag.tags).toEqual(['work']);

    const midWord = parseQuickAdd('Обновить C#dev и foo#bar #real-tag', NOW);
    expect(midWord.title).toBe('Обновить C#dev и foo#bar');
    expect(midWord.tags).toEqual(['real-tag']);
  });

  it('treats #завтра and #вечером as tags rather than dates/times without leaving dangling # (#698)', () => {
    const tomorrowTag = parseQuickAdd('QA-TEST проверить #завтра', NOW);
    expect(tomorrowTag.title).toBe('QA-TEST проверить');
    expect(tomorrowTag.tags).toEqual(['завтра']);
    expect(tomorrowTag.dueAt).toBeNull();
    expect(tomorrowTag.tokens).toEqual([{ text: '#завтра', kind: 'tag' }]);

    const eveningTag = parseQuickAdd('QA-TEST проверить #вечером', NOW);
    expect(eveningTag.title).toBe('QA-TEST проверить');
    expect(eveningTag.tags).toEqual(['вечером']);
    expect(eveningTag.dueAt).toBeNull();
    expect(eveningTag.tokens).toEqual([{ text: '#вечером', kind: 'tag' }]);

    const shortEveningTag = parseQuickAdd('QA-TEST проверить #вечер', NOW);
    expect(shortEveningTag.title).toBe('QA-TEST проверить');
    expect(shortEveningTag.tags).toEqual(['вечер']);
    expect(shortEveningTag.dueAt).toBeNull();

    const both = parseQuickAdd('QA-TEST проверить #завтра завтра в 18:00', NOW);
    expect(both.title).toBe('QA-TEST проверить');
    expect(both.tags).toEqual(['завтра']);
    expect(localParts(both.dueAt as string)).toMatchObject({ year: 2026, month: 6, day: 25, hour: 18, minute: 0 });

    const urlDayAnchor = parseQuickAdd('QA-TEST открыть https://example.com/#завтра', NOW);
    expect(urlDayAnchor.title).toBe('QA-TEST открыть https://example.com/#завтра');
    expect(urlDayAnchor.tags).toEqual([]);
    expect(urlDayAnchor.dueAt).toBeNull();
  });
});

describe('parseQuickAdd - combinations and edge cases', () => {
  it('combines date + time + tag + priority (showcase case)', () => {
    // Arrange
    const input = 'Позвонить маме завтра в 18:00 #семья !важно';

    // Act
    const result = parseQuickAdd(input, NOW);

    // Assert
    expect(result.title).toBe('Позвонить маме');
    expect(result.priority).toBe(1);
    expect(result.tags).toEqual(['семья']);
    const parts = localParts(result.dueAt as string);
    expect(parts.day).toBe(25);
    expect(parts.hour).toBe(18);
    expect(parts.minute).toBe(0);
  });

  it('full numeric date DD.MM.YYYY wins over relative-day tokens when both present', () => {
    // Arrange & Act (full DD.MM.YYYY has priority over "завтра")
    const result = parseQuickAdd('Дело 15.08.2026 завтра', NOW);

    // Assert: 15.08.2026 is used; the leftover "завтра" stays in title as plain YYYY-MM-DD.
    expect(result.dueAt).toBe('2026-08-15');
    expect(result.title).toBe('Дело завтра');
  });

  it('relative-day token wins over short DD.MM prefix in title (GitLab #328)', () => {
    const dec11 = new Date(2026, 11, 11, 10, 0, 0, 0);

    const noTime = parseQuickAdd('QA-TEST 11.12 без времени завтра', dec11);
    expect(noTime.title).toBe('QA-TEST 11.12 без времени');
    expect(noTime.dueAt).toBe('2026-12-12');
    expect(noTime.tokens).toEqual([{ text: 'завтра', kind: 'date' }]);

    const withTime = parseQuickAdd('QA-TEST 11.12 завтра 21:00', dec11);
    expect(withTime.title).toBe('QA-TEST 11.12');
    const parts = localParts(withTime.dueAt as string);
    expect(parts).toMatchObject({ year: 2026, month: 12, day: 12, hour: 21, minute: 0 });
  });

  it('returns the trimmed original string when nothing is recognized', () => {
    // Arrange & Act
    const result = parseQuickAdd('  Просто текст без меток  ', NOW);

    // Assert
    expect(result.title).toBe('Просто текст без меток');
    expect(result.dueAt).toBeNull();
    expect(result.priority).toBeNull();
    expect(result.tags).toEqual([]);
    expect(result.tokens).toEqual([]);
  });

  it('handles an empty string', () => {
    // Arrange & Act
    const result = parseQuickAdd('', NOW);

    // Assert
    expect(result.title).toBe('');
    expect(result.dueAt).toBeNull();
    expect(result.priority).toBeNull();
    expect(result.tags).toEqual([]);
    expect(result.tokens).toEqual([]);
  });

  it('handles a tag-only input', () => {
    // Arrange & Act
    const result = parseQuickAdd('#inbox', NOW);

    // Assert
    expect(result.title).toBe('');
    expect(result.tags).toEqual(['inbox']);
    expect(result.dueAt).toBeNull();
    expect(result.priority).toBeNull();
  });

  it('handles a time-only input', () => {
    // Arrange & Act
    const result = parseQuickAdd('в 18:00', NOW);

    // Assert
    expect(result.title).toBe('');
    const parts = localParts(result.dueAt as string);
    expect(parts.hour).toBe(18);
  });

  it('cleans up extra whitespace left after removing tokens', () => {
    // Arrange & Act
    const result = parseQuickAdd('Сделать   завтра   отчёт', NOW);

    // Assert
    expect(result.title).toBe('Сделать отчёт');
  });
});
