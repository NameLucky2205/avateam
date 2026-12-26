// Список доступа вики (GitLab #194): разбор запроса без базы.
import { describe, expect, it } from 'vitest';
import { normalizeGrants, wikiAccessInputSchema } from '../dev/wiki-page-access.js';

describe('запрос настройки доступа', () => {
  it('у строки — либо сотрудник, либо команда', () => {
    expect(wikiAccessInputSchema.safeParse({ mode: 'restricted', grants: [{ level: 'view' }] }).success).toBe(false);
    expect(wikiAccessInputSchema.safeParse({ mode: 'restricted', grants: [{ userId: 1, teamId: 2, level: 'view' }] }).success).toBe(false);
    expect(wikiAccessInputSchema.safeParse({ mode: 'restricted', grants: [{ userId: 1, level: 'edit' }, { teamId: 2, level: 'view' }] }).success).toBe(true);
  });

  it('режим и уровень — только известные; список ограничен', () => {
    expect(wikiAccessInputSchema.safeParse({ mode: 'secret', grants: [] }).success).toBe(false);
    expect(wikiAccessInputSchema.safeParse({ mode: 'all', grants: [{ userId: 1, level: 'admin' }] }).success).toBe(false);
    const many = Array.from({ length: 201 }, (_, i) => ({ userId: i + 1, level: 'view' as const }));
    expect(wikiAccessInputSchema.safeParse({ mode: 'all', grants: many }).success).toBe(false);
  });

  it('повтор получателя схлопывается в более широкий уровень', () => {
    expect(normalizeGrants([
      { userId: 5, level: 'view' }, { userId: 5, level: 'edit' }, { teamId: 5, level: 'view' }, { teamId: 5, level: 'view' },
    ])).toEqual([{ userId: 5, level: 'edit' }, { teamId: 5, level: 'view' }]);
  });
});
