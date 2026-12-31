// @vitest-environment happy-dom
// Целевые тесты Wave 5 Track 5A для RecordDetailPanel.vue:
// #721, #671, #670, #512, #500, #606, #499.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import RecordDetailPanel from './RecordDetailPanel.vue';
import { confirmDialogState, resetConfirmDialogs, resolveConfirmDialog } from '@/lib/confirm-dialog';

const {
  recordMock,
  objectTypeMock,
  updateRecordMock,
  recordButtonsMock,
  recordActionsMock,
  editCommentMock,
  recordPageMock,
  contactDealsSumMock,
  recordDependentsMock,
  requestDeletionMock,
  helpdeskKbAccessMock,
  toastError,
  toastSuccess,
  toastWarning,
  toastInfo,
  pageEditorState,
  composerFocusMock,
  composerInsertTextMock,
  printTaskMock,
  slotStub,
} = vi.hoisted(() => ({
  recordMock: vi.fn(),
  objectTypeMock: vi.fn(),
  updateRecordMock: vi.fn(),
  recordButtonsMock: vi.fn(),
  recordActionsMock: vi.fn(),
  editCommentMock: vi.fn(),
  recordPageMock: vi.fn(),
  contactDealsSumMock: vi.fn(),
  recordDependentsMock: vi.fn(),
  requestDeletionMock: vi.fn(),
  helpdeskKbAccessMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  pageEditorState: {
    dirty: false,
    saving: false,
    saveNowResult: true,
    saveNowMock: vi.fn(),
    abandonUnsavedMock: vi.fn(),
  },
  composerFocusMock: vi.fn(),
  composerInsertTextMock: vi.fn(),
  printTaskMock: vi.fn(),
  slotStub: { template: '<div><slot /></div>' },
}));

vi.mock('../api', () => ({
  api: {
    record: recordMock,
    calendar: { preferences: vi.fn().mockResolvedValue({ organizationTimeZone: 'UTC', timeZone: 'UTC' }) },
    objectType: objectTypeMock,
    objectTypeTransitions: vi.fn().mockResolvedValue({ hasGraph: false, transitions: [] }),
    updateRecord: updateRecordMock,
    recordButtons: recordButtonsMock,
    runButton: vi.fn(),
    recordTime: vi.fn().mockResolvedValue(null),
    recordTokens: vi.fn().mockResolvedValue(null),
    recordGit: vi.fn().mockResolvedValue(null),
    users: vi.fn().mockResolvedValue([]),
    recordChildren: vi.fn().mockResolvedValue([]),
    setStatus: vi.fn(),
    recordLinks: vi.fn().mockResolvedValue([]),
    recordActions: recordActionsMock,
    editComment: editCommentMock,
    recordPage: recordPageMock,
    recordDependents: recordDependentsMock,
    requestDeletion: requestDeletionMock,
    cancelDeletionRequest: vi.fn(),
    setTicketSupportLine: vi.fn(),
    escalateTicketToDev: vi.fn(),
    devProjects: { overview: vi.fn().mockResolvedValue({ products: [], projects: [] }) },
    recordsLookup: vi.fn().mockResolvedValue([]),
    dadataConfigured: vi.fn().mockResolvedValue({ configured: false }),
    helpdeskKnowledge: { access: helpdeskKbAccessMock },
    contactHistory: vi.fn().mockResolvedValue(null),
    contactDealsSum: contactDealsSumMock,
  },
}));

vi.mock('./task-print', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./task-print')>();
  return {
    ...actual,
    printTask: printTaskMock,
  };
});

vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null), token: (await import('vue')).ref('test') }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: toastError, success: toastSuccess, warning: toastWarning, info: toastInfo },
}));
vi.mock('@/documents/api', () => ({ workflowApi: { caseByRecord: vi.fn().mockResolvedValue(null), detail: vi.fn() } }));

