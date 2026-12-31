// @vitest-environment happy-dom
// Целевые тесты Wave 4 Track 4A для DevTaskPanel: #759, #758, #673, #733.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import DevTaskPanel from './DevTaskPanel.vue';

const apiMocks = vi.hoisted(() => ({
  record: vi.fn(),
  recordChildren: vi.fn(),
  recordAttachments: vi.fn(),
  recordChanges: vi.fn(),
  recordTokens: vi.fn(),
  recordGit: vi.fn(),
  recordLinks: vi.fn(),
  addComment: vi.fn(),
  search: vi.fn(),
  users: vi.fn(),
  boards: {
    list: vi.fn(),
    wikiPages: vi.fn(),
    addTaskLink: vi.fn(),
  },
  devPublications: {
    taskKbImpacts: vi.fn(),
    addTaskKbImpact: vi.fn(),
    removeTaskKbImpact: vi.fn(),
  },
}));
const toastMocks = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock('../api', () => ({ api: apiMocks }));
vi.mock('../auth', async () => ({
  currentUser: (await import('vue')).ref({ id: 1, role: 'member', name: 'Сотрудник', login: 'emp', isStaff: true }),
}));
vi.mock('../tags', () => ({ tagStyle: () => ({}) }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordLinks.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevTaskDesignBox.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DevTaskDocsReminderBox.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sonner', () => ({ toast: toastMocks }));

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

function makeTask(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    title: `Задача ${id}`,
    data: {},
    actions: [],
    assignees: [],
    statusKey: 'new',
    locations: [],
    rights: { edit: true, comment: true, changeStatus: true },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.record.mockImplementation(async (id: number) => makeTask(id));
  apiMocks.recordChildren.mockResolvedValue([]);
  apiMocks.recordAttachments.mockResolvedValue([]);
  apiMocks.recordChanges.mockResolvedValue([]);
  apiMocks.recordTokens.mockResolvedValue(null);
  apiMocks.recordGit.mockResolvedValue(null);
  apiMocks.recordLinks.mockResolvedValue([]);
  apiMocks.addComment.mockResolvedValue({});
  apiMocks.users.mockResolvedValue([]);
  apiMocks.boards.list.mockResolvedValue([]);
  apiMocks.boards.wikiPages.mockResolvedValue([]);
  apiMocks.devPublications.taskKbImpacts.mockResolvedValue({ items: [], canManage: true });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('DevTaskPanel — #759: ошибка загрузки статей вики/БЗ и повторная загрузка', () => {
  it('показывает ошибку при 500 от вики (при ожидаемом 403 по helpdesk) и перезапрашивает статьи при повторном открытии', async () => {
    const err500 = Object.assign(new Error('HTTP 500'), { status: 500 });
    const err403 = Object.assign(new Error('Нет доступа'), { status: 403 });

    apiMocks.boards.wikiPages.mockImplementation(async (space: string) => {
      if (space === 'helpdesk') throw err403;
      throw err500;
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: 60990 }) });
    app.mount(host);
    await flush();

    const toggle = host.querySelector<HTMLButtonElement>('[data-test="task-kb-add-toggle"]')!;
    expect(toggle).not.toBeNull();
    toggle.click();
    await flush();

    // Показана ошибка inline и toast, список не заблокирован навсегда
    expect(host.querySelector('[data-test="task-kb-error"]')?.textContent).toContain('HTTP 500');
    expect(toastMocks.error).toHaveBeenCalledWith(expect.stringContaining('HTTP 500'));

    // Восстанавливаем сервер (helpdesk по-прежнему 403, wiki возвращает статьи)
    toastMocks.error.mockClear();
    apiMocks.boards.wikiPages.mockImplementation(async (space: string) => {
      if (space === 'helpdesk') throw err403;
      return [{ id: 101, kind: 'page', title: 'Руководство разработчика', archivedAt: null }];
    });

    // Скрыть -> снова «Отметить статью»
    toggle.click();
    await nextTick();
    toggle.click();
    await flush();

    expect(host.querySelector('[data-test="task-kb-error"]')).toBeNull();
    expect(toastMocks.error).not.toHaveBeenCalled();
    expect(apiMocks.boards.wikiPages).toHaveBeenCalledTimes(4);

    // Повторное скрытие и открытие не шлёт лишних запросов после успешной загрузки
    toggle.click();
    await nextTick();
    toggle.click();
    await flush();
    expect(apiMocks.boards.wikiPages).toHaveBeenCalledTimes(4);
  });
});

describe('DevTaskPanel — #758: устаревший ответ поиска дубля не заменяет актуальный', () => {
  it('применяет только ответ последнего запроса, игнорирует позднюю ошибку и очистку поля', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      let resolveOld!: (hits: Array<{ id: number; title: string }>) => void;
      let resolveNew!: (hits: Array<{ id: number; title: string }>) => void;
      let rejectStale!: (err: Error) => void;
      apiMocks.search
        .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
        .mockImplementationOnce(() => new Promise((r) => { resolveNew = r; }))
        .mockImplementationOnce(() => new Promise((_, rej) => { rejectStale = rej; }))
        .mockImplementationOnce(() => Promise.resolve([{ id: 704, title: 'QA-TEST Свежий после ошибки' }]));

      host = document.createElement('div');
      document.body.append(host);
      app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: 60990 }) });
      app.mount(host);
      await vi.runAllTimersAsync();
      await nextTick();

      const linksBlock = host.querySelector('[data-block="links"]')!;
      [...linksBlock.querySelectorAll('button')].find((b) => b.textContent?.includes('Добавить связь'))!.click();
      await nextTick();

      const dupInput = host.querySelector<HTMLInputElement>('[data-test="duplicate-link-box"] input')!;

      dupInput.value = 'QA-TEST-old';
      dupInput.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);

      dupInput.value = 'QA-TEST-new';
      dupInput.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);

      resolveNew([{ id: 702, title: 'QA-TEST Актуальный дубль' }]);
      await Promise.resolve();
      await nextTick();
      expect(host.querySelector('[data-test="duplicate-link-box"]')?.textContent).toContain('QA-TEST Актуальный дубль');

      // Поздний ответ первого запроса игнорируется
      resolveOld([{ id: 701, title: 'QA-TEST Старый дубль' }]);
      await Promise.resolve();
      await nextTick();
      expect(host.querySelector('[data-test="duplicate-link-box"]')?.textContent).toContain('QA-TEST Актуальный дубль');
      expect(host.querySelector('[data-test="duplicate-link-box"]')?.textContent).not.toContain('QA-TEST Старый дубль');

      // Поздняя ошибка предыдущего запроса не очищает актуальные результаты
      dupInput.value = 'QA-TEST-fail';
      dupInput.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      dupInput.value = 'QA-TEST-ok';
      dupInput.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      await nextTick();
      expect(host.querySelector('[data-test="duplicate-link-box"]')?.textContent).toContain('QA-TEST Свежий после ошибки');

      rejectStale(new Error('HTTP 500'));
      await Promise.resolve();
      await nextTick();
      expect(host.querySelector('[data-test="duplicate-link-box"]')?.textContent).toContain('QA-TEST Свежий после ошибки');

      // Очистка поля отменяет запоздавший ответ
      let resolveAfterClear!: (hits: Array<{ id: number; title: string }>) => void;
      apiMocks.search.mockImplementationOnce(() => new Promise((r) => { resolveAfterClear = r; }));
      dupInput.value = 'QA-TEST-cleared';
      dupInput.dispatchEvent(new Event('input'));
      await vi.advanceTimersByTimeAsync(250);
      dupInput.value = '';
      dupInput.dispatchEvent(new Event('input'));
      await nextTick();

      resolveAfterClear([{ id: 703, title: 'QA-TEST После очистки' }]);
      await Promise.resolve();
      await nextTick();
      expect(host.querySelector('[data-test="duplicate-link-box"]')?.textContent).not.toContain('QA-TEST После очистки');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DevTaskPanel — #673: черновик комментария не переносится при смене задачи', () => {
  it('переход к другой задаче очищает поле комментария и изолирует черновики по recordId', async () => {
    const state = reactive({ recordId: 1001 });
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: state.recordId }) });
    app.mount(host);
    await flush();

    const textarea = () => host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Комментарий"]')!;
    const sendBtn = () => [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Отправить')!;

    textarea().value = 'QA-TEST комментарий только для A';
    textarea().dispatchEvent(new Event('input'));
    await nextTick();
    expect(textarea().value).toBe('QA-TEST комментарий только для A');

    // Переключаемся на задачу B внутри смонтированной панели
    state.recordId = 1002;
    await flush();

    expect(textarea().value).toBe('');
    expect(sendBtn().disabled).toBe(true);

    // Вводим и отправляем свой комментарий в B
    textarea().value = 'Комментарий B';
    textarea().dispatchEvent(new Event('input'));
    await nextTick();
    sendBtn().click();
    await flush();

    expect(apiMocks.addComment).toHaveBeenCalledTimes(1);
    expect(apiMocks.addComment).toHaveBeenCalledWith(1002, 'Комментарий B');

    // Возврат к задаче A сохраняет её собственный черновик, не смешивая с B
    state.recordId = 1001;
    await flush();
    expect(textarea().value).toBe('QA-TEST комментарий только для A');
  });
});

