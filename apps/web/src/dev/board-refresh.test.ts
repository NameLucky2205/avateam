import { describe, expect, test } from 'vitest';
import { boardNeedsSummary, boardPolls, createRefreshGuard, createRefreshThrottle } from './board-refresh';

// GitLab #108: фоновая перечитка доски не затирает свой перенос.
describe('сторож фоновой перечитки доски', () => {
  test('без своих правок ответ годится', () => {
    const g = createRefreshGuard();
    const m = g.mark();
    expect(g.idle()).toBe(true);
    expect(g.fresh(m)).toBe(true);
  });

  test('пока идёт свой перенос — перечитку не начинаем и её ответ не применяем', () => {
    const g = createRefreshGuard();
    const m = g.mark();
    g.begin();
    expect(g.idle()).toBe(false);
    expect(g.fresh(m)).toBe(false);
  });

  test('перенос начался и закончился, пока перечитка была в сети, — её ответ устарел', () => {
    const g = createRefreshGuard();
    const m = g.mark();
    g.begin();
    g.end();
    expect(g.idle()).toBe(true);
    expect(g.fresh(m)).toBe(false);
    expect(g.fresh(g.mark())).toBe(true);
  });

  test('лишний end не уводит счётчик в минус', () => {
    const g = createRefreshGuard();
    g.end();
    g.begin();
    expect(g.idle()).toBe(false);
    g.end();
    expect(g.idle()).toBe(true);
  });
});

// Аудит 22.10.2026: сводка и опрос — только там, где они нужны.
describe('сводка и опрос доски', () => {
  test('сводку спрашивают у спринта и у закрытой доски, у обычной — нет', () => {
    expect(boardNeedsSummary({ kind: 'sprint', closedAt: null })).toBe(true);
    expect(boardNeedsSummary({ kind: 'standard', closedAt: '2026-10-21T02:00:00.000Z' })).toBe(true);
    expect(boardNeedsSummary({ kind: 'standard', closedAt: null })).toBe(false);
    expect(boardNeedsSummary(null)).toBe(false);
  });

  test('закрытую доску не опрашивают', () => {
    expect(boardPolls({ kind: 'sprint', closedAt: '2026-10-21T02:00:00.000Z' })).toBe(false);
    expect(boardPolls({ kind: 'sprint', closedAt: null })).toBe(true);
    expect(boardPolls(undefined)).toBe(false);
  });

  test('перечитка не внахлёст и не чаще промежутка', () => {
    let t = 1_000;
    const throttle = createRefreshThrottle(15_000, () => t);
    expect(throttle.take()).toBe(true);
    // Пока первая в сети — вторая не уходит, даже когда промежуток прошёл.
    t += 20_000;
    expect(throttle.take()).toBe(false);
    throttle.done();
    expect(throttle.take()).toBe(true);
    throttle.done();
    // Фокус окна сразу после возврата на вкладку — та же перечитка.
    t += 1_000;
    expect(throttle.take()).toBe(false);
  });
});
