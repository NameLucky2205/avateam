// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import McpSkillsPanel, { type CodeSkillItem } from './McpSkillsPanel.vue';

const { request, confirm, toastSuccess, toastError } = vi.hoisted(() => ({
  request: vi.fn(),
  confirm: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/lib/action-help', () => ({ confirmAction: confirm }));
vi.mock('../http', () => ({ req: request }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: toastSuccess, error: toastError },
}));

let app: App;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

const sampleTools = [
  { name: 'my_tasks', description: 'Мои задачи', readOnly: true },
  { name: 'list_records', description: 'Список записей', readOnly: true },
  { name: 'create_record', description: 'Создать запись', readOnly: false },
];

const readOnlySkill: CodeSkillItem = {
  id: 10,
  slug: 'overdue-summary',
  title: 'Сводка просроченных задач',
  description: 'Считает открытые просроченные задачи',
  code: "const list = await erp.call('my_tasks', {}); return { total: list.length };",
  inputSchema: {},
  mode: 'read_only',
  requiredTools: ['my_tasks'],
  createdBy: 7,
  createdByName: 'Иван Петров',
  runCount: 3,
  lastRunAt: '2026-12-20T10:30:00Z',
  createdAt: '2026-12-10T09:00:00Z',
  updatedAt: '2026-12-20T10:30:00Z',
  canEdit: true,
};

const foreignWriteSkill: CodeSkillItem = {
  id: 11,
  slug: 'auto-triage',
  title: 'Авторазбор входящих',
  description: 'Создаёт задачи из входящих',
  code: "return { ok: true };",
  inputSchema: {},
  mode: 'read_write',
  requiredTools: ['create_record'],
  createdBy: 99,
  createdByName: 'Ольга Сидорова',
  runCount: 0,
  lastRunAt: null,
  createdAt: '2026-12-15T09:00:00Z',
  updatedAt: '2026-12-15T09:00:00Z',
  canEdit: false,
};

async function mount(tools = sampleTools): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(McpSkillsPanel, { tools });
  app.mount(host);
  await flush();
}

function findButton(text: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === text || b.textContent?.includes(text),
  );
}

async function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}

beforeEach(() => {
  confirm.mockReset().mockResolvedValue(true);
  toastSuccess.mockReset();
  toastError.mockReset();
  request.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/mcp/skills') return [readOnlySkill, foreignWriteSkill];
    throw new Error(`Unexpected request ${url}`);
  });
});

afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
});