// Управляемая заглушка Tabs: поддерживает modelValue и @update:model-value.
vi.mock('@/components/ui/tabs', async () => {
  const { defineComponent: def, h: render, inject, provide, computed } = await import('vue');
  const KEY = Symbol('tabs');
  return {
    Tabs: def({
      props: { modelValue: String },
      emits: ['update:modelValue'],
      setup(p, { emit, slots }) {
        provide(KEY, {
          active: computed(() => p.modelValue),
          select: (val: string) => emit('update:modelValue', val),
        });
        return () => render('div', { 'data-tabs-value': p.modelValue }, slots.default?.());
      },
    }),
    TabsList: def({ setup: (_, { slots }) => () => render('div', { role: 'tablist' }, slots.default?.()) }),
    TabsTrigger: def({
      props: { value: String },
      setup(p, { attrs, slots }) {
        const ctx = inject<{ select: (v: string) => void }>(KEY)!;
        return () => render('button', {
          ...attrs,
          type: 'button',
          'data-tab-trigger': p.value,
          onClick: () => ctx.select(p.value ?? ''),
        }, slots.default?.());
      },
    }),
    TabsContent: def({
      props: { value: String },
      setup(p, { attrs, slots }) {
        const ctx = inject<{ active: { value: string } }>(KEY)!;
        return () => (ctx.active.value === p.value
          ? render('div', { ...attrs, 'data-tab-panel': p.value }, slots.default?.())
          : null);
      },
    }),
  };
});

vi.mock('./RecordPageEditor.vue', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  return {
    __esModule: true,
    default: def({
      name: 'RecordPageEditorStub',
      setup(_props, { expose }) {
        expose({
          hasPendingChanges: () => pageEditorState.dirty || pageEditorState.saving,
          saveNow: async () => {
            pageEditorState.saveNowMock();
            return pageEditorState.saveNowResult;
          },
          abandonUnsaved: () => {
            pageEditorState.dirty = false;
            pageEditorState.saving = false;
            pageEditorState.abandonUnsavedMock();
          },
          dirty: false,
          saving: false,
        });
        return () => render('div', { 'data-test': 'record-page-editor-stub' }, 'Editor');
      },
    }),
  };
});

vi.mock('@/components/ui/popover', () => ({ Popover: slotStub, PopoverTrigger: slotStub, PopoverContent: slotStub }));
vi.mock('@/components/ui/tooltip', () => ({ Tooltip: slotStub, TooltipTrigger: slotStub, TooltipContent: slotStub, TooltipProvider: slotStub }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: slotStub, DropdownMenuTrigger: slotStub, DropdownMenuContent: slotStub, DropdownMenuItem: slotStub, DropdownMenuSeparator: slotStub,
}));
vi.mock('@/components/ui/select', () => ({ Select: slotStub, SelectTrigger: slotStub, SelectValue: slotStub, SelectContent: slotStub, SelectItem: slotStub }));
vi.mock('@/components/ui/dialog', () => ({ Dialog: slotStub, DialogContent: slotStub, DialogHeader: slotStub, DialogTitle: slotStub, DialogFooter: slotStub }));
vi.mock('./CommentComposer.vue', () => ({
  default: {
    setup(_props: unknown, { expose }: { expose: (api: Record<string, unknown>) => void }) {
      expose({
        hasDraft: () => false,
        hasDraftFiles: () => false,
        hasDraftText: () => false,
        discardDraftFiles: vi.fn(),
        insertText: composerInsertTextMock,
        focus: composerFocusMock,
        sent: vi.fn(),
      });
      return {};
    },
    template: '<div data-test="comment-composer-stub" />',
  },
}));
vi.mock('./CommentItem.vue', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  return {
    __esModule: true,
    default: def({
      props: {
        action: { type: Object, required: true },
        saving: { type: Boolean, default: false },
      },
      emits: ['edit'],
      setup(p, { emit }) {
        return () => render('div', {
          'data-test': `comment-item-${(p.action as { id: number }).id}`,
          'data-saving': String(Boolean(p.saving)),
        }, [
          render('button', {
            type: 'button',
            'data-test': `comment-edit-trigger-${(p.action as { id: number }).id}`,
            onClick: () => emit('edit', {
              actionId: (p.action as { id: number }).id,
              text: 'Исправленный текст',
              html: '<p>Исправленный текст</p>',
            }),
          }, 'EmitEdit'),
        ]);
      },
    }),
  };
});
vi.mock('./TicketKnowledgeDrawer.vue', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  return {
    __esModule: true,
    default: def({
      emits: ['insert', 'close'],
      setup(_p, { emit }) {
        return () => render('div', { 'data-test': 'kb-drawer-stub' }, [
          render('button', {
            type: 'button',
            'data-test': 'kb-insert-btn',
            onClick: () => emit('insert', { id: 77, title: 'Статья БЗ', text: 'Пошаговая инструкция', mode: 'quote' }),
          }, 'InsertKB'),
        ]);
      },
    }),
  };
});
vi.mock('./ContactFeed.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./QuickContactForm.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../channels/CallButton.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../channels/CallSummary.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./ClientReplyBox.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./TicketQueueBar.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./ActionFiles.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./PersonPickMenu.vue', () => ({ default: slotStub }));
vi.mock('./RecordRefPicker.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./RecordFilesTab.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./AddToCalendarDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DadataSuggest.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./DataTagEditor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./RecordLinks.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./RecordDocuments.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./RecordHistory.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./RecordPresence.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./CompanyGraph.vue', () => ({ default: { template: '<div />' } }));

