import { describe, expect, it } from 'vitest';
import { DEFAULT_KEY_TTL, KEY_TTL_CHOICES, expiryClass, expiryLabel, formatKeyDate, ttlBody, ttlDateBounds } from './key-expiry';

// Срок ключа MCP в форме (№60679): бессрочного варианта нет, по умолчанию 90 дней.
describe('срок ключа в форме', () => {
  it('по умолчанию 90 дней, бессрочного варианта нет', () => {
    expect(DEFAULT_KEY_TTL).toBe('90');
    expect(KEY_TTL_CHOICES.map((c) => c.value)).toEqual(['30', '90', '180', '365', 'date']);
  });

  it('выбор превращается в тело запроса; дата без значения не отправляется', () => {
    expect(ttlBody('30', '')).toEqual({ ttlDays: 30 });
    expect(ttlBody('date', '2027-01-15')).toEqual({ expiresOn: '2027-01-15' });
    expect(ttlBody('date', '')).toBeNull();
  });

  it('поле даты — с завтрашнего дня и не дальше года', () => {
    const { min, max } = ttlDateBounds(new Date(2026, 9, 16, 12));
    expect(min).toBe('2026-10-17');
    expect(max).toBe('2027-10-16');
  });

  it('подпись срока — с годом, истёкший и истекающий подсвечены', () => {
    expect(formatKeyDate('2027-01-15T12:00:00.000Z')).toMatch(/2027/);
    expect(expiryLabel('2027-01-15T12:00:00.000Z', 'active')).toMatch(/^действует до .*2027$/);
    expect(expiryLabel('2026-10-01T12:00:00.000Z', 'expired')).toMatch(/^истёк /);
    expect(expiryClass('expired')).toContain('destructive');
    expect(expiryClass('expiring')).toContain('status-warning');
    expect(expiryClass('active')).toContain('muted');
  });
});
