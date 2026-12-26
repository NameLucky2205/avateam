import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../../packages/db/lib.mjs', () => ({ withClient: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../../../packages/db/password.mjs', () => ({ hashPassword: async () => 'test-hash' }));

describe('типы CRM после миграций пустой базы', () => {
  it('первый аккаунт получает лид с полями конвертации письма и тип встречи', async () => {
    let nextId = 0;
    mocks.query.mockImplementation(async (sql: string) => sql.startsWith('SELECT id FROM accounts')
      ? { rows: [], rowCount: 0 } : { rows: [{ id: ++nextId }], rowCount: 1 });
    await import('../../../packages/db/seed.mjs');
    const typeWrites = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO object_types'));
    const lead = typeWrites.find(([, params]) => params?.[1] === 'lead');
    expect(lead).toBeDefined();
    expect(typeWrites.some(([, params]) => params?.[1] === 'meeting')).toBe(true);
    const leadIndex = mocks.query.mock.calls.indexOf(lead!);
    const following = mocks.query.mock.calls.slice(leadIndex + 1, leadIndex + 4);
    expect(following.map(([, params]) => params?.[2])).toEqual(['source', 'email', 'phone']);
  });
});
