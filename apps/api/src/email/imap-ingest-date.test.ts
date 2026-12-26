import { describe, it, expect } from 'vitest';
import { formatSinceDate } from './imap-ingest.js';

// Аудит почты 16.10.2026, M9: «почта не забирается с 21.09, 14:05» — без года и
// по поясу сервера (UTC), через полгода такое читается как вчерашнее.
describe('formatSinceDate', () => {
  it('дата с годом и в поясе владельца ящика', () => {
    const at = new Date('2026-09-21T11:05:00Z');
    expect(formatSinceDate(at, 'Europe/Moscow')).toBe('21.09.2026, 14:05');
    expect(formatSinceDate(at, 'Asia/Vladivostok')).toBe('21.09.2026, 21:05');
  });
});
