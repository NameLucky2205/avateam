import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../src/records.js';

const mocks = vi.hoisted(() => ({
  mail: [] as Record<string, unknown>[],
  records: [] as Record<string, unknown>[],
  query: vi.fn(async (_sql: string, _params: unknown[] = []) => ({ rows: [] as Record<string, unknown>[], rowCount: 0 })),
}));
vi.mock('../src/db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7 }));
vi.mock('../src/user-timezone.js', () => ({ userTimezone: async () => 'Asia/Yakutsk' }));
vi.mock('../src/records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../src/permissions.js', () => ({
  fieldRuleCache: () => async () => [],
  applyFieldViewRules: (_rules: unknown, data: Record<string, unknown>) => ({ description: data.description }),
}));
vi.mock('../src/calendar/model.js', () => ({ createMeeting: vi.fn(), getMeeting: vi.fn() }));

import { getCalendarSuggestion, listCalendarSuggestions } from '../src/calendar/suggestions.js';

const viewer: Viewer = { userId: 81, role: 'owner', isStaff: true };
const longText = `Встреча по проекту\n${'Повестка и условия сотрудничества. '.repeat(20).trim()}\nhttps://telemost.yandex.ru/j/example-room`;
const row = {
  source: 'mail', sourceId: 42, sourceTitle: 'Полное название приглашения', recordId: null,
  text: longText, html: `<p>${longText}</p>`, createdAt: '2026-10-06T07:00:00Z',
};

beforeEach(() => {
  mocks.mail = [{ ...row }];
  mocks.records = [];
  mocks.query.mockReset();
  mocks.query.mockImplementation(async (sql) => ({
    rows: sql.includes('FROM email_messages m') ? mocks.mail : mocks.records,
    rowCount: 0,
  }));
});

describe('подробности приглашения читаются отдельно с проверкой источника', () => {
  it('список содержит короткое превью, полный текст появляется только при чтении', async () => {
    const list = await listCalendarSuggestions(viewer);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.preview.length).toBe(240);
    expect(list.items[0]).not.toHaveProperty('details');
    const item = await getCalendarSuggestion(viewer, 'mail:42');
    expect(item.details).toBe(longText);
    expect(item.details!.length).toBeGreaterThan(240);
    expect(item.detailsTruncated).toBe(false);
    const [sql, params] = mocks.query.mock.calls.at(-1)!;
    expect(sql).toContain('b.user_id = $2');
    expect(sql).toContain('AND m.id = $3');
    expect(params).toEqual([7, viewer.userId, 42]);
  });

  it('после потери доступа не возвращает сохранённое превью или чужой источник', async () => {
    mocks.mail = [];
    await expect(getCalendarSuggestion(viewer, 'mail:42')).rejects.toMatchObject({ status: 404 });
    await expect(getCalendarSuggestion(viewer, 'mail:0')).rejects.toMatchObject({ status: 400 });
  });

  it('полный текст записи также проходит правила видимости полей', async () => {
    mocks.mail = [];
    mocks.records = [{ ...row, source: 'record', recordId: 42, objectTypeId: 3,
      text: '', html: null, data: { description: longText, hidden: 'Скрытая информация' } }];
    const item = await getCalendarSuggestion(viewer, 'record:42');
    expect(item.details).toBe(longText);
    expect(item.details).not.toContain('Скрытая информация');
  });

  it('HTML-only письмо остаётся простым текстом, без исполняемой разметки', async () => {
    mocks.mail = [{ ...row, text: '', html: '<p>Встреча по проекту</p><script>dangerous()</script><a href="https://telemost.yandex.ru/j/example">Войти</a>' }];
    const item = await getCalendarSuggestion(viewer, 'mail:42');
    expect(item.details).toContain('Встреча по проекту');
    expect(item.details).toContain('https://telemost.yandex.ru/j/example');
    expect(item.details).not.toContain('<script>');
    expect(item.details).not.toContain('dangerous()');
  });
});
