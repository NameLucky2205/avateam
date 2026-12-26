// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import RecordDetailPanel from './RecordDetailPanel.vue';
import { confirmDialogState, resolveConfirmDialog, resolvePromptDialog, resetConfirmDialogs } from '@/lib/confirm-dialog';

const {
  activeTab,
  recordMock,
  preferencesMock,
  objectTypeMock,
  objectTypeTransitionsMock,
  updateRecordMock,
  setStatusMock,
  recordButtonsMock,
  runButtonMock,
  detailMock,
  recordChildrenMock,
  setTicketSupportLineMock,
  escalateTicketToDevMock,
  devProjectsOverviewMock,
  recordsLookupMock,
  helpdeskKbAccessMock,
  toastError,
  toastSuccess,
  toastWarning,
  toastInfo,
  draftFilesFlag,
  discardDraftFilesMock,
  slotStub,
} = vi.hoisted(() => ({
  activeTab: { value: 'fields' },
  recordMock: vi.fn(),
  preferencesMock: vi.fn(),
  objectTypeMock: vi.fn(),
  objectTypeTransitionsMock: vi.fn(),
  updateRecordMock: vi.fn(),
  setStatusMock: vi.fn(),
  recordButtonsMock: vi.fn(),
  runButtonMock: vi.fn(),
  detailMock: vi.fn(),
  recordChildrenMock: vi.fn(),
  setTicketSupportLineMock: vi.fn(),
  escalateTicketToDevMock: vi.fn(),
  devProjectsOverviewMock: vi.fn(),
  recordsLookupMock: vi.fn(),
  helpdeskKbAccessMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  draftFilesFlag: { value: false },
  discardDraftFilesMock: vi.fn(),
  slotStub: { template: '<div><slot /></div>' },
}));

vi.mock('../api', () => ({
  api: {
    record: recordMock,
    calendar: { preferences: preferencesMock },
    objectType: objectTypeMock,
    objectTypeTransitions: objectTypeTransitionsMock,
    updateRecord: updateRecordMock,
    recordButtons: recordButtonsMock,
    runButton: runButtonMock,
    recordTime: vi.fn().mockResolvedValue(null),
    recordTokens: vi.fn().mockResolvedValue(null),
    recordGit: vi.fn().mockResolvedValue(null),
    users: vi.fn().mockResolvedValue([]),
    recordChildren: recordChildrenMock,
    setStatus: setStatusMock,
    recordLinks: vi.fn().mockResolvedValue([]),
    setTicketSupportLine: setTicketSupportLineMock,
    escalateTicketToDev: escalateTicketToDevMock,
    devProjects: { overview: devProjectsOverviewMock },
    recordsLookup: recordsLookupMock,
    dadataConfigured: vi.fn().mockResolvedValue({ configured: false }),
    helpdeskKnowledge: { access: helpdeskKbAccessMock },
    contactHistory: vi.fn().mockResolvedValue(null),
    contactDealsSum: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null), token: (await import('vue')).ref('test') }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: toastError, success: toastSuccess, warning: toastWarning, info: toastInfo } }));
vi.mock('@/documents/api', () => ({ workflowApi: { caseByRecord: vi.fn().mockResolvedValue(null), detail: detailMock } }));

// Лёгкие заглушки для дочерних виджетов и UI-вкладок, чтобы тестировать
// именно форму полей в RecordDetailPanel без тяжёлых редакторов.
vi.mock('@/components/ui/tabs', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  const passthrough = def({ setup: (_, { slots }) => () => render('div', slots.default?.()) });
  return {
    Tabs: def({ props: { modelValue: String }, setup: (p, { slots }) => () => render('div', { 'data-tabs-value': p.modelValue }, slots.default?.()) }),
    TabsList: passthrough,
    TabsTrigger: def({ props: { value: String }, setup: (p, { slots }) => () => render('button', { 'data-tab': p.value }, slots.default?.()) }),
    TabsContent: def({
      props: { value: String },
      setup: (p, { slots }) => () => (p.value === activeTab.value ? render('div', { 'data-tab-panel': p.value }, slots.default?.()) : null),
    }),
  };
});
vi.mock('@/components/ui/popover', () => ({ Popover: slotStub, PopoverTrigger: slotStub, PopoverContent: slotStub }));
vi.mock('@/components/ui/tooltip', () => ({ Tooltip: slotStub, TooltipTrigger: slotStub, TooltipContent: slotStub, TooltipProvider: slotStub }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: slotStub, DropdownMenuTrigger: slotStub, DropdownMenuContent: slotStub, DropdownMenuItem: slotStub, DropdownMenuSeparator: slotStub,
}));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  return {
    Select: slotStub,
    SelectTrigger: slotStub,
    SelectValue: slotStub,
    SelectContent: slotStub,
    SelectItem: def({
      props: { value: String, disabled: Boolean },
      setup: (p, { attrs, slots }) => () => render('div', {
        ...attrs,
        'data-select-item': p.value,
        'data-disabled': p.disabled ? 'true' : undefined,
      }, slots.default?.()),
    }),
  };
});
vi.mock('@/components/ui/dialog', () => ({ Dialog: slotStub, DialogContent: slotStub, DialogHeader: slotStub, DialogTitle: slotStub, DialogFooter: slotStub }));
vi.mock('./CommentComposer.vue', () => ({
  default: {
    setup(_props: unknown, { expose }: { expose: (api: Record<string, unknown>) => void }) {
      expose({
        hasDraft: () => draftFilesFlag.value,
        hasDraftFiles: () => draftFilesFlag.value,
        hasDraftText: () => false,
        discardDraftFiles: discardDraftFilesMock,
        insertText: vi.fn(),
        focus: vi.fn(),
      });
      return {};
    },
    template: '<div />',
  },
}));
vi.mock('./CommentItem.vue', () => ({ default: { template: '<div />' } }));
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
import { api } from '../api';

