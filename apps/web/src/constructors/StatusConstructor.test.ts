// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import StatusConstructor from './StatusConstructor.vue';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  confirmAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('@/lib/confirm-dialog', () => ({ openPromptDialog: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

// Лёгкие заглушки UI Kit Select (управляемые по modelValue / update:modelValue) без порталов happy-dom.
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h: render, inject, provide, computed } = await import('vue');
  const KEY = Symbol('select');
  return {
    Select: defineComponent({
      props: { modelValue: String },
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
      props: { ariaLabel: String },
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

const CONTRACT_META = {
  id: 3,
  key: 'contract',
  name: 'Договор',
  base: 'task',
  status_set_id: 3,
  fields: [],
  statuses: [
    { id: 12, key: 'draft', name: 'Черновик', color: '#bbbbbb', active: true, is_initial: true, position: 0, time_limit_minutes: null, wip_limit: null, outcome: null },
    { id: 17, key: 'active', name: 'Действующий', color: '#5a9e4f', active: true, is_initial: false, position: 1, time_limit_minutes: null, wip_limit: null, outcome: null },
    { id: 19, key: 'finished', name: 'Завершён', color: '#777777', active: false, is_initial: false, position: 2, time_limit_minutes: null, wip_limit: null, outcome: null },
  ],
};

let transitionsList: Array<{
  id: number;
  fromStatusKey: string | null;
  toStatusKey: string;
  requireComment: boolean;
  allowedRoles: string[] | null;
  allowed: boolean;
}>;
let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush() {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
}

async function mountConstructor(objectTypeKey = 'contract') {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(StatusConstructor, { objectTypeKey }) });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.confirmAction.mockResolvedValue(true);
  transitionsList = [
    { id: 101, fromStatusKey: 'draft', toStatusKey: 'active', requireComment: false, allowedRoles: null, allowed: true },
    { id: 102, fromStatusKey: null, toStatusKey: 'finished', requireComment: true, allowedRoles: ['owner', 'admin'], allowed: true },
  ];
  mocks.req.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url === '/api/object-types/contract' && method === 'GET') return CONTRACT_META;
    if (url === '/api/object-types/contract/transitions' && method === 'GET') {
      return { hasGraph: transitionsList.length > 0, transitions: transitionsList };
    }
    if (url === '/api/object-types/contract/transitions' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { fromKey: string | null; toKey: string; requireComment: boolean };
      transitionsList = [
        ...transitionsList,
        { id: 103, fromStatusKey: body.fromKey, toStatusKey: body.toKey, requireComment: body.requireComment, allowedRoles: null, allowed: true },
      ];
      return { id: 103, created: true };
    }
    if (/^\/api\/transitions\/\d+$/.test(url) && method === 'PATCH') {
      return { ok: true };
    }
    if (/^\/api\/transitions\/\d+$/.test(url) && method === 'DELETE') {
      const delId = Number(url.split('/').pop());
      transitionsList = transitionsList.filter((t) => t.id !== delId);
      return { ok: true };
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
});

describe('StatusConstructor — секция «Переходы статусов» (#244)', () => {
  it('отображает переходы, не использует нативный <select>, добавляет, переключает requireComment и удаляет переход', async () => {
    await mountConstructor('contract');

    // UI Kit v2.2: 0 нативных <select>.
    expect(host!.querySelectorAll('select')).toHaveLength(0);

    const section = host!.querySelector('[data-test="status-transitions-section"]')!;
    expect(section).not.toBeNull();
    expect(section.textContent).toContain('Переходы статусов');
    expect(section.querySelector('[data-test="transitions-count"]')?.textContent?.trim()).toBe('2');
    expect(section.textContent).toContain('Любой статус');
    expect(section.textContent).toContain('Владелец, Администратор');

    // 1. Добавление перехода active -> finished с обязательным комментарием.
    const fromSelect = section.querySelector('[data-test="transition-from-select"]')!.parentElement!;
    fromSelect.querySelector<HTMLButtonElement>('[data-select-option="active"]')!.click();
    const toSelect = section.querySelector('[data-test="transition-to-select"]')!.parentElement!;
    toSelect.querySelector<HTMLButtonElement>('[data-select-option="finished"]')!.click();
    section.querySelector<HTMLButtonElement>('[data-test="transition-new-comment"]')!.click();
    await nextTick();
    section.querySelector<HTMLButtonElement>('[data-test="transition-add-btn"]')!.click();
    await flush();

    const postCall = mocks.req.mock.calls.find(
      ([u, i]) => u === '/api/object-types/contract/transitions' && i?.method === 'POST',
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String(postCall![1].body))).toEqual({
      fromKey: 'active',
      toKey: 'finished',
      requireComment: true,
    });
    expect(section.querySelector('[data-test="transitions-count"]')?.textContent?.trim()).toBe('3');

    // 2. Переключение requireComment на переходе #101 (PATCH /api/transitions/101).
    section.querySelector<HTMLButtonElement>('[data-test="transition-comment-101"]')!.click();
    await flush();
    const patchCall = mocks.req.mock.calls.find(
      ([u, i]) => u === '/api/transitions/101' && i?.method === 'PATCH',
    );
    expect(patchCall).toBeDefined();
    expect(JSON.parse(String(patchCall![1].body))).toEqual({ requireComment: true });

    // 3. Удаление перехода #101 (DELETE /api/transitions/101).
    section.querySelector<HTMLButtonElement>('[data-test="transition-delete-101"]')!.click();
    await flush();
    expect(mocks.confirmAction).toHaveBeenCalledOnce();
    const delCall = mocks.req.mock.calls.find(
      ([u, i]) => u === '/api/transitions/101' && i?.method === 'DELETE',
    );
    expect(delCall).toBeDefined();
    expect(section.querySelector('[data-test="transitions-count"]')?.textContent?.trim()).toBe('2');
  });

  it('показывает баннер ошибки с повтором вместо ложного «Граф не задан» при сбое загрузки переходов', async () => {
    let failTransitions = true;
    mocks.req.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/object-types/contract' && method === 'GET') return CONTRACT_META;
      if (url === '/api/object-types/contract/transitions' && method === 'GET') {
        if (failTransitions) throw new Error('Сервер переходов недоступен');
        return { hasGraph: true, transitions: transitionsList };
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    await mountConstructor('contract');

    const section = host!.querySelector('[data-test="status-transitions-section"]')!;
    expect(section.querySelector('[data-test="transitions-error"]')?.textContent).toContain('Сервер переходов недоступен');
    expect(section.textContent).not.toContain('Граф не задан');
    expect(section.textContent).not.toContain('Переходы не ограничены');

    failTransitions = false;
    section.querySelector<HTMLButtonElement>('[data-test="transitions-error"] button')!.click();
    await flush();

    expect(section.querySelector('[data-test="transitions-error"]')).toBeNull();
    expect(section.querySelector('[data-test="transitions-count"]')?.textContent?.trim()).toBe('2');
  });
});
