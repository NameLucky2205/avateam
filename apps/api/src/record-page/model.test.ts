// Чистые модульные тесты сохранения страницы записи и разделения источника правок ERP vs GitLab (#583).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));

import { copyRecordPageInTx, hasRecordPage, saveRecordPage } from './model.js';

describe('record-page/model (#583)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
    mocks.query.mockResolvedValue({ rows: [{}], rowCount: 1 });
    mocks.txQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  it('помечает правку по умолчанию как source=erp, а синхронизацию GitLab как source=gitlab и не смешивает их сеансы', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // SELECT before FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ recordId: 50, content: '<p>Из GitLab</p>', updatedAt: '2026-12-30T10:00:00.000Z', updatedBy: 10 }],
      }) // INSERT record_pages
      .mockResolvedValueOnce({ rows: [] }) // SELECT recent record_actions
      .mockResolvedValueOnce({ rows: [] }); // INSERT record_actions

    await saveRecordPage(50, '<p>Из GitLab</p>', 10, { source: 'gitlab' });

    const recentGitlab = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes("payload->>'kind'='page'"));
    expect(recentGitlab?.[1]).toEqual([50, 10, 30, 'gitlab']);
    const insertGitlab = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(JSON.parse(String(insertGitlab?.[1]?.[3]))).toMatchObject({ kind: 'page', source: 'gitlab' });

    mocks.txQuery.mockReset();
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [{ recordId: 50, content: '<p>Из GitLab</p>', plain: 'Из GitLab', updatedAt: '2026-12-30T10:00:00.000Z', updatedBy: 10 }],
      })
      .mockResolvedValueOnce({
        rows: [{ recordId: 50, content: '<p>Правка ERP</p>', updatedAt: '2026-12-30T10:05:00.000Z', updatedBy: 10 }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await saveRecordPage(50, '<p>Правка ERP</p>', 10);

    const recentErp = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes("payload->>'kind'='page'"));
    expect(recentErp?.[1]).toEqual([50, 10, 30, 'erp']);
    const insertErp = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(JSON.parse(String(insertErp?.[1]?.[3]))).toMatchObject({ kind: 'page', source: 'erp' });
  });

  it('не перезаписывает запись и не двигает updated_at при повторном сохранении того же текста', async () => {
    mocks.txQuery.mockResolvedValueOnce({
      rows: [{
        recordId: 50,
        content: '<p>Без изменений</p>',
        plain: 'Без изменений',
        updatedAt: '2026-12-30T10:00:00.000Z',
        updatedBy: 10,
      }],
    });

    const page = await saveRecordPage(50, '<p>Без изменений</p>', 20);

    expect(page).toEqual({
      recordId: 50,
      content: '<p>Без изменений</p>',
      updatedAt: '2026-12-30T10:00:00.000Z',
      updatedBy: 10,
    });
    expect(mocks.txQuery).toHaveBeenCalledTimes(1);
  });

  it('при сохранении страницы очищает устаревший _weeekDescription из records.data (#588)', async () => {
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // SELECT before FOR UPDATE
      .mockResolvedValueOnce({
        rows: [{ recordId: 77, content: '<p>Новое описание</p>', updatedAt: '2026-12-30T10:00:00.000Z', updatedBy: 10 }],
      }) // INSERT record_pages
      .mockResolvedValueOnce({ rows: [] }) // SELECT recent record_actions
      .mockResolvedValueOnce({ rows: [] }) // INSERT record_actions
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // UPDATE records SET data = data - '_weeekDescription'

    await saveRecordPage(77, '<p>Новое описание</p>', 10);

    const stripCall = mocks.txQuery.mock.calls.find(([sql]) => String(sql).includes("data - '_weeekDescription'"));
    expect(stripCall).toBeTruthy();
    expect(stripCall?.[1]).toEqual([77, 1]);
  });

  it('copyRecordPageInTx копирует актуальную страницу record_pages с учётом account_id и hasRecordPage проверяет её наличие (#542)', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });
    expect(await hasRecordPage(50)).toBe(true);
    expect(mocks.query).toHaveBeenCalledWith(
      'SELECT 1 FROM record_pages WHERE account_id=$1 AND record_id=$2 LIMIT 1',
      [1, 50],
    );

    const client = { query: vi.fn().mockResolvedValueOnce({ rowCount: 1, rows: [] }) };
    const copied = await copyRecordPageInTx(client as never, 1, 50, 99, 10);
    expect(copied).toBe(true);
    const [sql, params] = client.query.mock.calls[0]!;
    expect(String(sql)).toContain('INSERT INTO record_pages');
    expect(String(sql)).toContain('FROM record_pages');
    expect(String(sql)).toContain('WHERE account_id = $1 AND record_id = $2');
    expect(params).toEqual([1, 50, 99, 10]);
  });
});
