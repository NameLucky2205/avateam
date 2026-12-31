// @vitest-environment happy-dom
// Аналитика работы агентов в разработке: расход, возвраты, принятое и кликабельный drill-down (#451).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DevAgentAnalyticsPanel from './DevAgentAnalyticsPanel.vue';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  reportTasks: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devAgentAnalytics: { read: mocks.read },
    devReports: { tasks: mocks.reportTasks },
  },
}));
vi.mock('./DevExportMenu.vue', () => ({
  default: { render: () => null },
}));

let app: App | undefined;
let host: HTMLDivElement;

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

const sampleResult = {
  filters: { projectId: 42, releaseId: null, from: '2026-11-15T00:00:00.000Z', to: null },
  usdToRub: 95,
  totals: {
    doneCount: 5,
    acceptedFirstTryCount: 4,
    firstTryRatePct: 80,
    returnedCount: 1,
    totalReturns: 2,
    rejectedCount: 1,
    runsCount: 3,
    tokensIn: 600_000,
    tokensOut: 120_000,
    tokensCached: 200_000,
    totalTokens: 920_000,
    costUsd: 3.66,
    costRub: 347.7,
    taskIds: {
      all: [101, 102, 103, 104, 105, 106],
      done: [101, 102, 103, 104, 105],
      acceptedFirstTry: [101, 102, 103, 104],
      returned: [105],
      rejected: [106],
    },
  },
  agents: [
    {
      agentId: 50,
      agentKey: 'claude-dev',
      name: 'Claude Dev',
      model: 'claude-sonnet-4',
      doneCount: 5,
      acceptedFirstTryCount: 4,
      firstTryRatePct: 80,
      returnedCount: 1,
      totalReturns: 2,
      rejectedCount: 0,
      runsCount: 2,
      tokensIn: 550_000,
      tokensOut: 120_000,
      tokensCached: 200_000,
      totalTokens: 870_000,
      costUsd: 3.51,
      costRub: 333.45,
      taskIds: {
        all: [101, 102, 103, 104, 105],
        done: [101, 102, 103, 104, 105],
        acceptedFirstTry: [101, 102, 103, 104],
        returned: [105],
        rejected: [],
      },
    },
    {
      agentId: 51,
      agentKey: 'qa-bot',
      name: 'QA Агент',
      model: 'claude-haiku-4',
      doneCount: 0,
      acceptedFirstTryCount: 0,
      firstTryRatePct: null,
      returnedCount: 0,
      totalReturns: 0,
      rejectedCount: 1,
      runsCount: 1,
      tokensIn: 50_000,
      tokensOut: 0,
      tokensCached: 0,
      totalTokens: 50_000,
      costUsd: 0.15,
      costRub: 14.25,
      taskIds: {
        all: [106],
        done: [],
        acceptedFirstTry: [],
        returned: [],
        rejected: [106],
      },
    },
  ],
  releaseSummary: null,
  releases: [
    {
      releaseId: 15,
      boardId: 30,
      name: 'Релиз 2.5',
      version: '2.5.0',
      totalTasks: 10,
      doneTasks: 8,
      agentDoneTasks: 5,
      agentTaskCount: 5,
      agentSharePct: 63,
      tokensIn: 550_000,
      tokensOut: 120_000,
      tokensCached: 200_000,
      totalTokens: 870_000,
      costUsd: 3.51,
      costRub: 333.45,
      agentTaskIds: [101, 102, 103, 104, 105],
      allAgentTaskIds: [101, 102, 103, 104, 105],
    },
  ],
};

const onOpenRecord = vi.fn();
const onPick = vi.fn();

async function mount() {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(DevAgentAnalyticsPanel, {
        projectId: 42,
        onOpenRecord,
        onPick,
      }),
  });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue(sampleResult);
  mocks.reportTasks.mockResolvedValue([
    {
      id: 105,
      key: 'ERP-105',
      title: 'Починить вебхук GitLab',
      statusKey: 'done',
      statusName: 'Готово',
      statusActive: false,
      estimate: 3,
      dueAt: null,
      projectName: 'Team ERP',
      boardName: null,
      columnName: null,
      assignees: [],
    },
  ]);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  document.body.innerHTML = '';
});

