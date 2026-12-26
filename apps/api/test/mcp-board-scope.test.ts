import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GitLab #148: у досок умолчание среза задач одно — сервер без taskScope,
 * экран и MCP. MCP передавал «все» жёстко: ключу клиентской учётки это давало
 * 403, тогда как HTTP без параметра отдаёт ему его задачи.
 */
const mocks = vi.hoisted(() => ({
  listBoards: vi.fn(async () => []), boardCards: vi.fn(async () => []), assertBoardAccess: vi.fn(async () => undefined),
}));
vi.mock('../src/dev/boards.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/dev/boards.js')>()),
  listBoards: mocks.listBoards, boardCards: mocks.boardCards, assertBoardAccess: mocks.assertBoardAccess,
}));

import { findTool } from '../src/mcp/tools.js';

const staff = { userId: 174, role: 'admin' as const, isStaff: true };
const client = { userId: 900, role: 'member' as const, isStaff: false };

beforeEach(() => { vi.clearAllMocks(); });

describe('MCP-инструменты досок — умолчание среза как у HTTP (GitLab #148)', () => {
  it.each([['сотрудник', staff], ['клиент', client]] as const)('list_boards и board_cards не навязывают срез: %s', async (_who, viewer) => {
    await findTool('list_boards')!.handler({}, viewer);
    await findTool('board_cards')!.handler({ boardId: 5 }, viewer);
    expect(mocks.listBoards).toHaveBeenCalledWith(null, viewer);
    expect(mocks.boardCards).toHaveBeenCalledWith(5, viewer);
  });
});
