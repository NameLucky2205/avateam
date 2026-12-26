// Unit-тесты MCP-инструментов релизов продукта (GitLab #453).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getRecord: vi.fn(),
  readReleaseList: vi.fn(),
  releaseHeads: vi.fn(),
  releasesOfTasks: vi.fn(),
  readReleaseCard: vi.fn(),
  readReleaseTasks: vi.fn(),
  readReleaseBuild: vi.fn(),
  productsForRelease: vi.fn(),
  createRelease: vi.fn(),
  saveRelease: vi.fn(),
  setTaskRelease: vi.fn(),
  startRelease: vi.fn(),
  assertReleaseCloseAccess: vi.fn(),
  previewReleaseClose: vi.fn(),
  closeReleaseBoard: vi.fn(),
}));

vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../records.js')>();
  return { ...actual, getRecord: mocks.getRecord };
});
vi.mock('../dev/release-list.js', () => ({ readReleaseList: mocks.readReleaseList }));
vi.mock('../dev/product-releases.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/product-releases.js')>();
  return {
    ...actual,
    releaseHeads: mocks.releaseHeads,
    releasesOfTasks: mocks.releasesOfTasks,
  };
});
vi.mock('../dev/release-passport.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/release-passport.js')>();
  return {
    ...actual,
    readReleaseCard: mocks.readReleaseCard,
    startRelease: mocks.startRelease,
  };
});
vi.mock('../dev/release-tasks.js', () => ({ readReleaseTasks: mocks.readReleaseTasks }));
vi.mock('../dev/release-build.js', () => ({
  productsForRelease: mocks.productsForRelease,
  createRelease: mocks.createRelease,
  readReleaseBuild: mocks.readReleaseBuild,
}));
vi.mock('../dev/product-release-actions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/product-release-actions.js')>();
  return {
    ...actual,
    saveRelease: mocks.saveRelease,
    setTaskRelease: mocks.setTaskRelease,
  };
});
vi.mock('../dev/release-close.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dev/release-close.js')>();
  return {
    ...actual,
    assertReleaseCloseAccess: mocks.assertReleaseCloseAccess,
    previewReleaseClose: mocks.previewReleaseClose,
    closeReleaseBoard: mocks.closeReleaseBoard,
  };
});

import { ReleaseCarryRequiredError } from '../dev/release-close.js';
import { DEFAULT_KEY_TOOLS, keyToolCatalog } from './key-policy.js';
import { findTool, InvalidToolArgs, type McpTool } from './tools.js';

const ADMIN: Viewer = { userId: 10, role: 'admin', isStaff: true };
const RESPONSIBLE: Viewer = { userId: 20, role: 'member', isStaff: true };
const REGULAR_MEMBER: Viewer = { userId: 30, role: 'member', isStaff: true };
const EXTERNAL: Viewer = { userId: 99, role: 'member', isStaff: false };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

const SAMPLE_HEAD = {
  id: 5,
  boardId: 50,
  name: 'Релиз 2.4',
  version: '2.4.0',
  endsOn: '2026-12-20',
  closedAt: null,
  productId: 100,
  productName: 'Core ERP',
};

const SAMPLE_CARD = {
  ...SAMPLE_HEAD,
  total: 4,
  closed: 2,
  percent: 50,
  projects: [{ projectId: 100, projectName: 'Core ERP', total: 4, closed: 2, percent: 50 }],
  state: 'active' as const,
  why: 'Ускорить отчёты',
  audience: 'Команды',
  success: 'p95 < 200ms',
  owner: { id: 20, name: 'Ответственный', active: true },
  startedAt: '2026-12-01T10:00:00.000Z',
  releasedAt: null,
  missing: [],
  changes: { planned: 3, added: 1, removed: 0 },
  forecast: { p50: '2026-12-18', p85: '2026-12-25', historyWeeks: 12, minWeeks: 4 },
  canRun: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.can.mockResolvedValue(true);
  mocks.releaseHeads.mockResolvedValue([SAMPLE_HEAD]);
  mocks.readReleaseCard.mockResolvedValue(SAMPLE_CARD);
  mocks.readReleaseTasks.mockResolvedValue({ tasks: [], gone: [] });
  mocks.readReleaseBuild.mockResolvedValue(null);
  mocks.releasesOfTasks.mockResolvedValue(new Map());
  mocks.assertReleaseCloseAccess.mockResolvedValue(undefined);
});