describe('McpSkillsPanel', () => {
  it('отображает список навыков, режимы, счётчики и скрывает редактирование при canEdit=false', async () => {
    await mount();

    expect(host.textContent).toContain('Навыки Code Mode');
    expect(host.textContent).toContain('Сводка просроченных задач');
    expect(host.textContent).toContain('overdue-summary');
    expect(host.textContent).toContain('Только чтение');
    expect(host.textContent).toContain('Запусков: 3');
    expect(host.textContent).toContain('Авторазбор входящих');
    expect(host.textContent).toContain('Чтение и запись');

    const items = host.querySelectorAll('ul > li');
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('Редактировать');
    expect(items[0]!.textContent).toContain('Удалить');
    expect(items[1]!.textContent).not.toContain('Редактировать');
    expect(items[1]!.textContent).not.toContain('Удалить');
    expect(items[1]!.textContent).toContain('Запустить');
  });

  it('создаёт навык с автогенерацией slug и выбором requiredTools', async () => {
    const created: CodeSkillItem = {
      ...readOnlySkill,
      id: 42,
      slug: 'prosrochennye-zadachi',
      title: 'Просроченные задачи',
      description: 'Отчёт по просрочкам',
      code: 'return { ok: true };',
      requiredTools: ['my_tasks'],
      runCount: 0,
      lastRunAt: null,
    };

    request.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url === '/api/mcp/skills' && opts?.method === 'POST') return created;
      if (url === '/api/mcp/skills') return [readOnlySkill];
      throw new Error(`Unexpected request ${url}`);
    });

    await mount();
    findButton('Новый навык')!.click();
    await flush();

    const titleInput = host.querySelector<HTMLInputElement>('[aria-label="Название навыка"]')!;
    const slugInput = host.querySelector<HTMLInputElement>('[aria-label="Slug навыка"]')!;
    const descInput = host.querySelector<HTMLTextAreaElement>('[aria-label="Описание навыка"]')!;
    const codeInput = host.querySelector<HTMLTextAreaElement>('[aria-label="Код навыка"]')!;

    await setValue(titleInput, 'Просроченные задачи');
    expect(slugInput.value).toBe('prosrochennye-zadachi');

    await setValue(descInput, 'Отчёт по просрочкам');
    await setValue(codeInput, 'return { ok: true };');

    findButton('Выбрать из каталога')!.click();
    await flush();
    // В режиме read_only инструмент записи create_record скрыт
    expect(host.querySelector('[aria-label="Инструмент навыка create_record"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('[aria-label="Инструмент навыка my_tasks"]')!.click();
    await flush();

    findButton('Создать навык')!.click();
    await flush();

    const postCall = request.mock.calls.find(([u, o]) => u === '/api/mcp/skills' && o?.method === 'POST');
    expect(postCall).toBeDefined();
    expect(JSON.parse(postCall![1].body)).toEqual({
      title: 'Просроченные задачи',
      slug: 'prosrochennye-zadachi',
      description: 'Отчёт по просрочкам',
      mode: 'read_only',
      code: 'return { ok: true };',
      requiredTools: ['my_tasks'],
    });
    expect(host.textContent).toContain('Просроченные задачи');
  });

  it('показывает синтаксическую ошибку с сервера и не закрывает редактор', async () => {
    request.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url === '/api/mcp/skills' && opts?.method === 'POST') {
        throw new Error('Синтаксическая ошибка в коде навыка: SyntaxError: unexpected token');
      }
      if (url === '/api/mcp/skills') return [];
      throw new Error(`Unexpected request ${url}`);
    });

    await mount();
    findButton('Новый навык')!.click();
    await flush();

    await setValue(host.querySelector<HTMLInputElement>('[aria-label="Название навыка"]')!, 'Сломанный');
    await setValue(host.querySelector<HTMLTextAreaElement>('[aria-label="Код навыка"]')!, 'const x = {{{;');
    findButton('Создать навык')!.click();
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Синтаксическая ошибка');
    expect(host.querySelector('[aria-label="Редактор навыка Code Mode"]')).not.toBeNull();
  });

  it('редактирует и удаляет навык с подтверждением через confirmAction', async () => {
    request.mockImplementation(async (url: string, opts?: { method?: string; body?: string }) => {
      if (url === '/api/mcp/skills') return [readOnlySkill];
      if (url === '/api/mcp/skills/10' && opts?.method === 'PATCH') {
        const body = JSON.parse(opts.body!);
        return { ...readOnlySkill, ...body };
      }
      if (url === '/api/mcp/skills/10' && opts?.method === 'DELETE') {
        return { ok: true };
      }
      throw new Error(`Unexpected request ${url}`);
    });

    await mount();
    findButton('Редактировать')!.click();
    await flush();

    await setValue(host.querySelector<HTMLInputElement>('[aria-label="Название навыка"]')!, 'Обновлённая сводка');
    findButton('Сохранить')!.click();
    await flush();

    expect(host.textContent).toContain('Обновлённая сводка');

    confirm.mockResolvedValueOnce(false);
    findButton('Удалить')!.click();
    await flush();
    expect(request.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false);

    confirm.mockResolvedValueOnce(true);
    findButton('Удалить')!.click();
    await flush();
    expect(request).toHaveBeenCalledWith('/api/mcp/skills/10', { method: 'DELETE' });
    expect(host.textContent).not.toContain('Обновлённая сводка');
  });

  it('запускает навык с JSON input и dryRun, показывает результат, логи, статистику и обновляет runCount', async () => {
    request.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url === '/api/mcp/skills') return [readOnlySkill];
      if (url === '/api/mcp/skills/10/run' && opts?.method === 'POST') {
        return {
          skill: { id: 10, slug: 'overdue-summary', title: 'Сводка просроченных задач', mode: 'read_only' },
          dryRun: true,
          result: { overdue: 2, ids: [101, 102] },
          logs: ['Найдено просрочек: 2'],
          toolCalls: [{ tool: 'my_tasks', durationMs: 14, ok: true }],
          durationMs: 28,
          stats: { callsCount: 1, resultBytes: 31, truncatedLogs: false },
        };
      }
      throw new Error(`Unexpected request ${url}`);
    });

    await mount();
    findButton('Запустить')!.click();
    await flush();

    const jsonArea = host.querySelector<HTMLTextAreaElement>('[aria-label="Входные параметры (JSON)"]')!;
    await setValue(jsonArea, '{bad json');
    findButton('Запустить навык')!.click();
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Некорректный JSON');
    expect(request.mock.calls.some(([u]) => u.includes('/run'))).toBe(false);

    await setValue(jsonArea, '{"limit": 5}');
    host.querySelector<HTMLButtonElement>('[aria-label="Безопасный прогон (dryRun)"]')!.click();
    await flush();
    findButton('Запустить навык')!.click();
    await flush();

    const runCall = request.mock.calls.find(([u]) => u === '/api/mcp/skills/10/run');
    expect(runCall).toBeDefined();
    expect(JSON.parse(runCall![1].body)).toEqual({ input: { limit: 5 }, dryRun: true });
    expect(host.textContent).toContain('"overdue": 2');
    expect(host.textContent).toContain('Найдено просрочек: 2');
    expect(host.textContent).toContain('Вызовов: 1 · 28 мс');
    expect(host.textContent).toContain('Запусков: 4');
  });

  it('требует подтверждения confirmAction перед боевым (dryRun=false) запуском read_write навыка', async () => {
    request.mockImplementation(async (url: string, opts?: { method?: string }) => {
      if (url === '/api/mcp/skills') return [foreignWriteSkill];
      if (url === '/api/mcp/skills/11/run' && opts?.method === 'POST') {
        return {
          skill: { id: 11, slug: 'auto-triage', title: 'Авторазбор входящих', mode: 'read_write' },
          dryRun: false,
          result: { created: 1 },
          logs: [],
          toolCalls: [],
          durationMs: 12,
          stats: { callsCount: 1, resultBytes: 13, truncatedLogs: false },
        };
      }
      throw new Error(`Unexpected request ${url}`);
    });

    await mount();
    findButton('Запустить')!.click();
    await flush();

    // По умолчанию для read_write включён dryRun — снимаем его для боевого запуска
    host.querySelector<HTMLButtonElement>('[aria-label="Безопасный прогон (dryRun)"]')!.click();
    await flush();

    confirm.mockResolvedValueOnce(false);
    findButton('Запустить навык')!.click();
    await flush();
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining('Авторазбор входящих'),
      expect.objectContaining({ effect: expect.any(String), scope: expect.any(String), undo: expect.any(String) }),
      expect.objectContaining({ confirmLabel: 'Выполнить' }),
    );
    expect(request.mock.calls.some(([u]) => u.includes('/run'))).toBe(false);

    confirm.mockResolvedValueOnce(true);
    findButton('Запустить навык')!.click();
    await flush();
    expect(request).toHaveBeenCalledWith('/api/mcp/skills/11/run', expect.objectContaining({ method: 'POST' }));
  });
});
