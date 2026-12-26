// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  clearAuth: vi.fn(),
}));

vi.mock('@/components/ui/sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('../auth', () => ({
  authHeader: () => ({ Authorization: 'Bearer test-token' }),
  clearAuth: mocks.clearAuth,
}));
vi.mock('@/components/ui/dropdown-menu', () => {
  const wrap = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  const item = defineComponent({
    emits: ['select'],
    setup: (_p, { slots, emit, attrs }) => () => h(
      'button',
      { type: 'button', ...attrs, onClick: () => emit('select') },
      slots.default?.(),
    ),
  });
  return {
    DropdownMenu: wrap,
    DropdownMenuTrigger: wrap,
    DropdownMenuContent: wrap,
    DropdownMenuItem: item,
  };
});

import DevExportMenu from './DevExportMenu.vue';

let app: App | null = null;
let host: HTMLDivElement;
const originalFetch = globalThis.fetch;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  vi.clearAllMocks();
  URL.createObjectURL = vi.fn(() => 'blob:mock-export');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
});

describe('DevExportMenu (#347)', () => {
  it('скачивает XLSX и CSV с Bearer-токеном и активными фильтрами', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({
        'Content-Disposition': 'attachment; filename="export.xlsx"; filename*=UTF-8\'\'%D0%94%D0%BE%D1%81%D0%BA%D0%B0.xlsx',
      }),
      blob: async () => new Blob(['xlsx-bytes']),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    app = createApp({
      render: () => h(DevExportMenu, {
        endpoint: '/api/dev/export/board/42',
        params: { q: 'баг', assigneeIds: '1,2', overdue: '1', empty: '' },
        label: 'Выгрузить',
      }),
    });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="dev-export-xlsx"]')!.click();
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/api/dev/export/board/42?');
    expect(String(url)).toContain('format=xlsx');
    expect(String(url)).toContain('assigneeIds=1%2C2');
    expect(String(url)).toContain('overdue=1');
    expect(String(url)).not.toContain('empty=');
    expect((init as RequestInit).headers).toEqual({ Authorization: 'Bearer test-token' });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-test="dev-export-csv"]')!.click();
    await flush();
    expect(String(fetchMock.mock.calls[1]![0])).toContain('format=csv');
  });

  it.each([['1,,2', 'Проверьте список'], [Array.from({ length: 51 }, (_, n) => n + 1).join(','), 'не более 50']])(
    'не отправляет ошибочный фильтр %s', async (assigneeIds, message) => {
      globalThis.fetch = vi.fn();
      app = createApp({ render: () => h(DevExportMenu, { endpoint: '/api/dev/export/tasks', params: { assigneeIds } }) });
      app.mount(host);
      const button = host.querySelector<HTMLButtonElement>('[data-test="dev-export-trigger"]')!;
      expect(button.disabled).toBe(true);
      expect(button.textContent).toContain(message);
      host.querySelector<HTMLButtonElement>('[data-test="dev-export-csv"]')!.click();
      await flush();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

  it.each(['xlsx', 'csv'])('передаёт только id карточек в порядке колонки и срез сотрудника (%s)', async (format) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('file'));
    globalThis.fetch = fetchMock;
    const cards = [{ id: 8, title: 'Не отправлять' }, { id: 5 }, { id: 8 }];
    app = createApp({
      render: () => h(DevExportMenu, {
        endpoint: '/api/dev/export/board/42',
        params: { columnId: 7, taskScope: 'user', taskUserId: 12 },
        compact: true,
        label: 'Выгрузить колонку «В работе»',
        cards,
      }),
    });
    app.mount(host);
    expect(host.querySelector('[data-test="dev-export-trigger"]')?.textContent).toContain('Выгрузить колонку «В работе»');
    host.querySelector<HTMLButtonElement>(`[data-test="dev-export-${format}"]`)!.click();
    await flush();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(`/api/dev/export/board/42?format=${format}&columnId=7&taskScope=user&taskUserId=12`);
    expect(init).toMatchObject({
      method: 'POST',
      headers: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardIds: [8, 5] }),
    });
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('не выгружает всю доску при пустом отборе', async () => {
    globalThis.fetch = vi.fn();
    app = createApp({
      render: () => h(DevExportMenu, { endpoint: '/api/dev/export/board/42', cards: [] }),
    });
    app.mount(host);
    expect(host.querySelector<HTMLButtonElement>('[data-test="dev-export-trigger"]')!.disabled).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-test="dev-export-csv"]')!.click();
    await flush();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('сбрасывает сессию при 401 и показывает ошибку в toast', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers(),
      json: async () => ({ error: 'Требуется вход' }),
    }) as unknown as typeof fetch;

    app = createApp({
      render: () => h(DevExportMenu, { endpoint: '/api/dev/export/project/7' }),
    });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="dev-export-xlsx"]')!.click();
    await flush();

    expect(mocks.clearAuth).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith('Требуется вход');
  });
});
