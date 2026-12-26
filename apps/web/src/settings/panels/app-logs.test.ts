import { describe, it, expect } from 'vitest';
import { EMPTY_FILTERS, buildLogsQuery, formatLogTime, hasDetails, levelView } from './app-logs';

describe('formatLogTime', () => {
  it('всегда с годом и секундами', () => {
    const iso = new Date(2026, 9, 6, 9, 5, 7).toISOString();
    expect(formatLogTime(iso)).toBe('06.10.2026 09:05:07');
  });

  it('мусор показывает как есть', () => {
    expect(formatLogTime('не дата')).toBe('не дата');
  });
});

describe('levelView', () => {
  it('подписи по уровням pino', () => {
    expect(levelView(60).label).toBe('Авария');
    expect(levelView(50).label).toBe('Ошибка');
    expect(levelView(40).label).toBe('Внимание');
    expect(levelView(30).label).toBe('Инфо');
    expect(levelView(20).label).toBe('Отладка');
  });
});

describe('buildLogsQuery', () => {
  it('пустые фильтры не передаёт', () => {
    expect(buildLogsQuery(EMPTY_FILTERS, null, 100)).toBe('limit=100');
  });

  it('период из местного времени — в ISO, текст обрезан, курсор передан', () => {
    const from = '2026-10-16T09:30';
    const query = new URLSearchParams(buildLogsQuery(
      { ...EMPTY_FILTERS, level: 'warn', module: 'mail', q: '  тайм-аут ', from }, 'abc', 50,
    ));
    expect(query.get('level')).toBe('warn');
    expect(query.get('module')).toBe('mail');
    expect(query.get('q')).toBe('тайм-аут');
    expect(query.get('from')).toBe(new Date(from).toISOString());
    expect(query.has('to')).toBe(false);
    expect(query.get('cursor')).toBe('abc');
  });
});

describe('hasDetails', () => {
  const base = { id: 1, ts: '', level: 30, module: null, msg: '', reqId: null, userId: null, accountId: null };
  it('нечего раскрывать — false', () => {
    expect(hasDetails({ ...base, err: null, extra: {} })).toBe(false);
    expect(hasDetails({ ...base, err: null, extra: { a: 1 } })).toBe(true);
  });
});
