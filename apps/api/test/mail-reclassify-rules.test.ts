import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  updates: [] as Array<{ sql: string; args: unknown[] }>,
  ruleScopes: [] as unknown[][],
  selects: [] as unknown[][],
  accounts: [] as number[],
  bypassCalls: 0,
}));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('../src/db.js', () => ({
  runWithAccount: <T>(acc: number, fn: () => T): T => {
    state.accounts.push(acc);
    return fn();
  },
  pool: { query: async (sql: string, args: unknown[]) => {
    if (sql.includes('SELECT m.id, m.from_email')) {
      state.selects.push(args);
      return { rows: [
        { id: 9, fromEmail: 'notifications@github.com', subject: 'Security', category: 'service' },
        // Рассылку, опознанную при приёме по List-Unsubscribe, переразбор не понижает.
        { id: 10, fromEmail: 'anna@shop.ru', subject: 'Скидки недели', category: 'newsletter' },
      ] };
    }
    state.updates.push({ sql, args });
    return { rowCount: sql.includes('SET category = $1') || sql.includes('SET category = $3') ? 1 : 0 };
  } },
  bypassQuery: async (sql: string, args: unknown[]) => {
    state.bypassCalls += 1;
    if (sql.includes('FROM mail_rules')) {
      state.ruleScopes.push(args);
      return { rows: [{ id: 2, matchType: 'from_email', pattern: 'notifications@github.com', category: 'personal', labelId: null }] };
    }
    return { rows: [] };
  },
}));

import { reclassifyAll, reclassifiedCategory, setMessagesCategory } from '../src/email/classify.js';

describe('повторная классификация', () => {
  it('сохраняет выбор пользователя и при обычном, и при массовом проходе', async () => {
    state.updates.length = 0;
    state.ruleScopes.length = 0;
    state.selects.length = 0;
    const result = await reclassifyAll(11);
    expect(result.changed).toBe(1);
    expect(state.ruleScopes).toEqual([[7, 11]]);
    expect(state.updates[0]?.args).toEqual(['personal', [9], 7, 11]);
    expect(state.updates[1]?.sql).toContain('NOT EXISTS');
    expect(state.updates[1]?.sql).toContain('mail_rules r');
  });

  // Аудит почты 16.10.2026, M6: кнопка одного человека переразмечала почту всех.
  it('трогает только ящики того, кто нажал', async () => {
    state.updates.length = 0;
    state.selects.length = 0;
    await reclassifyAll(11);
    expect(state.selects[0]).toEqual([7, 11]);
    for (const u of state.updates) {
      expect(u.sql).toContain('user_id');
      expect(u.args).toContain(11);
    }
  });
});

describe('reclassifiedCategory', () => {
  it('правило человека сильнее всего', () => {
    expect(reclassifiedCategory('newsletter', 'personal', 'service')).toBe('personal');
  });

  it('рассылку без правила не понижаем — заголовков при переразборе уже нет', () => {
    expect(reclassifiedCategory('newsletter', null, 'personal')).toBe('newsletter');
  });

  it('остальное — по признакам', () => {
    expect(reclassifiedCategory('personal', null, 'service')).toBe('service');
    expect(reclassifiedCategory(null, null, 'newsletter')).toBe('newsletter');
  });
});

describe('setMessagesCategory (#327)', () => {
  it('обновляет категорию через pool.query внутри runWithAccount без bypassQuery', async () => {
    state.updates.length = 0;
    state.accounts.length = 0;
    state.bypassCalls = 0;

    const moved = await setMessagesCategory(11, [101, 102], 'service');

    expect(moved).toBe(1);
    expect(state.accounts).toEqual([7]);
    expect(state.bypassCalls).toBe(0);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]?.sql).toContain('UPDATE email_messages m');
    expect(state.updates[0]?.args).toEqual([7, [101, 102], 'service', true, 11]);
  });

  it('при пустом списке писем не обращается к БД', async () => {
    state.updates.length = 0;
    state.accounts.length = 0;
    expect(await setMessagesCategory(11, [], 'personal')).toBe(0);
    expect(state.updates).toHaveLength(0);
    expect(state.accounts).toHaveLength(0);
  });
});