function makeContract(data: Record<string, unknown> = { start: '2026-10-20', end: '2026-10-31' }) {
  return {
    id: 60806,
    title: 'Договор поставки №100',
    objectTypeId: 4,
    objectTypeKey: 'contract',
    objectTypeName: 'Договор',
    statusId: 1,
    statusKey: 'active',
    statusName: 'Действующий',
    statusColor: '#22c55e',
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
    data,
    assignees: [],
    actions: [],
    actionsMeta: { total: 0, loaded: 0, hasMore: false, oldestId: null },
    rights: { edit: true, changeStatus: true, comment: true, addMembers: true, delete: false },
  };
}

const CONTRACT_META = {
  id: 4,
  key: 'contract',
  name: 'Договор',
  base: 'record',
  fields: [
    { id: 1, key: 'start', name: 'Начало', type: 'date', options: null },
    { id: 2, key: 'end', name: 'Окончание', type: 'date', options: null },
  ],
  statuses: [{ id: 1, key: 'active', name: 'Действующий', color: '#22c55e', active: true, is_initial: true, wip_limit: null }],
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
};

function mountPanel(recordId = ref(60806)) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(RecordDetailPanel, { recordId: recordId.value, embedded: true }) });
  app.mount(host);
}

function dateInput(label: string): HTMLInputElement {
  const input = host?.querySelector<HTMLInputElement>(`[data-tab-panel="fields"] input[type="date"][aria-label="${label}"]`);
  if (!input) throw new Error(`Поле даты «${label}» не найдено`);
  return input;
}

async function changeDate(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  currentUser.value = { id: 1, role: 'admin', name: 'Админ', login: 'admin', isStaff: true };
  recordMock.mockResolvedValue(makeContract());
  preferencesMock.mockReset().mockResolvedValue({ organizationTimeZone: 'Asia/Yakutsk', timeZone: 'Europe/Moscow' });
  recordChildrenMock.mockResolvedValue([]);
  setStatusMock.mockReset();
  recordButtonsMock.mockResolvedValue([]);
  runButtonMock.mockReset();
  detailMock.mockReset();
  setTicketSupportLineMock.mockReset();
  escalateTicketToDevMock.mockReset();
  devProjectsOverviewMock.mockReset().mockResolvedValue({ products: [], projects: [{ id: 10, title: 'TeamERP Core', finished: false }] });
  recordsLookupMock.mockReset().mockResolvedValue([]);
  helpdeskKbAccessMock.mockReset().mockResolvedValue({ canRead: true, canManage: false, teamIds: [] });
  objectTypeMock.mockResolvedValue(CONTRACT_META);
  objectTypeTransitionsMock.mockReset().mockResolvedValue({ hasGraph: false, transitions: [] });
  updateRecordMock.mockImplementation(async (_id: number, body: { data?: Record<string, unknown> }) =>
    makeContract({ start: '2026-10-20', end: '2026-10-31', ...(body.data ?? {}) }));
});

afterEach(() => {
  app?.unmount();
  resetConfirmDialogs();
  app = undefined;
  activeTab.value = 'fields';
  vi.useRealTimers();
  host?.remove();
  host = undefined;
});

describe('ручная проверка срока договора', () => {
  it.each([
    ['signed', '2099-02-01', '2099-02-02', '2099-02-02T15:00:00Z', '«Окончание» и «Срок»'],
    ['expired', '2099-02-01', '2099-02-30', null, 'некорректная дата'],
    ['active', '2099-02-02', '2099-02-01', null, 'Начало договора позже окончания'],
  ])('объясняет приостановку автоконтроля для %s', async (statusKey, start, end, dueAt, warning) => {
    recordMock.mockResolvedValue({ ...makeContract({ auto_lifecycle: true, start, end }), statusKey, dueAt });
    mountPanel();
    await flush();
    expect(host?.textContent).toContain(warning);
    expect(host?.textContent).toContain('Сверьте даты с договором');
    expect(updateRecordMock).not.toHaveBeenCalled();
    expect(setStatusMock).not.toHaveBeenCalled();
  });
  it('учитывает пояс организации, даже когда у сотрудника другой день', async () => {
    recordMock.mockResolvedValue({ ...makeContract({ auto_lifecycle: true, end: '2099-02-02' }), dueAt: '2099-02-01T15:00:00Z' });
    mountPanel();
    await flush();
    expect(preferencesMock).toHaveBeenCalledOnce();
    expect(host?.textContent).not.toContain('Сверьте даты с договором');
  });
  it('при ошибке настроек не подставляет часовой пояс браузера', async () => {
    recordMock.mockResolvedValue({ ...makeContract({ auto_lifecycle: true, end: '2099-02-02' }), dueAt: '2099-02-01T15:00:00Z' });
    preferencesMock.mockRejectedValueOnce(new Error('offline'));
    mountPanel();
    await flush();
    expect(host?.textContent).toContain('Не удалось загрузить часовой пояс организации');
    expect(host?.textContent).not.toContain('Сверьте даты с договором');
  });
  it('без автоматического контроля не запрашивает настройки', async () => {
    mountPanel();
    await flush();
    expect(preferencesMock).not.toHaveBeenCalled();
  });
  it('поздний ответ по прежней карточке не меняет предупреждение новой', async () => {
    const id = ref(60806);
    const record = { ...makeContract({ auto_lifecycle: true, end: '2099-02-02' }), dueAt: '2099-02-01T15:00:00Z' };
    recordMock.mockResolvedValueOnce(record).mockResolvedValueOnce({ ...record, id: 60808 });
    let resolveFirst!: (value: unknown) => void;
    preferencesMock.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }));
    mountPanel(id);
    await flush();
    id.value = 60808;
    await flush();
    expect(preferencesMock).toHaveBeenCalledTimes(2);
    resolveFirst({ organizationTimeZone: 'Europe/Moscow' });
    await flush();
    expect(host?.textContent).not.toContain('Сверьте даты с договором');
  });
});

