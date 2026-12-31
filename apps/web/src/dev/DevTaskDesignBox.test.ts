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

  it('при скрытой задаче дизайна не отправляет designTaskId: null при смене ссылки Figma (#746)', async () => {
    const hiddenSpec = {
      recordId: 700,
      designTaskId: null,
      designTask: {
        id: 0,
        key: 'Скрыто',
        title: 'Скрытая задача дизайна',
        statusName: null,
        statusKey: null,
        closed: false,
        hidden: true,
      },
      figmaUrl: 'https://www.figma.com/design/old/Frame',
      approvedBy: null,
      approvedByName: null,
      approvedAt: null,
      warning: null,
      canEdit: true,
      canApprove: true,
    };
    mocks.get.mockResolvedValue(hiddenSpec);
    mocks.update.mockResolvedValue({
      ...hiddenSpec,
      figmaUrl: 'https://www.figma.com/design/new/Frame',
    });

    const el = await mountBox(700);
    el.querySelector<HTMLButtonElement>('[data-test="design-edit-btn"]')?.click();
    await flush();

    expect(el.querySelector('[data-test="design-task-hidden-edit"]')?.textContent)
      .toContain('Скрытая задача дизайна');
    expect(el.querySelector('[data-test="design-task-search"]')).toBeNull();

    const input = el.querySelector<HTMLInputElement>('[data-test="design-figma-input"]')!;
    input.value = 'https://www.figma.com/design/new/Frame';
    input.dispatchEvent(new Event('input'));
    await flush();

    el.querySelector('form')?.dispatchEvent(new Event('submit'));
    await flush();

    expect(mocks.update).toHaveBeenCalledTimes(1);
    const [recId, payload] = mocks.update.mock.calls[0]!;
    expect(recId).toBe(700);
    expect(payload).toEqual({ figmaUrl: 'https://www.figma.com/design/new/Frame' });
    expect('designTaskId' in payload).toBe(false);
  });

  it('отбрасывает устаревший ответ поиска задач дизайна при новом вводе, ошибке и очистке поля (#758)', async () => {
    vi.useFakeTimers();
    try {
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

      let resolveOld!: (hits: Array<{ id: number; title: string }>) => void;
      let resolveNew!: (hits: Array<{ id: number; title: string }>) => void;
      let rejectStale!: (err: Error) => void;
      mocks.search
        .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
        .mockImplementationOnce(() => new Promise((r) => { resolveNew = r; }))
        .mockImplementationOnce(() => new Promise((_, rej) => { rejectStale = rej; }))
        .mockImplementationOnce(() => Promise.resolve([{ id: 303, title: 'QA-TEST Свежий после ошибки' }]));

      host = document.createElement('div');
      document.body.append(host);
      app = createApp({ setup: () => () => h(DevTaskDesignBox, { recordId: 700, mayEdit: true }) });
      app.mount(host);
      await vi.runAllTimersAsync();
      await nextTick();

      host.querySelector<HTMLButtonElement>('[data-test="design-edit-btn"]')?.click();
      await nextTick();

      const search = host.querySelector<HTMLInputElement>('[data-test="design-task-search"]')!;

      // 1. Вводим старый запрос — запрос уходит
      search.value = 'QA-TEST-old';
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      expect(mocks.search).toHaveBeenCalledWith('QA-TEST-old');

      // 2. Вводим новый запрос — ответ на новый приходит раньше старого
      search.value = 'QA-TEST-new';
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      expect(mocks.search).toHaveBeenCalledWith('QA-TEST-new');

      resolveNew([{ id: 202, title: 'QA-TEST Актуальный результат' }]);
      await Promise.resolve();
      await nextTick();
      expect(host.textContent).toContain('QA-TEST Актуальный результат');

      // 3. Приходит запоздавший ответ на старый запрос — не должен перетереть актуальный
      resolveOld([{ id: 101, title: 'QA-TEST Старый результат' }]);
      await Promise.resolve();
      await nextTick();
      expect(host.textContent).toContain('QA-TEST Актуальный результат');
      expect(host.textContent).not.toContain('QA-TEST Старый результат');

      // 4. Запоздавшая ошибка предыдущего запроса не очищает актуальные результаты
      search.value = 'QA-TEST-fail';
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      search.value = 'QA-TEST-ok';
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      await nextTick();
      expect(host.textContent).toContain('QA-TEST Свежий после ошибки');

      rejectStale(new Error('HTTP 500'));
      await Promise.resolve();
      await nextTick();
      expect(host.textContent).toContain('QA-TEST Свежий после ошибки');

      // 5. Очистка поля сбрасывает список и игнорирует запоздавший ответ
      let resolveAfterClear!: (hits: Array<{ id: number; title: string }>) => void;
      mocks.search.mockImplementationOnce(() => new Promise((r) => { resolveAfterClear = r; }));
      search.value = 'QA-TEST-clear';
      search.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      search.value = '';
      search.dispatchEvent(new Event('input'));
      await nextTick();

      resolveAfterClear([{ id: 404, title: 'QA-TEST После очистки' }]);
      await Promise.resolve();
      await nextTick();
      expect(host.textContent).not.toContain('QA-TEST После очистки');
    } finally {
      vi.useRealTimers();
    }
  });
});
