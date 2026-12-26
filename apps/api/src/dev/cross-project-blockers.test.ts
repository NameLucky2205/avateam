import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  recordReadScopeSql: vi.fn(),
  compositionOf: vi.fn(),
  releaseHeads: vi.fn(),
  readScopeForRecords: vi.fn(),
  readScopeOf: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  releaseHeads: mocks.releaseHeads,
}));
vi.mock('./project-access.js', () => ({
  readScopeForRecords: mocks.readScopeForRecords,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: mocks.visibleProjectTitles,
}));

import {
  HIDDEN_CROSS_PROJECT_BLOCKER_KEY,
  HIDDEN_CROSS_PROJECT_BLOCKER_TITLE,
  isCrossProjectBlocker,
  queryCardBlockers,
  readReleaseCrossProjectBlockers,
  summarizeCardBlockers,
} from './cross-project-blockers.js';

const memberViewer: Viewer = { userId: 7, role: 'member', isStaff: true };
const externalViewer: Viewer = { userId: 9, role: 'member', isStaff: false };

describe('dev/cross-project-blockers (#432)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.recordReadScopeSql.mockReturnValue('AND r.id NOT IN (999)');
    mocks.readScopeForRecords.mockResolvedValue({});
    mocks.readScopeOf.mockResolvedValue({ hiddenIds: [999] });
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([
      [100, 'WEB'],
      [200, 'API'],
    ]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([
      [10, 'Портал Web'],
      [20, 'Ядро API'],
    ]));
  });

  it('isCrossProjectBlocker определяет задачи из другого проекта', () => {
    expect(isCrossProjectBlocker(10, 20)).toBe(true);
    expect(isCrossProjectBlocker(null, 20)).toBe(true);
    expect(isCrossProjectBlocker(10, 10)).toBe(false);
    expect(isCrossProjectBlocker(10, null)).toBe(false);
    expect(isCrossProjectBlocker(undefined, undefined)).toBe(false);
  });

  it('summarizeCardBlockers помечает кросс-проектный блокер и строго маскирует скрытый блокер чужого приватного проекта', () => {
    const map = summarizeCardBlockers([
      // Видимый блокер в том же проекте
      {
        direction: 'blocked_by',
        cardId: 100,
        blockerId: 101,
        blockerTitle: 'Внутренняя задача',
        cardProjectId: 10,
        blockerProjectId: 10,
        blockerVisible: true,
      },
      // Видимый кросс-проектный блокер
      {
        direction: 'blocked_by',
        cardId: 100,
        blockerId: 200,
        blockerTitle: 'Добавить эндпоинт оплаты',
        cardProjectId: 10,
        blockerProjectId: 20,
        blockerVisible: true,
      },
      // Скрытый кросс-проектный блокер из закрытого проекта 99 — секретное название не должно утечь!
      {
        direction: 'blocked_by',
        cardId: 100,
        blockerId: 999,
        blockerTitle: 'СЕКРЕТНАЯ ЗАДАЧА СБ',
        cardProjectId: 10,
        blockerProjectId: 99,
        blockerVisible: false,
      },
      // Дубль скрытого кросс-проектного блокера (blocks + depends) — должен схлопнуться в один
      {
        direction: 'blocked_by',
        cardId: 100,
        blockerId: 999,
        blockerTitle: 'СЕКРЕТНАЯ ЗАДАЧА СБ',
        cardProjectId: 10,
        blockerProjectId: 99,
        blockerVisible: false,
      },
      // Скрытая задача в том же проекте — не раскрывается
      {
        direction: 'blocked_by',
        cardId: 100,
        blockerId: 102,
        blockerTitle: 'Скрытая в том же проекте',
        cardProjectId: 10,
        blockerProjectId: 10,
        blockerVisible: false,
      },
      // Скрытая задача, которую блокирует карточка — не считается в blockingCount
      {
        direction: 'blocking',
        cardId: 100,
        blockerId: 998,
        blockerTitle: 'Секретная зависимая',
        cardProjectId: 10,
        blockerProjectId: 99,
        blockerVisible: false,
      },
    ]);

    const summary = map.get(100)!;
    expect(summary.blockedByCount).toBe(3);
    expect(summary.blockingCount).toBe(0);
    expect(summary.blockedBy).toEqual([
      { id: 101, key: 'AVA-101', title: 'Внутренняя задача' },
      {
        id: 200,
        key: 'AVA-200',
        title: 'Добавить эндпоинт оплаты',
        projectId: 20,
        projectName: null,
        crossProject: true,
        hidden: false,
      },
      {
        id: 0,
        key: HIDDEN_CROSS_PROJECT_BLOCKER_KEY,
        title: HIDDEN_CROSS_PROJECT_BLOCKER_TITLE,
        projectId: null,
        projectName: null,
        crossProject: true,
        hidden: true,
      },
    ]);

    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('СЕКРЕТНАЯ ЗАДАЧА СБ');
    expect(serialized).not.toContain('999');
  });

  it('queryCardBlockers обогащает видимый кросс-проектный блокер именем проекта и НЕ раскрывает скрытый проект', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          direction: 'blocked_by',
          cardId: 100,
          blockerId: 200,
          cardProjectId: 10,
          blockerProjectId: 20,
          blockerVisible: true,
          blockerTitle: 'Обновить контракт API',
        },
        {
          direction: 'blocked_by',
          cardId: 100,
          blockerId: 999,
          cardProjectId: 10,
          blockerProjectId: 99,
          blockerVisible: false,
          blockerTitle: null,
        },
      ],
    });

    const res = await queryCardBlockers([100], 1, memberViewer, { hiddenIds: [999] });
    const card = res.get(100)!;

    // Скрытый ID 999 НЕ должен запрашиваться ни в projectKeysOfRecords, ни в visibleProjectTitles
    expect(mocks.projectKeysOfRecords).toHaveBeenCalledWith([200], 1);
    expect(mocks.visibleProjectTitles).toHaveBeenCalledWith(memberViewer, [20]);

    expect(card.blockedBy).toEqual([
      {
        id: 200,
        key: 'API-200',
        title: 'Обновить контракт API',
        projectId: 20,
        projectName: 'Ядро API',
        crossProject: true,
        hidden: false,
      },
      {
        id: 0,
        key: 'Скрыто',
        title: 'Скрытая задача другого проекта',
        projectId: null,
        projectName: null,
        crossProject: true,
        hidden: true,
      },
    ]);
  });

  it('queryCardBlockers скрывает projectId и projectName, если задача видна, но сам проект закрыт для viewer', async () => {
    mocks.visibleProjectTitles.mockResolvedValueOnce(new Map()); // проект 30 не виден viewer
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          direction: 'blocked_by',
          cardId: 100,
          blockerId: 200,
          cardProjectId: 10,
          blockerProjectId: 30,
          blockerVisible: true,
          blockerTitle: 'Задача со сторонним проектом',
        },
      ],
    });

    const res = await queryCardBlockers([100], 1, memberViewer);
    const entry = res.get(100)!.blockedBy[0]!;
    expect(entry.crossProject).toBe(true);
    expect(entry.hidden).toBe(false);
    expect(entry.projectId).toBeNull();
    expect(entry.projectName).toBeNull();
  });

  it('readReleaseCrossProjectBlockers возвращает риски релиза со строгой RBAC-маскировкой приватных проектов', async () => {
    mocks.releaseHeads.mockResolvedValueOnce([{
      id: 55,
      boardId: 500,
      name: 'Релиз 2.0',
      version: '2.0',
      endsOn: '2026-12-30',
      closedAt: null,
      productId: 10,
      productName: 'Портал Web',
    }]);
    mocks.compositionOf.mockResolvedValueOnce([
      { releaseId: 55, recordId: 100 },
    ]);
    // 1. Открытые видимые задачи релиза
    mocks.query.mockResolvedValueOnce({
      rows: [{ id: '100', title: 'Форма оплаты', projectId: '10' }],
    });
    // 2. Запрос блокеров из queryCardBlockers
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          direction: 'blocked_by',
          cardId: 100,
          blockerId: 200,
          cardProjectId: 10,
          blockerProjectId: 20,
          blockerVisible: true,
          blockerTitle: 'Методы эквайринга',
        },
        {
          direction: 'blocked_by',
          cardId: 100,
          blockerId: 999,
          cardProjectId: 10,
          blockerProjectId: 99,
          blockerVisible: false,
          blockerTitle: null,
        },
      ],
    });

    const risks = await readReleaseCrossProjectBlockers(memberViewer, 500);
    expect(risks).not.toBeNull();
    expect(risks!.count).toBe(2);
    expect(risks!.items).toEqual([
      {
        taskId: 100,
        taskKey: 'WEB-100',
        taskTitle: 'Форма оплаты',
        taskProjectId: 10,
        taskProjectName: 'Портал Web',
        blocker: {
          id: 200,
          key: 'API-200',
          title: 'Методы эквайринга',
          projectId: 20,
          projectName: 'Ядро API',
          crossProject: true,
          hidden: false,
        },
      },
      {
        taskId: 100,
        taskKey: 'WEB-100',
        taskTitle: 'Форма оплаты',
        taskProjectId: 10,
        taskProjectName: 'Портал Web',
        blocker: {
          id: null,
          key: 'Скрыто',
          title: 'Скрытая задача другого проекта',
          projectId: null,
          projectName: null,
          crossProject: true,
          hidden: true,
        },
      },
    ]);

    // Внешний пользователь не получает список рисков релиза
    expect(await readReleaseCrossProjectBlockers(externalViewer, 500)).toBeNull();
  });
});