describe.each(['deal', 'contract'])('Настроенная кнопка закрытия %s', (key) => {
  async function press(paidAmount: number) {
    recordMock.mockResolvedValue({ ...makeContract(), objectTypeKey: key });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key, statuses: [
      ...CONTRACT_META.statuses, { id: 2, key: 'done', name: 'Закрыто', active: false },
    ] });
    recordButtonsMock.mockResolvedValue([{ id: 55, label: 'Закрыть по кнопке', targetStatusKey: 'done' }]);
    detailMock.mockResolvedValue({ record: { invoicedAmount: 100, paidAmount, currency: 'RUB' } });
    mountPanel();
    await flush();
    host!.querySelector<HTMLButtonElement>('button[title="Изменить статус: Закрыть по кнопке"]')!.click();
    await flush();
  }
  it('показывает неоплаченный остаток и отменяет запрос', async () => {
    await press(40);
    expect(confirmDialogState.current?.title).toContain('60 ₽');
    resolveConfirmDialog(false);
    await flush();
    expect(runButtonMock).not.toHaveBeenCalled();
  });
  it('после согласия передаёт обязательный комментарий без повторного предупреждения', async () => {
    runButtonMock.mockRejectedValueOnce(new Error('Требуется комментарий к переходу')).mockResolvedValueOnce(makeContract());
    await press(40);
    expect(runButtonMock).not.toHaveBeenCalled();
    resolveConfirmDialog(true);
    await flush();
    expect(confirmDialogState.current?.kind).toBe('prompt');
    resolvePromptDialog(' Согласовано ');
    await flush();
    expect(runButtonMock).toHaveBeenLastCalledWith(60806, 55, { comment: 'Согласовано' });
    expect(toastSuccess).toHaveBeenCalledWith('Кнопка «Закрыть по кнопке» выполнена');
  });
  it('при нулевом долге сразу запускает, при частичном отказе обновляет карточку без сообщения об успехе', async () => {
    runButtonMock.mockRejectedValueOnce(new Error('Сбой автоматизации №12'));
    await press(100);
    expect(runButtonMock).toHaveBeenCalledExactlyOnceWith(60806, 55, {});
    expect(recordMock).toHaveBeenCalledTimes(2);
    expect(toastError).toHaveBeenCalledWith('Сбой автоматизации №12');
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe('завершение задачи в карточке родителя', () => {
  function button(label: string) {
    const found = Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
    if (!found) throw new Error('Нет кнопки «' + label + '»');
    return found;
  }
  async function finish(code = 'open_children') {
    recordMock.mockResolvedValue({ ...makeContract(), objectTypeKey: 'task' });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'task', fields: [], statuses: [
      ...CONTRACT_META.statuses, { id: 2, key: 'done', name: 'Выполнена', active: false },
    ] });
    recordChildrenMock.mockResolvedValue([{ id: 60807, title: 'Проверить', statusActive: true }]);
    setStatusMock.mockRejectedValueOnce(Object.assign(new Error('Открыта подзадача'), { code, status: 409 }));
    mountPanel();
    await flush();
    button('Завершить').click();
    await flush();
    expect(setStatusMock).toHaveBeenCalledExactlyOnceWith(60806, 'done', undefined, { closeChildren: undefined });
  }
  it('запоздалый ответ прежней карточки не прерывает загрузку подзадач новой', async () => {
    const id = ref(60806);
    let resolveFirst!: (value: unknown) => void;
    recordMock.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ ...makeContract(), id: 60808 });
    mountPanel(id);
    await nextTick();
    id.value = 60808;
    await flush();
    resolveFirst(makeContract());
    await flush();
    expect(recordChildrenMock.mock.calls).toEqual([[60808]]);
  });
  it('предлагает перейти к подзадачам без повторной записи', async () => {
    await finish();
    button('К подзадачам').click();
    await flush();
    expect(setStatusMock).toHaveBeenCalledTimes(1);
    expect(host!.textContent).not.toContain('Закрыть все');
    expect(toastSuccess).not.toHaveBeenCalled();
  });
  it('повторяет только переход родителя с явным согласием', async () => {
    await finish();
    setStatusMock.mockResolvedValueOnce({ ...makeContract(), objectTypeKey: 'task', statusName: 'Выполнена' });
    button('Закрыть все').click();
    await flush();
    expect(setStatusMock).toHaveBeenCalledTimes(2);
    expect(setStatusMock).toHaveBeenLastCalledWith(60806, 'done', undefined, { closeChildren: true });
    expect(toastSuccess).toHaveBeenCalledWith('Задача завершена вместе с подзадачами');
  });
  it('передаёт согласие вместе с обязательным комментарием после отказа сервера', async () => {
    await finish();
    setStatusMock.mockRejectedValueOnce(new Error('Требуется комментарий к переходу'))
      .mockResolvedValueOnce({ ...makeContract(), objectTypeKey: 'task', statusName: 'Выполнена' });
    button('Закрыть все').click();
    await flush();
    expect(confirmDialogState.current?.kind).toBe('prompt');
    resolvePromptDialog('Согласовано');
    await flush();
    expect(setStatusMock).toHaveBeenLastCalledWith(60806, 'done', 'Согласовано', { closeChildren: true });
    expect(toastSuccess).toHaveBeenCalledWith('Задача завершена вместе с подзадачами');
  });
  it('соблюдает запрет проекта без повторной попытки', async () => {
    await finish('blocked_children');
    expect(host!.textContent).not.toContain('Закрыть все');
    expect(toastError).toHaveBeenCalledWith('Открыта подзадача');
  });
});