describe('DevTaskPanel — #733: отображение полного числа заходов при >200 запусках', () => {
  it('показывает totalEntries вместо entries.length в счётчике заходов и заголовке списка', async () => {
    const entry = (id: number) => ({
      id,
      agentId: 7,
      agentName: 'claude-dev',
      agentLogin: 'claude-dev',
      tokensIn: 100,
      tokensOut: 10,
      tokensCached: 1000,
      model: 'claude',
      note: 'run',
      createdAt: '2026-12-30T10:00:00Z',
    });
    apiMocks.recordTokens.mockResolvedValue({
      entries: [entry(201), entry(200)],
      totalEntries: 201,
      totalIn: 20_100,
      totalOut: 2_010,
      totalCached: 201_000,
      byAgent: [
        { agentId: 7, name: 'claude-dev', login: 'claude-dev', tokensIn: 20_000, tokensOut: 2_000, tokensCached: 200_000 },
        { agentId: 8, name: 'early-agent', login: 'early-agent', tokensIn: 100, tokensOut: 10, tokensCached: 1_000 },
      ],
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: 60990 }) });
    app.mount(host);
    await flush();

    const body = host.querySelector('[data-test="agent-body"]')!;
    expect(body.textContent).toContain('заходов 201');
    expect(body.textContent).toContain('early-agent');
    expect(body.querySelector('[data-test="agent-usage"]')?.textContent).toContain('2 / 201');
  });
});
