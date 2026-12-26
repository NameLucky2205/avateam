import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const { query, transactionQuery, tx, changeStatus, gitSummaries } = vi.hoisted(() => ({
  query: vi.fn(),
  transactionQuery: vi.fn(),
  tx: vi.fn(),
  changeStatus: vi.fn(),
  gitSummaries: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query }, tx }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'Europe/Moscow' }));
vi.mock('../records.js', () => ({
  recordReadScopeSql: vi.fn(() => ''),
  setStatusInTransaction: changeStatus,
  createRecord: vi.fn(),
}));
vi.mock('../git/card-summary.js', () => ({ gitCardSummaries: gitSummaries }));
vi.mock('./board-name.js', () => ({
  assertBoardNameFree: async () => undefined,
  assertBoardRenameFree: async () => undefined,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: vi.fn(),
  getProjectVisibility: vi.fn(),
  assertProjectScopeChange: vi.fn(),
  projectVisibilitySql: () => 'TRUE',
  readScopeOf: async () => ({ hiddenIds: [] }),
  notHiddenSql: () => 'TRUE',
}));

import {
  boardCards,
  boardTransitions,
  buildBoardTransitions,
  createBoard,
  listBoards,
  moveRecord,
  summarizeCardBlockers,
  updateBoard,
} from './boards.js';

const client = { query: transactionQuery };
const row = (rows: unknown[]) => ({ rows, rowCount: rows.length });
const adminViewer: Viewer = { userId: 81, role: 'admin', isStaff: true };
const memberViewer: Viewer = { userId: 82, role: 'member', isStaff: true };

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue(row([]));
  transactionQuery.mockResolvedValue(row([]));
  tx.mockImplementation(async (run) => run(client));
  gitSummaries.mockResolvedValue(new Map());
});

