// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DevIncidentsSection from './DevIncidentsSection.vue';
import type { DevIncidentItem, DevIncidentsListResult } from '../api/dev-incidents';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  projects: vi.fn(),
  deployments: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  spawnTask: vi.fn(),
  remove: vi.fn(),
  confirmAction: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devIncidents: {
      list: mocks.list,
      projects: mocks.projects,
      deployments: mocks.deployments,
      create: mocks.create,
      update: mocks.update,
      spawnTask: mocks.spawnTask,
      remove: mocks.remove,
    },
  },
}));

vi.mock('@/lib/action-help', () => ({
  confirmAction: mocks.confirmAction,
}));

let host: HTMLDivElement;
let app: App;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

function makeIncident(over: Partial<DevIncidentItem> = {}): DevIncidentItem {
  return {
    id: 10,
    projectId: 62459,
    projectName: 'Team ERP',
    title: 'Упала очередь писем',
    severity: 'P2',
    status: 'resolved',
    startedAt: '2026-12-15T08:00:00.000Z',
    resolvedAt: '2026-12-15T08:35:00.000Z',
    durationMinutes: 35,
    impact: 'Уведомления задерживались на 35 минут',
    affected: 'Все сотрудники',
    rootCause: 'Завис воркер рассылки',
    lesson: 'Добавили watchdog и алерт на длину очереди',
    deploymentId: 55,
    deployRef: 'v0.14.0',
    deployment: {
      id: 55, repoId: 1, repoName: 'avateam', environment: 'production',
      ref: 'main', sha: '1234567890', status: 'success', deployedAt: '2026-12-15T07:50:00.000Z',
    },
    fixRecordId: 700,
    fixTask: { id: 700, key: 'ERP-700', title: 'Перезапуск воркера', statusName: 'Выполнена', statusActive: false },
    postmortemRecordId: null,
    postmortemTask: null,
    authorId: 1,
    authorName: 'Антон',
    canDelete: true,
    createdAt: '2026-12-15T08:05:00.000Z',
    updatedAt: '2026-12-15T08:40:00.000Z',
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.projects.mockResolvedValue([{ id: 62459, name: 'Team ERP' }]);
  mocks.deployments.mockResolvedValue([]);
  mocks.confirmAction.mockResolvedValue(true);
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  document.body.innerHTML = '';
});

describe('DevIncidentsSection (#448)', () => {
  it('показывает сводку MTTR, выкладку, P2-бейдж, открывает задачу, создаёт разбор и удаляет сбой', async () => {
    const item = makeIncident();
    const result: DevIncidentsListResult = {
      items: [item],
      summary: { total: 1, open: 0, mitigated: 0, resolved: 1, avgMttrMinutes: 35, medianMttrMinutes: 35 },
      canManage: true,
    };
    mocks.list.mockResolvedValue(result);
    mocks.spawnTask.mockResolvedValue({
      taskId: 701,
      incident: makeIncident({
        postmortemRecordId: 701,
        postmortemTask: { id: 701, key: 'ERP-701', title: 'Разбор сбоя: Упала очередь писем', statusName: 'Новая', statusActive: true },
      }),
    });
    mocks.remove.mockResolvedValue({ ok: true });

    const opened: number[] = [];
    app = createApp({
      render: () => h(DevIncidentsSection, { projectId: 62459, onOpenRecord: (id: number) => opened.push(id) }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="incidents-avg-mttr"]')?.textContent?.trim()).toBe('35 мин');
    expect(host.textContent).toContain('avateam · production');
    expect(host.textContent).toContain('Добавили watchdog');
    expect(host.textContent).toContain('P2');

    host.querySelector<HTMLButtonElement>('[data-test="incident-fix-link"]')!.click();
    expect(opened).toEqual([700]);

    host.querySelector<HTMLButtonElement>('[data-test="incident-spawn-postmortem"]')!.click();
    await flush();
    expect(mocks.spawnTask).toHaveBeenCalledExactlyOnceWith(10, 'postmortem');
    expect(host.querySelector('[data-test="incident-postmortem-link"]')?.textContent).toContain('ERP-701');

    host.querySelector<HTMLButtonElement>('[data-test="incident-delete-btn"]')!.click();
    await flush();
    expect(mocks.confirmAction).toHaveBeenCalledOnce();
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(10);
  });

  it('отправляет форму создания сбоя (без resolvedAt: null при статусе resolved) и фильтрует по статусу', async () => {
    mocks.list.mockResolvedValue({
      items: [],
      summary: { total: 0, open: 0, mitigated: 0, resolved: 0, avgMttrMinutes: null, medianMttrMinutes: null },
      canManage: true,
    });
    mocks.create.mockResolvedValue(makeIncident({ id: 20 }));

    app = createApp({ render: () => h(DevIncidentsSection, { projectId: 62459 }) });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="incident-create-btn"]')!.click();
    await flush();

    const titleInput = document.querySelector<HTMLInputElement>('[data-test="incident-title-input"]')!;
    titleInput.value = '502 на оплате';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));

    const statusSelect = document.querySelector<HTMLSelectElement>('[data-test="incident-status-select"]')!;
    statusSelect.value = 'resolved';
    statusSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="incident-submit-btn"]')!.click();
    await flush();

    expect(mocks.create).toHaveBeenCalledOnce();
    const payload = mocks.create.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.title).toBe('502 на оплате');
    expect(payload.status).toBe('resolved');
    expect('resolvedAt' in payload).toBe(false);

    // Фильтр по статусу вызывает повторный запрос с status='open'.
    host.querySelector<HTMLButtonElement>('[data-test="incident-filter-open"]')!.click();
    await flush();
    expect(mocks.list).toHaveBeenLastCalledWith({ projectId: 62459, status: 'open' });
  });

  it('показывает сообщение об ошибке при сбое загрузки', async () => {
    mocks.list.mockRejectedValueOnce(new Error('Сервер недоступен'));
    app = createApp({ render: () => h(DevIncidentsSection, { projectId: 62459 }) });
    app.mount(host);
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Сервер недоступен');
  });
});
