import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  getRecord: vi.fn(),
  recordGitPanel: vi.fn(),
  readCodePath: vi.fn(),
}));

vi.mock('../records.js', () => ({ getRecord: mocks.getRecord }));
vi.mock('../git/panel.js', () => ({ recordGitPanel: mocks.recordGitPanel }));
vi.mock('../dev/code-path.js', () => ({ readCodePath: mocks.readCodePath }));

import { codePathTools } from './code-path-tools.js';

const VIEWER: Viewer = { userId: 42, role: 'member', isStaff: true };

function tool(name: string) {
  const found = codePathTools.find((t) => t.name === name);
  if (!found) throw new Error(`Инструмент ${name} не найден`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('get_task_code_path', () => {
  it('возвращает onProd=true и полную сводку пути кода задачи', async () => {
    mocks.getRecord.mockResolvedValue({ id: 501, title: 'Фикс оплат', statusKey: 'in_progress' });
    mocks.recordGitPanel.mockResolvedValue({
      release: { live: true, ready: true, stage: 'Прод', reached: 'Прод' },
      workFinished: true,
      projectCodeMode: 'git',
      projectTaskKey: 'ERP-501',
      branches: [{ name: 'feat/erp-501' }],
      mrs: [{ iid: 290, state: 'merged' }],
      commits: [{ sha: 'abc1234' }],
      pipeline: { status: 'success' },
      deliveries: [{ env: 'prod', status: 'success' }],
      deployScheme: [{ name: 'Стенд' }, { name: 'Прод' }],
      deploySchemeProduct: null,
    });

    const out = await tool('get_task_code_path').handler({ recordId: 501 }, VIEWER) as Record<string, unknown>;
    expect(out).toMatchObject({
      recordId: 501,
      title: 'Фикс оплат',
      onProd: true,
      readyToClose: true,
      currentStage: 'Прод',
      workFinished: true,
      projectTaskKey: 'ERP-501',
    });
    expect(out.mrs).toHaveLength(1);
    expect(out.deliveries).toHaveLength(1);
  });

  it('определяет этап review при открытом MR до выкладки на прод', async () => {
    mocks.getRecord.mockResolvedValue({ id: 502, title: 'Новая кнопка', statusKey: 'in_progress' });
    mocks.recordGitPanel.mockResolvedValue({
      release: { live: false, ready: false, stage: 'Прод', reached: null },
      workFinished: false,
      projectCodeMode: 'git',
      projectTaskKey: null,
      branches: [{ name: 'feat/btn' }],
      mrs: [{ iid: 291, state: 'opened' }],
      commits: [],
      pipeline: { status: 'running' },
      deliveries: [],
      deployScheme: [],
      deploySchemeProduct: null,
    });

    const out = await tool('get_task_code_path').handler({ recordId: 502 }, VIEWER) as Record<string, unknown>;
    expect(out).toMatchObject({ onProd: false, readyToClose: false, currentStage: 'review' });
  });

  it('возвращает 404 для недоступной или несуществующей задачи', async () => {
    mocks.getRecord.mockResolvedValue(null);
    await expect(tool('get_task_code_path').handler({ recordId: 999 }, VIEWER))
      .rejects.toMatchObject({ status: 404 });
    expect(mocks.recordGitPanel).not.toHaveBeenCalled();
  });
});

describe('get_project_code_path', () => {
  it('выделяет onProd и waitingDeploy из readCodePath', async () => {
    mocks.readCodePath.mockResolvedValue({
      projectId: 12,
      stages: [
        {
          id: 1,
          name: 'Стенд',
          kind: 'staging',
          tasksTotal: 2,
          tasks: [{ id: 10 }, { id: 11 }],
          waiting: { total: 1, items: [{ iid: 292 }] },
          targets: [],
        },
        {
          id: 2,
          name: 'Прод',
          kind: 'prod',
          tasksTotal: 0,
          tasks: [],
          waiting: { total: 0, items: [] },
          targets: [
            { repoId: 3, branch: 'main', environment: 'prod', current: { sha: 'deadbeef' }, latest: { sha: 'deadbeef' } },
          ],
        },
      ],
      branches: [],
      mrs: [],
      pipelines: [],
      deliveries: [],
    });

    const out = await tool('get_project_code_path').handler({ projectId: 12 }, VIEWER) as Record<string, unknown>;
    expect(out.onProd).toEqual({
      stageId: 2,
      stageName: 'Прод',
      kind: 'prod',
      targets: [
        { repoId: 3, branch: 'main', environment: 'prod', current: { sha: 'deadbeef' }, latest: { sha: 'deadbeef' } },
      ],
    });
    expect(out.waitingDeploy).toEqual([
      {
        stageId: 1,
        stageName: 'Стенд',
        kind: 'staging',
        tasksTotal: 2,
        tasks: [{ id: 10 }, { id: 11 }],
        waitingMrsTotal: 1,
        waitingMrs: [{ iid: 292 }],
      },
    ]);
  });
});