describe('регистрация инструментов релизов и политика ключей (#453)', () => {
  it('чтение входит в набор по умолчанию, мутации — только явно, все в группе planning', () => {
    for (const name of ['list_releases', 'get_release']) {
      expect(DEFAULT_KEY_TOOLS).toContain(name);
      expect(keyToolCatalog().find((t) => t.name === name)).toMatchObject({
        group: 'planning', readOnly: true, byDefault: true,
      });
    }
    for (const name of ['create_release', 'add_task_to_release', 'move_release_task', 'launch_release', 'close_release']) {
      expect(DEFAULT_KEY_TOOLS).not.toContain(name);
      expect(keyToolCatalog().find((t) => t.name === name)).toMatchObject({
        group: 'planning', readOnly: false, byDefault: false,
      });
    }
  });
});

describe('MCP релизы продукта (#453)', () => {
  it('list_releases фильтрует по продукту и статусу и закрыт для внешних пользователей', async () => {
    await expect(tool('list_releases').handler({}, EXTERNAL)).rejects.toMatchObject({ status: 403 });

    mocks.readReleaseList.mockResolvedValue({
      product: null,
      creatable: [{ id: 100, title: 'Core ERP', gaps: [] }],
      items: [
        { ...SAMPLE_HEAD, id: 5, productId: 100, state: 'active' },
        { ...SAMPLE_HEAD, id: 6, productId: 100, state: 'released' },
        { ...SAMPLE_HEAD, id: 7, productId: 200, state: 'draft' },
      ],
    });

    const openForProduct = await tool('list_releases').handler({ productId: 100, status: 'open' }, ADMIN) as {
      items: Array<{ id: number }>; count: number;
    };
    expect(openForProduct.count).toBe(1);
    expect(openForProduct.items.map((r) => r.id)).toEqual([5]);

    const releasedOnly = await tool('list_releases').handler({ status: 'released' }, ADMIN) as {
      items: Array<{ id: number }>; count: number;
    };
    expect(releasedOnly.items.map((r) => r.id)).toEqual([6]);
  });

  it('get_release собирает карточку, состав, прогноз и расчёт рисков', async () => {
    mocks.readReleaseTasks.mockResolvedValue({
      tasks: [
        { id: 1, closed: false, estimate: null, returns: 2, code: null },
        { id: 2, closed: true, estimate: 3, returns: 0, code: { stage: 'prod', live: false, reached: 'test', since: null } },
      ],
      gone: [{ id: 9, title: 'Ушедшая', why: 'removed' }],
    });
    mocks.readReleaseBuild.mockResolvedValue({
      capacity: { forecast: SAMPLE_CARD.forecast },
      milestones: [],
      parts: [{ id: 1, milestoneId: null, viaBoard: false, canChange: true, waits: [{ id: 99, key: 'AVA-99', title: 'Блокер' }] }],
    });

    const res = await tool('get_release').handler({ releaseId: 5 }, ADMIN) as {
      release: typeof SAMPLE_CARD;
      risks: Record<string, unknown>;
      tasks: unknown[];
      gone: unknown[];
    };
    expect(res.release.id).toBe(5);
    expect(res.tasks).toHaveLength(2);
    expect(res.gone).toHaveLength(1);
    expect(res.risks).toMatchObject({
      forecastSlip: true,
      forecastP85: '2026-12-25',
      endsOn: '2026-12-20',
      unestimatedOpenCount: 1,
      returnedTasksCount: 1,
      scopeCreepAdded: 1,
      externalBlockersCount: 1,
      closedNotOnProdCount: 1,
    });

    await expect(tool('get_release').handler({}, ADMIN)).rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('create_release поддерживает dry_run=true и сохраняет goal/targetDate при создании', async () => {
    mocks.productsForRelease.mockResolvedValueOnce([{ id: 100, title: 'Core ERP', gaps: [] }]);
    const preview = await tool('create_release').handler({
      productId: 100,
      name: 'Релиз 2.5',
      version: '2.5.0',
      goal: 'Новая аналитика',
      targetDate: '2026-12-30',
      dry_run: true,
    }, ADMIN);
    expect(preview).toMatchObject({
      dryRun: true,
      productId: 100,
      name: 'Релиз 2.5',
      version: '2.5.0',
      why: 'Новая аналитика',
      endsOn: '2026-12-30',
    });
    expect(mocks.createRelease).not.toHaveBeenCalled();

    // Пробелы продукта отклоняются и в dry_run=true.
    mocks.productsForRelease.mockResolvedValueOnce([{ id: 100, title: 'Core ERP', gaps: ['ответственный'] }]);
    await expect(tool('create_release').handler({
      productId: 100, name: 'Релиз 2.5', dry_run: true,
    }, ADMIN)).rejects.toMatchObject({ status: 409, code: 'product_incomplete' });

    // Неверная дата отклоняется.
    await expect(tool('create_release').handler({
      productId: 100, name: 'Релиз 2.5', targetDate: '30.12.2026',
    }, ADMIN)).rejects.toBeInstanceOf(InvalidToolArgs);

    mocks.createRelease.mockResolvedValue({ ...SAMPLE_HEAD, id: 8, boardId: 80, name: 'Релиз 2.5' });
    mocks.saveRelease.mockResolvedValue({ ...SAMPLE_HEAD, id: 8, boardId: 80 });
    mocks.readReleaseCard.mockResolvedValueOnce({ ...SAMPLE_CARD, id: 8, boardId: 80, why: 'Новая аналитика' });

    const created = await tool('create_release').handler({
      productId: 100,
      name: 'Релиз 2.5',
      version: '2.5.0',
      goal: 'Новая аналитика',
      targetDate: '2026-12-30',
    }, ADMIN);
    expect(mocks.createRelease).toHaveBeenCalledWith(
      { productId: 100, name: 'Релиз 2.5', version: '2.5.0', endsOn: '2026-12-30' },
      ADMIN,
    );
    expect(mocks.saveRelease).toHaveBeenCalledWith(80, { why: 'Новая аналитика' }, ADMIN);
    expect(created).toMatchObject({ id: 8, why: 'Новая аналитика' });
  });

  it('add_task_to_release требует reason для запущенного релиза (включая dry_run) и вызывает setTaskRelease', async () => {
    mocks.getRecord.mockResolvedValue({ id: 42, title: 'Задача 42' });

    // Запущенный релиз без reason в dry_run → 400 release_reason_required.
    await expect(tool('add_task_to_release').handler({
      releaseId: 5, recordId: 42, dry_run: true,
    }, ADMIN)).rejects.toMatchObject({ status: 400, code: 'release_reason_required' });

    const preview = await tool('add_task_to_release').handler({
      releaseId: 5, recordId: 42, reason: 'Срочный фикс', dry_run: true,
    }, ADMIN);
    expect(preview).toMatchObject({
      dryRun: true, releaseId: 5, isLaunched: true, reason: 'Срочный фикс',
      tasks: [{ recordId: 42, title: 'Задача 42', currentReleaseId: null }],
    });
    expect(mocks.setTaskRelease).not.toHaveBeenCalled();

    mocks.setTaskRelease.mockResolvedValue({ changed: 1 });
    const res = await tool('add_task_to_release').handler({
      releaseId: 5, recordId: 42, reason: 'Срочный фикс',
    }, ADMIN);
    expect(res).toEqual({ ok: true, releaseId: 5, boardId: 50, recordIds: [42], changed: 1 });
    expect(mocks.setTaskRelease).toHaveBeenCalledWith([42], 5, ADMIN, {
      move: false, fromCard: true, reason: 'Срочный фикс',
    });
  });

  it('move_release_task переносит задачу между релизами и в бэклог (targetReleaseId: null)', async () => {
    mocks.setTaskRelease.mockResolvedValue({ changed: 1 });

    const toBacklog = await tool('move_release_task').handler({
      recordId: 42, targetReleaseId: null,
    }, ADMIN);
    expect(toBacklog).toEqual({
      ok: true, destination: 'backlog', targetReleaseId: null, recordIds: [42], changed: 1,
    });
    expect(mocks.setTaskRelease).toHaveBeenCalledWith([42], null, ADMIN, {
      move: true, fromCard: false, reason: null,
    });

    const toOther = await tool('move_release_task').handler({
      recordId: 42, targetReleaseId: 5, reason: 'Перенос из 2.3',
    }, ADMIN);
    expect(toOther).toEqual({
      ok: true, destination: 'release', targetReleaseId: 5, recordIds: [42], changed: 1,
    });
    expect(mocks.setTaskRelease).toHaveBeenCalledWith([42], 5, ADMIN, {
      move: true, fromCard: true, reason: 'Перенос из 2.3',
    });
  });

  it('launch_release и close_release строго возвращают 403 постороннему сотруднику и допускают ответственного/админа', async () => {
    mocks.readReleaseCard.mockResolvedValue({ ...SAMPLE_CARD, canRun: false });

    // Обычный сотрудник (не ответственный, не admin/owner, canRun=false) → 403 всегда.
    await expect(tool('launch_release').handler({ releaseId: 5 }, REGULAR_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    await expect(tool('launch_release').handler({ releaseId: 5, dry_run: true }, REGULAR_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    await expect(tool('close_release').handler({ releaseId: 5, carryoverReleaseId: null }, REGULAR_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    await expect(tool('close_release').handler({ releaseId: 5, dry_run: true }, REGULAR_MEMBER))
      .rejects.toMatchObject({ status: 403 });
    expect(mocks.startRelease).not.toHaveBeenCalled();
    expect(mocks.closeReleaseBoard).not.toHaveBeenCalled();

    // Ответственный за релиз (userId=20) — допускается!
    mocks.startRelease.mockResolvedValue(undefined);
    const launched = await tool('launch_release').handler({ releaseId: 5 }, RESPONSIBLE);
    expect(launched).toMatchObject({ ok: true });
    expect(mocks.startRelease).toHaveBeenCalledWith(50, RESPONSIBLE);

    // Администратор — допускается; close_release с dry_run=true вызывает previewReleaseClose.
    mocks.previewReleaseClose.mockResolvedValue({
      boardId: 50, boardName: 'Релиз 2.4', openCount: 1, openTasks: [], targetOptions: [], release: null,
    });
    const preview = await tool('close_release').handler({ releaseId: 5, dry_run: true }, ADMIN);
    expect(preview).toMatchObject({ dryRun: true, boardId: 50, openCount: 1 });
    expect(mocks.closeReleaseBoard).not.toHaveBeenCalled();

    // Вопрос о переносе (409) обогащается подсказкой hint.
    mocks.closeReleaseBoard.mockRejectedValueOnce(new ReleaseCarryRequiredError([SAMPLE_HEAD]));
    await expect(tool('close_release').handler({ releaseId: 5 }, ADMIN))
      .rejects.toMatchObject({ status: 409, code: 'RELEASE_CARRY_REQUIRED', hint: expect.stringContaining('dry_run=true') });

    // Закрытие с carryoverReleaseId: null.
    mocks.closeReleaseBoard.mockResolvedValueOnce({
      boardId: 50, name: 'Релиз 2.4', closedAt: '2026-12-20T12:00:00.000Z',
      plannedPoints: 10, donePoints: 10, plannedCards: 4, doneCards: 4, carriedCards: 0, goalAchieved: true,
    });
    const closed = await tool('close_release').handler({
      releaseId: 5, carryoverReleaseId: null, goalAchieved: true,
    }, RESPONSIBLE);
    expect(closed).toMatchObject({ ok: true, releaseId: 5, boardId: 50, goalAchieved: true });
    expect(mocks.closeReleaseBoard).toHaveBeenCalledWith(
      50, RESPONSIBLE.userId, { carryoverReleaseId: null, goalAchieved: true }, RESPONSIBLE,
    );
  });
});