import { currentUser } from '../auth';

function makeRecord(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    title: `Запись #${id}`,
    objectTypeId: 1,
    objectTypeKey: 'task',
    objectTypeName: 'Задача',
    statusId: 1,
    statusKey: 'open',
    statusName: 'В работе',
    statusColor: '#3b82f6',
    teamId: null,
    teamName: null,
    projectId: null,
    projectName: null,
    counterpartyId: null,
    counterpartyName: null,
    parentId: null,
    parentTitle: null,
    authorId: 1,
    authorName: 'Тест',
    authorLogin: 'test',
    startAt: null,
    dueAt: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    deletedAt: null,
    data: {},
    assignees: [],
    actions: [],
    actionsMeta: { total: 0, loaded: 0, hasMore: false, oldestId: null },
    rights: { edit: true, changeStatus: true, comment: true, addMembers: true, requestDelete: true },
    canDelete: false,
    ...over,
  };
}

const flush = async () => {
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
};

let app: App | undefined;
let host: HTMLDivElement | undefined;
const origMatchMedia = window.matchMedia;

function mountPanel(initialId: number, onClose?: () => void) {
  const recordId = ref<number | null>(initialId);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    setup: () => () => h(RecordDetailPanel, {
      recordId: recordId.value,
      embedded: true,
      onClose,
    }),
  });
  app.mount(host);
  return { recordId, host };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetConfirmDialogs();
  window.location.hash = '';
  window.matchMedia = origMatchMedia;
  pageEditorState.dirty = false;
  pageEditorState.saving = false;
  pageEditorState.saveNowResult = true;
  currentUser.value = { id: 1, role: 'member', name: 'Тест', login: 'test', isStaff: true };
  objectTypeMock.mockResolvedValue({
    id: 1,
    key: 'task',
    name: 'Задача',
    base: 'task',
    fields: [
      { id: 1, key: 'note', name: 'Примечание', type: 'string', options: {} },
      { id: 2, key: 'fio', name: 'ФИО', type: 'fullname', options: {} },
    ],
    statuses: [{ id: 1, key: 'open', name: 'В работе', color: '#3b82f6', active: true, is_initial: true, wip_limit: null }],
  });
  recordButtonsMock.mockResolvedValue([]);
  helpdeskKbAccessMock.mockResolvedValue({ canRead: false, canManage: false, teamIds: [] });
  recordDependentsMock.mockResolvedValue({ children: 0, deals: 0, contacts: 0, links: 0 });
  recordPageMock.mockResolvedValue({ recordId: 60806, content: '', updatedAt: null, updatedBy: null });
  contactDealsSumMock.mockResolvedValue(null);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  window.matchMedia = origMatchMedia;
  resetConfirmDialogs();
});

