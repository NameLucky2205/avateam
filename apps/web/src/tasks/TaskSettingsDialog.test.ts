// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import TaskSettingsDialog from './TaskSettingsDialog.vue';
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./task-settings-api', () => ({ taskSettingsRequest: mocks.request }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'owner', isStaff: true } } }));
vi.mock('./TaskRecordPicker.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({
    emits: ['update:modelValue'],
    setup: (_, { emit }) => () => h('button', { 'data-test': 'project', onClick: () => emit('update:modelValue', [40]) }, 'Проект'),
  }) };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const Box = defineComponent({ setup: (_props, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog: Box, DialogContent: Box, DialogHeader: Box, DialogTitle: Box };
});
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
        return () => render('div', { 'data-ui-select': '', 'data-value': props.modelValue ?? '' }, slots.default?.());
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
let app: App | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { app?.unmount(); host?.remove(); });
const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
describe('редактирование сохранённого шаблона задач', () => {
  it('показывает форму бага и создаёт задачу с заполненными полями в выбранном проекте', async () => {
    const body = { title: 'Проблема', checklist: ['Проверить'], children: [], preset: 'bug' };
    mocks.request.mockImplementation(async (path: string) => {
      if (path === 'templates') return [];
      if (path === 'templates?projectId=40') return [{ id: 8, name: 'Баг', body, createdBy: 1, projectId: 40 }];
      if (path === 'templates/8/create') return { id: 101, created: 1 };
      return { types: {}, projects: {} };
    });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(TaskSettingsDialog, { open: true }); app.mount(host); await flush();
    host.querySelector<HTMLButtonElement>('[data-test="project"]')!.click(); await flush();
    expect(host.textContent).toContain('Проект · №8');
    host.querySelector<HTMLButtonElement>('[data-test="use-template-8"]')!.click(); await flush();
    const create = host.querySelector<HTMLButtonElement>('[data-test="create-from-template"]')!;
    const fill = (selector: string, value: string) => {
      const field = host!.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    fill('#template-due', '2027-01-03'); await flush();
    expect(create.disabled).toBe(true);
    fill('#bug-steps', 'Нажать');
    fill('#bug-expected', 'Открылось');
    fill('#bug-actual', 'Пусто');
    fill('#bug-evidence', 'Снимок');
    await flush();
    expect(create.disabled).toBe(false);
    create.click(); await flush();
    expect(mocks.request).toHaveBeenCalledWith('templates/8/create', 'POST', {
      assigneeIds: [1], dueAt: '2027-01-03', title: 'Проблема', projectId: 40,
      bug: { steps: 'Нажать', expected: 'Открылось', actual: 'Пусто', evidence: 'Снимок' },
    });
  });

  it('создаёт копию готового шаблона в выбранном проекте и сохраняет поля бага', async () => {
    const body = { title: 'Проблема', checklist: ['Проверить'], children: [], preset: 'bug' };
    mocks.request.mockImplementation(async (path: string) => path.startsWith('templates')
      ? [{ id: 'bug', name: 'Баг', body, createdBy: null, projectId: null }]
      : { types: {}, projects: {} });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(TaskSettingsDialog, { open: true }); app.mount(host); await flush();
    const button = (label: string) => [...host!.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
    expect(button('Удалить')).toBeUndefined();
    host.querySelector<HTMLButtonElement>('[data-test="project"]')!.click(); await flush();
    button('Настроить копию').click(); await flush();
    expect(host.querySelectorAll('select')).toHaveLength(0);
    expect(host.querySelector('#template-scope')?.closest<HTMLElement>('[data-ui-select]')?.dataset.value).toBe('project');
    button('Сохранить шаблон').click(); await flush();
    expect(mocks.request).toHaveBeenCalledWith('templates', 'POST', { name: 'Баг', body, projectId: 40 });
  });

  it('открывает reactive-шаблон с чек-листом и вложенными задачами без DataCloneError', async () => {
    const body = { title: 'Проверка клиента', checklist: ['Сверить данные'], children: [{ title: 'Позвонить', checklist: [], children: [] }] };
    mocks.request.mockImplementation(async (path: string) => path === 'templates'
      ? [{ id: 5, name: 'Приём клиента', body, createdBy: 1 }]
      : { types: {}, projects: {} });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(TaskSettingsDialog, { open: true }); app.mount(host); await flush();
    const edit = [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Изменить');
    expect(edit).toBeDefined(); edit!.click(); await flush();
    expect(host.querySelector<HTMLInputElement>('input[maxlength="300"]')?.value).toBe('Проверка клиента');
    expect(host.querySelector('textarea')?.value).toBe('Сверить данные');
    const input = host.querySelector<HTMLInputElement>('input[maxlength="300"]')!;
    input.value = 'Другое название'; input.dispatchEvent(new Event('input', { bubbles: true })); await flush();
    expect(body.title).toBe('Проверка клиента');
    expect(host.textContent).toContain('Название подзадачи');
  });

  it('сбрасывает правило завершения к наследуемому через DELETE без тела (#768)', async () => {
    mocks.request.mockReset();
    mocks.request.mockImplementation(async (path: string) => {
      if (path === 'templates') return [];
      return { types: { task: { children: 'block', checklist: 'block' } }, projects: {} };
    });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(TaskSettingsDialog, { open: true }); app.mount(host); await flush();

    const button = (label: string) => [...host!.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!;
    button('Завершение задач').click(); await flush();
    button('Сбросить к наследуемому').click(); await flush();

    expect(mocks.request).toHaveBeenCalledWith('completion-policies/types/task', 'DELETE', undefined);
  });

  it('переносит кнопки карточки шаблона на отдельную строку на мобильном экране 375 px без наложения (#511)', async () => {
    const body = { title: 'Проблема', checklist: [], children: [], preset: 'bug' };
    mocks.request.mockImplementation(async (path: string) => path === 'templates'
      ? [{ id: 'bug', name: 'Баг', body, createdBy: null, projectId: null }]
      : { types: {}, projects: {} });
    host = document.createElement('div'); document.body.append(host);
    app = createApp(TaskSettingsDialog, { open: true }); app.mount(host); await flush();

    const card = host.querySelector<HTMLElement>('[data-test="template-card"]')!;
    const meta = host.querySelector<HTMLElement>('[data-test="template-meta"]')!;
    const actions = host.querySelector<HTMLElement>('[data-test="template-actions"]')!;

    expect(card.className).toContain('flex-wrap');
    expect(meta.className).toContain('basis-full');
    expect(meta.className).toContain('sm:min-w-44');
    expect(meta.className).not.toContain('flex-1');
    expect(actions.className).toContain('flex-wrap');
    expect(actions.querySelector('[data-test="use-template-bug"]')?.textContent?.trim()).toBe('Использовать');
  });
});
