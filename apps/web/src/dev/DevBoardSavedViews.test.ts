// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { normalizeBoardViewFilters, type BoardViewFilters } from '../api/views';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  confirmAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));

vi.mock('../api/views', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/views')>();
  return {
    ...actual,
    boardViewsApi: {
      list: mocks.list,
      create: mocks.create,
      update: mocks.update,
      remove: mocks.remove,
    },
  };
});

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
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

import DevBoardSavedViews from './DevBoardSavedViews.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;
const applied: BoardViewFilters[] = [];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

async function mountComponent(boardId: number | null, filters: Partial<BoardViewFilters>): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(DevBoardSavedViews, {
      boardId,
      filters,
      onApply: (next: BoardViewFilters) => applied.push(next),
    }),
  });
  app.mount(host);
  await flush();
}

const q = <T extends Element>(sel: string): T | null => host?.querySelector<T>(sel) ?? null;

beforeEach(() => {
  mocks.list.mockReset();
  mocks.create.mockReset();
  mocks.update.mockReset();
  mocks.remove.mockReset();
  mocks.confirmAction.mockReset();
  mocks.confirmAction.mockResolvedValue(true);
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
  applied.length = 0;
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
  host = null;
});

describe('#154: DevBoardSavedViews', () => {
  it('#338: нормализует весь список исполнителей, блокировки, Git и просрочку', () => {
    const filters = normalizeBoardViewFilters({
      assigneeIds: [9, 6, 9, -1], blocker: 'blocked', git: 'has-mr', overdue: true,
      severity: 'P1', search: 'AVA-150',
    });
    expect(filters).toMatchObject({
      assigneeId: 9, assigneeIds: [9, 6], blocker: 'blocked', git: 'has-mr', overdue: true,
      severity: 'P1', search: 'AVA-150',
    });
    expect(normalizeBoardViewFilters(filters)).toEqual(filters);
    expect(normalizeBoardViewFilters({ assigneeIds: [], assigneeId: 8 }).assigneeId).toBeNull();
  });

  it('загружает виды доски и эмитит apply при переключении вида', async () => {
    mocks.list.mockResolvedValueOnce([
      {
        id: 1, name: 'Мой спринт', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: false, ownerId: 10, canDelete: true,
        conditions: { assigneeId: 10, priority: 1, search: 'api', groupBy: 'priority', hideEmpty: true },
        view: 'board',
      },
      {
        id: 2, name: 'Командный вид', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: true, ownerId: 2, canDelete: false,
        conditions: { assigneeId: null, priority: null, search: '', groupBy: null, hideEmpty: false },
        view: 'board',
      },
    ]);

    await mountComponent(7, { assigneeId: null, priority: null, search: '', groupBy: null, hideEmpty: false });

    expect(mocks.list).toHaveBeenCalledWith(7);
    expect(host!.textContent).toContain('Мой спринт');
    expect(host!.textContent).toContain('Командный вид');
    expect(q('[data-test="board-view-delete-2"]')).toBeNull();
    expect(q('[data-test="board-view-delete-1"]')).not.toBeNull();

    q<HTMLButtonElement>('[data-test="board-view-select-1"]')!.click();
    await flush();

    expect(applied).toEqual([
      { assigneeId: 10, priority: 1, search: 'api', groupBy: 'priority', hideEmpty: true },
    ]);
  });

  it('сохраняет новый общий вид, переключает общий доступ и удаляет вид', async () => {
    mocks.list.mockResolvedValueOnce([]);
    mocks.create.mockResolvedValueOnce({
      id: 15, name: 'Срочные баги', objectTypeKey: 'board:7', scope: 'board:7',
      isShared: true, ownerId: 10, canDelete: true,
      conditions: { assigneeId: 81, priority: 1, search: 'bug', groupBy: null, hideEmpty: true },
      view: 'board',
    });
    mocks.update.mockResolvedValueOnce({
      id: 15, name: 'Срочные баги', objectTypeKey: 'board:7', scope: 'board:7',
      isShared: false, ownerId: 10, canDelete: true,
      conditions: { assigneeId: 81, priority: 1, search: 'bug', groupBy: null, hideEmpty: true },
      view: 'board',
    });
    mocks.remove.mockResolvedValueOnce({ ok: true });

    const filters = { assigneeId: 81, priority: 1, search: 'bug', groupBy: null, hideEmpty: true };
    await mountComponent(7, filters);

    q<HTMLButtonElement>('[data-test="board-views-open-save"]')!.click();
    await flush();

    const nameInput = q<HTMLInputElement>('[data-test="board-view-name-input"]')!;
    nameInput.value = 'Срочные баги';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));

    const sharedBox = q<HTMLButtonElement>('[data-test="board-view-shared-checkbox"]')!;
    sharedBox.click();
    await flush();

    q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.create).toHaveBeenCalledWith(7, {
      name: 'Срочные баги',
      filters,
      isShared: true,
    });
    expect(q('[data-test="board-view-row-15"]')).not.toBeNull();

    // Переключить общий доступ -> личный
    q<HTMLButtonElement>('[data-test="board-view-share-15"]')!.click();
    await flush();
    expect(mocks.update).toHaveBeenCalledWith(15, { isShared: false });

    // Отказ от подтверждения не удаляет вид
    mocks.confirmAction.mockResolvedValueOnce(false);
    q<HTMLButtonElement>('[data-test="board-view-delete-15"]')!.click();
    await flush();
    expect(mocks.confirmAction).toHaveBeenCalledTimes(1);
    expect(mocks.remove).not.toHaveBeenCalled();

    // Подтверждение удаляет вид
    q<HTMLButtonElement>('[data-test="board-view-delete-15"]')!.click();
    await flush();
    expect(mocks.remove).toHaveBeenCalledWith(15);
    expect(q('[data-test="board-view-row-15"]')).toBeNull();
  });

  it('при удалении общего вида предупреждает о влиянии на команду через confirmAction', async () => {
    mocks.list.mockResolvedValueOnce([
      {
        id: 31, name: 'Общий вид команды', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: true, ownerId: 10, canDelete: true,
        conditions: { assigneeId: null, priority: null, search: '', groupBy: null, hideEmpty: false },
        view: 'board',
      },
    ]);
    mocks.confirmAction.mockResolvedValueOnce(false);

    await mountComponent(7, { assigneeId: null, priority: null, search: '', groupBy: null, hideEmpty: false });

    q<HTMLButtonElement>('[data-test="board-view-delete-31"]')!.click();
    await flush();

    expect(mocks.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining('общий вид «Общий вид команды»'),
      expect.objectContaining({ scope: expect.stringContaining('Все участники') }),
    );
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it('#338: сохраняет и применяет фильтры severity, component и environment в сохранённом виде', async () => {
    mocks.list.mockResolvedValueOnce([
      {
        id: 21, name: 'Критичный прод API', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: true, ownerId: 10, canDelete: true,
        conditions: {
          assigneeId: null,
          priority: null,
          severity: 'p0',
          component: 'API',
          environment: 'production',
          search: '',
          groupBy: null,
          hideEmpty: false,
        },
        view: 'board',
      },
    ]);
    mocks.create.mockResolvedValueOnce({
      id: 22, name: 'QA saastest', objectTypeKey: 'board:7', scope: 'board:7',
      isShared: false, ownerId: 10, canDelete: true,
      conditions: {
        assigneeId: null, priority: null, severity: 'P3', component: 'qa', environment: 'saastest',
        search: '', groupBy: null, hideEmpty: false,
      },
      view: 'board',
    });

    const currentFilters: Partial<BoardViewFilters> = {
      assigneeId: null, priority: null, severity: 'P3', component: 'qa', environment: 'saastest',
      search: '', groupBy: null, hideEmpty: false,
    };
    await mountComponent(7, currentFilters);

    q<HTMLButtonElement>('[data-test="board-view-select-21"]')!.click();
    await flush();

    expect(applied).toEqual([
      {
        assigneeId: null,
        priority: null,
        severity: 'P0',
        component: 'api',
        environment: 'prod',
        search: '',
        groupBy: null,
        hideEmpty: false,
      },
    ]);

    q<HTMLButtonElement>('[data-test="board-views-open-save"]')!.click();
    await flush();
    const nameInput = q<HTMLInputElement>('[data-test="board-view-name-input"]')!;
    nameInput.value = 'QA saastest';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.create).toHaveBeenCalledWith(7, {
      name: 'QA saastest',
      filters: currentFilters,
      isShared: false,
    });
  });

  it('#599: сохраняет и применяет фильтр «Без направления» (discipline: none)', async () => {
    expect(normalizeBoardViewFilters({ discipline: 'none' }).discipline).toBe('none');
    expect(normalizeBoardViewFilters({ discipline: ' NONE ' as BoardViewFilters['discipline'] }).discipline).toBe('none');
    expect(normalizeBoardViewFilters({ discipline: 'Frontend' as BoardViewFilters['discipline'] }).discipline).toBe('frontend');
    expect(normalizeBoardViewFilters({ discipline: 'unknown' as BoardViewFilters['discipline'] }).discipline).toBeUndefined();

    mocks.list.mockResolvedValueOnce([
      {
        id: 41, name: 'Без направления', objectTypeKey: 'board:7', scope: 'board:7',
        isShared: false, ownerId: 10, canDelete: true,
        conditions: { assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false },
        view: 'board',
      },
    ]);
    mocks.create.mockResolvedValueOnce({
      id: 42, name: 'Неразобранные', objectTypeKey: 'board:7', scope: 'board:7',
      isShared: false, ownerId: 10, canDelete: true,
      conditions: { assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false },
      view: 'board',
    });

    const currentFilters: Partial<BoardViewFilters> = {
      assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false,
    };
    await mountComponent(7, currentFilters);

    q<HTMLButtonElement>('[data-test="board-view-select-41"]')!.click();
    await flush();
    expect(applied).toEqual([
      { assigneeId: null, priority: null, discipline: 'none', search: '', groupBy: null, hideEmpty: false },
    ]);

    q<HTMLButtonElement>('[data-test="board-views-open-save"]')!.click();
    await flush();
    const nameInput = q<HTMLInputElement>('[data-test="board-view-name-input"]')!;
    nameInput.value = 'Неразобранные';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.create).toHaveBeenCalledWith(7, {
      name: 'Неразобранные',
      filters: currentFilters,
      isShared: false,
    });
  });
});