describe('RecordDetailPanel — Wave 5 Track 5A', () => {
  it('#721: при переключении вкладки после ошибки сохранения описания показывает подтверждение и сохраняет редактор при отмене', async () => {
    recordMock.mockResolvedValue(makeRecord(60990));
    const onClose = vi.fn();
    mountPanel(60990, onClose);
    await flush();

    // Переходим на вкладку «Описание».
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="page"]')!.click();
    await flush();
    await vi.waitFor(() => expect(host!.querySelector('[data-test="record-page-editor-stub"]')).toBeTruthy());

    // Имитируем несохранённый текст после ошибки 500 (dirty=true, повторное saveNow возвращает false).
    pageEditorState.dirty = true;
    pageEditorState.saveNowResult = false;

    // Пытаемся переключиться на «Ленту».
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="feed"]')!.click();
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    expect(pageEditorState.saveNowMock).toHaveBeenCalledOnce();
    expect(confirmDialogState.current?.title).toBe('Уйти со страницы без сохранения?');
    // Пока диалог открыт, вкладка «Описание» не размонтирована.
    expect(host!.querySelector('[data-test="record-page-editor-stub"]')).toBeTruthy();

    // Нажимаем «Отмена» — остаёмся в «Описании».
    resolveConfirmDialog(false);
    await flush();
    expect(host!.querySelector('[data-test="record-page-editor-stub"]')).toBeTruthy();
    expect(pageEditorState.abandonUnsavedMock).not.toHaveBeenCalled();

    // Повторная попытка переключения + «Уйти без сохранения» — вызывается abandonUnsaved и переходит на «Ленту».
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="feed"]')!.click();
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    resolveConfirmDialog(true);
    await flush();
    expect(pageEditorState.abandonUnsavedMock).toHaveBeenCalledOnce();
    expect(host!.querySelector('[data-tab-panel="feed"]')).toBeTruthy();

    // Возвращаемся на «Описание», dirty=true, но saveNow() успешен — переключение проходит без диалога.
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="page"]')!.click();
    await flush();
    pageEditorState.dirty = true;
    pageEditorState.saveNowResult = true;
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="feed"]')!.click();
    await flush();
    expect(confirmDialogState.current).toBeNull();
    expect(host!.querySelector('[data-tab-panel="feed"]')).toBeTruthy();
  });

  it('#721 (закрытие карточки): кнопка закрытия при ошибке сохранения описания спрашивает подтверждение', async () => {
    recordMock.mockResolvedValue(makeRecord(60991));
    const onClose = vi.fn();
    mountPanel(60991, onClose);
    await flush();

    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="page"]')!.click();
    await flush();
    await vi.waitFor(() => expect(host!.querySelector('[data-test="record-page-editor-stub"]')).toBeTruthy());

    pageEditorState.dirty = true;
    pageEditorState.saveNowResult = false;
    host!.querySelector<HTMLButtonElement>('[data-test="record-close-btn"]')!.click();
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    expect(onClose).not.toHaveBeenCalled();

    resolveConfirmDialog(false);
    await flush();
    expect(onClose).not.toHaveBeenCalled();

    host!.querySelector<HTMLButtonElement>('[data-test="record-close-btn"]')!.click();
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    resolveConfirmDialog(true);
    await flush();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('#671: поздний ответ и ошибка сохранения поля записи A не перезаписывают открытую запись B', async () => {
    const recA = makeRecord(101, { title: 'Запись A', data: { note: 'Старое A' } });
    const recB = makeRecord(202, { title: 'Запись B', data: { note: 'Значение B' } });
    recordMock.mockImplementation(async (id: number) => (id === 101 ? recA : recB));

    let resolveSaveA!: (val: unknown) => void;
    let rejectSaveA2!: (err: Error) => void;
    updateRecordMock
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSaveA = resolve; }))
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectSaveA2 = reject; }));

    const { recordId } = mountPanel(101);
    await flush();

    // Открываем вкладку «Поля» и меняем «Примечание» в A.
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="fields"]')!.click();
    await flush();
    const inputsA = [...host!.querySelectorAll<HTMLInputElement>('[data-tab-panel="fields"] input')];
    const noteInputA = inputsA.find((i) => i.value === 'Старое A')!;
    expect(noteInputA).toBeTruthy();
    noteInputA.value = 'Новое A';
    noteInputA.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(updateRecordMock).toHaveBeenCalledWith(101, { data: { note: 'Новое A' } });

    // Переключаемся на запись B до ответа A.
    recordId.value = 202;
    await flush();
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="fields"]')!.click();
    await flush();
    expect(host!.textContent).toContain('#202');

    // Отпускаем поздний успешный ответ A — карточка обязана остаться на B, без lastFieldChange от A.
    resolveSaveA({ ...recA, data: { note: 'Новое A' } });
    await flush();
    expect(host!.textContent).toContain('#202');
    expect(host!.textContent).not.toContain('Отменить: «Примечание»');

    // Проверяем также отсечение ошибки сохранения при переключении B → A.
    const noteInputB = [...host!.querySelectorAll<HTMLInputElement>('[data-tab-panel="fields"] input')].find((i) => i.value === 'Значение B')!;
    noteInputB.value = 'Ошибочное B';
    noteInputB.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    recordId.value = 101;
    await flush();
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="fields"]')!.click();
    await flush();

    rejectSaveA2(new Error('Сервер отверг B'));
    await flush();
    expect(host!.querySelector('#field-err-note')).toBeNull();
    expect(toastError).not.toHaveBeenCalledWith('Сервер отверг B');
  });

  it('#671 (одна запись): поздний ответ более раннего сохранения того же поля не откатывает свежее значение', async () => {
    const rec = makeRecord(105, { data: { note: 'Начальное' } });
    recordMock.mockResolvedValue(rec);

    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    updateRecordMock
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    mountPanel(105);
    await flush();
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="fields"]')!.click();
    await flush();

    const noteInput = [...host!.querySelectorAll<HTMLInputElement>('[data-tab-panel="fields"] input')]
      .find((i) => i.value === 'Начальное')!;

    noteInput.value = 'Первое';
    noteInput.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    noteInput.value = 'Второе';
    noteInput.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    // Второй ответ приходит первым, затем запоздавший первый.
    resolveSecond({ ...rec, data: { note: 'Второе' } });
    await flush();
    resolveFirst({ ...rec, data: { note: 'Первое' } });
    await flush();

    const currentInput = [...host!.querySelectorAll<HTMLInputElement>('[data-tab-panel="fields"] input')]
      .find((i) => i.value === 'Второе' || i.value === 'Первое');
    expect(currentInput?.value).toBe('Второе');
  });

  it('#670: быстрый ввод двух подполей составного поля «ФИО» сохраняет оба значения без затирания первого', async () => {
    const rec = makeRecord(303, { data: { fio: { first: '', last: '' } } });
    recordMock.mockResolvedValue(rec);

    let resolveFirst!: (val: unknown) => void;
    const sentBodies: Array<Record<string, unknown>> = [];
    updateRecordMock.mockImplementation((_id: number, body: { data: Record<string, unknown> }) => {
      sentBodies.push(body.data);
      if (sentBodies.length === 1) {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ ...rec, data: { ...rec.data, ...body.data } });
    });

    mountPanel(303);
    await flush();
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="fields"]')!.click();
    await flush();

    const labels = [...host!.querySelectorAll<HTMLElement>('[data-tab-panel="fields"] span')];
    const firstInput = labels.find((el) => el.textContent === 'Имя')!.parentElement!.querySelector('input')!;
    const lastInput = labels.find((el) => el.textContent === 'Фамилия')!.parentElement!.querySelector('input')!;

    firstInput.value = 'Иван';
    firstInput.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    // До завершения первого PATCH вводим фамилию.
    lastInput.value = 'Петров';
    lastInput.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toEqual({ fio: { first: 'Иван', last: '' } });

    resolveFirst({ ...rec, data: { fio: { first: 'Иван', last: '' } } });
    await flush();

    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[1]).toEqual({ fio: { first: 'Иван', last: 'Петров' } });
  });

  it('#512: кнопка «Напечатать» на договоре печатает чистую форму без window.print() и без чек-листа', async () => {
    const contract = makeRecord(60806, {
      title: 'Договор поставки №100',
      objectTypeId: 4,
      objectTypeKey: 'contract',
      objectTypeName: 'Договор',
      statusName: 'Действующий',
      data: { note: 'Условия поставки' },
    });
    recordMock.mockResolvedValue(contract);
    objectTypeMock.mockResolvedValue({
      id: 4,
      key: 'contract',
      name: 'Договор',
      base: 'task',
      fields: [{ id: 1, key: 'note', name: 'Примечание', type: 'string', options: {} }],
      statuses: [{ id: 1, key: 'active', name: 'Действующий', color: '#22c55e', active: true, is_initial: true, wip_limit: null }],
    });
    recordPageMock.mockResolvedValue({ recordId: 60806, content: '<p>Текст договора</p>', updatedAt: null, updatedBy: null });

    const origPrint = window.print;
    const windowPrintMock = vi.fn();
    Object.defineProperty(window, 'print', { value: windowPrintMock, configurable: true, writable: true });
    try {
      mountPanel(60806);
      await flush();

      const printBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('Напечатать'))!;
      expect(printBtn).toBeTruthy();
      printBtn.click();

      await vi.waitFor(() => expect(printTaskMock).toHaveBeenCalledOnce());
      expect(toastError).not.toHaveBeenCalled();
      expect(windowPrintMock).not.toHaveBeenCalled();
      const arg = printTaskMock.mock.calls[0]![0];
      expect(arg.id).toBe(60806);
      expect(arg.typeName).toBe('Договор');
      expect(arg.includeChecklist).toBe(false);
      expect(arg.showEmptyDescription).toBe(false);
      expect(arg.description).toBe('<p>Текст договора</p>');
    } finally {
      Object.defineProperty(window, 'print', { value: origPrint, configurable: true, writable: true });
    }
  });

  it('#500: гонка dealsSum при смене контактов отсекает поздний ответ; loadOlderActions дедуплицирует действия по id', async () => {
    const contactA = makeRecord(401, {
      title: 'Контакт A',
      objectTypeId: 3,
      objectTypeKey: 'contact',
      objectTypeName: 'Контакт',
      actions: [
        { id: 1, type: 'comment', text: 'Закреплённый', createdAt: '2026-10-01T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null, isPinned: true },
        { id: 10, type: 'comment', text: 'Свежий', createdAt: '2026-10-02T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null },
      ],
      actionsMeta: { total: 3, loaded: 2, hasMore: true, oldestId: 10 },
    });
    const contactB = makeRecord(402, {
      title: 'Контакт B',
      objectTypeId: 3,
      objectTypeKey: 'contact',
      objectTypeName: 'Контакт',
    });
    objectTypeMock.mockResolvedValue({
      id: 3, key: 'contact', name: 'Контакт', base: 'contact', fields: [], statuses: [],
    });
    recordMock.mockImplementation(async (id: number) => (id === 401 ? contactA : contactB));

    let resolveDealsA!: (val: { count: number; sum: number | null }) => void;
    contactDealsSumMock.mockImplementation((id: number) => {
      if (id === 401) return new Promise((resolve) => { resolveDealsA = resolve; });
      return Promise.resolve({ count: 2, sum: 50_000 });
    });
    recordActionsMock.mockResolvedValue({
      actions: [
        // Дубль закреплённого комментария #1 + новый старый #5.
        { id: 1, type: 'comment', text: 'Закреплённый', createdAt: '2026-10-01T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null, isPinned: true },
        { id: 5, type: 'comment', text: 'Ранний', createdAt: '2026-10-01T12:00:00Z', channel: null, direction: null, authorId: 1, payload: null },
      ],
      hasMore: false,
      oldestId: 1,
    });

    const { recordId } = mountPanel(401);
    await flush();

    // Нажимаем «Показать более ранние (1)» — загружает #5 и не дублирует #1.
    const loadOlderBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('Показать более ранние'))!;
    expect(loadOlderBtn).toBeTruthy();
    loadOlderBtn.click();
    await flush();
    expect(recordActionsMock).toHaveBeenCalledWith(401, 10);
    // После дедупликации кнопка «Показать более ранние» пропадает (hasMore=false).
    expect([...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('Показать более ранние'))).toBeUndefined();

    // Быстро переключаемся на контакт B, пока contactDealsSum(401) ещё в полёте.
    recordId.value = 402;
    await flush();
    // Поздний ответ dealsSum для A (99 сделок на 999 999) не должен перезаписать B (2 сделки на 50 000).
    resolveDealsA({ count: 99, sum: 999_999 });
    await flush();
    expect(host!.textContent).not.toContain('999');
  });

  it('#500 (смена записи во время loadOlderActions): поздний ответ для A не перезаписывает открытую карточку B', async () => {
    const recA = makeRecord(501, {
      title: 'Запись 501',
      actions: [{ id: 10, type: 'comment', text: 'A-10', createdAt: '2026-10-02T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null }],
      actionsMeta: { total: 5, loaded: 1, hasMore: true, oldestId: 10 },
    });
    const recB = makeRecord(502, { title: 'Запись 502' });
    recordMock.mockImplementation(async (id: number) => (id === 501 ? recA : recB));

    let resolveOlderA!: (val: unknown) => void;
    recordActionsMock.mockImplementationOnce(() => new Promise((resolve) => { resolveOlderA = resolve; }));

    const { recordId } = mountPanel(501);
    await flush();

    const loadOlderBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('Показать более ранние'))!;
    loadOlderBtn.click();
    await nextTick();

    // Переключаемся на 502 до ответа recordActions(501).
    recordId.value = 502;
    await flush();
    expect(host!.textContent).toContain('#502');

    // Поздний ответ recordActions(501) не должен подменить открытую запись 502 на 501.
    resolveOlderA({
      actions: [{ id: 1, type: 'comment', text: 'A-1', createdAt: '2026-10-01T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null }],
      hasMore: false,
      oldestId: 1,
    });
    await flush();
    expect(host!.textContent).toContain('#502');
    expect(host!.textContent).not.toContain('Запись 501');
  });

  it('#606: диалог «Поставить на удаление» честно предупреждает об исключении из списков, воронки, отчётов и напоминаний', async () => {
    recordMock.mockResolvedValue(makeRecord(60990, { title: 'QA-TEST задача', canDelete: false }));
    mountPanel(60990);
    await flush();

    const markBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'На удаление')!;
    expect(markBtn).toBeTruthy();
    markBtn.click();

    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    const body = confirmDialogState.current?.message ?? '';
    expect(body).not.toContain('работает как обычно');
    expect(body).toContain('исчезнет из рабочих списков');
    expect(body).toContain('отчётов и напоминаний');
    resolveConfirmDialog(false);
    await flush();
    expect(requestDeletionMock).not.toHaveBeenCalled();
  });

  it('#499: на мобильном экране (<= 767px) шапка не обрезается max-h-[45dvh], а композер свёрнут в компактную строку до клика', async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 767px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    recordMock.mockResolvedValue(makeRecord(60990));
    mountPanel(60990);
    await flush();

    const html = host!.innerHTML;
    expect(html).not.toContain('max-md:max-h-[45dvh]');
    expect(html).not.toContain('max-md:max-h-[45%]');
    expect(html).toContain('max-md:overflow-y-auto');

    // Композер свёрнут в компактную строку до клика.
    const expandBtn = host!.querySelector<HTMLButtonElement>('[data-test="mobile-composer-expand"]');
    expect(expandBtn).toBeTruthy();
    const composerWrap = host!.querySelector<HTMLElement>('[data-test="record-comment-composer-wrap"]')!;
    expect(composerWrap.style.display).toBe('none');

    // Клик разворачивает композер и фокусирует поле ввода.
    expandBtn!.click();
    await flush();
    expect(host!.querySelector('[data-test="mobile-composer-collapsed"]')).toBeNull();
    expect(composerWrap.style.display).not.toBe('none');
    expect(composerFocusMock).toHaveBeenCalledOnce();

    // Кнопка «Свернуть» снова складывает композер.
    host!.querySelector<HTMLButtonElement>('[data-test="mobile-composer-collapse"]')!.click();
    await flush();
    expect(host!.querySelector('[data-test="mobile-composer-collapsed"]')).toBeTruthy();
  });

  it('размонтирование панели сбрасывает shownId: поздние коллбэки compositeQueue и editComment не вызывают toast.error и refreshButtons', async () => {
    const rec = makeRecord(701, {
      data: { fio: { first: '', last: '' } },
      actions: [
        { id: 901, type: 'comment', text: 'Комментарий', createdAt: '2026-10-01T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null },
      ],
    });
    recordMock.mockResolvedValue(rec);

    let rejectComposite!: (err: Error) => void;
    updateRecordMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectComposite = reject; }));
    let rejectEdit!: (err: Error) => void;
    editCommentMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectEdit = reject; }));

    mountPanel(701);
    await flush();
    const buttonsCallsBefore = recordButtonsMock.mock.calls.length;

    // Запускаем сохранение правки комментария.
    host!.querySelector<HTMLButtonElement>('[data-test="comment-edit-trigger-901"]')!.click();
    await nextTick();
    expect(editCommentMock).toHaveBeenCalledTimes(1);

    // Запускаем сохранение составного поля ФИО.
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="fields"]')!.click();
    await flush();
    const labels = [...host!.querySelectorAll<HTMLElement>('[data-tab-panel="fields"] span')];
    const firstInput = labels.find((el) => el.textContent === 'Имя')!.parentElement!.querySelector('input')!;
    firstInput.value = 'Иван';
    firstInput.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    expect(updateRecordMock).toHaveBeenCalledTimes(1);

    // Размонтируем панель до завершения запросов.
    app!.unmount();
    app = undefined;

    rejectComposite(new Error('Поздняя ошибка composite'));
    rejectEdit(new Error('Поздняя ошибка комментария'));
    await flush();

    expect(toastError).not.toHaveBeenCalled();
    expect(recordButtonsMock.mock.calls.length).toBe(buttonsCallsBefore);
  });

  it('editComment игнорирует повторную отправку, пока запрос по тому же actionId в полёте, и передаёт saving в CommentItem', async () => {
    const rec = makeRecord(702, {
      actions: [
        { id: 902, type: 'comment', text: 'Исходный', createdAt: '2026-10-01T00:00:00Z', channel: null, direction: null, authorId: 1, payload: null },
      ],
    });
    recordMock.mockResolvedValue(rec);

    let resolveEdit!: (val: unknown) => void;
    editCommentMock.mockImplementationOnce(() => new Promise((resolve) => { resolveEdit = resolve; }));

    mountPanel(702);
    await flush();

    const item = () => host!.querySelector<HTMLElement>('[data-test="comment-item-902"]')!;
    const trigger = () => host!.querySelector<HTMLButtonElement>('[data-test="comment-edit-trigger-902"]')!;
    expect(item().getAttribute('data-saving')).toBe('false');

    // Два клика подряд пока запрос в полёте — на сервер уходит только один запрос.
    trigger().click();
    await nextTick();
    expect(item().getAttribute('data-saving')).toBe('true');
    trigger().click();
    await nextTick();
    expect(editCommentMock).toHaveBeenCalledTimes(1);

    resolveEdit({
      actions: [{ id: 902, type: 'comment', text: 'Исправленный текст', createdAt: '2026-10-01T00:00:00Z', editedAt: '2026-10-01T00:05:00Z', channel: null, direction: null, authorId: 1, payload: null }],
    });
    await flush();
    expect(item().getAttribute('data-saving')).toBe('false');
  });

  it('insertKnowledgeIntoComposer спрашивает подтверждение при несохранённых правках на вкладке «Описание»', async () => {
    const ticket = makeRecord(703, {
      objectTypeId: 2,
      objectTypeKey: 'ticket',
      objectTypeName: 'Обращение',
    });
    recordMock.mockResolvedValue(ticket);
    objectTypeMock.mockResolvedValue({
      id: 2,
      key: 'ticket',
      name: 'Обращение',
      base: 'ticket',
      fields: [],
      statuses: [{ id: 1, key: 'open', name: 'Открыто', color: '#3b82f6', active: true, is_initial: true, wip_limit: null }],
    });
    helpdeskKbAccessMock.mockResolvedValue({ canRead: true, canManage: false, teamIds: [] });

    mountPanel(703);
    await flush();

    // Открываем панель Базы знаний.
    const kbBtn = [...host!.querySelectorAll('button')].find((b) => b.textContent?.includes('База знаний'))!;
    expect(kbBtn).toBeTruthy();
    kbBtn.click();
    await flush();
    await vi.waitFor(() => expect(host!.querySelector('[data-test="kb-drawer-stub"]')).toBeTruthy());

    // Переходим на вкладку «Описание» и имитируем несохранённые правки (saveNow возвращает false).
    host!.querySelector<HTMLButtonElement>('[data-tab-trigger="page"]')!.click();
    await flush();
    await vi.waitFor(() => expect(host!.querySelector('[data-test="record-page-editor-stub"]')).toBeTruthy());
    pageEditorState.dirty = true;
    pageEditorState.saveNowResult = false;

    // Вставка статьи БЗ должна сначала спросить подтверждение ухода со вкладки «Описание».
    host!.querySelector<HTMLButtonElement>('[data-test="kb-insert-btn"]')!.click();
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    expect(host!.querySelector('[data-tab-panel="page"]')).toBeTruthy();
    expect(composerInsertTextMock).not.toHaveBeenCalled();

    // Отказ — остаёмся на «Описании», текст не вставлен.
    resolveConfirmDialog(false);
    await flush();
    expect(host!.querySelector('[data-tab-panel="page"]')).toBeTruthy();
    expect(composerInsertTextMock).not.toHaveBeenCalled();

    // Подтверждение — переключаемся на «Ленту» и вставляем цитату из БЗ.
    host!.querySelector<HTMLButtonElement>('[data-test="kb-insert-btn"]')!.click();
    await vi.waitFor(() => expect(confirmDialogState.current?.kind).toBe('confirm'));
    resolveConfirmDialog(true);
    await flush();
    expect(host!.querySelector('[data-tab-panel="feed"]')).toBeTruthy();
    expect(composerInsertTextMock).toHaveBeenCalledWith('Статья БЗ\nПошаговая инструкция');
  });
});
