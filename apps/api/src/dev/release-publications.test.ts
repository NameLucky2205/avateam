// Тесты пост-релизных публикаций «Что нового» и актуализации статей базы знаний (GitLab #419).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  canReadHelpdeskKnowledge: vi.fn(),
  assertMayChangeTask: vi.fn(),
  createRecord: vi.fn(),
  getRecord: vi.fn(),
  recordReadScopeSql: vi.fn(),
  compositionOf: vi.fn(),
  releaseHeads: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  boardManageRefusal: vi.fn(),
  releaseRowOf: vi.fn(),
  assertMayRunRelease: vi.fn(),
  getPage: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../helpdesk/knowledge-access.js', () => ({
  canReadHelpdeskKnowledge: mocks.canReadHelpdeskKnowledge,
}));
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  createRecord: mocks.createRecord,
  getRecord: mocks.getRecord,
  recordReadScopeSql: mocks.recordReadScopeSql,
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
vi.mock('./release-passport.js', () => ({
  boardManageRefusal: mocks.boardManageRefusal,
  releaseRowOf: mocks.releaseRowOf,
  assertMayRunRelease: mocks.assertMayRunRelease,
}));
vi.mock('./wiki.js', () => ({ getPage: mocks.getPage }));
vi.mock('./wiki-access.js', () => ({ wikiVisibleSql: () => 'TRUE' }));

import {
  addTaskKbImpact,
  buildReleaseWhatsNewDraft,
  generateReleasePublication,
  getReleasePublication,
  onReleaseClosedGeneratePublication,
  publishReleasePublication,
  removeTaskKbImpact,
  saveReleasePublicationDraft,
} from './release-publications.js';

const staffViewer = { userId: 5, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 9, role: 'member' as const, isStaff: false };

const sampleHead = {
  id: 300,
  boardId: 30,
  name: 'Весенний релиз',
  version: '3.0',
  endsOn: '2026-12-20',
  closedAt: '2026-12-15T12:00:00.000Z',
  productId: 600,
  productName: 'Team ERP',
};

