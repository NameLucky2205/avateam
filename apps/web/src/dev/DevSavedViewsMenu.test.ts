// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { DevSavedView, DevSavedViewFilters } from '../api/dev-views';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  unarchive: vi.fn(),
  confirmAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devViews: {
      list: mocks.list,
      get: mocks.get,
      create: mocks.create,
      update: mocks.update,
      archive: mocks.archive,
      unarchive: mocks.unarchive,
    },
  },
}));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: mocks.toastInfo },
}));
vi.mock('@/components/ui/dropdown-menu', () => {
  const Pass = defineComponent({ setup(_, { slots }) { return () => h('div', slots.default?.()); } });
  const Item = defineComponent({
    emits: ['select'],
    setup(_, { slots, emit, attrs }) {
      return () => h('button', { ...attrs, type: 'button', onClick: () => emit('select') }, slots.default?.());
    },
  });
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuSeparator: Pass,
    DropdownMenuItem: Item,
  };
});
vi.mock('@/components/ui/dialog', () => {
  const Pass = defineComponent({ setup(_, { slots }) { return () => h('div', slots.default?.()); } });
  const Dialog = defineComponent({
    props: { open: Boolean },
    emits: ['update:open'],
    setup(props, { slots }) {
      return () => (props.open ? h('div', { 'data-test': 'dialog' }, slots.default?.()) : null);
    },
  });
  return {
    Dialog,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
  };
});
vi.mock('@/components/ui/checkbox', () => ({
  Checkbox: defineComponent({
    props: { modelValue: Boolean },
    emits: ['update:modelValue'],
    setup(props, { emit, attrs }) {
      return () => h('input', {
        ...attrs,
        type: 'checkbox',
        checked: props.modelValue,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).checked),
      });
    },
  }),
}));

import DevSavedViewsMenu from './DevSavedViewsMenu.vue';

function makeView(over: Partial<DevSavedView> = {}): DevSavedView {
  return {
    id: 1,
    projectId: 100,
    projectName: 'Team ERP',
    ownerId: 10,
    ownerName: 'Алиса',
    name: 'Критичные баги',
    visibility: 'private',
    filters: { severity: 'P0', overdue: true },
    groupBy: 'list',
    sortBy: 'due',
    archivedAt: null,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    canEdit: true,
    canShare: true,
    ...over,
  };
}

let app: App | null = null;
let host: HTMLDivElement | null = null;
const applied: DevSavedView[] = [];
const resets = vi.fn();

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

async function mountMenu(opts: {
  projectId?: number | null;
  filters?: DevSavedViewFilters;
  groupBy?: string | null;
  sortBy?: string | null;
} = {}): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(DevSavedViewsMenu, {
      projectId: opts.projectId ?? 100,
      filters: opts.filters ?? { severity: 'P1', search: 'api' },
      groupBy: opts.groupBy ?? 'kanban',
      sortBy: opts.sortBy ?? 'manual',
      onApply: (v: DevSavedView) => applied.push(v),
      onReset: () => resets(),
    }),
  });
  app.mount(host);
  await flush();
}

const q = <T extends Element>(sel: string): T | null => host?.querySelector<T>(sel) ?? null;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.confirmAction.mockResolvedValue(true);
  applied.length = 0;
  history.replaceState(null, '', '/#view=dev&project=100');
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
});

