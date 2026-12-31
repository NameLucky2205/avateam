import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  assertMayChangeTask: vi.fn(),
  recordReadScopeSql: vi.fn(),
  recordVisibleTo: vi.fn(),
  compositionOf: vi.fn(),
  releaseHeads: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectKeysOfRecords: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  recordReadScopeSql: mocks.recordReadScopeSql,
  recordVisibleTo: mocks.recordVisibleTo,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  releaseHeads: mocks.releaseHeads,
}));
vi.mock('./project-access.js', () => ({
  readScopeForRecords: mocks.readScopeForRecords,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./wiki-access.js', () => ({
  wikiVisibleSql: () => 'TRUE',
}));

import {
  getTaskDocsReminder,
  HIDDEN_WIKI_PAGE_TITLE,
  pendingDocsReminderWarning,
  readReleaseDocsReminders,
  saveTaskDocsReminder,
} from './docs-reminder.js';

const staffViewer: Viewer = { userId: 5, role: 'member', isStaff: true };
const externalViewer: Viewer = { userId: 9, role: 'member', isStaff: false };

describe('dev/docs-reminder (#434)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.recordVisibleTo.mockResolvedValue(true);
    mocks.readScopeForRecords.mockResolvedValue({});
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([
      [101, 'ERP'],
      [102, 'ERP'],
    ]));
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) =>
      fn({ query: mocks.txQuery }),
    );
  });

  describe('pendingDocsReminderWarning', () => {
    it('возвращает null, когда список пуст или вся документация отмечена обновлённой', () => {
      expect(pendingDocsReminderWarning([])).toBeNull();
      expect(pendingDocsReminderWarning([
        { title: 'API аутентификации', updated: true },
      ])).toBeNull();
    });

    it('возвращает мягкое неблокирующее напоминание со списком необновлённых страниц', () => {
      const w = pendingDocsReminderWarning([
        { title: 'API аутентификации', updated: true },
        { title: 'Настройка SSO', updated: false },
        { title: 'Миграции БД', updated: false },
      ]);
      expect(w).toMatchObject({
        code: 'docs_update_pending',
        level: 'warning',
        blocking: false,
        pendingCount: 2,
        titles: ['Настройка SSO', 'Миграции БД'],
      });
      expect(w!.message).toContain('Настройка SSO');
      expect(w!.message).toContain('Миграции БД');
    });
  });

  it('getTaskDocsReminder маскирует закрытые страницы вики и считает pendingCount', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          id: '1',
          recordId: '101',
          wikiPageId: '40',
          title: 'Старое имя',
          updated: false,
          updatedBy: null,
          updatedByName: null,
          updatedAt: null,
          wikiLiveTitle: 'Актуальная документация API',
          wikiVisible: true,
        },
        {
          id: '2',
          recordId: '101',
          wikiPageId: '41',
          title: 'Секретный регламент админов',
          updated: true,
          updatedBy: '5',
          updatedByName: 'Иван',
          updatedAt: '2026-12-15T10:00:00.000Z',
          wikiLiveTitle: null,
          wikiVisible: false,
        },
      ],
    });

    const res = await getTaskDocsReminder(101, staffViewer);
    expect(res.needsDocsUpdate).toBe(true);
    expect(res.pendingCount).toBe(1);
    expect(res.docsToUpdate[0]).toMatchObject({
      wikiPageId: 40,
      title: 'Актуальная документация API',
      updated: false,
      wikiVisible: true,
    });
    expect(res.docsToUpdate[1]).toMatchObject({
      wikiPageId: null,
      title: HIDDEN_WIKI_PAGE_TITLE,
      updated: true,
      wikiVisible: false,
    });
    expect(JSON.stringify(res)).not.toContain('Секретный регламент админов');
  });

  it('saveTaskDocsReminder проверяет видимость страниц вики, сохраняет список и отклоняет внешних пользователей', async () => {
    await expect(saveTaskDocsReminder(101, [{ title: 'README' }], externalViewer))
      .rejects.toMatchObject({ status: 403 });

    // Невидимая страница вики → 404
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await expect(saveTaskDocsReminder(101, [{ wikiPageId: 999 }], staffViewer))
      .rejects.toMatchObject({ status: 404 });

    // Успешное сохранение: страница 40 существует, заголовок подтягивается из вики
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '40', title: 'Руководство пользователя' }] }) // visible wiki pages
      .mockResolvedValueOnce({
        rows: [
          {
            id: '10',
            recordId: '101',
            wikiPageId: '40',
            title: 'Руководство пользователя',
            updated: true,
            updatedBy: '5',
            updatedByName: 'Анна',
            updatedAt: '2026-12-15T11:00:00.000Z',
            wikiLiveTitle: 'Руководство пользователя',
            wikiVisible: true,
          },
        ],
      });

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // SELECT existing FOR UPDATE OF dr
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT

    const saved = await saveTaskDocsReminder(101, [{ wikiPageId: 40, updated: true }], staffViewer);
    expect(saved.needsDocsUpdate).toBe(true);
    expect(saved.pendingCount).toBe(0);
    expect(saved.docsToUpdate[0]).toMatchObject({
      wikiPageId: 40,
      title: 'Руководство пользователя',
      updated: true,
    });
  });

  it('saveTaskDocsReminder сохраняет скрытые ссылки на вики нетронутыми и игнорирует замаскированные заглушки от клиента', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '40', title: 'Открытая страница' }] }) // visible wiki pages
      .mockResolvedValueOnce({
        rows: [
          {
            id: '2',
            recordId: '101',
            wikiPageId: '99',
            title: 'Секретный документ админов',
            updated: false,
            updatedBy: null,
            updatedByName: null,
            updatedAt: null,
            wikiLiveTitle: null,
            wikiVisible: false,
          },
          {
            id: '11',
            recordId: '101',
            wikiPageId: '40',
            title: 'Открытая страница',
            updated: true,
            updatedBy: '5',
            updatedByName: 'Анна',
            updatedAt: '2026-12-15T11:00:00.000Z',
            wikiLiveTitle: 'Открытая страница',
            wikiVisible: true,
          },
        ],
      });

    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [
          { id: '1', wikiPageId: '40', title: 'Открытая страница', updated: false, updatedBy: null, updatedAt: null, wikiVisible: true },
          { id: '2', wikiPageId: '99', title: 'Секретный документ админов', updated: false, updatedBy: null, updatedAt: null, wikiVisible: false },
        ],
      }) // SELECT existing FOR UPDATE OF dr
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // DELETE only visible ids
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT only visible item

    const saved = await saveTaskDocsReminder(
      101,
      [
        { wikiPageId: 40, updated: true },
        { wikiPageId: null, title: HIDDEN_WIKI_PAGE_TITLE, updated: false },
      ],
      staffViewer,
    );

    // DELETE должен удалять ТОЛЬКО видимую строку id=1 и не трогать скрытую id=2.
    const deleteCall = mocks.txQuery.mock.calls[1];
    expect(String(deleteCall?.[0])).toContain('id = ANY($3::bigint[])');
    expect(deleteCall?.[1]).toEqual([1, 101, [1]]);
    // Вставлена только 1 видимая запись (синтетическая «Скрытая страница вики» отброшена).
    const insertCalls = mocks.txQuery.mock.calls.filter((c) => String(c[0]).includes('INSERT INTO dev_task_doc_reminders'));
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0]?.[1]?.[2]).toBe(40);
    expect(saved.docsToUpdate).toHaveLength(2);
    expect(saved.docsToUpdate.some((d) => !d.wikiVisible && d.title === HIDDEN_WIKI_PAGE_TITLE)).toBe(true);
  });

  it('readReleaseDocsReminders агрегирует страницы вики по задачам релиза и сортирует необновлённые первыми', async () => {
    mocks.releaseHeads.mockResolvedValueOnce([{
      id: 77,
      boardId: 700,
      name: 'Релиз 3.0',
      version: '3.0',
      endsOn: null,
      closedAt: null,
      productId: 10,
      productName: 'TeamERP',
    }]);
    mocks.compositionOf.mockResolvedValueOnce([
      { releaseId: 77, recordId: 101 },
      { releaseId: 77, recordId: 102 },
    ]);
    mocks.query
      .mockResolvedValueOnce({
        rows: [
          { id: '101', title: 'Обновить OAuth', open: false },
          { id: '102', title: 'Добавить 2FA', open: true },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: '1',
            recordId: '101',
            wikiPageId: '40',
            title: 'Аутентификация',
            updated: true,
            updatedBy: '5',
            updatedByName: null,
            updatedAt: '2026-12-15T10:00:00.000Z',
            wikiLiveTitle: 'Аутентификация',
            wikiVisible: true,
          },
          {
            id: '2',
            recordId: '102',
            wikiPageId: '40',
            title: 'Аутентификация',
            updated: false,
            updatedBy: null,
            updatedByName: null,
            updatedAt: null,
            wikiLiveTitle: 'Аутентификация',
            wikiVisible: true,
          },
          {
            id: '3',
            recordId: '101',
            wikiPageId: '41',
            title: 'Чеклист релиза',
            updated: true,
            updatedBy: '5',
            updatedByName: null,
            updatedAt: '2026-12-15T10:00:00.000Z',
            wikiLiveTitle: 'Чеклист релиза',
            wikiVisible: true,
          },
        ],
      });

    const res = await readReleaseDocsReminders(staffViewer, 700);
    expect(res).not.toBeNull();
    expect(res!.totalCount).toBe(2);
    expect(res!.pendingCount).toBe(1);
    // Сначала страница с необновлённой задачей (wikiPageId=40), затем полностью обновлённая (wikiPageId=41)
    expect(res!.items[0]).toMatchObject({
      wikiPageId: 40,
      title: 'Аутентификация',
      allUpdated: false,
      pendingTasksCount: 1,
      totalTasksCount: 2,
    });
    expect(res!.items[0]!.tasks.map((t) => t.key)).toEqual(['ERP-101', 'ERP-102']);
    expect(res!.items[1]).toMatchObject({
      wikiPageId: 41,
      title: 'Чеклист релиза',
      allUpdated: true,
      pendingTasksCount: 0,
      totalTasksCount: 1,
    });
  });
});