describe('dev/release-publications (#419)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.canReadHelpdeskKnowledge.mockResolvedValue(true);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.getRecord.mockResolvedValue({ id: 501, title: 'Задача 501' });
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.readScopeForRecords.mockResolvedValue(undefined);
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'ERP'], [502, 'ERP'], [901, 'ERP']]));
    mocks.releaseHeads.mockResolvedValue([sampleHead]);
    mocks.compositionOf.mockResolvedValue([]);
    mocks.boardManageRefusal.mockResolvedValue(null);
    mocks.releaseRowOf.mockResolvedValue({ id: 300, why: 'Ускорить работу с релизами', ownerId: 5, ownerActive: true });
    mocks.assertMayRunRelease.mockImplementation(() => {});
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  it('buildReleaseWhatsNewDraft группирует новинки и исправления и добавляет цель релиза', () => {
    const draft = buildReleaseWhatsNewDraft(
      { productName: 'Team ERP', name: 'Весенний релиз', version: '3.0', why: 'Упрощаем поставки заказчикам.' },
      [
        { id: 501, key: 'ERP-501', title: 'Журнал поставок заказчикам', resolution: 'done' },
        { id: 502, key: 'ERP-502', title: 'Исправить экспорт CSV', resolution: 'fixed' },
      ],
    );

    expect(draft.draftTitle).toBe('Team ERP: Весенний релиз (3.0)');
    expect(draft.draftBody).toContain('Упрощаем поставки заказчикам.');
    expect(draft.draftBody).toContain('Новое:\n• ERP-501 Журнал поставок заказчикам');
    expect(draft.draftBody).toContain('Исправлено:\n• ERP-502 Исправить экспорт CSV');

    const emptyDraft = buildReleaseWhatsNewDraft(
      { productName: 'Team ERP', name: 'Релиз 3.1', version: '3.1', why: null },
      [],
    );
    expect(emptyDraft.draftTitle).toBe('Team ERP: Релиз 3.1');
    expect(emptyDraft.draftBody).toContain('готов к публикации');
  });

  it('не пускает внешних пользователей', async () => {
    await expect(getReleasePublication(30, externalViewer)).rejects.toMatchObject({ status: 403 });
    await expect(addTaskKbImpact(501, 88, externalViewer)).rejects.toMatchObject({ status: 403 });
  });

  it('addTaskKbImpact и removeTaskKbImpact привязывают и снимают статью БЗ с проверкой доступности', async () => {
    // Архивированная страница отклоняется
    mocks.query.mockResolvedValueOnce({ rows: [{ id: '88', space: 'wiki', kind: 'page', archivedAt: new Date() }] });
    await expect(addTaskKbImpact(501, 88, staffViewer)).rejects.toMatchObject({ status: 404 });

    // Успешная привязка
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '88', space: 'helpdesk', kind: 'page', archivedAt: null }] })
      .mockResolvedValueOnce({ rows: [] }) // INSERT
      .mockResolvedValueOnce({
        rows: [{
          recordId: '501',
          wikiPageId: '88',
          title: 'Инструкция по оплате',
          space: 'helpdesk',
          ownerId: '7',
          ownerName: 'Ирина',
          updateTaskId: null,
          updatedAt: '2026-12-15T10:00:00.000Z',
        }],
      });
    mocks.getPage.mockResolvedValueOnce({ id: 88, title: 'Инструкция по оплате' });

    const added = await addTaskKbImpact(501, 88, staffViewer);
    expect(added.items).toHaveLength(1);
    expect(added.items[0]!.title).toBe('Инструкция по оплате');
    expect(added.items[0]!.space).toBe('helpdesk');
    expect(added.canManage).toBe(true);

    // Удаление
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // DELETE
      .mockResolvedValueOnce({ rows: [] }); // listTaskKbImpacts
    const removed = await removeTaskKbImpact(501, 88, staffViewer);
    expect(removed.items).toHaveLength(0);
  });

  it('onReleaseClosedGeneratePublication создаёт черновик и ровно ОДНУ задачу обновления БЗ на статью (дедупликация)', async () => {
    mocks.compositionOf.mockResolvedValueOnce([
      { releaseId: 300, recordId: 501 },
      { releaseId: 300, recordId: 502 },
    ]);
    mocks.createRecord.mockResolvedValueOnce({ id: 901 });
    mocks.query
      // loadClosedTasksForDraft
      .mockResolvedValueOnce({
        rows: [
          { id: '501', title: 'Новый платёжный шлюз', resolution: null },
          { id: '502', title: 'Исправить чек возврата', resolution: 'fixed' },
        ],
      })
      // INSERT dev_release_publications
      .mockResolvedValueOnce({ rows: [] })
      // ensureKbUpdateTasksForRelease: обе задачи релиза затронули одну и ту же статью #88
      .mockResolvedValueOnce({
        rows: [
          { recordId: '501', wikiPageId: '88', title: 'Оплата и возвраты', ownerId: '7', ownerActive: true, liveUpdateTaskId: null },
          { recordId: '502', wikiPageId: '88', title: 'Оплата и возвраты', ownerId: '7', ownerActive: true, liveUpdateTaskId: null },
        ],
      })
      // dupCheck query
      .mockResolvedValueOnce({ rows: [] })
      // UPDATE dev_task_kb_impacts SET update_task_id
      .mockResolvedValueOnce({ rows: [] });

    await onReleaseClosedGeneratePublication(sampleHead, 5, staffViewer);

    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        objectTypeKey: 'task',
        projectId: 600,
        assigneeIds: [7],
        title: expect.stringContaining('Оплата и возвраты'),
        data: expect.objectContaining({ kbUpdateForPageId: 88, kbUpdateForReleaseId: 300 }),
      }),
      5,
    );
    const updateCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE dev_task_kb_impacts'));
    expect(updateCall?.[1]).toEqual([1, 88, [501, 502], 901]);
  });

  it('generateReleasePublication и publishReleasePublication публикуют черновик в changelog_entries и запрещают повторную публикацию', async () => {
    // 1. Попытка сохранить черновик уже опубликованного релиза -> 409
    mocks.query.mockResolvedValueOnce({
      rows: [{ draftTitle: 'Заголовок', draftBody: 'Текст', publishedAt: new Date() }],
    });
    await expect(saveReleasePublicationDraft(30, { draftTitle: 'Новый' }, staffViewer)).rejects.toMatchObject({ status: 409 });

    // 2. Успешная публикация
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{ id: '1', draftTitle: 'Team ERP 3.0', draftBody: 'Новое:\n• ERP-501 Фича', publishedAt: null }],
      })
      .mockResolvedValueOnce({ rows: [{ id: '77' }] }) // INSERT changelog_entries
      .mockResolvedValueOnce({ rows: [] }); // INSERT/UPDATE dev_release_publications

    // getReleasePublication после публикации
    mocks.compositionOf.mockResolvedValueOnce([{ releaseId: 300, recordId: 501 }]);
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          id: '1',
          releaseId: '300',
          draftTitle: 'Team ERP 3.0',
          draftBody: 'Новое:\n• ERP-501 Фича',
          publishedAt: '2026-12-15T13:00:00.000Z',
          publishedBy: '5',
          publishedByName: 'Антон',
          changelogEntryId: '77',
          createdAt: '2026-12-15T12:00:00.000Z',
          updatedAt: '2026-12-15T13:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({
        rows: [{
          recordId: '501',
          wikiPageId: '88',
          title: 'Оплата и возвраты',
          space: 'wiki',
          ownerId: '7',
          ownerName: 'Ирина',
          updateTaskId: '901',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          { id: '501', title: 'Новый шлюз', statusName: 'Готово', closed: true },
          { id: '901', title: 'Обновить статью БЗ «Оплата и возвраты» (3.0)', statusName: 'В работе', closed: false },
        ],
      });

    const published = await publishReleasePublication(30, { section: 'Разработка', kind: 'new' }, staffViewer);
    expect(published.status).toBe('published');
    expect(published.publication?.changelogEntryId).toBe(77);
    expect(published.kbStats).toEqual({ total: 1, done: 0, pending: 1, unscheduled: 0 });
    expect(published.kbImpacts[0]!.status).toBe('pending');
    expect(published.kbImpacts[0]!.updateTask?.id).toBe(901);

    // 3. Повторная публикация -> 409
    mocks.txQuery.mockResolvedValueOnce({
      rows: [{ id: '1', draftTitle: 'Team ERP 3.0', draftBody: 'Текст', publishedAt: new Date() }],
    });
    await expect(publishReleasePublication(30, {}, staffViewer)).rejects.toMatchObject({ status: 409 });
  });

  it('generateReleasePublication вызывает генерацию и возвращает обновлённый вид', async () => {
    mocks.compositionOf.mockResolvedValue([]);
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // INSERT dev_release_publications
      .mockResolvedValueOnce({
        rows: [{
          id: '2',
          releaseId: '300',
          draftTitle: 'Team ERP: Весенний релиз (3.0)',
          draftBody: 'Ускорить работу с релизами',
          publishedAt: null,
          publishedBy: null,
          publishedByName: null,
          changelogEntryId: null,
          createdAt: '2026-12-15T12:00:00.000Z',
          updatedAt: '2026-12-15T12:00:00.000Z',
        }],
      });

    const view = await generateReleasePublication(30, staffViewer);
    expect(view.status).toBe('draft');
    expect(view.publication?.draftTitle).toBe('Team ERP: Весенний релиз (3.0)');
    // Явная пересборка передаёт overwriteDraft: true (DO UPDATE ... WHERE published_at IS NULL).
    const upsertCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO dev_release_publications'));
    expect(String(upsertCall?.[0])).toContain('ON CONFLICT (account_id, release_id) DO UPDATE');
    expect(String(upsertCall?.[0])).toContain('WHERE dev_release_publications.published_at IS NULL');
  });

  it('#751: при автоматическом закрытии релиза не перезаписывает сохранённый вручную черновик (ON CONFLICT DO NOTHING), но создаёт задачи БЗ', async () => {
    mocks.compositionOf.mockResolvedValueOnce([{ releaseId: 300, recordId: 501 }]);
    mocks.createRecord.mockResolvedValueOnce({ id: 902 });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '501', title: 'Новая кнопка', resolution: null }] }) // loadClosedTasksForDraft
      .mockResolvedValueOnce({ rows: [] }) // INSERT dev_release_publications ON CONFLICT DO NOTHING
      .mockResolvedValueOnce({
        rows: [
          { recordId: '501', wikiPageId: '88', title: 'Справка', ownerId: '7', ownerActive: true, liveUpdateTaskId: null },
        ],
      }) // ensureKbUpdateTasksForRelease
      .mockResolvedValueOnce({ rows: [] }) // dupCheck
      .mockResolvedValueOnce({ rows: [] }); // UPDATE dev_task_kb_impacts

    await onReleaseClosedGeneratePublication(sampleHead, 5, staffViewer, { overwriteDraft: false });

    const insertCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO dev_release_publications'));
    expect(insertCall).toBeDefined();
    expect(String(insertCall?.[0])).toContain('ON CONFLICT (account_id, release_id) DO NOTHING');
    expect(String(insertCall?.[0])).not.toContain('DO UPDATE');
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
  });

  it('#751: onReleaseClosedGeneratePublication по умолчанию сохраняет существующий черновик без перезаписи', async () => {
    mocks.compositionOf.mockResolvedValueOnce([]);
    mocks.query.mockResolvedValueOnce({ rows: [] });

    await onReleaseClosedGeneratePublication(sampleHead, 5, staffViewer);

    const insertCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO dev_release_publications'));
    expect(String(insertCall?.[0])).toContain('ON CONFLICT (account_id, release_id) DO NOTHING');
    expect(String(insertCall?.[0])).not.toContain('DO UPDATE');
  });
});
