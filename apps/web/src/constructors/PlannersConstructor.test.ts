// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('@/lib/action-help', () => ({ confirmAction: async () => true }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import PlannersConstructor from './PlannersConstructor.vue';

const PAUSED_PLANNER = {
  id: 7,
  name: 'Ежедневная сводка',
  objectTypeId: 1,
  objectTypeKey: 'task',
  objectTypeName: 'Задача',
  template: { title: 'Сводка' },
  schedule: { freq: 'daily' as const, interval: 1 },
  nextRunAt: '2027-05-01T00:00:00.000Z',
  lastRunAt: '2027-04-30T00:00:00.000Z',
  isActive: false,
};

let app: App | null = null;
let host: HTMLDivElement;

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

async function mountView(initialPlanners: unknown[]) {
  mocks.req
    .mockResolvedValueOnce(initialPlanners)
    .mockResolvedValueOnce([{ id: 1, key: 'task', name: 'Задача', base: 'task' }]);
  host = document.createElement('div');
  app = createApp({ render: () => h(PlannersConstructor) });
  app.mount(host);
  await flush();
}

function findButton(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
}

afterEach(() => {
  app?.unmount();
  app = null;
  vi.resetAllMocks();
});

describe('PlannersConstructor (#505): повторное включение приостановленного планировщика', () => {
  it('обновляет перенесённый сервером nextRunAt и уведомляет пользователя при снятии с паузы', async () => {
    await mountView([PAUSED_PLANNER]);

    const toggleBtn = findButton('Выключен');
    expect(toggleBtn).toBeDefined();

    const resumed = {
      ...PAUSED_PLANNER,
      isActive: true,
      nextRunAt: '2027-05-12T00:00:00.000Z',
    };
    mocks.req.mockResolvedValueOnce(resumed);

    toggleBtn!.click();
    await flush();

    expect(mocks.req).toHaveBeenCalledWith('/api/planners/7', {
      method: 'PATCH',
      body: JSON.stringify({ isActive: true }),
    });
    expect(host.textContent).toContain('Активен');
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess.mock.calls[0]?.[0]).toContain('Планировщик включён. Следующий запуск:');
  });

  it('не отправляет повторный PATCH пока предыдущее переключение не завершилось', async () => {
    await mountView([PAUSED_PLANNER]);

    let resolvePatch!: (value: unknown) => void;
    mocks.req.mockReturnValueOnce(new Promise((resolve) => { resolvePatch = resolve; }));

    const toggleBtn = findButton('Выключен')!;
    toggleBtn.click();
    await nextTick();
    toggleBtn.click();
    await nextTick();

    const patchCalls = mocks.req.mock.calls.filter(([url]) => url === '/api/planners/7');
    expect(patchCalls).toHaveLength(1);

    resolvePatch({ ...PAUSED_PLANNER, isActive: true });
    await flush();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });
});
