// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { Board } from '../api';

const { updateBoard, removeBoard, enableMoveOnStatus, currentUser } = vi.hoisted(() => ({
  updateBoard: vi.fn(),
  removeBoard: vi.fn(),
  enableMoveOnStatus: vi.fn(),
  currentUser: { value: { id: 1, role: 'admin', isStaff: true } as { id: number; role: string; isStaff: boolean } | null },
}));

vi.mock('../api', () => ({
  api: { boards: { update: updateBoard, remove: removeBoard, enableMoveOnStatus } },
}));
vi.mock('../auth', () => ({ currentUser }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('./BoardKindPicker.vue', () => ({
  default: defineComponent({
    props: { modelValue: String },
    emits: ['update:modelValue'],
    render: () => h('div', 'kind-picker'),
  }),
}));
vi.mock('@/components/ui/dialog', () => {
  const Dialog = defineComponent({
    props: { open: Boolean },
    setup(props, { slots }) { return () => (props.open ? h('div', slots.default?.()) : null); },
  });
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass };
});
vi.mock('@/components/ui/select', () => {
  const Select = defineComponent({
    props: { modelValue: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => h('div', { 'data-select-value': props.modelValue }, [
        h('select', {
          value: props.modelValue,
          onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
        }, slots.default?.()),
      ]);
    },
  });
  const SelectTrigger = defineComponent({ setup: (_p, { slots }) => () => h('span', slots.default?.()) });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => h('optgroup', { label: 'options' }, slots.default?.()) });
  const SelectItem = defineComponent({
    props: { value: String },
    setup(props, { slots }) { return () => h('option', { value: props.value }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});

import DevBoardSettings from './DevBoardSettings.vue';

const board: Board = {
  id: 15,
  projectId: null,
  projectName: null,
  name: 'Спринт 10',
  kind: 'standard',
  startsOn: null,
  endsOn: null,
  goal: null,
  position: 0,
  closedAt: null,
  moveOnStatus: false,
  estimateScale: 'fibonacci',
  cardCount: 0,
  columns: [],
};

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  currentUser.value = { id: 1, role: 'admin', isStaff: true };
  updateBoard.mockResolvedValue({ ...board, estimateScale: 'tshirt' });
  enableMoveOnStatus.mockResolvedValue({ boards: [], totalBoards: 0, totalMoves: 0, dryRun: true });
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('DevBoardSettings — выбор шкалы оценки (GitLab #156)', () => {
  it('инициализируется из board.estimateScale и отправляет новую шкалу при сохранении', async () => {
    const open = ref(false);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      setup() {
        return () => h(DevBoardSettings, { open: open.value, board });
      },
    });
    app.mount(host);

    open.value = true;
    await nextTick();

    const selects = [...host.querySelectorAll<HTMLSelectElement>('select')];
    const scaleSelect = selects.find((s) => s.value === 'fibonacci');
    expect(scaleSelect).toBeTruthy();

    scaleSelect!.value = 'tshirt';
    scaleSelect!.dispatchEvent(new Event('change'));
    await nextTick();

    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(updateBoard).toHaveBeenCalledWith(15, expect.objectContaining({ estimateScale: 'tshirt' }));
  });
});

describe('DevBoardSettings — сроки доски, которых нет в форме (GitLab #386)', () => {
  const saved = async (over: Partial<Board>): Promise<Record<string, unknown>> => {
    updateBoard.mockClear();
    const open = ref(false);
    host = document.body.appendChild(document.createElement('div'));
    app = createApp({ render: () => h(DevBoardSettings, { open: open.value, board: { ...board, ...over } }) });
    app.mount(host);
    open.value = true;
    await nextTick();
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!.click();
    await new Promise((r) => setTimeout(r, 0));
    return updateBoard.mock.calls[0]![1] as Record<string, unknown>;
  };

  it('сохранение настроек не стирает срок релиза продукта', async () => {
    const patch = await saved({ kind: 'milestones', startsOn: '2026-12-01', endsOn: '2026-12-30', release: { id: 3, version: '1.4' } });
    expect(patch).not.toHaveProperty('startsOn');
    expect(patch).not.toHaveProperty('endsOn');
  });

  it('обычная доска сохраняется как раньше — без дат', async () => {
    expect(await saved({ release: null })).toMatchObject({ startsOn: null, endsOn: null });
  });
});

describe('DevBoardSettings — правила GitLab MR → статус (GitLab #355)', () => {
  it('кнопка пресета заполняет стандартные правила staging/main и отправляет их при сохранении', async () => {
    const open = ref(false);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      setup() {
        return () => h(DevBoardSettings, { open: open.value, board });
      },
    });
    app.mount(host);

    open.value = true;
    await nextTick();

    expect(host.querySelector('[data-test="bs-git-mr-default-hint"]')).toBeTruthy();

    const presetBtn = host.querySelector<HTMLButtonElement>('[data-test="bs-git-mr-preset"]')!;
    presetBtn.click();
    await nextTick();

    expect(host.querySelectorAll('[data-test="bs-git-mr-row"]')).toHaveLength(4);

    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(updateBoard).toHaveBeenCalledWith(15, expect.objectContaining({
      gitMrRules: [
        { event: 'draft', branch: '*', statusKey: 'in_progress' },
        { event: 'opened', branch: '*', statusKey: 'review' },
        { event: 'merged', branch: 'staging', statusKey: 'review' },
        { event: 'merged', branch: 'main', statusKey: 'done' },
      ],
    }));
  });

  it('позволяет добавить правило «Без действия», удалить строку и сбросить к умолчаниям', async () => {
    const boardWithRules: Board = {
      ...board,
      gitMrRules: [{ event: 'merged', branch: 'main', statusKey: 'done' }],
    };
    const open = ref(false);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      setup() {
        return () => h(DevBoardSettings, { open: open.value, board: boardWithRules });
      },
    });
    app.mount(host);

    open.value = true;
    await nextTick();
    expect(host.querySelectorAll('[data-test="bs-git-mr-row"]')).toHaveLength(1);

    // Добавить правило
    host.querySelector<HTMLButtonElement>('[data-test="bs-git-mr-add"]')!.click();
    await nextTick();
    expect(host.querySelectorAll('[data-test="bs-git-mr-row"]')).toHaveLength(2);

    // Выставить второму правилу «Без действия» (__none__)
    const rows = host.querySelectorAll('[data-test="bs-git-mr-row"]');
    const secondStatusSelect = rows[1]!.querySelectorAll<HTMLSelectElement>('select')[1]!;
    secondStatusSelect.value = '__none__';
    secondStatusSelect.dispatchEvent(new Event('change'));
    await nextTick();

    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(updateBoard).toHaveBeenCalledWith(15, expect.objectContaining({
      gitMrRules: [
        { event: 'merged', branch: 'main', statusKey: 'done' },
        { event: 'merged', branch: '*', statusKey: null },
      ],
    }));

    // Сброс к умолчаниям → gitMrRules: null
    open.value = false;
    await nextTick();
    open.value = true;
    await nextTick();

    host.querySelector<HTMLButtonElement>('[data-test="bs-git-mr-reset"]')!.click();
    await nextTick();
    expect(host.querySelector('[data-test="bs-git-mr-default-hint"]')).toBeTruthy();

    updateBoard.mockClear();
    const saveBtn2 = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn2.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(updateBoard).toHaveBeenCalledWith(15, expect.objectContaining({ gitMrRules: null }));
  });
});