it('показывает в ленте обращения остаток SLA и меняет цвет по мере истечения срока', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-22T12:00:00Z'));
  activeTab.value = 'feed';
  recordMock.mockResolvedValue({
    ...makeContract({}), title: 'Вопрос', objectTypeKey: 'ticket', objectTypeName: 'Обращение',
    slaDeadlineAt: '2026-11-22T12:10:00Z', slaWarningAt: '2026-11-22T11:55:00Z',
  });
  objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'ticket', name: 'Обращение', fields: [] });
  mountPanel();
  await flush();
  expect(host?.textContent).toContain('Ответить до');
  expect(host?.querySelector('[data-tab-panel="feed"] span.text-status-warning-fg')?.textContent).toContain('через 10 мин');
  vi.setSystemTime(new Date('2026-11-22T12:15:00Z'));
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  expect(host?.querySelector('[data-tab-panel="feed"] span.text-destructive')?.textContent).toContain('просрочен 5 мин');
});

// GitLab #100: при правке «Окончание» < «Начало» в существующей карточке
// значение молча откатывалось без видимой ошибки у поля.
describe('RecordDetailPanel: валидация периода «Начало — Окончание» (GitLab #100)', () => {
  it('Окончание раньше Начала: показывает видимую ошибку у поля и тост, возвращает прежнюю дату и не шлёт PATCH', async () => {
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    expect(endInput.value).toBe('2026-10-31');

    await changeDate(endInput, '2026-10-10');

    const expectedMsg = '«Окончание» (10.10.2026) не может быть раньше, чем «Начало» (20.10.2026)';
    expect(toastError).toHaveBeenCalledWith(expectedMsg);
    expect(updateRecordMock).not.toHaveBeenCalled();
    expect(endInput.value).toBe('2026-10-31');
    expect(endInput.getAttribute('aria-invalid')).toBe('true');

    const alert = host?.querySelector('#field-err-end[role="alert"]');
    expect(alert?.textContent?.trim()).toBe(expectedMsg);
  });

  it('Начало позже Окончания: показывает видимую ошибку у поля «Начало» и тост', async () => {
    mountPanel();
    await flush();

    const startInput = dateInput('Начало');
    await changeDate(startInput, '2026-11-15');

    const expectedMsg = '«Окончание» (31.10.2026) не может быть раньше, чем «Начало» (15.11.2026)';
    expect(toastError).toHaveBeenCalledWith(expectedMsg);
    expect(updateRecordMock).not.toHaveBeenCalled();
    expect(startInput.value).toBe('2026-10-20');
    expect(host?.querySelector('#field-err-start[role="alert"]')?.textContent?.trim()).toBe(expectedMsg);
  });

  it('последующая корректная дата сохраняется и снимает ошибку у поля', async () => {
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    await changeDate(endInput, '2026-10-10');
    expect(host?.querySelector('#field-err-end[role="alert"]')).not.toBeNull();

    await changeDate(endInput, '2026-11-20');
    expect(updateRecordMock).toHaveBeenCalledWith(60806, { data: { end: '2026-11-20' } });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(host?.querySelector('[data-test="inline-saved-badge"]')?.textContent).toContain('Сохранено');
    expect(host?.querySelector('#field-err-end[role="alert"]')).toBeNull();
    expect(endInput.getAttribute('aria-invalid')).toBeNull();
  });

  it('ошибка сервера при сохранении даты тоже показывается у поля и в тосте с откатом значения', async () => {
    const serverMsg = '«Окончание» (10.10.2026) не может быть раньше, чем «Начало» (20.10.2026)';
    updateRecordMock.mockRejectedValueOnce(new Error(serverMsg));
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    await changeDate(endInput, '2026-11-05');

    expect(updateRecordMock).toHaveBeenCalledWith(60806, { data: { end: '2026-11-05' } });
    expect(toastError).toHaveBeenCalledWith(serverMsg);
    expect(endInput.value).toBe('2026-10-31');
    expect(host?.querySelector('#field-err-end[role="alert"]')?.textContent?.trim()).toBe(serverMsg);
  });

  it('если старая дата хранится как ISO-момент, при откате поле возвращается к YYYY-MM-DD', async () => {
    recordMock.mockResolvedValueOnce(makeContract({ start: '2026-10-20T12:00:00.000Z', end: '2026-10-31T12:00:00.000Z' }));
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    expect(endInput.value).toBe('2026-10-31');

    await changeDate(endInput, '2026-10-10');
    expect(endInput.value).toBe('2026-10-31');
    expect(toastError).toHaveBeenCalledWith('«Окончание» (10.10.2026) не может быть раньше, чем «Начало» (20.10.2026)');
  });

  it('промежуточный ввод года (0002-12-31, 0026-12-31) и пустой change не шлют PATCH и не затирают сохранённую дату', async () => {
    recordMock.mockResolvedValueOnce(makeContract({ start: '2026-12-20', end: '2026-12-31' }));
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    expect(endInput.value).toBe('2026-12-31');

    // Chrome шлёт change на каждую цифру года и пустую строку при стирании сегмента.
    await changeDate(endInput, '');
    await changeDate(endInput, '0002-12-31');
    await changeDate(endInput, '0026-12-31');

    expect(updateRecordMock).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();

    // Уход из поля с невалидным годом откатывает значение без PATCH.
    endInput.dispatchEvent(new Event('blur', { bubbles: true }));
    await flush();
    expect(updateRecordMock).not.toHaveBeenCalled();
    expect(endInput.value).toBe('2026-12-31');
  });

  it('Окончание = 2026-12-10 после промежуточного ввода не очищает поле (остаётся 2026-12-31), оставляет красную рамку, alert и тост', async () => {
    recordMock.mockResolvedValueOnce(makeContract({ start: '2026-12-20', end: '2026-12-31' }));
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    expect(endInput.value).toBe('2026-12-31');

    // Эмулируем реальный ввод даты 10.12.2026 в Chrome поверх 31.12.2026.
    await changeDate(endInput, '');
    await changeDate(endInput, '0002-12-10');
    await changeDate(endInput, '0026-12-10');
    await changeDate(endInput, '2026-12-10');

    const expectedMsg = '«Окончание» (10.12.2026) не может быть раньше, чем «Начало» (20.12.2026)';
    expect(updateRecordMock).not.toHaveBeenCalled();
    expect(endInput.value).toBe('2026-12-31');
    expect(endInput.getAttribute('aria-invalid')).toBe('true');
    expect(endInput.className).toContain('border-destructive');
    expect(host?.querySelector('#field-err-end[role="alert"]')?.textContent?.trim()).toBe(expectedMsg);
    expect(toastError).toHaveBeenCalledWith(expectedMsg);

    // После blur ошибка и прежнее значение остаются на месте.
    endInput.dispatchEvent(new Event('blur', { bubbles: true }));
    await flush();
    expect(endInput.value).toBe('2026-12-31');
    expect(endInput.getAttribute('aria-invalid')).toBe('true');
    expect(host?.querySelector('#field-err-end[role="alert"]')?.textContent?.trim()).toBe(expectedMsg);
    expect(updateRecordMock).not.toHaveBeenCalled();
  });

  it('явная очистка поля даты подтверждается на blur и сохраняет null', async () => {
    recordMock.mockResolvedValueOnce(makeContract({ start: '2026-12-20', end: '2026-12-31' }));
    mountPanel();
    await flush();

    const endInput = dateInput('Окончание');
    await changeDate(endInput, '');
    expect(updateRecordMock).not.toHaveBeenCalled();

    endInput.dispatchEvent(new Event('blur', { bubbles: true }));
    await flush();
    expect(updateRecordMock).toHaveBeenCalledWith(60806, { data: { end: null } });
  });

  it('правая панель «Срок» отправляет голую дату YYYY-MM-DD (не полдень UTC) и игнорирует частичный год (#328)', async () => {
    recordMock.mockResolvedValueOnce({ ...makeContract(), dueAt: '2026-12-31T14:59:00.000Z' });
    mountPanel();
    await flush();

    const sidebarDates = [...(host?.querySelectorAll<HTMLInputElement>('input[type="date"]') ?? [])]
      .filter((el) => !el.hasAttribute('aria-label'));
    const dueInput = sidebarDates[0];
    expect(dueInput).toBeDefined();

    await changeDate(dueInput!, '0002-12-12');
    await changeDate(dueInput!, '0026-12-12');
    expect(updateRecordMock).not.toHaveBeenCalled();

    await changeDate(dueInput!, '2026-12-15');
    expect(updateRecordMock).toHaveBeenCalledWith(60806, { dueAt: '2026-12-15' });
  });

  it('кнопка закрытия карточки стоит в отдельном shrink-0 слоте и не перекрывает «На удаление» (#216)', async () => {
    const base = makeContract();
    recordMock.mockResolvedValueOnce({ ...base, canDelete: false, rights: { ...base.rights, requestDelete: true } });
    mountPanel();
    await flush();

    const closeBtn = host?.querySelector<HTMLButtonElement>('[data-test="record-close-btn"]');
    expect(closeBtn).not.toBeNull();
    expect(closeBtn?.className).toContain('shrink-0');
    const headerRow = closeBtn?.parentElement;
    const actionsArea = headerRow?.firstElementChild as HTMLElement | null;
    expect(actionsArea).not.toBeNull();
    expect(actionsArea).not.toBe(closeBtn);
    expect(actionsArea?.className).toContain('flex-wrap');
    expect(actionsArea?.textContent).toContain('На удаление');
  });

  it('инлайн-бейдж «Сохранено» появляется при сохранении поля без тоста и скрывается через 2с (#222)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      mountPanel();
      await vi.runAllTimersAsync();
      await nextTick();

      const endInput = dateInput('Окончание');
      endInput.value = '2026-11-25';
      endInput.dispatchEvent(new Event('change', { bubbles: true }));
      await nextTick();
      await Promise.resolve();
      await nextTick();

      expect(toastSuccess).not.toHaveBeenCalled();
      expect(host?.querySelector('[data-test="inline-saved-badge"]')?.textContent).toContain('Сохранено');

      await vi.advanceTimersByTimeAsync(2500);
      await nextTick();
      expect(host?.querySelector('[data-test="inline-saved-badge"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('завершение заблокированной задачи в общей карточке', () => {
  const recordLinksMock = vi.mocked(api.recordLinks);
  const blockerLink = { id: 1, fromId: 8, toId: 60806, kind: 'blocks', dir: 'in', otherId: 8, otherTitle: 'Сборка', otherOpen: true };
  function button(label: string) {
    const found = Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
    if (!found) throw new Error('Нет кнопки «' + label + '»');
    return found;
  }
  const dialogButton = (action: 'cancel' | 'confirm') =>
    host!.querySelector<HTMLButtonElement>(`[data-test="blocked-drop-${action}"]`)!;
  async function open(links: unknown[], typeKey = 'task') {
    recordMock.mockResolvedValue({ ...makeContract(), objectTypeKey: typeKey });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: typeKey, fields: [], statuses: [
      ...CONTRACT_META.statuses,
      { id: 2, key: 'done', name: 'Выполнена', active: false },
      { id: 3, key: 'cancelled', name: 'Отменена', active: false },
    ] });
    recordLinksMock.mockResolvedValue(links as never);
    setStatusMock.mockResolvedValue({ ...makeContract(), objectTypeKey: typeKey, statusKey: 'done', statusName: 'Выполнена' });
    detailMock.mockResolvedValue(null);
    mountPanel();
    await flush();
  }
  afterEach(() => { recordLinksMock.mockResolvedValue([]); });

  it('показывает тот же вопрос, что доска; отказ статус не меняет, согласие — меняет', async () => {
    await open([blockerLink]);
    button('Завершить').click();
    await flush();
    expect(recordLinksMock).toHaveBeenCalledWith(60806);
    expect(host!.querySelector('[data-test="blocked-drop-dialog"]')?.textContent)
      .toContain('Задача заблокирована: Ждёт AVA-8. Всё равно завершить?');
    expect(host!.querySelector('[data-test="blocked-drop-dialog"]')?.textContent).toContain('AVA-8 — Сборка');
    expect(setStatusMock).not.toHaveBeenCalled();

    dialogButton('cancel').click();
    await flush();
    expect(setStatusMock).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();

    button('Завершить').click();
    await flush();
    dialogButton('confirm').click();
    await flush();
    expect(setStatusMock).toHaveBeenCalledExactlyOnceWith(60806, 'done', undefined, { closeChildren: undefined });
  });

  it('закрытый блокер и задача без блокера вопроса не вызывают', async () => {
    await open([{ ...blockerLink, otherOpen: false }]);
    button('Завершить').click();
    await flush();
    expect(host!.querySelector('[data-test="blocked-drop-dialog"]')?.textContent ?? '').not.toContain('Ждёт');
    expect(setStatusMock).toHaveBeenCalledTimes(1);
  });

  it('ошибка чтения связей завершению не мешает', async () => {
    await open([blockerLink]);
    recordLinksMock.mockRejectedValue(new Error('сеть'));
    button('Завершить').click();
    await flush();
    expect(setStatusMock).toHaveBeenCalledTimes(1);
  });

  it('запись другого типа про блокер не спрашивает', async () => {
    await open([blockerLink], 'project');
    button('Завершить').click();
    await flush();
    expect(host!.querySelector('[data-test="blocked-drop-dialog"]')).toBeNull();
    expect(setStatusMock).toHaveBeenCalledTimes(1);
  });
});

describe('Волна 2: хром тикета, честный тост черновика с файлами и вкладка взысканий (TEAM-005, TEAM-028)', () => {
  it('сворачивает вторичные мета-блоки обращения по умолчанию и раскрывает по кнопке «Детали»', async () => {
    activeTab.value = 'feed';
    recordMock.mockResolvedValue({
      ...makeContract({}), title: 'Сбой печати', objectTypeKey: 'ticket', objectTypeName: 'Обращение',
    });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'ticket', name: 'Обращение', fields: [] });
    mountPanel();
    await flush();

    expect(host?.querySelector('[data-test="ticket-meta-summary"]')).not.toBeNull();
    expect(host?.querySelector('[data-test="record-meta-grid"]')).toBeNull();
    expect(host?.querySelector('[data-test="ticket-kb-toggle"]')).not.toBeNull();

    host!.querySelector<HTMLButtonElement>('[data-test="ticket-details-toggle"]')!.click();
    await flush();
    expect(host?.querySelector('[data-test="record-meta-grid"]')).not.toBeNull();
  });

  it('скрывает кнопку и панель Базы знаний в обращении, если у пользователя нет доступа к helpdesk БЗ (#308)', async () => {
    activeTab.value = 'feed';
    helpdeskKbAccessMock.mockResolvedValueOnce({ canRead: false, canManage: false, teamIds: [] });
    recordMock.mockResolvedValue({
      ...makeContract({}), title: 'Сбой печати', objectTypeKey: 'ticket', objectTypeName: 'Обращение',
    });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'ticket', name: 'Обращение', fields: [] });
    mountPanel();
    await flush();

    expect(host?.querySelector('[data-test="ticket-kb-toggle"]')).toBeNull();
    expect(host?.querySelector('[data-test="ticket-kb-drawer"]')).toBeNull();
  });

  it('предупреждает о повторном прикреплении файлов при закрытии карточки с вложениями в черновике', async () => {
    activeTab.value = 'feed';
    draftFilesFlag.value = true;
    try {
      recordMock.mockResolvedValue({
        ...makeContract({}), title: 'Договор с файлом', objectTypeKey: 'contract', objectTypeName: 'Договор',
      });
      objectTypeMock.mockResolvedValue({ ...CONTRACT_META });
      mountPanel();
      await flush();

      host!.querySelector<HTMLButtonElement>('[data-test="record-close-btn"]')!.click();
      await flush();
      expect(toastWarning).toHaveBeenCalledWith(
        'Текст черновика сохранён (вложения потребуется прикрепить повторно)',
        expect.any(Object),
      );
      expect(toastInfo).not.toHaveBeenCalled();
    } finally {
      draftFilesFlag.value = false;
    }
  });

  it('показывает вкладку «Взыскание» (CollectionPanel) для сделки и контрагента', async () => {
    activeTab.value = 'collections';
    recordMock.mockResolvedValue({
      ...makeContract({}), title: 'Сделка CRM', objectTypeKey: 'deal', objectTypeName: 'Сделка',
    });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'deal', name: 'Сделка' });
    mountPanel();
    await flush();

    expect(host?.querySelector('[data-tab="collections"]')).not.toBeNull();
    expect(host?.querySelector('[data-test="crm-collections-link"]')).not.toBeNull();
    expect(host?.querySelector('[data-test="crm-collections-tab"]')).not.toBeNull();
  });

  it('сбрасывает утекшую из Контакта вкладку #tab=history в feed при открытии обращения (W3-P1-01)', async () => {
    window.location.hash = '#tab=history';
    activeTab.value = 'feed';
    try {
      recordMock.mockResolvedValue({
        ...makeContract({}), title: 'Обращение без history', objectTypeKey: 'ticket', objectTypeName: 'Обращение',
      });
      objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'ticket', name: 'Обращение', fields: [] });
      mountPanel();
      await flush();

      expect(host?.querySelector('[data-tabs-value]')?.getAttribute('data-tabs-value')).toBe('feed');
    } finally {
      window.location.hash = '';
    }
  });

  it('показывает «SLA на паузе» в сводке обращения в статусе waiting (W3-P2-04)', async () => {
    activeTab.value = 'feed';
    recordMock.mockResolvedValue({
      ...makeContract({}), title: 'Ждём ответа клиента', objectTypeKey: 'ticket', objectTypeName: 'Обращение',
      statusKey: 'waiting', statusName: 'Ждёт клиента', slaDeadlineAt: '2026-10-01T10:00:00Z',
    });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'ticket', name: 'Обращение', fields: [] });
    mountPanel();
    await flush();

    expect(host?.querySelector('[data-test="ticket-sla-paused"]')?.textContent).toContain('SLA на паузе');
  });

  it('содержит поля «Подписант (в лице кого)» (signer) и «Должность руководителя» (ceo_post) в диалоге реквизитов (W9-01)', async () => {
    activeTab.value = 'feed';
    recordMock.mockResolvedValue({
      ...makeContract({}), title: 'ООО Ромашка', objectTypeKey: 'counterparty', objectTypeName: 'Контрагент',
    });
    objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'counterparty', name: 'Контрагент', fields: [] });
    mountPanel();
    await flush();

    const labels = [...host!.querySelectorAll('label')].map((el) => el.textContent ?? '');
    expect(labels.some((text) => text.includes('Подписант (в лице кого)'))).toBe(true);
    expect(labels.some((text) => text.includes('Должность руководителя'))).toBe(true);
  });

  it('при переключении записи с черновыми вложениями показывает предупреждение и удаляет осиротевшие файлы (W7-BUG-03)', async () => {
    activeTab.value = 'feed';
    draftFilesFlag.value = true;
    try {
      const idRef = ref(60806);
      recordMock
        .mockResolvedValueOnce({ ...makeContract({}), id: 60806, title: 'Тикет 1', objectTypeKey: 'ticket', objectTypeName: 'Обращение' })
        .mockResolvedValueOnce({ ...makeContract({}), id: 60807, title: 'Тикет 2', objectTypeKey: 'ticket', objectTypeName: 'Обращение' });
      objectTypeMock.mockResolvedValue({ ...CONTRACT_META, key: 'ticket', name: 'Обращение', fields: [] });
      mountPanel(idRef);
      await flush();

      idRef.value = 60807;
      await flush();
      expect(toastWarning).toHaveBeenCalledWith(
        'Текст черновика сохранён (вложения потребуется прикрепить повторно)',
        expect.any(Object),
      );
      expect(discardDraftFilesMock).toHaveBeenCalledWith(60806);
    } finally {
      draftFilesFlag.value = false;
    }
  });
});

