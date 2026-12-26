import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  txQuery: vi.fn(),
  tx: vi.fn(),
  accountId: vi.fn(),
  assertBoardAccess: vi.fn(),
  assertBoardManage: vi.fn(),
  setStatusInTransaction: vi.fn(),
  emit: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
  runWithAccount: async <T>(_acc: number, fn: () => Promise<T>) => fn(),
}));

vi.mock('../metamodel.js', () => ({
  accountId: mocks.accountId,
}));

vi.mock('../events.js', () => ({
  emit: mocks.emit,
}));

vi.mock('../records.js', () => ({
  setStatusInTransaction: mocks.setStatusInTransaction,
}));

vi.mock('./boards.js', () => ({
  assertBoardAccess: mocks.assertBoardAccess,
  assertBoardManage: mocks.assertBoardManage,
}));

vi.mock('./project-access.js', () => ({
  projectVisibilitySql: () => 'TRUE',
}));

import {
  autoArchiveActionText,
  autoCancelComment,
  getBoardStaleRules,
  normalizeStaleDays,
  runBoardStaleAutomationSweep,
  saveBoardStaleRules,
} from './board-stale-automation.js';

const adminViewer = { userId: 1, role: 'admin' as const, isStaff: true };
const memberViewer = { userId: 10, role: 'member' as const, isStaff: true };

beforeEach(() => {
  mocks.query.mockReset();
  mocks.txQuery.mockReset();
  mocks.tx.mockReset().mockImplementation(async (fn) => fn({ query: mocks.txQuery }));
  mocks.accountId.mockReset().mockResolvedValue(1);
  mocks.assertBoardAccess.mockReset().mockResolvedValue(undefined);
  mocks.assertBoardManage.mockReset().mockResolvedValue({ projectId: null });
  mocks.setStatusInTransaction.mockReset().mockResolvedValue(undefined);
  mocks.emit.mockReset().mockResolvedValue(undefined);
});

