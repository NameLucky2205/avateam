import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

const mocks = vi.hoisted(() => ({
  searchRecords: vi.fn(async () => ({ data: [], meta: { total: 0, page: 1, limit: 30 } })),
  searchWikiPages: vi.fn(async () => []),
  searchMeetings: vi.fn(async () => []),
  makeLimiterArgs: [] as Array<[number, number]>,
}));

vi.mock('../security/rate-limit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../security/rate-limit.js')>();
  return {
    ...actual,
    makeLimiter: (windowMs: number, max: number) => {
      mocks.makeLimiterArgs.push([windowMs, max]);
      return actual.makeLimiter(windowMs, max);
    },
  };
});
vi.mock('../auth/middleware.js', () => ({
  viewerOf: () => ({ userId: 5, role: 'owner', isStaff: true }),
}));
vi.mock('../search.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../search.js')>();
  return {
    ...actual,
    searchRecords: mocks.searchRecords,
  };
});
vi.mock('../dev/wiki-search.js', () => ({
  searchWikiPages: mocks.searchWikiPages,
}));
vi.mock('../calendar/model.js', () => ({
  searchMeetings: mocks.searchMeetings,
}));

const { contactsDadataRouter } = await import('./contacts-dadata-routes.js');

beforeEach(() => {
  mocks.searchRecords.mockClear();
  mocks.searchWikiPages.mockClear();
  mocks.searchMeetings.mockClear();
});

describe('GET /api/search guardrails (M-1)', () => {
  it('attaches makeLimiter rate limiter and caps query q to 200 characters', async () => {
    expect(mocks.makeLimiterArgs.length).toBeGreaterThanOrEqual(1);
    const [windowMs, max] = mocks.makeLimiterArgs[0]!;
    expect(windowMs).toBeGreaterThan(0);
    expect(max).toBeGreaterThan(0);

    const app = express();
    app.use('/api', contactsDadataRouter);

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    try {
      const rawQuery = `   ${'x'.repeat(350)}   `;
      const res = await fetch(`${base}/api/search?q=${encodeURIComponent(rawQuery)}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('ratelimit-limit')).toBe(String(max));

      const expected = 'x'.repeat(200);
      expect(mocks.searchRecords).toHaveBeenCalledWith(expected, expect.any(Object), expect.objectContaining({ page: 1, limit: 30 }));
      expect(mocks.searchWikiPages).toHaveBeenCalledWith(expected, expect.any(Object), 'all');
      expect(mocks.searchMeetings).toHaveBeenCalledWith(expected, expect.any(Object));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
