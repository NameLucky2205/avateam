import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), createMeeting: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: async (fn: (db: { query: typeof mocks.query }) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../user-timezone.js', () => ({ userTimezone: async () => 'UTC' }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../permissions.js', () => ({ fieldRuleCache: () => async () => [], applyFieldViewRules: (_rules: unknown, data: unknown) => data }));
vi.mock('./model.js', () => ({ createMeeting: mocks.createMeeting, getMeeting: vi.fn() }));

import { acceptCalendarSuggestion } from './suggestions.js';

const viewer = { userId: 7, role: 'member' as const, isStaff: true };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.createMeeting.mockResolvedValue({ id: 'meeting:20' });
  mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('SELECT status, event_id')
    ? [{ status: 'pending', eventId: null }]
    : sql.includes('FROM email_messages m')
      ? [{ source: 'mail', sourceId: 42, sourceTitle: 'Встреча 01.01.2030 в 12:00', recordId: 90,
        text: 'Встреча 01.01.2030 в 12:00 https://telemost.yandex.ru/j/example', html: null, createdAt: '2029-12-01T00:00:00Z' }]
      : [] }));
});

describe('принятие предложения с CRM-параметрами (#60751)', () => {
  it('передаёт выбранную запись и участников в создание встречи', async () => {
    await acceptCalendarSuggestion(viewer, 'mail:42', { recordId: 100, participantIds: [8, 9] });
    expect(mocks.createMeeting).toHaveBeenCalledWith(viewer,
      expect.objectContaining({ recordId: 100, participantIds: [8, 9] }), expect.objectContaining({ recordId: 90 }));
  });

  it('сохраняет явное снятие связи и пустой список участников', async () => {
    await acceptCalendarSuggestion(viewer, 'mail:42', { recordId: null, participantIds: [] });
    expect(mocks.createMeeting.mock.calls[0]![1]).toMatchObject({ recordId: null, participantIds: [] });
  });

  it('без нового выбора сохраняет связь с исходной записью', async () => {
    await acceptCalendarSuggestion(viewer, 'mail:42');
    const [, input, options] = mocks.createMeeting.mock.calls[0]!;
    expect(input).not.toHaveProperty('recordId');
    expect(input).not.toHaveProperty('participantIds');
    expect(options.recordId).toBe(90);
  });
});
