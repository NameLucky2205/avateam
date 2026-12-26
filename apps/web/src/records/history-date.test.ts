import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyDayText } from './history-date';

describe('дата поля в истории карточки (GitLab #101)', () => {
  it('у поля-даты оба значения — днём без времени: «10.10.2026 → 31.12.2026»', () => {
    expect(historyDayText('2026-10-10', true)).toBe('10.10.2026');
    // Так карточка сохраняла дату до исправления: полдень UTC, в Якутске — 21:00.
    expect(historyDayText('2026-12-31T12:00:00.000Z', true)).toBe('31.12.2026');
  });

  it('день без времени узнаётся и у поля, тип которого неизвестен', () => {
    expect(historyDayText('2026-10-10', false)).toBe('10.10.2026');
  });

  it('момент со временем у не-даты не трогаем — его покажут датой и временем', () => {
    expect(historyDayText('2026-12-31T12:00:00.000Z', false)).toBeNull();
    expect(historyDayText(42, true)).toBeNull();
  });
});

describe('поле-дата в карточке хранит день, а не момент (GitLab #101)', () => {
  it('type=date сохраняется как YYYY-MM-DD, datetime — моментом', async () => {
    const { dateFieldInputValue } = await import('./record-detail');
    expect(dateFieldInputValue('date', '2026-12-31')).toBe('2026-12-31');
    expect(dateFieldInputValue('datetime', '2026-12-31')).toBe('2026-12-31T12:00:00.000Z');
    expect(dateFieldInputValue('date', '')).toBeNull();
  });

  it('день без времени показывается в поле как есть, без сдвига пояса', async () => {
    const { toDateInput } = await import('./record-detail');
    expect(toDateInput('2026-10-10')).toBe('2026-10-10');
  });

  it('dateOnlyInputValue отдаёт голую дату YYYY-MM-DD и отсекает промежуточные годы (#100, #328)', async () => {
    const { dateOnlyInputValue, isValidDateInput } = await import('./record-detail');
    expect(isValidDateInput('2026-12-31')).toBe(true);
    expect(isValidDateInput('0002-12-31')).toBe(false);
    expect(isValidDateInput('0026-12-31')).toBe(false);
    expect(isValidDateInput('2026-02-30')).toBe(false);
    expect(dateOnlyInputValue('2026-12-12')).toBe('2026-12-12');
    expect(dateOnlyInputValue('')).toBeNull();
    expect(dateOnlyInputValue('0026-12-12')).toBeNull();
  });
});

describe('«Старт» и «Срок» в истории — днём, если хранят «весь день» (GitLab #131)', () => {
  const savedTz = process.env.TZ;
  beforeAll(() => { process.env.TZ = 'Asia/Yakutsk'; });
  afterAll(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });

  it('полдень UTC, как сохраняет карточка, — «31.12.2026», а не «31.12.2026, 21:00»', async () => {
    const { systemDayText } = await import('./history-date');
    expect(systemDayText('startAt', '2026-12-31T12:00:00.000Z')).toBe('31.12.2026');
    expect(systemDayText('dueAt', '2026-12-31T12:00:00.000Z')).toBe('31.12.2026');
  });

  it('местные полночь и 23:59 — день по календарю Якутска, а не по UTC', async () => {
    const { systemDayText } = await import('./history-date');
    // 00:00 Якутска 31.12 — это 15:00 UTC 30.12.
    expect(systemDayText('dueAt', '2026-12-30T15:00:00.000Z')).toBe('31.12.2026');
    // 23:59 Якутска 31.12 — это 14:59 UTC 31.12.
    expect(systemDayText('dueAt', '2026-12-31T14:59:00.000Z')).toBe('31.12.2026');
  });

  it('настоящее время срока не прячем: его покажут датой и временем', async () => {
    const { systemDayText } = await import('./history-date');
    expect(systemDayText('dueAt', '2026-12-31T06:30:00.000Z')).toBeNull();
  });

  it('прочие ключи не трогаем — у них своё правило', async () => {
    const { systemDayText } = await import('./history-date');
    expect(systemDayText('reminderAt', '2026-12-31T12:00:00.000Z')).toBeNull();
    expect(systemDayText('startAt', null)).toBeNull();
  });
});
