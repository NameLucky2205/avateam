import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Новая доска рождается с включённой связью «статус ↔ колонка» (GitLab #336).
 *
 * Проверяем без базы, что createBoard пишет move_on_status явно и по умолчанию —
 * true, а явный moveOnStatus: false сохраняет false. Поведение setStatus и
 * пакетного включения — в test/board-status-sync.test.ts и test/board-move-batch.test.ts.
 */
const { query, transactionQuery, transaction } = vi.hoisted(() => ({
  query: vi.fn(), transactionQuery: vi.fn(), transaction: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query }, tx: transaction }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../records.js', () => ({
  recordReadScopeSql: vi.fn(() => ''), setStatusInTransaction: vi.fn(), createRecord: vi.fn(),
}));
// Имя доски проверяется отдельно (board-name.test.ts, GitLab #146).
vi.mock('./board-name.js', () => ({ assertBoardNameFree: async () => undefined, assertBoardRenameFree: async () => undefined }));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: vi.fn(), getProjectVisibility: vi.fn(), assertProjectScopeChange: vi.fn(),
  projectVisibilitySql: () => 'TRUE',
}));
import { createBoard, NEW_BOARD_MOVE_ON_STATUS } from './boards.js';

const row = (rows: unknown[]) => ({ rows, rowCount: rows.length });

/** Параметры INSERT INTO boards из транзакции createBoard. */
function boardInsert(): { sql: string; params: unknown[] } {
  const call = transactionQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO boards'));
  expect(call, 'createBoard вставляет доску').toBeTruthy();
  return { sql: String(call![0]), params: call![1] as unknown[] };
}

beforeEach(() => {
  vi.resetAllMocks();
  transactionQuery.mockResolvedValue(row([{ id: 5 }]));
  transaction.mockImplementation(async (run) => run({ query: transactionQuery }));
  // listBoards после вставки: одна доска с флагом из базы, колонок нет.
  query.mockResolvedValue(row([{ id: 5, name: 'Доска', kind: 'standard', position: 0, moveOnStatus: false }]));
});

describe('автоматизация новой доски', () => {
  it('умолчание — автоперенос включён (GitLab #336)', () => {
    expect(NEW_BOARD_MOVE_ON_STATUS).toBe(true);
  });

  it('без moveOnStatus пишет move_on_status = true явно', async () => {
    await createBoard({ name: 'Доска' }, 81);

    const { sql, params } = boardInsert();
    expect(sql).toContain('move_on_status');
    expect(params.at(-1)).toBe(true);
  });

  it('moveOnStatus: false при создании — так и сохраняет', async () => {
    await createBoard({ name: 'Доска', moveOnStatus: false }, 81);

    expect(boardInsert().params.at(-1)).toBe(false);
  });
});
