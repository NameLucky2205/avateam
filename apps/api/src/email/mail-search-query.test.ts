import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(async () => 1),
}));

vi.mock('../db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db.js')>()),
  pool: { query: mocks.query },
  tx: vi.fn(async (fn: (db: { query: typeof mocks.query }) => Promise<unknown>) => fn({ query: mocks.query })),
}));
vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: mocks.accountId,
}));
vi.mock('./contact-visibility.js', () => ({
  contactReaderOf: async () => ({ accountId: 1, role: 'owner', userId: 7, canViewContact: true, canViewOrg: true }),
  clientCorrespondenceSql: () => 'FALSE',
  visibleContactJoinSql: () => 'LEFT JOIN records c ON FALSE',
  visibleContactOrgJoinSql: () => 'LEFT JOIN records org ON FALSE',
}));
vi.mock('./mailbox-audit.js', () => ({ auditMailboxAccess: vi.fn() }));

import {
  listMessages, MAIL_SEARCH_MAX_LEN, MAIL_SEARCH_MAX_WORDS, parseSearchWords,
} from './model.js';
import { agentUpdateMessages, listAgentMessages } from './agent-mail.js';
import { parseCriteria } from '../mcp/mail-tools.js';
import { InvalidToolArgs } from '../mcp/args.js';

const viewer = { userId: 7, role: 'owner' as const };
const NINE_WORDS = 'один два три четыре пять шесть семь восемь девять';

beforeEach(() => {
  mocks.query.mockReset();
  mocks.accountId.mockResolvedValue(1);
});

describe('поисковый запрос q без тихого отбрасывания слов после 8-го (#640)', () => {
  it('parseSearchWords сохраняет 9+ слов до предела и явно отклоняет превышение', () => {
    expect(parseSearchWords(NINE_WORDS)).toEqual([
      'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять',
    ]);
    expect(parseSearchWords('  Word  word WORD  ')).toEqual(['Word']);

    const exactLimit = Array.from({ length: MAIL_SEARCH_MAX_WORDS }, (_, i) => `w${i}`).join(' ');
    expect(parseSearchWords(exactLimit)).toHaveLength(MAIL_SEARCH_MAX_WORDS);

    const overLimit = Array.from({ length: MAIL_SEARCH_MAX_WORDS + 1 }, (_, i) => `w${i}`).join(' ');
    expect(() => parseSearchWords(overLimit)).toThrow(/не больше/);

    const tooLong = 'a'.repeat(MAIL_SEARCH_MAX_LEN + 1);
    expect(() => parseSearchWords(tooLong)).toThrow(/слишком длинный/);

    const whitespacePadded = ' '.repeat(MAIL_SEARCH_MAX_LEN + 1);
    expect(() => parseSearchWords(whitespacePadded)).toThrow(/слишком длинный/);
    const paddedWord = `${' '.repeat(MAIL_SEARCH_MAX_LEN)}a`;
    expect(() => parseSearchWords(paddedWord)).toThrow(/слишком длинный/);
  });

  it('listMessages (model.ts) включает все 9 слов запроса в SQL и отклоняет > лимита', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'u@example.com', displayName: 'U', signature: '', settings: {} }] })
      .mockResolvedValueOnce({ rows: [] });

    await listMessages(viewer, 'inbox', NINE_WORDS);
    const [sql, params] = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(params).toContain('%восемь%');
    expect(params).toContain('%девять%');
    expect(sql.match(/m\.subject ILIKE/g)?.length).toBe(9);

    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'u@example.com', displayName: 'U', signature: '', settings: {} }] });
    const overLimit = Array.from({ length: MAIL_SEARCH_MAX_WORDS + 1 }, (_, i) => `term${i}`).join(' ');
    await expect(listMessages(viewer, 'inbox', overLimit)).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('listAgentMessages и agentUpdateMessages (agent-mail.ts) включают 9-е слово и не расширяют выборку массовых действий', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'u@example.com', displayName: 'U', signature: '', settings: {} }] })
      .mockResolvedValueOnce({ rows: [{ n: 1 }] })
      .mockResolvedValueOnce({ rows: [] });

    await listAgentMessages(viewer, { q: NINE_WORDS }, { limit: 20, offset: 0 });
    const [countSql, countParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(countParams).toContain('%девять%');
    expect(countSql.match(/m\.subject ILIKE/g)?.length).toBe(9);

    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'u@example.com', displayName: 'U', signature: '', settings: {} }] })
      .mockResolvedValueOnce({ rows: [{ n: 1 }] })
      .mockResolvedValueOnce({ rows: [] });

    await agentUpdateMessages(viewer, { q: NINE_WORDS }, { action: 'trash' }, { dryRun: true, maxAffected: 10 });
    const [updSql, updParams] = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(updParams).toContain('%девять%');
    expect(updSql.match(/m\.subject ILIKE/g)?.length).toBe(9);

    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'u@example.com', displayName: 'U', signature: '', settings: {} }] });
    const overLimit = Array.from({ length: MAIL_SEARCH_MAX_WORDS + 1 }, (_, i) => `term${i}`).join(' ');
    await expect(agentUpdateMessages(viewer, { q: overLimit }, { action: 'trash' }, { dryRun: true, maxAffected: 10 }))
      .rejects.toMatchObject({ status: 400 });
  });

  it('MCP parseCriteria пропускает 9 слов и выбрасывает InvalidToolArgs при превышении лимита', () => {
    expect(parseCriteria({ q: NINE_WORDS }).q).toBe(NINE_WORDS);
    const overLimit = Array.from({ length: MAIL_SEARCH_MAX_WORDS + 1 }, (_, i) => `term${i}`).join(' ');
    expect(() => parseCriteria({ q: overLimit })).toThrow(InvalidToolArgs);
  });
});
