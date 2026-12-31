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
vi.mock('./project-access.js', () => ({
  readScopeForRecords: mocks.readScopeForRecords,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));

import {
  approveDesign,
  clearDesignApproval,
  designReadinessWarning,
  getTaskDesign,
  normalizeFigmaUrl,
  updateTaskDesign,
} from './design-spec.js';

const staffViewer: Viewer = { userId: 12, role: 'member', isStaff: true };
const externalViewer: Viewer = { userId: 99, role: 'member', isStaff: false };

describe('dev/design-spec (#430)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.recordVisibleTo.mockResolvedValue(true);
    mocks.readScopeForRecords.mockResolvedValue({});
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'ERP']]));
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) =>
      fn({ query: mocks.txQuery }),
    );
  });

  describe('normalizeFigmaUrl', () => {
    it('принимает https://figma.com и https://www.figma.com с путём кадра', () => {
      expect(normalizeFigmaUrl('https://www.figma.com/design/abc123/App?node-id=1-2'))
        .toBe('https://www.figma.com/design/abc123/App?node-id=1-2');
      expect(normalizeFigmaUrl('  https://figma.com/file/xyz/UI  '))
        .toBe('https://figma.com/file/xyz/UI');
      expect(normalizeFigmaUrl('')).toBeNull();
      expect(normalizeFigmaUrl(null)).toBeNull();
    });

    it.each([
      'http://www.figma.com/file/abc/UI',
      'https://figma.com/',
      'https://figma.com.evil.com/file/abc/UI',
      'https://evil.com/https://figma.com/file/abc',
      'https://user:pass@figma.com/file/abc/UI',
      'javascript:alert(1)',
      'not-a-url',
    ])('отклоняет некорректную или небезопасную ссылку: %s', (bad) => {
      expect(() => normalizeFigmaUrl(bad)).toThrowError();
    });
  });

  describe('designReadinessWarning', () => {
    it('выдаёт мягкое неблокирующее предупреждение, если задача ждёт незакрытую задачу дизайна', () => {
      const warning = designReadinessWarning({
        discipline: 'frontend',
        statusKey: 'in_progress',
        designTaskId: 501,
        designTaskClosed: false,
        figmaUrl: 'https://www.figma.com/design/abc/Frame',
        approvedAt: null,
      });
      expect(warning).toMatchObject({
        code: 'design_task_open',
        level: 'warning',
        blocking: false,
      });
    });

    it('выдаёт мягкое предупреждение, если макет Figma привязан, но не согласован', () => {
      const warning = designReadinessWarning({
        discipline: 'backend',
        figmaUrl: 'https://www.figma.com/design/abc/Frame',
        approvedAt: null,
      });
      expect(warning).toMatchObject({
        code: 'design_not_approved',
        level: 'warning',
        blocking: false,
      });
    });

    it('не предупреждает, когда макет согласован, дизайна нет или это сама задача дизайна', () => {
      expect(designReadinessWarning({
        discipline: 'frontend',
        figmaUrl: 'https://www.figma.com/design/abc/Frame',
        approvedAt: '2026-12-15T10:00:00.000Z',
      })).toBeNull();

      expect(designReadinessWarning({
        discipline: 'frontend',
        designTaskId: null,
        figmaUrl: null,
        approvedAt: null,
      })).toBeNull();

      expect(designReadinessWarning({
        discipline: 'design',
        figmaUrl: 'https://www.figma.com/design/abc/Frame',
        approvedAt: null,
      })).toBeNull();
    });
  });

  it('getTaskDesign маскирует скрытую задачу дизайна из чужого закрытого проекта', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: '999',
          figmaUrl: 'https://www.figma.com/design/abc/Frame',
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] })
      .mockResolvedValueOnce({ rows: [] }); // resolveLinkedDesignTask не видит приватную задачу #999

    const spec = await getTaskDesign(700, staffViewer);
    expect(spec.designTaskId).toBeNull();
    expect(spec.designTask).toMatchObject({
      id: 0,
      key: 'Скрыто',
      title: 'Скрытая задача дизайна',
      hidden: true,
    });
    expect(spec.warning).toMatchObject({ code: 'design_task_open', blocking: false });
  });

  it('updateTaskDesign привязывает задачу дизайна и Figma URL, сбрасывая согласование при смене кадра', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // SELECT id FROM records ... FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: null, figmaUrl: 'https://www.figma.com/design/old/Frame' }],
      }) // SELECT ... FROM dev_task_design ... FOR UPDATE
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT ... ON CONFLICT DO UPDATE
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: '501',
          figmaUrl: 'https://www.figma.com/design/new/Frame?node-id=1-2',
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'new' }] })
      .mockResolvedValueOnce({
        rows: [{ id: '501', title: 'Макет карточки', statusName: 'В работе', statusKey: 'in_progress', open: true }],
      });

    const updated = await updateTaskDesign(700, {
      designTaskId: 501,
      figmaUrl: 'https://www.figma.com/design/new/Frame?node-id=1-2',
    }, staffViewer);

    expect(mocks.txQuery).toHaveBeenCalledTimes(3);
    expect(mocks.txQuery.mock.calls[0]![0]).toContain('FROM records');
    expect(mocks.txQuery.mock.calls[0]![0]).toContain('FOR UPDATE');
    expect(mocks.txQuery.mock.calls[1]![0]).toContain('FROM dev_task_design');
    expect(mocks.txQuery.mock.calls[1]![0]).toContain('FOR UPDATE');
    // Параметр $6 = resetApproval должен быть true при смене URL Figma
    expect(mocks.txQuery.mock.calls[2]![1]![5]).toBe(true);
    expect(updated.designTask).toMatchObject({
      id: 501,
      key: 'ERP-501',
      title: 'Макет карточки',
      closed: false,
      hidden: false,
    });
    expect(updated.warning?.blocking).toBe(false);
  });

  it('запрещает ссылаться на саму себя (400) и не пускает внешних пользователей на запись (403)', async () => {
    await expect(updateTaskDesign(700, { figmaUrl: 'https://figma.com/file/1/a' }, externalViewer))
      .rejects.toMatchObject({ status: 403 });

    await expect(updateTaskDesign(700, { designTaskId: 700 }, staffViewer))
      .rejects.toMatchObject({ status: 400 });
    expect(mocks.tx).not.toHaveBeenCalled();
  });

  it('approveDesign требует наличия ссылки или задачи дизайна, затем фиксирует согласование; clearDesignApproval снимает его', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await expect(approveDesign(700, staffViewer)).rejects.toMatchObject({ status: 400 });

    mocks.query
      .mockResolvedValueOnce({ rows: [{ designTaskId: null, figmaUrl: 'https://figma.com/file/1/a' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE approve
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: null,
          figmaUrl: 'https://figma.com/file/1/a',
          approvedBy: '12',
          approvedByName: 'Мария Иванова',
          approvedAt: '2026-12-15T12:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] });

    const approved = await approveDesign(700, staffViewer);
    expect(approved.approvedBy).toBe(12);
    expect(approved.approvedByName).toBe('Мария Иванова');
    expect(approved.approvedAt).toBe('2026-12-15T12:00:00.000Z');
    expect(approved.warning).toBeNull();

    mocks.query
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // UPDATE clear
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: null,
          figmaUrl: 'https://figma.com/file/1/a',
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] });

    const cleared = await clearDesignApproval(700, staffViewer);
    expect(cleared.approvedAt).toBeNull();
    expect(cleared.warning).toMatchObject({ code: 'design_not_approved', blocking: false });
  });

  it('updateTaskDesign сохраняет скрытую задачу дизайна при правке Figma URL и даже при masked designTaskId: null (#746)', async () => {
    mocks.recordVisibleTo.mockImplementation(async (id: number) => id !== 999);
    // 1. Частичное обновление только figmaUrl (designTaskId не передан) — не падает с 404 и сохраняет #999
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: '999', figmaUrl: 'https://www.figma.com/design/old/Frame' }],
      }) // dev_task_design FOR UPDATE
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPSERT
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: '999',
          figmaUrl: 'https://www.figma.com/design/new/Frame',
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] })
      .mockResolvedValueOnce({ rows: [] }); // resolveLinkedDesignTask: #999 скрыта

    const resPartial = await updateTaskDesign(700, {
      figmaUrl: 'https://www.figma.com/design/new/Frame',
    }, staffViewer);

    expect(mocks.txQuery).toHaveBeenCalledTimes(3);
    expect(mocks.txQuery.mock.calls[2]![1]).toEqual([
      700, 1, 999, 'https://www.figma.com/design/new/Frame', 12, true, false, true,
    ]);
    expect(resPartial.designTaskId).toBeNull();
    expect(resPartial.designTask?.hidden).toBe(true);
    expect(resPartial.figmaUrl).toBe('https://www.figma.com/design/new/Frame');

    // 2. Защита на сервере, если клиент прислал замаскированный designTaskId: null при неизменном Figma URL
    //    и скрытая задача #999 остаётся живой (deleted_at IS NULL).
    mocks.txQuery.mockReset()
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: '999', figmaUrl: 'https://www.figma.com/design/new/Frame' }],
      }) // dev_task_design FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }) // SELECT 1 FROM records WHERE id = 999 AND deleted_at IS NULL
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPSERT
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: '999',
          figmaUrl: 'https://www.figma.com/design/new/Frame',
          approvedBy: '12',
          approvedByName: 'Мария Иванова',
          approvedAt: '2026-12-15T12:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] })
      .mockResolvedValueOnce({ rows: [] });

    const resNullMasked = await updateTaskDesign(700, {
      figmaUrl: 'https://www.figma.com/design/new/Frame',
      designTaskId: null,
    }, staffViewer);

    expect(mocks.txQuery).toHaveBeenCalledTimes(4);
    expect(mocks.txQuery.mock.calls[2]![1]).toEqual([999, 1]);
    // $3 = 999 (связь сохранена), $6 = false (согласование не сброшено), $7 = false (design_task_id не затирается)
    expect(mocks.txQuery.mock.calls[3]![1]).toEqual([
      700, 1, 999, 'https://www.figma.com/design/new/Frame', 12, false, false, true,
    ]);
    expect(resNullMasked.designTask?.hidden).toBe(true);
    expect(resNullMasked.approvedAt).toBe('2026-12-15T12:00:00.000Z');
  });

  it('updateTaskDesign запрещает подмену живой скрытой задачи дизайна (403) и разрешает отвязку видимой (#746)', async () => {
    mocks.recordVisibleTo.mockImplementation(async (id: number) => id !== 999);
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: '999', figmaUrl: 'https://www.figma.com/design/old/Frame' }],
      }) // dev_task_design FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }); // #999 живая (deleted_at IS NULL)

    await expect(updateTaskDesign(700, { designTaskId: 501 }, staffViewer))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(3); // UPSERT не выполнялся

    // Видимую живую задачу дизайна #501 можно отвязать явно (designTaskId: null)
    mocks.txQuery.mockReset()
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: '501', figmaUrl: 'https://www.figma.com/design/old/Frame' }],
      }) // dev_task_design FOR UPDATE
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }) // #501 живая
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPSERT
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: null,
          figmaUrl: 'https://www.figma.com/design/old/Frame',
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] });

    const unlinked = await updateTaskDesign(700, { designTaskId: null }, staffViewer);
    expect(mocks.txQuery).toHaveBeenCalledTimes(4);
    expect(mocks.txQuery.mock.calls[3]![1]).toEqual([
      700, 1, null, 'https://www.figma.com/design/old/Frame', 12, false, true, false,
    ]);
    expect(unlinked.designTaskId).toBeNull();
    expect(unlinked.designTask).toBeNull();
  });

  it('updateTaskDesign не блокирует отвязку или замену, если ранее привязанная задача дизайна мягко удалена (deleted_at IS NOT NULL)', async () => {
    // Мягко удалённая задача #999 возвращает false из recordVisibleTo, но liveness-запрос возвращает 0 строк.
    mocks.recordVisibleTo.mockImplementation(async (id: number) => id !== 999);

    // 1. Отвязка (designTaskId: null) мягко удалённой задачи #999 не должна молча сохранять её.
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: '999', figmaUrl: null }],
      }) // dev_task_design FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // SELECT 1 FROM records WHERE id = 999 AND deleted_at IS NULL -> удалена
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPSERT
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: null,
          figmaUrl: null,
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] });

    const unlinked = await updateTaskDesign(700, { designTaskId: null }, staffViewer);
    expect(mocks.txQuery).toHaveBeenCalledTimes(4);
    expect(mocks.txQuery.mock.calls[2]![0]).toContain('deleted_at IS NULL');
    expect(mocks.txQuery.mock.calls[2]![1]).toEqual([999, 1]);
    // $3 = null (отвязана), $6 = true (emptied -> сброс согласования), $7 = true (updateDesignTask)
    expect(mocks.txQuery.mock.calls[3]![1]).toEqual([700, 1, null, null, 12, true, true, false]);
    expect(unlinked.designTaskId).toBeNull();
    expect(unlinked.designTask).toBeNull();

    // 2. Замена мягко удалённой задачи #999 на живую видимую #501 разрешена (не 403).
    mocks.txQuery.mockReset()
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ designTaskId: '999', figmaUrl: null }],
      }) // dev_task_design FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // #999 мягко удалена
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPSERT
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: '501',
          figmaUrl: null,
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'in_progress' }] })
      .mockResolvedValueOnce({
        rows: [{ id: '501', title: 'Новый макет', statusName: 'В работе', statusKey: 'in_progress', open: true }],
      });

    const replaced = await updateTaskDesign(700, { designTaskId: 501 }, staffViewer);
    expect(mocks.txQuery).toHaveBeenCalledTimes(4);
    expect(mocks.txQuery.mock.calls[3]![1]).toEqual([700, 1, 501, null, 12, false, true, false]);
    expect(replaced.designTaskId).toBe(501);
    expect(replaced.designTask?.title).toBe('Новый макет');
  });

  it('updateTaskDesign блокирует records FOR UPDATE для сериализации INSERT-пути и возвращает 404 при удалении задачи до блокировки', async () => {
    // 1. Задача удалена между проверкой видимости и FOR UPDATE → 404, записи не происходят.
    mocks.txQuery.mockResolvedValueOnce({ rows: [] });
    await expect(updateTaskDesign(700, { figmaUrl: 'https://www.figma.com/design/abc/Frame' }, staffViewer))
      .rejects.toMatchObject({ status: 404 });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
    expect(mocks.txQuery.mock.calls[0]![0]).toContain('FOR UPDATE');

    // 2. INSERT-путь (строки в dev_task_design ещё нет): сначала records FOR UPDATE, потом dev_task_design FOR UPDATE, затем INSERT.
    mocks.txQuery.mockReset()
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // records FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // dev_task_design FOR UPDATE (строки ещё нет)
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          recordId: '700',
          designTaskId: '501',
          figmaUrl: null,
          approvedBy: null,
          approvedByName: null,
          approvedAt: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ discipline: 'frontend', statusKey: 'new' }] })
      .mockResolvedValueOnce({
        rows: [{ id: '501', title: 'Макет', statusName: 'В работе', statusKey: 'in_progress', open: true }],
      });

    const inserted = await updateTaskDesign(700, { designTaskId: 501 }, staffViewer);
    expect(mocks.txQuery).toHaveBeenCalledTimes(3);
    expect(mocks.txQuery.mock.calls[0]![0]).toContain('FROM records');
    expect(mocks.txQuery.mock.calls[0]![0]).toContain('FOR UPDATE');
    expect(mocks.txQuery.mock.calls[1]![0]).toContain('FROM dev_task_design');
    expect(mocks.txQuery.mock.calls[1]![0]).toContain('FOR UPDATE');
    expect(inserted.designTaskId).toBe(501);
  });
});
