// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const { reqMock, toastError, toastSuccess } = vi.hoisted(() => ({
  reqMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('../http', () => ({ req: reqMock }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

import WorkflowEditor from './WorkflowEditor.vue';
import type { Workflow } from './workflow-types';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
};

function button(label: string): HTMLButtonElement {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) => b.textContent?.includes(label))!;
}

function mount(workflow: Workflow | null = null) {
  host = document.createElement('div');
  document.body.append(host);
  const onSaved = vi.fn();
  app = createApp({ setup: () => () => h(WorkflowEditor, { workflow, onSaved }) });
  app.mount(host);
  return { onSaved };
}

beforeEach(() => {
  vi.clearAllMocks();
  reqMock.mockImplementation(async (url: string) => {
    if (url === '/api/object-types') return [{ key: 'task', name: 'Задача' }];
    if (url.startsWith('/api/object-types/')) return { key: 'task', name: 'Задача', statuses: [], fields: [] };
    return { id: 1 };
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('WorkflowEditor step validation', () => {
  it('блокирует сохранение шага с пустыми обязательными полями и сохраняет после заполнения', async () => {
    const { onSaved } = mount({
      id: 42,
      name: 'Вебхук на статус',
      trigger: { type: 'manual' },
      active: true,
      createdAt: '2026-10-01T10:00:00Z',
      steps: [
        { id: 's-status', type: 'set_status', config: { statusKey: '' } },
        { id: 's-hook', type: 'http_request', config: { url: '', method: 'POST' } },
      ],
    });
    await flush();

    button('Сохранить').click();
    await flush();

    // На сервер PATCH не уходит, ошибки показаны в баннере и тосте.
    expect(reqMock.mock.calls.some(([url, init]) => url === '/api/workflows/42' && init?.method === 'PATCH')).toBe(false);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('Нельзя сохранить сценарий'));
    expect(host?.querySelector('[role="alert"]')?.textContent).toContain('Укажите новый статус');
    expect(host?.querySelector('[role="alert"]')?.textContent).toContain('Укажите URL для HTTP-запроса');

    // Невалидные поля связаны с текстом ошибки через aria-describedby (WCAG 3.3.1).
    const statusInput = host!.querySelector<HTMLInputElement>('input[placeholder*="done"]')!;
    const urlInput = host!.querySelector<HTMLInputElement>('input[placeholder*="webhook"]')!;
    expect(statusInput.getAttribute('aria-describedby')).toBe('step-error-s-status');
    expect(host?.querySelector('#step-error-s-status')?.textContent).toContain('Укажите новый статус');
    expect(urlInput.getAttribute('aria-describedby')).toBe('step-error-s-hook');
    expect(host?.querySelector('#step-error-s-hook')?.textContent).toContain('Укажите URL для HTTP-запроса');

    // Заполняем оба поля и повторяем сохранение.
    statusInput.value = 'done';
    statusInput.dispatchEvent(new Event('input', { bubbles: true }));
    urlInput.value = 'https://example.com/hook';
    urlInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    expect(host?.querySelector('[role="alert"]')).toBeNull();
    expect(statusInput.getAttribute('aria-describedby')).toBeNull();

    button('Сохранить').click();
    await flush();

    expect(reqMock).toHaveBeenCalledWith('/api/workflows/42', expect.objectContaining({ method: 'PATCH' }));
    expect(toastSuccess).toHaveBeenCalledWith('Сценарий сохранён');
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('блокирует сохранение шага set_field с пустым fieldKey и add_comment с пустым текстом', async () => {
    mount({
      id: 43,
      name: 'Правка поля и комментарий',
      trigger: { type: 'manual' },
      active: false,
      createdAt: '2026-10-01T10:00:00Z',
      steps: [
        { id: 's-field', type: 'set_field', config: { fieldKey: '', value: 'high' } },
        { id: 's-comment', type: 'add_comment', config: { text: '   ' } },
      ],
    });
    await flush();

    button('Сохранить').click();
    await flush();

    expect(reqMock.mock.calls.some(([url, init]) => url === '/api/workflows/43' && init?.method === 'PATCH')).toBe(false);
    expect(host?.textContent).toContain('Укажите поле для изменения');
    expect(host?.textContent).toContain('Введите текст комментария');
    const commentArea = host!.querySelector<HTMLTextAreaElement>('textarea[placeholder*="комментария"]')!;
    expect(commentArea.getAttribute('aria-describedby')).toBe('step-error-s-comment');
    expect(host?.querySelector('#step-error-s-comment')?.textContent).toContain('Введите текст комментария');
    // Активность сценария рендерится через UI Kit Checkbox (role="checkbox", >=24x24px).
    expect(host?.querySelector('input[type="checkbox"]')).toBeNull();
    expect(host?.querySelector('button[role="checkbox"]')).not.toBeNull();
  });

  it('#560 и #559: сохраняет типизированные значения checkbox, multilist и reference в set_field и показывает подсказку JSON для http_request', async () => {
    reqMock.mockImplementation(async (url: string) => {
      if (url === '/api/object-types') return [{ key: 'deal', name: 'Сделка' }];
      if (url === '/api/object-types/deal') {
        return {
          key: 'deal',
          name: 'Сделка',
          statuses: [{ key: 'new', name: 'Новая' }],
          fields: [
            { key: 'approved', name: 'Согласовано', type: 'checkbox', options: null },
            { key: 'tags', name: 'Теги', type: 'multilist', options: { values: ['vip', 'urgent'] } },
            { key: 'client', name: 'Контакт', type: 'contact', options: null },
            { key: 'total_calc', name: 'Итого', type: 'calc', options: null },
          ],
        };
      }
      return { id: 50 };
    });

    mount({
      id: 50,
      name: 'Типизированные поля',
      trigger: { type: 'record_event', objectTypeKey: 'deal', event: 'created' },
      active: true,
      createdAt: '2026-12-30T10:00:00Z',
      steps: [
        { id: 's-bool', type: 'set_field', config: { fieldKey: 'approved', value: true } },
        { id: 's-multi', type: 'set_field', config: { fieldKey: 'tags', value: ['vip'] } },
        { id: 's-ref', type: 'set_field', config: { fieldKey: 'client', value: '' } },
        { id: 's-http', type: 'http_request', config: { url: 'https://example.com/hook', method: 'POST', bodyTemplate: '{"title": "{{title}}"}' } },
      ],
    });
    await flush();

    // #559: подсказка про автоматическое JSON-экранирование видна на шаге http_request
    expect(host?.textContent).toContain('В JSON-теле спецсимволы экранируются автоматически.');

    // #560: multilist рисует чекбоксы для опций 'vip' и 'urgent'; включаем 'urgent'
    const labels = Array.from(host?.querySelectorAll('label') ?? []);
    const urgentLabel = labels.find((l) => l.textContent?.trim() === 'urgent');
    const urgentCheckbox = urgentLabel?.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    expect(urgentCheckbox).not.toBeNull();
    urgentCheckbox!.click();
    await flush();

    // #560: ссылочное поле принимает ID записи числом
    const refInput = host!.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(refInput).not.toBeNull();
    refInput.value = '42';
    refInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    button('Сохранить').click();
    await flush();

    const patchCall = reqMock.mock.calls.find(([url, init]) => url === '/api/workflows/50' && init?.method === 'PATCH');
    expect(patchCall).toBeDefined();
    const sent = JSON.parse(String(patchCall![1].body));
    expect(sent.steps[0].config).toEqual({ fieldKey: 'approved', value: true });
    expect(sent.steps[1].config).toEqual({ fieldKey: 'tags', value: ['vip', 'urgent'] });
    expect(sent.steps[2].config).toEqual({ fieldKey: 'client', value: 42 });
  });
});
