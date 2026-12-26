// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  approve: vi.fn(),
  clearApproval: vi.fn(),
  search: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devDesign: {
      get: mocks.get,
      update: mocks.update,
      approve: mocks.approve,
      clearApproval: mocks.clearApproval,
    },
    search: mocks.search,
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import DevTaskDesignBox from './DevTaskDesignBox.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

async function mountBox(recordId = 700): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(DevTaskDesignBox, { recordId, mayEdit: true }) });
  app.mount(host);
  await flush();
  return host;
}

describe('DevTaskDesignBox (#430)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    app?.unmount();
    app = undefined;
    host?.remove();
    host = undefined;
  });

  it('показывает ссылку Figma, мягкое предупреждение и согласование макета', async () => {
    mocks.get.mockResolvedValue({
      recordId: 700,
      designTaskId: 501,
      designTask: {
        id: 501,
        key: 'ERP-501',
        title: 'Макет карточки',
        statusName: 'В работе',
        statusKey: 'in_progress',
        closed: false,
        hidden: false,
      },
      figmaUrl: 'https://www.figma.com/design/abc/Frame?node-id=1-2',
      approvedBy: null,
      approvedByName: null,
      approvedAt: null,
      warning: {
        code: 'design_task_open',
        level: 'warning',
        blocking: false,
        message: 'Задача ждёт макет: связанная задача дизайна ещё не закрыта, а макет не согласован.',
      },
      canEdit: true,
      canApprove: true,
    });
    mocks.approve.mockResolvedValue({
      recordId: 700,
      designTaskId: 501,
      designTask: {
        id: 501,
        key: 'ERP-501',
        title: 'Макет карточки',
        statusName: 'Готово',
        statusKey: 'done',
        closed: true,
        hidden: false,
      },
      figmaUrl: 'https://www.figma.com/design/abc/Frame?node-id=1-2',
      approvedBy: 12,
      approvedByName: 'Мария Иванова',
      approvedAt: '2026-12-15T12:00:00.000Z',
      warning: null,
      canEdit: true,
      canApprove: true,
    });

    const el = await mountBox(700);
    expect(el.querySelector('[data-test="design-figma-link"]')?.getAttribute('href'))
      .toBe('https://www.figma.com/design/abc/Frame?node-id=1-2');
    expect(el.querySelector('[data-test="design-readiness-warning"]')?.textContent)
      .toContain('Задача ждёт макет');

    el.querySelector<HTMLButtonElement>('[data-test="design-approve-btn"]')?.click();
    await flush();

    expect(mocks.approve).toHaveBeenCalledWith(700);
    expect(el.querySelector('[data-test="design-approved-badge"]')?.textContent)
      .toContain('Согласовал Мария Иванова');
    expect(el.querySelector('[data-test="design-readiness-warning"]')).toBeNull();
  });

  it('не даёт сохранить невалидный URL вместо Figma', async () => {
    mocks.get.mockResolvedValue({
      recordId: 700,
      designTaskId: null,
      designTask: null,
      figmaUrl: null,
      approvedBy: null,
      approvedByName: null,
      approvedAt: null,
      warning: null,
      canEdit: true,
      canApprove: true,
    });

    const el = await mountBox(700);
    el.querySelector<HTMLButtonElement>('[data-test="design-edit-btn"]')?.click();
    await flush();

    const input = el.querySelector<HTMLInputElement>('[data-test="design-figma-input"]')!;
    input.value = 'https://evil.example/fake';
    input.dispatchEvent(new Event('input'));
    await flush();

    expect(el.querySelector('[role="alert"]')?.textContent).toContain('figma.com');
    expect(el.querySelector<HTMLButtonElement>('[data-test="design-save-btn"]')?.disabled).toBe(true);
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