describe('DevBoardSettings — автозакрытие подзадач (GitLab #334)', () => {
  it('по умолчанию обе галочки сняты, включение отправляет autoCloseParent и autoCloseChildren', async () => {
    const open = ref(false);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      setup() {
        return () => h(DevBoardSettings, { open: open.value, board });
      },
    });
    app.mount(host);

    open.value = true;
    await nextTick();

    const parentCb = host.querySelector<HTMLButtonElement>('[data-test="bs-auto-close-parent"]')!;
    const childrenCb = host.querySelector<HTMLButtonElement>('[data-test="bs-auto-close-children"]')!;
    expect(parentCb.getAttribute('aria-checked')).toBe('false');
    expect(childrenCb.getAttribute('aria-checked')).toBe('false');

    parentCb.click();
    childrenCb.click();
    await nextTick();

    const saveBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(updateBoard).toHaveBeenCalledWith(15, expect.objectContaining({
      autoCloseParent: true,
      autoCloseChildren: true,
    }));
  });
});

describe('DevBoardSettings — связь «статус ↔ колонка» и массовое включение (GitLab #336)', () => {
  it('owner/admin видит кнопку массового включения, просматривает dryRun и подтверждает применение', async () => {
    enableMoveOnStatus
      .mockResolvedValueOnce({
        dryRun: true,
        totalBoards: 2,
        totalMoves: 1,
        boards: [
          {
            boardId: 15,
            boardName: 'Спринт 10',
            moves: [
              {
                recordId: 401,
                title: 'Готовая задача',
                statusKey: 'done',
                fromColumnId: 1,
                fromColumnName: 'Бэклог',
                toColumnId: 4,
                toColumnName: 'Готово',
              },
            ],
          },
          { boardId: 16, boardName: 'Бэклог', moves: [] },
        ],
      })
      .mockResolvedValueOnce({
        dryRun: false,
        totalBoards: 2,
        totalMoves: 1,
        boards: [{ boardId: 15, boardName: 'Спринт 10', moves: [] }, { boardId: 16, boardName: 'Бэклог', moves: [] }],
      });

    const open = ref(false);
    const updated = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      setup() {
        return () => h(DevBoardSettings, { open: open.value, board, onUpdated: updated });
      },
    });
    app.mount(host);

    open.value = true;
    await nextTick();

    const batchBtn = host.querySelector<HTMLButtonElement>('[data-test="bs-enable-move-all"]')!;
    expect(batchBtn).toBeTruthy();
    batchBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(enableMoveOnStatus).toHaveBeenCalledWith({ dryRun: true });
    expect(host.textContent).toContain('Спринт 10');
    expect(host.textContent).toContain('#401 Готовая задача: Бэклог → Готово');

    const confirmBtn = host.querySelector<HTMLButtonElement>('[data-test="bs-enable-move-confirm"]')!;
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();

    expect(enableMoveOnStatus).toHaveBeenCalledWith({ dryRun: false });
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({ id: 15, moveOnStatus: true }));
  });

  it('обычный участник (member) не видит кнопку массового включения на всех досках', async () => {
    currentUser.value = { id: 2, role: 'member', isStaff: true };
    const open = ref(false);
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      setup() {
        return () => h(DevBoardSettings, { open: open.value, board });
      },
    });
    app.mount(host);

    open.value = true;
    await nextTick();

    expect(host.querySelector('[data-test="bs-enable-move-all"]')).toBeNull();
  });
});
