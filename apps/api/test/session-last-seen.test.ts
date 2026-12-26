import { describe, expect, it } from 'vitest';
import { LAST_SEEN_THROTTLE_MS, lastSeenIsStale } from '../src/auth/sessions.js';

// last_seen_at пишется не чаще раза в минуту (перенос 13326dd4 из origin/main):
// пачка параллельных запросов одного человека больше не встаёт в очередь на
// блокировке строки сессии.
describe('троттлинг sessions.last_seen_at', () => {
  const now = Date.parse('2026-10-21T10:00:00Z');

  it('свежая отметка не переписывается', () => {
    expect(lastSeenIsStale(new Date(now - 5_000), now)).toBe(false);
    expect(lastSeenIsStale(new Date(now - LAST_SEEN_THROTTLE_MS + 1), now)).toBe(false);
  });

  it('отметка старше минуты обновляется', () => {
    expect(lastSeenIsStale(new Date(now - LAST_SEEN_THROTTLE_MS), now)).toBe(true);
    expect(lastSeenIsStale('2026-10-21T09:00:00Z', now)).toBe(true);
  });

  it('пустая или битая отметка обновляется', () => {
    expect(lastSeenIsStale(null, now)).toBe(true);
    expect(lastSeenIsStale('не дата', now)).toBe(true);
  });
});