describe('GitLab #153: граф переходов статусов доски и комментарий при переносе', () => {
  const statuses = [
    { id: 1, key: 'new' },
    { id: 2, key: 'in_progress' },
    { id: 3, key: 'review' },
    { id: 4, key: 'done' },
    { id: 5, key: 'cancelled' },
  ];

  it('без настроенного графа возвращает hasGraph = false', () => {
    const res = buildBoardTransitions(statuses, [], 'member');
    expect(res.hasGraph).toBe(false);
    expect(res.byFromStatusId).toEqual({});
    expect(res.byFromStatusKey).toEqual({});
  });

  it('фильтрует переходы по роли и сохраняет requireComment', () => {
    const transitions = [
      { fromStatusId: 1, toStatusId: 2, requireComment: false, allowedRoles: null },
      { fromStatusId: 2, toStatusId: 3, requireComment: true, allowedRoles: ['admin', 'member'] },
      { fromStatusId: 3, toStatusId: 4, requireComment: false, allowedRoles: ['admin', 'owner'] },
      { fromStatusId: null, toStatusId: 5, requireComment: true, allowedRoles: null },
    ];

    const forMember = buildBoardTransitions(statuses, transitions, 'member');
    expect(forMember.hasGraph).toBe(true);
    expect(forMember.byFromStatusKey['new']).toEqual([
      { toStatusId: 2, toStatusKey: 'in_progress', requireComment: false },
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ]);
    expect(forMember.byFromStatusKey['in_progress']).toEqual([
      { toStatusId: 3, toStatusKey: 'review', requireComment: true },
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ]);
    // Переход review -> done запрещён роли member, остаётся только wildcard cancelled.
    expect(forMember.byFromStatusKey['review']).toEqual([
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ]);

    const forAdmin = buildBoardTransitions(statuses, transitions, 'admin');
    expect(forAdmin.byFromStatusKey['review']).toEqual([
      { toStatusId: 4, toStatusKey: 'done', requireComment: false },
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ]);
  });

  it('конкретный fromStatusId имеет приоритет над wildcard (включая запрет роли и requireComment)', () => {
    const transitions = [
      // Wildcard разрешает cancelled всем с комментарием
      { fromStatusId: null, toStatusId: 5, requireComment: true, allowedRoles: null },
      // Конкретный из done -> cancelled только для admin и без комментария
      { fromStatusId: 4, toStatusId: 5, requireComment: false, allowedRoles: ['admin'] },
    ];

    const forMember = buildBoardTransitions(statuses, transitions, 'member');
    expect(forMember.byFromStatusKey['new']).toEqual([
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: true },
    ]);
    // Из done конкретное правило перекрыло wildcard и запретило member.
    expect(forMember.byFromStatusKey['done']).toEqual([]);

    const forAdmin = buildBoardTransitions(statuses, transitions, 'admin');
    expect(forAdmin.byFromStatusKey['done']).toEqual([
      { toStatusId: 5, toStatusKey: 'cancelled', requireComment: false },
    ]);
  });

  it('boardTransitions читает статусы и переходы типа задач доски', async () => {
    query
      .mockResolvedValueOnce(row([{ projectId: null }])) // assertBoardAccess
      .mockResolvedValueOnce(row([{ statusSetId: 7 }]))  // board object_type status_set_id
      .mockResolvedValueOnce(row([
        { id: 1, key: 'new' },
        { id: 2, key: 'in_progress' },
      ]))
      .mockResolvedValueOnce(row([
        { fromStatusId: 1, toStatusId: 2, requireComment: true, allowedRoles: ['member'] },
      ]));

    const res = await boardTransitions(10, memberViewer);
    expect(res.hasGraph).toBe(true);
    expect(res.byFromStatusId[1]).toEqual([
      { toStatusId: 2, toStatusKey: 'in_progress', requireComment: true },
    ]);
  });

  it('moveRecord передаёт comment и role в setStatusInTransaction', async () => {
    query
      .mockResolvedValueOnce(row([{ boardId: 2, statusKey: 'review', columnName: 'На проверке' }]))
      .mockResolvedValueOnce(row([{ projectId: null }])) // assertBoardAccess (через assertBoardOpen)
      .mockResolvedValueOnce(row([{ closedAt: null }])); // assertBoardOpen
    transactionQuery
      .mockResolvedValueOnce(row([{ id: 9, statusKey: 'in_progress', statusName: 'В работе', statusActive: true }]))
      .mockResolvedValueOnce(row([{ isPrimary: true, columnId: 10 }]));

    const res = await moveRecord(9, 20, 81, 100, undefined, adminViewer, {
      comment: 'Готово к ревью',
    });

    expect(res).toEqual({ statusChanged: true });
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'review', 81, {
      comment: 'Готово к ревью',
      role: 'admin',
    });
  });

  it('moveRecord с comment без viewer передаёт { comment } в setStatusInTransaction', async () => {
    query
      .mockResolvedValueOnce(row([{ boardId: 2, statusKey: 'review', columnName: 'На проверке' }]))
      .mockResolvedValueOnce(row([{ closedAt: null }]));
    transactionQuery
      .mockResolvedValueOnce(row([{ id: 9, statusKey: 'in_progress', statusName: 'В работе', statusActive: true }]))
      .mockResolvedValueOnce(row([{ isPrimary: true, columnId: 10 }]));

    await moveRecord(9, 20, 81, 100, undefined, undefined, { comment: 'Обоснование' });
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'review', 81, { comment: 'Обоснование' });
  });
});

