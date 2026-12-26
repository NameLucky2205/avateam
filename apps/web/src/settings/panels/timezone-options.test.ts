import { describe, expect, it } from 'vitest';
import { filterTimezones, timezoneLabel } from './timezone-options';

describe('поиск часового пояса по городу', () => {
  const zones = ['Europe/Moscow', 'Asia/Yakutsk', 'America/New_York', 'Europe/Paris'];
  it('находит русский город и города с тем же поясом', () => {
    expect(filterTimezones(zones, 'якутск')).toEqual(['Asia/Yakutsk']);
    expect(filterTimezones(zones, 'Санкт-Петербург')).toEqual(['Europe/Moscow']);
  });
  it('сохраняет поиск по IANA-коду и английскому названию с пробелом', () => {
    expect(filterTimezones(zones, 'new york')).toEqual(['America/New_York']);
    expect(filterTimezones(zones, 'Europe/Paris')).toEqual(['Europe/Paris']);
  });
  it('выводит фактическое смещение и ищет по городу вместе с UTC', () => {
    expect(timezoneLabel('Asia/Yakutsk')).toContain('UTC+09:00');
    expect(timezoneLabel('UTC')).toContain('UTC+00:00');
    expect(timezoneLabel('Asia/Kolkata')).toContain('UTC+05:30');
    expect(filterTimezones(zones, 'Москва UTC+03')).toEqual(['Europe/Moscow']);
    expect(timezoneLabel('Unknown/Zone')).toBe('Unknown/Zone');
  });
  it('показывает подпись города и все пояса при пустом запросе', () => {
    expect(timezoneLabel('Asia/Yakutsk')).toContain('Якутск');
    expect(filterTimezones(zones, ' ')).toEqual(zones);
  });
});