describe('#159: правила и воркер авто-архива / авто-отмены доски', () => {
  it('normalizeStaleDays пропускает null и 1..365 и отклоняет некорректные значения', () => {
    expect(normalizeStaleDays(null, 'Тест')).toBeNull();
    expect(normalizeStaleDays(undefined, 'Тест')).toBeNull();
    expect(normalizeStaleDays(1, 'Тест')).toBe(1);
    expect(normalizeStaleDays(365, 'Тест')).toBe(365);
    expect(() => normalizeStaleDays(0, 'Тест')).toThrow();
    expect(() => normalizeStaleDays(366, 'Тест')).toThrow();
    expect(() => normalizeStaleDays(7.5, 'Тест')).toThrow();
  });

  it('getBoardStaleRules проверяет доступ к доске и возвращает текущие правила', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ autoArchiveDays: 14, autoCancelDays: 30 }],
    });
    const rules = await getBoardStaleRules(5, memberViewer);
    expect(mocks.assertBoardAccess).toHaveBeenCalledWith(5, memberViewer);
    expect(rules).toEqual({ autoArchiveDays: 14, autoCancelDays: 30 });
  });

  it('saveBoardStaleRules проверяет право управления доской (assertBoardManage)', async () => {
    mocks.assertBoardManage.mockRejectedValueOnce(Object.assign(new Error('Запрещено'), { status: 403 }));
    await expect(saveBoardStaleRules(5, { autoArchiveDays: 14 }, memberViewer))
      .rejects.toMatchObject({ status: 403 });

    mocks.query.mockResolvedValueOnce({
      rows: [{ autoArchiveDays: 14, autoCancelDays: null }],
    });
    const saved = await saveBoardStaleRules(5, { autoArchiveDays: 14, autoCancelDays: null }, adminViewer);
    expect(mocks.assertBoardManage).toHaveBeenCalledWith(5, adminViewer);
    expect(saved).toEqual({ autoArchiveDays: 14, autoCancelDays: null });
  });

  it('runBoardStaleAutomationSweep убирает выполненные карточки с доски (без удаления задачи) и отменяет залежавшиеся открытые с системным комментарием', async () => {
    const queryAllAccounts = vi.fn().mockResolvedValueOnce({
      rows: [
        { id: 7, accountId: 2, name: 'Спринт 12', autoArchiveDays: 14, autoCancelDays: 30 },
      ],
    });
    const accountsRun: number[] = [];
    const runInAccount = async <T>(acc: number, fn: () => Promise<T>): Promise<T> => {
      accountsRun.push(acc);
      return fn();
    };
    const queryInAccount = vi.fn()
      // Кандидаты на авто-архив (done)
      .mockResolvedValueOnce({ rows: [{ id: 101 }] })
      // Кандидаты на авто-отмену (stale open)
      .mockResolvedValueOnce({ rows: [{ id: 202 }] });

    const clientQuery = vi.fn()
      // archiveCardFromBoard(101): FOR UPDATE проверка -> найдена
      .mockResolvedValueOnce({ rows: [{ id: 101 }] })
      // archiveCardFromBoard(101): DELETE record_locations (запись не удаляется!)
      .mockResolvedValueOnce({ rows: [{ removed: 1, keptProjectId: null }] })
      // archiveCardFromBoard(101): INSERT record_actions system
      .mockResolvedValueOnce({ rows: [] })
      // cancelStaleCard(202): FOR UPDATE проверка -> найдена
      .mockResolvedValueOnce({ rows: [{ id: 202 }] })
      // cancelStaleCard(202): INSERT record_actions comment
      .mockResolvedValueOnce({ rows: [] });

    const setStatus = vi.fn().mockResolvedValue(undefined);

    const res = await runBoardStaleAutomationSweep({
      queryAllAccounts,
      runInAccount,
      query: queryInAccount,
      runTx: async (fn) => fn({ query: clientQuery } as never),
      setStatus,
    });

    expect(res).toEqual({ boardsChecked: 1, archived: 1, cancelled: 1 });
    expect(accountsRun).toEqual([2]);

    // Проверка авто-архива: удаляем из record_locations, не из records!
    const detachSql = String(clientQuery.mock.calls[1]![0]);
    expect(detachSql).toContain('DELETE FROM record_locations');
    expect(detachSql).not.toContain('DELETE FROM records');
    expect(clientQuery.mock.calls[2]![1]).toEqual([
      101,
      autoArchiveActionText('Спринт 12', 14),
      JSON.stringify({ kind: 'board_remove', source: 'board_auto_archive', boardId: 7, days: 14 }),
    ]);

    // Проверка авто-отмены: перевод в cancelled (system: true) + системный комментарий
    expect(setStatus).toHaveBeenCalledWith(expect.anything(), 202, 'cancelled', null, { system: true });
    expect(clientQuery.mock.calls[4]![1]).toEqual([
      202,
      autoCancelComment(30),
      JSON.stringify({ by: 'system', source: 'board_auto_cancel', boardId: 7, days: 30 }),
    ]);
    expect(autoCancelComment(30)).toBe('Автоматически отменена: без движения 30 дн.');
  });

  it('runBoardStaleAutomationSweep пропускает доски без правил и продолжает при ошибке одной карточки', async () => {
    const queryAllAccounts = vi.fn().mockResolvedValueOnce({
      rows: [{ id: 8, accountId: 1, name: 'Канбан', autoArchiveDays: 7, autoCancelDays: null }],
    });
    const queryInAccount = vi.fn().mockResolvedValueOnce({ rows: [{ id: 301 }, { id: 302 }] });
    let attempt = 0;
    const runTx = vi.fn(async (fn) => {
      attempt += 1;
      if (attempt === 1) throw new Error('lock timeout');
      return fn({
        query: vi.fn()
          .mockResolvedValueOnce({ rows: [{ id: 302 }] })
          .mockResolvedValueOnce({ rows: [{ removed: 1, keptProjectId: null }] })
          .mockResolvedValueOnce({ rows: [] }),
      } as never);
    });

    const res = await runBoardStaleAutomationSweep({
      queryAllAccounts,
      runInAccount: async (_acc, fn) => fn(),
      query: queryInAccount,
      runTx,
    });
    expect(res).toEqual({ boardsChecked: 1, archived: 1, cancelled: 0 });
  });
});