describe('GitLab #155, #335: пакетный расчёт открытых блокеров и блокируемых карточек доски', () => {
  it('summarizeCardBlockers считает уникальные блокеры, ключи AVA-… и blockingCount', () => {
    const map = summarizeCardBlockers([
      { direction: 'blocked_by', cardId: 10, blockerId: 1, blockerTitle: 'Сделать миграцию' },
      { direction: 'blocked_by', cardId: 10, blockerId: 1, blockerTitle: 'Сделать миграцию' }, // дубль от blocks + depends
      { direction: 'blocked_by', cardId: 10, blockerId: 2, blockerTitle: '' },
      { direction: 'blocked_by', cardId: 11, blockerId: 3, blockerTitle: 'Починить CI' },
      { direction: 'blocking', cardId: 11, blockerId: 20, blockerTitle: 'Зависимая 1' },
      { direction: 'blocking', cardId: 11, blockerId: 20, blockerTitle: 'Зависимая 1' }, // дубль
      { direction: 'blocking', cardId: 11, blockerId: 21, blockerTitle: 'Зависимая 2' },
    ]);

    expect(map.get(10)).toEqual({
      blockedByCount: 2,
      blockedByTitles: ['Сделать миграцию', '#2'],
      blockedByKeys: ['AVA-1', 'AVA-2'],
      blockedBy: [
        { id: 1, key: 'AVA-1', title: 'Сделать миграцию' },
        { id: 2, key: 'AVA-2', title: '#2' },
      ],
      blockingCount: 0,
    });
    expect(map.get(11)).toEqual({
      blockedByCount: 1,
      blockedByTitles: ['Починить CI'],
      blockedByKeys: ['AVA-3'],
      blockedBy: [{ id: 3, key: 'AVA-3', title: 'Починить CI' }],
      blockingCount: 2,
    });
  });

  it('boardCards обогащает карточки блокерами, ключами AVA-… и blockingCount одним пакетным запросом', async () => {
    query
      .mockResolvedValueOnce(row([
        { id: 100, columnId: 1, rank: 1, title: 'Заблокированная', seq: 100, typeKey: 'task', statusKey: 'new', statusName: 'Новая', statusActive: true, dueAt: null, estimate: 3, priority: null, frozen: false, subtasks: 0, subtasksDone: 0, parentId: null, assignees: [], canChange: true, isPrimary: true },
        { id: 101, columnId: 1, rank: 2, title: 'Блокирующая', seq: 101, typeKey: 'task', statusKey: 'new', statusName: 'Новая', statusActive: true, dueAt: null, estimate: 2, priority: null, frozen: false, subtasks: 0, subtasksDone: 0, parentId: null, assignees: [], canChange: true, isPrimary: true },
      ]))
      // Пакетный запрос блокеров — вернулись только открытые (закрытые отсечены WHERE RECORD_OPEN_SQL)
      .mockResolvedValueOnce(row([
        { direction: 'blocked_by', cardId: 100, blockerId: 50, blockerTitle: 'Баг авторизации' },
        { direction: 'blocked_by', cardId: 100, blockerId: 51, blockerTitle: 'Обновить схему' },
        { direction: 'blocking', cardId: 101, blockerId: 100, blockerTitle: 'Заблокированная' },
      ]));

    const cards = await boardCards(5);

    expect(cards).toHaveLength(2);
    expect(cards[0]!.blockedByCount).toBe(2);
    expect(cards[0]!.blockedByTitles).toEqual(['Баг авторизации', 'Обновить схему']);
    expect(cards[0]!.blockedByKeys).toEqual(['AVA-50', 'AVA-51']);
    expect(cards[0]!.blockingCount).toBe(0);
    expect(cards[1]!.blockedByCount).toBe(0);
    expect(cards[1]!.blockedByTitles).toBeUndefined();
    expect(cards[1]!.blockedByKeys).toBeUndefined();
    expect(cards[1]!.blockingCount).toBe(1);

    // Ровно один пакетный запрос к record_links для всех карточек доски (без N+1)
    const linkQueries = query.mock.calls.filter(([sql]) => String(sql).includes('FROM record_links'));
    expect(linkQueries).toHaveLength(1);
    const [blockerSql, blockerParams] = linkQueries[0]!;
    expect(String(blockerSql)).toContain("l.kind = 'blocks'");
    expect(String(blockerSql)).toContain("l.kind = 'depends'");
    expect(String(blockerSql)).toContain('r.deleted_at IS NULL');
    expect(String(blockerSql)).toContain('s.active');
    expect(blockerParams).toEqual([1, [100, 101]]);
  });

  it('при пустой доске не делает лишний запрос блокеров', async () => {
    query.mockResolvedValueOnce(row([]));
    const cards = await boardCards(5);
    expect(cards).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('GitLab #156: шкала оценки доски (estimateScale)', () => {
  it('createBoard сохраняет указанную шкалу оценки и возвращает её', async () => {
    transactionQuery.mockResolvedValue(row([{ id: 7 }]));
    query
      .mockResolvedValueOnce(row([{ id: 7, name: 'Спринт', kind: 'sprint', position: 0, moveOnStatus: false, estimateScale: 'tshirt' }]))
      .mockResolvedValueOnce(row([])); // columns

    const board = await createBoard({ name: 'Спринт', estimateScale: 'tshirt' }, 81);
    const insertCall = transactionQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO boards'));
    expect(insertCall).toBeTruthy();
    expect(String(insertCall![0])).toContain('estimate_scale');
    expect(insertCall![1]).toContain('tshirt');
    expect(board.estimateScale).toBe('tshirt');
  });

  it('updateBoard обновляет estimate_scale на доске', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 7 }]));
    query
      .mockResolvedValueOnce(row([{ id: 7, name: 'Спринт', kind: 'sprint', position: 0, moveOnStatus: false, estimateScale: 'fibonacci' }]))
      .mockResolvedValueOnce(row([]));

    const updated = await updateBoard(7, { estimateScale: 'fibonacci' });
    const updateCall = transactionQuery.mock.calls.find(([sql]) => String(sql).includes('UPDATE boards SET'));
    expect(updateCall).toBeTruthy();
    expect(String(updateCall![0])).toContain('estimate_scale=');
    expect(updateCall![1]).toContain('fibonacci');
    expect(updated.estimateScale).toBe('fibonacci');
  });

  it('listBoards подставляет number по умолчанию, если в строке шкала не задана', async () => {
    query
      .mockResolvedValueOnce(row([
        { id: 1, name: 'A', kind: 'standard', position: 0, moveOnStatus: false, estimateScale: null },
        { id: 2, name: 'B', kind: 'sprint', position: 1, moveOnStatus: false, estimateScale: 'tshirt' },
      ]))
      .mockResolvedValueOnce(row([]));

    const boards = await listBoards();
    expect(boards.map((b) => b.estimateScale)).toEqual(['number', 'tshirt']);
  });
});