describe('Волна 4: линия ТП, эскалация в Разработку и readOnlyFieldKeys', () => {
  it('показывает бейдж линии ТП и переводит обращение на 2-ю линию в 1 клик', async () => {
    activeTab.value = 'feed';
    const baseTicket = {
      ...makeContract({ support_line: 'l1' }),
      id: 60806,
      title: 'Не печатается накладная',
      objectTypeKey: 'ticket',
      objectTypeName: 'Обращение',
      statusKey: 'new',
      statusName: 'Новое',
    };
    recordMock
      .mockResolvedValueOnce(baseTicket)
      .mockResolvedValueOnce({ ...baseTicket, data: { support_line: 'l2' } });
    objectTypeMock.mockResolvedValue({
      ...CONTRACT_META,
      key: 'ticket',
      name: 'Обращение',
      fields: [],
      statuses: [{ id: 1, key: 'new', name: 'Новое', color: '#3b82f6', active: true, is_initial: true, wip_limit: null }],
    });
    setTicketSupportLineMock.mockResolvedValueOnce({ ok: true, supportLine: 'l2' });

    mountPanel();
    await flush();

    expect(host?.querySelector('[data-test="ticket-support-line-badge"]')?.textContent?.trim()).toBe('1-я линия');
    const transferBtn = host?.querySelector<HTMLButtonElement>('[data-test="ticket-transfer-line"]');
    expect(transferBtn?.textContent).toContain('На 2-ю линию');

    transferBtn!.click();
    await flush();

    expect(setTicketSupportLineMock).toHaveBeenCalledWith(60806, { line: 'l2' });
    expect(toastSuccess).toHaveBeenCalledWith('Обращение переведено на 2-ю линию');
    expect(host?.querySelector('[data-test="ticket-support-line-badge"]')?.textContent?.trim()).toBe('2-я линия');
    expect(host?.querySelector('[data-test="ticket-transfer-line"]')?.textContent).toContain('На 1-ю линию');
  });

  it('открывает диалог «В разработку», отправляет эскалацию и показывает тост с переходом к задаче', async () => {
    activeTab.value = 'feed';
    const baseTicket = {
      ...makeContract({}),
      id: 60806,
      title: 'Падает выгрузка 1С',
      objectTypeKey: 'ticket',
      objectTypeName: 'Обращение',
      statusKey: 'new',
      statusName: 'Новое',
    };
    recordMock.mockResolvedValue(baseTicket);
    objectTypeMock.mockResolvedValue({
      ...CONTRACT_META,
      key: 'ticket',
      name: 'Обращение',
      fields: [],
      statuses: [{ id: 1, key: 'new', name: 'Новое', color: '#3b82f6', active: true, is_initial: true, wip_limit: null }],
    });
    escalateTicketToDevMock.mockResolvedValueOnce({ taskId: 777, linkId: 42, ticketStatusKey: 'new' });

    mountPanel();
    await flush();

    const trigger = host?.querySelector<HTMLButtonElement>('[data-test="ticket-escalate-dev"]');
    expect(trigger?.textContent).toContain('В разработку');
    trigger!.click();
    await flush();

    expect(devProjectsOverviewMock).toHaveBeenCalledTimes(1);
    const titleInput = host?.querySelector<HTMLInputElement>('[data-test="escalate-title"]');
    expect(titleInput?.value).toBe('Падает выгрузка 1С');

    const summary = host?.querySelector<HTMLTextAreaElement>('[data-test="escalate-summary"]');
    summary!.value = 'Воспроизводится при выгрузке акта за декабрь';
    summary!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const submit = host?.querySelector<HTMLButtonElement>('[data-test="escalate-submit"]');
    submit!.click();
    await flush();

    expect(escalateTicketToDevMock).toHaveBeenCalledWith(60806, {
      projectId: null,
      title: 'Падает выгрузка 1С',
      severity: 'p2',
      summary: 'Воспроизводится при выгрузке акта за декабрь',
      pauseTicketSla: true,
    });
    expect(toastSuccess).toHaveBeenCalledWith(
      'Задача #777 создана в Разработке → Разбор',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Открыть #777', onClick: expect.any(Function) }),
      }),
    );
    expect(recordMock).toHaveBeenCalledTimes(2);
  });

  it('при 409 already_escalated показывает предупреждение со ссылкой на существующую задачу (#413)', async () => {
    activeTab.value = 'feed';
    const baseTicket = {
      ...makeContract({}),
      id: 60806,
      title: 'Падает выгрузка 1С',
      objectTypeKey: 'ticket',
      objectTypeName: 'Обращение',
      statusKey: 'new',
      statusName: 'Новое',
    };
    recordMock.mockResolvedValue(baseTicket);
    objectTypeMock.mockResolvedValue({
      ...CONTRACT_META,
      key: 'ticket',
      name: 'Обращение',
      fields: [],
      statuses: [{ id: 1, key: 'new', name: 'Новое', color: '#3b82f6', active: true, is_initial: true, wip_limit: null }],
    });
    escalateTicketToDevMock.mockRejectedValueOnce(Object.assign(
      new Error('Обращение уже передано в разработку: задача #777'),
      { status: 409, code: 'already_escalated', taskId: 777 },
    ));

    mountPanel();
    await flush();

    host?.querySelector<HTMLButtonElement>('[data-test="ticket-escalate-dev"]')?.click();
    await flush();
    host?.querySelector<HTMLButtonElement>('[data-test="escalate-submit"]')?.click();
    await flush();

    expect(toastWarning).toHaveBeenCalledWith(
      'Обращение уже передано в разработку: задача #777',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Открыть #777', onClick: expect.any(Function) }),
      }),
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(host?.querySelector('[data-test="ticket-escalate-dialog"]')).toBeNull();
  });

  it('отключает контролы и показывает «Только чтение» для полей из readOnlyFieldKeys без отправки PATCH', async () => {
    activeTab.value = 'fields';
    recordMock.mockResolvedValue({
      ...makeContract({ start: '2026-10-20', end: '2026-10-31', amount: 15000, note: 'Секрет' }),
      readOnlyFieldKeys: ['end', 'amount', 'note'],
    });
    objectTypeMock.mockResolvedValue({
      ...CONTRACT_META,
      fields: [
        { id: 1, key: 'start', name: 'Начало', type: 'date', options: null },
        { id: 2, key: 'end', name: 'Окончание', type: 'date', options: null },
        { id: 3, key: 'amount', name: 'Сумма', type: 'money', options: null },
        { id: 4, key: 'note', name: 'Комментарий', type: 'text', options: null },
      ],
    });

    mountPanel();
    await flush();

    const startInput = dateInput('Начало');
    const endInput = dateInput('Окончание');
    expect(startInput.disabled).toBe(false);
    expect(endInput.disabled).toBe(true);

    const amountInput = host?.querySelector<HTMLInputElement>('[data-tab-panel="fields"] input[type="text"]');
    expect(amountInput?.disabled).toBe(true);

    const textarea = host?.querySelector<HTMLTextAreaElement>('[data-tab-panel="fields"] textarea');
    expect(textarea?.disabled).toBe(true);

    const hints = [...(host?.querySelectorAll('[data-test="field-readonly-hint"]') ?? [])];
    expect(hints).toHaveLength(3);
    expect(hints.every((el) => el.textContent?.trim() === 'Только чтение')).toBe(true);

    // Даже программное событие change на read-only поле не шлёт PATCH.
    endInput.value = '2026-11-15';
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(updateRecordMock).not.toHaveBeenCalled();
  });

  it('отключает и помечает недопустимые целевые статусы в списке при наличии графа переходов (#244)', async () => {
    activeTab.value = 'fields';
    recordMock.mockResolvedValue({
      ...makeContract(),
      statusKey: 'draft',
      statusName: 'Черновик',
    });
    objectTypeMock.mockResolvedValue({
      ...CONTRACT_META,
      statuses: [
        { id: 1, key: 'draft', name: 'Черновик', color: '#bbbbbb', active: true, is_initial: true, wip_limit: null },
        { id: 2, key: 'active', name: 'Действующий', color: '#22c55e', active: true, is_initial: false, wip_limit: null },
        { id: 3, key: 'finished', name: 'Завершён', color: '#777777', active: false, is_initial: false, wip_limit: null },
      ],
    });
    objectTypeTransitionsMock.mockResolvedValue({
      hasGraph: true,
      transitions: [
        { id: 1, fromStatusKey: 'draft', toStatusKey: 'active', requireComment: false, allowedRoles: null, allowed: true },
      ],
    });

    mountPanel();
    await flush();

    const activeItem = host?.querySelector<HTMLElement>('[data-select-item="active"]');
    const finishedItem = host?.querySelector<HTMLElement>('[data-select-item="finished"]');
    expect(activeItem).not.toBeNull();
    expect(activeItem?.getAttribute('data-disabled')).toBeNull();
    expect(activeItem?.getAttribute('data-transition-disabled')).toBeNull();
    expect(activeItem?.textContent).not.toContain('(недоступен)');

    expect(finishedItem).not.toBeNull();
    expect(finishedItem?.getAttribute('data-disabled')).toBe('true');
    expect(finishedItem?.getAttribute('data-transition-disabled')).toBe('true');
    expect(finishedItem?.textContent).toContain('(недоступен)');
  });
});
