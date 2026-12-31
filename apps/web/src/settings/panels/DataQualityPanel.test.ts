// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { token } from '../../auth';
import DataQualityPanel from './DataQualityPanel.vue';

const mocks = vi.hoisted(() => ({ req: vi.fn(), confirm: vi.fn(), success: vi.fn() }));
vi.mock('../../auth', async () => ({ token: (await import('vue')).ref('first') }));
vi.mock('../../http', () => ({ req: mocks.req }));
vi.mock('../../api', () => ({ api: { users: async () => [{ id: 8, name: 'Исполнитель', kind: 'staff', status: 'active', type: 'user' }] } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirm }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.success } }));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h: render, inject, provide, computed } = await import('vue');
  const KEY = Symbol('select');
  return {
    Select: defineComponent({
      props: { modelValue: String, disabled: Boolean },
      emits: ['update:modelValue'],
      setup(props, { emit, slots }) {
        provide(KEY, {
          value: computed(() => props.modelValue ?? ''),
          select: (v: string) => emit('update:modelValue', v),
        });
        return () => render('div', { 'data-ui-select': '' }, slots.default?.());
      },
    }),
    SelectTrigger: defineComponent({
      setup(_props, { attrs, slots }) {
        return () => render('button', { type: 'button', ...attrs }, slots.default?.());
      },
    }),
    SelectValue: defineComponent({
      props: { placeholder: String },
      setup(props) {
        const ctx = inject<{ value: { value: string } }>(KEY);
        return () => render('span', ctx?.value.value || props.placeholder || '');
      },
    }),
    SelectContent: defineComponent({
      setup(_props, { slots }) {
        return () => render('div', { 'data-ui-select-content': '' }, slots.default?.());
      },
    }),
    SelectItem: defineComponent({
      props: { value: { type: String, required: true }, disabled: Boolean },
      setup(props, { slots }) {
        const ctx = inject<{ select: (v: string) => void }>(KEY);
        return () => render('button', {
          type: 'button',
          'data-select-option': props.value,
          disabled: props.disabled,
          onClick: () => ctx?.select(props.value),
        }, slots.default?.());
      },
    }),
  };
});
vi.mock('../../crm/PossibleDuplicates.vue', () => ({ __esModule: true, default: {
  emits: ['changed'],
  setup: (_: unknown, { emit }: { emit: (name: string) => void }) =>
    () => h('button', { onClick: () => emit('changed') }, 'Обновить после слияния'),
} }));

const summary = { checks: [
  { key: 'missing_assignee', label: 'Первая проверка', count: 2, fix: 'assignee' },
  { key: 'missing_due', label: 'Другая проверка', count: 1, fix: 'due' },
], duplicates: { groups: 0 } };
const row = { id: 21, title: 'Прежняя запись', objectTypeName: 'Задача' };
const result = { records: [row], fingerprint: 'first-preview' };
let app: App;
let host: HTMLDivElement;
const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await nextTick(); };
const button = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.includes(label))!;
const applies = () => mocks.req.mock.calls.filter(([url]) => url.endsWith('/apply'));
function delayed<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function mount() {
  token.value = 'first';
  mocks.req.mockImplementation(async (url: string) => {
    if (url.endsWith('/preview')) return result;
    if (url.endsWith('/apply')) return { changed: 1 };
    return url.includes('/records?') ? [row] : summary;
  });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(DataQualityPanel);
  app.mount(host);
  await vi.dynamicImportSettled();
  await flush();
}
async function preview() {
  button('Выбрать первые').click(); await nextTick();
  expect(host.querySelectorAll('select')).toHaveLength(0);
  host.querySelector<HTMLButtonElement>('[data-select-option="8"]')!.click();
  await nextTick();
  button('Проверить изменения').click(); await flush();
  expect(button('Применить исправление')).toBeDefined();
}
afterEach(() => { app.unmount(); host.remove(); vi.resetAllMocks(); });

describe('Центр качества данных', () => {
  it('убирает прежний список и выбор до ответа и не показывает пустой результат при ошибке', async () => {
    await mount(); await preview();
    mocks.req.mockRejectedValueOnce(new Error('Ошибка загрузки'));
    button('Другая проверка').click(); await flush();
    expect(host.querySelector('h4')?.textContent).toContain('Другая проверка');
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Ошибка загрузки');
    expect(host.textContent).not.toContain('Прежняя запись');
    expect(host.textContent).not.toContain('Таких записей нет');
    expect(host.querySelector('input[type=checkbox]')).toBeNull();
    expect(button('Применить исправление')).toBeUndefined();
    mocks.req.mockResolvedValueOnce([]);
    button('Другая проверка').click(); await flush();
    expect(host.textContent).toContain('Таких записей нет');
  });

  it('при ошибке догрузки сохраняет выбор, повторяет тот же offset и снимает ошибку', async () => {
    await mount(); await preview();
    mocks.req.mockRejectedValueOnce(new Error('Сбой страницы'));
    button('Показать ещё').click(); await flush();
    expect(host.textContent).toContain('Сбой страницы');
    expect(host.textContent).toContain('Выбрано: 1 из 1');
    expect(button('Применить исправление')).toBeDefined();
    mocks.req.mockResolvedValueOnce([{ ...row, id: 42, title: 'Новая строка' }]);
    button('Показать ещё').click(); await flush();
    expect(mocks.req).toHaveBeenLastCalledWith('/api/data-quality/records?check=missing_assignee&offset=1');
    expect(host.textContent).toContain('Выбрано: 1 из 2');
    expect(host.textContent).not.toContain('Сбой страницы');
  });

  it('после слияния не добавляет старую страницу в повторно загруженный список', async () => {
    await mount();
    const page = delayed<typeof row[]>();
    mocks.req.mockReturnValueOnce(page.promise);
    button('Показать ещё').click(); await nextTick();
    button('Обновить после слияния').click(); await flush();
    page.resolve([{ ...row, id: 90, title: 'Запоздалая запись' }]); await flush();
    expect(host.textContent).not.toContain('Запоздалая запись');
  });

  it('не применяет исправление после обновления во время подтверждения', async () => {
    await mount(); await preview();
    const confirm = delayed<boolean>();
    mocks.confirm.mockReturnValueOnce(confirm.promise);
    button('Применить исправление').click(); await nextTick();
    button('Обновить после слияния').click(); await flush();
    confirm.resolve(true); await flush();
    expect(applies()).toHaveLength(0);
    expect(host.querySelector('[role=alert]')).toBeNull();
  });

  it('игнорирует ответ подтверждения после смены сессии', async () => {
    await mount(); await preview();
    const confirm = delayed<boolean>();
    mocks.confirm.mockReturnValueOnce(confirm.promise);
    button('Применить исправление').click();
    token.value = 'second';
    confirm.resolve(true); await flush();
    expect(applies()).toHaveLength(0);
    expect(host.textContent).not.toContain('Прежняя запись');
  });

  it('на двойное нажатие показывает одно подтверждение и применяет ровно один раз', async () => {
    await mount(); await preview();
    const confirm = delayed<boolean>();
    mocks.confirm.mockReturnValue(confirm.promise);
    const apply = button('Применить исправление');
    apply.click(); apply.click();
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    confirm.resolve(true); await flush();
    expect(applies()).toHaveLength(1);
    expect(JSON.parse(applies()[0]![1].body)).toEqual({ check: 'missing_assignee', ids: [21], fix: { assigneeId: 8 }, fingerprint: 'first-preview' });
    expect(mocks.success).toHaveBeenCalledTimes(1);
  });
});