describe('DevAgentAnalyticsPanel (#451)', () => {
  it('отображает KPI, разбивку по агентам и вклад в релизы', async () => {
    await mount();

    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ projectId: 42 }));
    expect(host.querySelector('[data-test="agent-kpi-done"]')!.textContent?.trim()).toBe('5');
    expect(host.querySelector('[data-test="agent-kpi-first-try"]')!.textContent?.trim()).toBe('4');
    expect(host.querySelector('[data-test="agent-kpi-returned"]')!.textContent?.trim()).toBe('1');
    expect(host.querySelector('[data-test="agent-kpi-rejected"]')!.textContent?.trim()).toBe('1');

    const row = host.querySelector('[data-test="agent-row-claude-dev"]')!;
    expect(row.textContent).toContain('Claude Dev');
    expect(row.textContent).toContain('80%');
    expect(row.textContent).toContain('$3.51');

    const rel = host.querySelector('[data-test="agent-release-15"]')!;
    expect(rel.textContent).toContain('Релиз 2.5');
    expect(rel.textContent).toContain('Доля: 63%');
  });

  it('клик по числу возвратов или отклонённых открывает панель задач с точными taskIds', async () => {
    await mount();

    host.querySelector<HTMLButtonElement>('[data-test="agent-returned-claude-dev"]')!.click();
    await flush();

    expect(onPick).toHaveBeenLastCalledWith({
      title: 'Claude Dev: возвраты',
      ids: [105],
    });
    expect(mocks.reportTasks).toHaveBeenLastCalledWith([105]);

    const taskBtn = document.querySelector<HTMLButtonElement>('[data-test="report-tasks"] li button');
    expect(taskBtn).not.toBeNull();
    taskBtn!.click();
    await flush();
    expect(onOpenRecord).toHaveBeenCalledWith(105);

    host.querySelector<HTMLButtonElement>('[data-test="agent-rejected-qa-bot"]')!.click();
    await flush();
    expect(onPick).toHaveBeenLastCalledWith({
      title: 'QA Агент: отклонено в разборе',
      ids: [106],
    });
  });

  it('показывает пустое состояние, когда агенты не участвовали', async () => {
    mocks.read.mockResolvedValueOnce({
      ...sampleResult,
      agents: [],
      releases: [],
      totals: {
        ...sampleResult.totals,
        doneCount: 0,
        acceptedFirstTryCount: 0,
        firstTryRatePct: null,
        returnedCount: 0,
        totalReturns: 0,
        rejectedCount: 0,
        runsCount: 0,
        tokensIn: 0,
        tokensOut: 0,
        tokensCached: 0,
        totalTokens: 0,
        costUsd: 0,
        costRub: 0,
        taskIds: { all: [], done: [], acceptedFirstTry: [], returned: [], rejected: [] },
      },
    });
    await mount();

    expect(host.querySelector('[data-test="agent-analytics-empty"]')).not.toBeNull();
    expect(host.querySelector('[data-test="agent-analytics-table"]')).toBeNull();
  });

  it('#661: при 0 завершённых задач в релизе показывает долю затронутых агентами задач без противоречия «0 из 4 (50%)»', async () => {
    mocks.read.mockResolvedValueOnce({
      ...sampleResult,
      releases: [
        {
          releaseId: 25,
          boardId: 40,
          name: 'Активный релиз',
          version: '3.0.0',
          totalTasks: 4,
          doneTasks: 0,
          agentDoneTasks: 0,
          agentTaskCount: 2,
          agentSharePct: 50,
          tokensIn: 100_000,
          tokensOut: 20_000,
          tokensCached: 0,
          totalTokens: 120_000,
          costUsd: 0.6,
          costRub: 57,
          agentTaskIds: [],
          allAgentTaskIds: [301, 302],
        },
      ],
    });
    await mount();

    const rel = host.querySelector('[data-test="agent-release-25"]')!;
    expect(rel.textContent).toContain('Вклад агентов: 2 из 4 задач');
    expect(rel.textContent).toContain('Доля: 50%');
    expect(rel.textContent).not.toContain('0 из 4');
    expect(rel.textContent).not.toContain('Выполнено агентами:');
  });
});