describe('#415: DevSavedViewsMenu', () => {
  it('загружает виды, применяет вид и сохраняет devView=<id> в URL hash', async () => {
    const v1 = makeView({ id: 11, name: 'Мой разбор', visibility: 'private' });
    const v2 = makeView({ id: 12, name: 'Общий спринт', visibility: 'project', canEdit: false, canShare: false });
    mocks.list.mockResolvedValueOnce({ items: [v1, v2] });

    await mountMenu();

    expect(mocks.list).toHaveBeenCalledWith({ projectId: 100, includeArchived: true });
    expect(host!.textContent).toContain('Мой разбор');
    expect(host!.textContent).toContain('Общий спринт');
    expect(q('[data-test="dev-view-archive-12"]')).toBeNull();
    expect(q('[data-test="dev-view-archive-11"]')).not.toBeNull();

    q<HTMLButtonElement>('[data-test="dev-view-select-11"]')!.click();
    await flush();

    expect(applied).toHaveLength(1);
    expect(applied[0]!.id).toBe(11);
    expect(window.location.hash).toContain('devView=11');

    q<HTMLButtonElement>('[data-test="dev-views-reset"]')!.click();
    await flush();
    expect(resets).toHaveBeenCalledTimes(1);
    expect(window.location.hash).not.toContain('devView=');
  });

  it('восстанавливает вид из URL hash (devView=<id>) через get() при открытии общей ссылки', async () => {
    history.replaceState(null, '', '/#view=dev&project=100&devView=55');
    const shared = makeView({ id: 55, name: 'По ссылке', visibility: 'project', canEdit: false, canShare: false });
    mocks.list.mockResolvedValueOnce({ items: [] });
    mocks.get.mockResolvedValueOnce(shared);

    await mountMenu();

    expect(mocks.get).toHaveBeenCalledWith(55);
    expect(applied).toHaveLength(1);
    expect(applied[0]!.name).toBe('По ссылке');
  });

  it('создаёт вид, переименовывает, открывает проекту, архивирует и восстанавливает из архива', async () => {
    const created = makeView({ id: 21, name: 'Ждут клиенты', visibility: 'project' });
    const renamed = makeView({ id: 21, name: 'Срочные клиенты', visibility: 'project' });
    const priv = makeView({ id: 21, name: 'Срочные клиенты', visibility: 'private' });
    const archived = makeView({ id: 21, name: 'Срочные клиенты', visibility: 'private', archivedAt: '2026-12-15T12:00:00.000Z' });
    const restored = makeView({ id: 21, name: 'Срочные клиенты', visibility: 'private', archivedAt: null });

    mocks.list.mockResolvedValueOnce({ items: [] });
    mocks.create.mockResolvedValueOnce(created);
    mocks.update.mockResolvedValueOnce(renamed).mockResolvedValueOnce(priv);
    mocks.archive.mockResolvedValueOnce(archived);
    mocks.unarchive.mockResolvedValueOnce(restored);

    await mountMenu({ filters: { hasWaitingTickets: true }, groupBy: 'list', sortBy: 'due' });

    // Сохранение вида
    q<HTMLButtonElement>('[data-test="dev-views-open-save"]')!.click();
    await flush();
    const input = q<HTMLInputElement>('[data-test="dev-view-name-input"]')!;
    input.value = 'Ждут клиенты';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const checkbox = q<HTMLInputElement>('[data-test="dev-view-project-checkbox"]')!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.create).toHaveBeenCalledWith({
      projectId: 100,
      name: 'Ждут клиенты',
      visibility: 'project',
      filters: { hasWaitingTickets: true },
      groupBy: 'list',
      sortBy: 'due',
    });

    // Переименование
    q<HTMLButtonElement>('[data-test="dev-view-rename-21"]')!.click();
    await flush();
    const renameInput = q<HTMLInputElement>('[data-test="dev-view-rename-input"]')!;
    renameInput.value = 'Срочные клиенты';
    renameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(mocks.update).toHaveBeenCalledWith(21, { name: 'Срочные клиенты' });

    // Переключение видимости project -> private
    q<HTMLButtonElement>('[data-test="dev-view-share-21"]')!.click();
    await flush();
    expect(mocks.update).toHaveBeenCalledWith(21, { visibility: 'private' });

    // Архивация
    q<HTMLButtonElement>('[data-test="dev-view-archive-21"]')!.click();
    await flush();
    expect(mocks.archive).toHaveBeenCalledWith(21);
    expect(q('[data-test="dev-view-row-21"]')).toBeNull();

    // Восстановление из архива
    q<HTMLButtonElement>('[data-test="dev-views-toggle-archive"]')!.click();
    await flush();
    q<HTMLButtonElement>('[data-test="dev-view-unarchive-21"]')!.click();
    await flush();
    expect(mocks.unarchive).toHaveBeenCalledWith(21);
    expect(q('[data-test="dev-view-row-21"]')).not.toBeNull();
  });

  it('не показывает ложный toast при отсутствии navigator.clipboard (HTTP)', async () => {
    const v1 = makeView({ id: 31, name: 'HTTP вид' });
    mocks.list.mockResolvedValueOnce({ items: [v1] });
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    try {
      await mountMenu();
      q<HTMLButtonElement>('[data-test="dev-view-link-31"]')!.click();
      await flush();
      expect(mocks.toastSuccess).not.toHaveBeenCalled();
      expect(mocks.toastInfo).toHaveBeenCalledWith(expect.stringContaining('devView=31'));
    } finally {
      if (origClipboard) Object.defineProperty(navigator, 'clipboard', origClipboard);
    }
  });

  it('сбрасывает активный вид и #devView при переключении projectId', async () => {
    const { ref } = await import('vue');
    const v1 = makeView({ id: 41, projectId: 100, name: 'Вид проекта 100' });
    const v2 = makeView({ id: 42, projectId: 200, name: 'Вид проекта 200' });
    mocks.list.mockResolvedValueOnce({ items: [v1] }).mockResolvedValueOnce({ items: [v2] });

    const projectId = ref<number | null>(100);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DevSavedViewsMenu, {
        projectId: projectId.value,
        filters: {},
        onApply: (v: DevSavedView) => applied.push(v),
      }),
    });
    app.mount(host);
    await flush();

    q<HTMLButtonElement>('[data-test="dev-view-select-41"]')!.click();
    await flush();
    expect(window.location.hash).toContain('devView=41');
    expect(q('[data-test="dev-views-trigger"]')?.textContent).toContain('Вид проекта 100');

    projectId.value = 200;
    await flush();
    expect(window.location.hash).not.toContain('devView=');
    expect(q('[data-test="dev-views-trigger"]')?.textContent).toContain('Свой вид');
  });
});
