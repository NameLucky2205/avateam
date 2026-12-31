// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { token } from '../auth';
import TaskFromTemplate from './TaskFromTemplate.vue';

const mocks = vi.hoisted(() => ({ request: vi.fn(), created: vi.fn(), toast: vi.fn() }));
vi.mock('../tasks/task-settings-api', () => ({ taskSettingsRequest: mocks.request }));
vi.mock('../auth', async () => {
  const { ref } = await import('vue');
  return { token: ref('session'), currentUser: ref({ id: 8, isStaff: true }) };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.toast } }));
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

vi.mock('./PersonPickMenu.vue', () => ({
  default: {
    emits: ['pick'],
    inheritAttrs: false,
    setup(_: unknown, { emit }: { emit: (name: string, value: number) => void }) {
      return () => h('button', { type: 'button', 'data-person': 9, onClick: () => emit('pick', 9) }, 'Анна');
    },
  },
}));

const preset = { id: 'spec', name: 'ТЗ', body: { title: 'Готовим ТЗ', children: [] } };
const saved = { id: 53, name: 'Новый клиент', projectId: 40, body: { title: 'Онбординг', children: [{}] } };
let host: HTMLDivElement;
let app: App;
async function flush() {
  await nextTick();
  await new Promise(resolve => setTimeout(resolve, 10));
  await nextTick();
}
async function mount(projectId: number | null = 40) {
  host = document.createElement('div');
  document.body.append(host);
  const people = [{ id: 8, login: 'user', name: 'Вера', role: 'member', kind: 'staff', type: 'user', status: 'active' }];
  people.push({ ...people[0]!, id: 9, login: 'second', name: 'Анна' });
  app = createApp({ render: () => h(TaskFromTemplate, { parentId: 61, projectId, people, onCreated: mocks.created }) });
  app.mount(host);
  await nextTick();
  host.querySelector('button')!.click();
  await flush();
}

function setField(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(selector)!;
  field.value = value;
  field.dispatchEvent(new Event('input'));
}
function pickTemplate(value: string) {
  expect(document.querySelectorAll('select')).toHaveLength(0);
  document.querySelector<HTMLButtonElement>(`[data-select-option="${value}"]`)!.click();
}
beforeEach(() => {
  vi.resetAllMocks();
  token.value = 'first';
});
afterEach(() => {
  app.unmount();
  host.remove();
});

describe('задача из шаблона в карточке сделки или договора', () => {
  it('передаёт идентификаторы родителя, проекта и шаблона, срок и исполнителя, игнорирует двойную отправку', async () => {
    mocks.request.mockResolvedValueOnce([preset, saved]).mockResolvedValueOnce({ id: 88, created: 2 });
    await mount();
    expect(mocks.request).toHaveBeenCalledWith('templates?parentId=61&projectId=40');
    pickTemplate('53');
    await flush();
    setField('input[type=date]', '2027-01-03');
    await nextTick();
    const form = document.querySelector('form')!;
    form.dispatchEvent(new Event('submit'));
    form.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(mocks.request).toHaveBeenLastCalledWith('templates/53/create', 'POST', {
      parentId: 61, projectId: 40, title: 'Онбординг', dueAt: '2027-01-03', assigneeIds: [8],
    });
    expect(mocks.created).toHaveBeenCalledTimes(1);
  });

  it('сохраняет первого исполнителя при добавлении соисполнителя выше по алфавиту', async () => {
    mocks.request.mockResolvedValueOnce([saved]).mockResolvedValueOnce({ id: 93, created: 2 });
    await mount();
    pickTemplate('53');
    await flush();
    setField('input[type=date]', '2027-01-03');
    document.querySelector<HTMLButtonElement>('[data-person="9"]')!.click();
    await nextTick();
    document.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.request).toHaveBeenLastCalledWith('templates/53/create', 'POST',
      expect.objectContaining({ assigneeIds: [8, 9] }));
  });

  it('требует шаги и ожидаемый результат для шаблона ошибки', async () => {
    mocks.request.mockResolvedValueOnce([{ ...preset, id: 'bug', body: { ...preset.body, preset: 'bug' } }]);
    await mount(null);
    pickTemplate('bug');
    await flush();
    setField('input[type=date]', '2027-01-03');
    document.querySelector('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(document.querySelectorAll('textarea')).toHaveLength(4);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith('templates?parentId=61');
  });

  it('не показывает список при отсутствии права создавать задачи', async () => {
    mocks.request.mockRejectedValueOnce(new Error('Создание задач недоступно'));
    await mount();
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Создание задач недоступно');
    expect(document.querySelector('form')).toBeNull();
  });

  it('не показывает результат загрузки из предыдущей сессии', async () => {
    let finish!: (value: unknown) => void;
    mocks.request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await mount();
    token.value = 'second';
    finish([preset]);
    await flush();
    expect(document.body.textContent).not.toContain('ТЗ');
    expect(document.querySelector('form')).toBeNull();
  });
});