describe('GitLab #355: правила GitLab MR → статус на доске (gitMrRules)', () => {
  it('createBoard и updateBoard сохраняют git_mr_rules и возвращают нормализованный список', async () => {
    const rules = [
      { event: 'merged' as const, branch: 'staging', statusKey: 'review' },
      { event: 'merged' as const, branch: 'main', statusKey: 'done' },
    ];
    transactionQuery.mockResolvedValue(row([{ id: 9 }]));
    query
      .mockResolvedValueOnce(row([{ id: 9, name: 'Релиз', kind: 'standard', position: 0, moveOnStatus: false, estimateScale: 'number', gitMrRules: rules }]))
      .mockResolvedValueOnce(row([]));

    const board = await createBoard({ name: 'Релиз', gitMrRules: rules }, 81);
    const insertCall = transactionQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO boards'));
    expect(String(insertCall![0])).toContain('git_mr_rules');
    expect(insertCall![1]).toContain(JSON.stringify(rules));
    expect(board.gitMrRules).toEqual(rules);

    transactionQuery.mockResolvedValueOnce(row([{ id: 9 }]));
    query
      .mockResolvedValueOnce(row([{ id: 9, name: 'Релиз', kind: 'standard', position: 0, moveOnStatus: false, estimateScale: 'number', gitMrRules: null }]))
      .mockResolvedValueOnce(row([]));

    const cleared = await updateBoard(9, { gitMrRules: null });
    const updateCall = transactionQuery.mock.calls.find(([sql]) => String(sql).includes('UPDATE boards SET'));
    expect(String(updateCall![0])).toContain('git_mr_rules=');
    expect(cleared.gitMrRules).toBeNull();
  });
});

describe('GitLab #338: boardCards возвращает severity, component и environment', () => {
  it('нормализует severity (P0–P3), component и environment из records.data', async () => {
    query
      .mockResolvedValueOnce(row([
        {
          id: 501, parentId: null, columnId: 10, rank: 1, isPrimary: true,
          title: 'XSS в профиле', seq: 501, typeKey: 'task',
          statusKey: 'new', statusName: 'Новая', statusActive: true,
          dueAt: null, estimate: 2, priority: 1, frozen: false, tags: [],
          severity: 'p0', component: 'Security', environment: 'production',
          ttype: null, subtaskPreview: [], subtasks: 0, subtasksDone: 0,
          assignees: [], canChange: true,
        },
        {
          id: 502, parentId: null, columnId: 10, rank: 2, isPrimary: true,
          title: 'Обрезан тултип', seq: 502, typeKey: 'task',
          statusKey: 'new', statusName: 'Новая', statusActive: true,
          dueAt: null, estimate: null, priority: null, frozen: false, tags: [],
          severity: 'Minor', component: 'QA', environment: 'saastest',
          ttype: null, subtaskPreview: [], subtasks: 0, subtasksDone: 0,
          assignees: [], canChange: true,
        },
      ]))
      .mockResolvedValueOnce(row([]));

    const cards = await boardCards(7);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ id: 501, severity: 'P0', component: 'security', environment: 'prod' });
    expect(cards[1]).toMatchObject({ id: 502, severity: 'P3', component: 'qa', environment: 'saastest' });
  });
});
