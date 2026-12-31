// @vitest-environment happy-dom
// Issue #773: в английской локали форма контрагента в RecordDetailPanel хранит и
// отправляет канонические значения kind ('Компания' / 'ИП'), показывая переведённые подписи.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { setLocale } from '@/i18n';
import RecordDetailPanel from './RecordDetailPanel.vue';

const {
  recordMock,
  objectTypeMock,
  createRecordMock,
  updateRecordMock,
  toastError,
  toastSuccess,
  slotStub,
} = vi.hoisted(() => ({
  recordMock: vi.fn(),
  objectTypeMock: vi.fn(),
  createRecordMock: vi.fn(),
  updateRecordMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  slotStub: { template: '<div><slot /></div>' },
}));

vi.mock('../api', () => ({
  api: {
    record: recordMock,
    calendar: { preferences: vi.fn().mockResolvedValue({ organizationTimeZone: 'UTC', timeZone: 'UTC' }) },
    objectType: objectTypeMock,
    objectTypeTransitions: vi.fn().mockResolvedValue({ hasGraph: false, transitions: [] }),
    createRecord: createRecordMock,
    updateRecord: updateRecordMock,
    recordButtons: vi.fn().mockResolvedValue([]),
    runButton: vi.fn(),
    recordTime: vi.fn().mockResolvedValue(null),
    recordTokens: vi.fn().mockResolvedValue(null),
    recordGit: vi.fn().mockResolvedValue(null),
    users: vi.fn().mockResolvedValue([]),
    recordChildren: vi.fn().mockResolvedValue([]),
    setStatus: vi.fn(),
    recordLinks: vi.fn().mockResolvedValue([]),
    setTicketSupportLine: vi.fn(),
    escalateTicketToDev: vi.fn(),
    devProjects: { overview: vi.fn().mockResolvedValue({ products: [], projects: [] }) },
    recordsLookup: vi.fn().mockResolvedValue([]),
    searchRecords: vi.fn().mockResolvedValue({ data: [] }),
    dadataConfigured: vi.fn().mockResolvedValue({ configured: false }),
    helpdeskKnowledge: { access: vi.fn().mockResolvedValue({ canRead: false, canManage: false, teamIds: [] }) },
    contactHistory: vi.fn().mockResolvedValue(null),
    contactDealsSum: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null), token: (await import('vue')).ref('test') }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: toastError, success: toastSuccess, warning: vi.fn(), info: vi.fn() } }));
vi.mock('@/documents/api', () => ({ workflowApi: { caseByRecord: vi.fn().mockResolvedValue(null), detail: vi.fn() } }));

vi.mock('@/components/ui/tabs', () => ({ Tabs: slotStub, TabsList: slotStub, TabsTrigger: slotStub, TabsContent: slotStub }));
vi.mock('@/components/ui/popover', () => ({ Popover: slotStub, PopoverTrigger: slotStub, PopoverContent: slotStub }));
vi.mock('@/components/ui/tooltip', () => ({ Tooltip: slotStub, TooltipTrigger: slotStub, TooltipContent: slotStub, TooltipProvider: slotStub }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: slotStub, DropdownMenuTrigger: slotStub, DropdownMenuContent: slotStub, DropdownMenuItem: slotStub, DropdownMenuSeparator: slotStub,
}));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  return {
    Select: def({
      props: { modelValue: String },
      emits: ['update:modelValue'],
      setup: (p, { slots }) => () => render('div', { 'data-select-value': p.modelValue ?? '' }, slots.default?.()),
    }),
    SelectTrigger: def({
      setup: (_, { attrs, slots }) => () => render('button', { ...attrs, type: 'button' }, slots.default?.()),
    }),
    SelectValue: slotStub,
    SelectContent: slotStub,
    SelectItem: def({
      props: { value: String },
      setup: (p, { slots }) => () => render('div', { 'data-select-item': p.value }, slots.default?.()),
    }),
  };
});
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent: def, h: render } = await import('vue');
  return {
    Dialog: def({
      props: { open: Boolean },
      emits: ['update:open'],
      setup: (p, { slots }) => () => (p.open ? render('div', { 'data-dialog-open': 'true' }, slots.default?.()) : null),
    }),
    DialogContent: slotStub,
    DialogHeader: slotStub,
    DialogTitle: slotStub,
    DialogFooter: slotStub,
  };
});
vi.mock('./CommentComposer.vue', () => ({ default: { template: '<div />' } }));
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

function makeDeal(over: Record<string, unknown> = {}) {
  return {
    id: 700,
    title: 'Enterprise Deal',
    objectTypeId: 2,
    objectTypeKey: 'deal',
    objectTypeName: 'Deal',
    statusId: 1,
    statusKey: 'new',
    statusName: 'New',
    statusColor: '#3d85c6',
    teamId: null,
    teamName: null,
    projectId: null,
    projectName: null,
    counterpartyId: null,
    counterpartyName: null,
    parentId: null,
    parentTitle: null,
    authorId: 1,
    authorName: 'Admin',
    authorLogin: 'admin',
    startAt: null,
    dueAt: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    deletedAt: null,
    data: {},
    assignees: [],
    actions: [],
    actionsMeta: { total: 0, loaded: 0, hasMore: false, oldestId: null },
    rights: { edit: true, changeStatus: true, comment: true, addMembers: true, delete: false },
    ...over,
  };
}

function makeParty(id: number, kind: string) {
  return {
    ...makeDeal(),
    id,
    title: kind === 'ИП' ? 'IP Ivanov' : 'Acme LLC',
    objectTypeId: 5,
    objectTypeKey: 'counterparty',
    objectTypeName: 'Counterparty',
    data: { kind },
  };
}

let app: App | undefined;
let host: HTMLDivElement | undefined;

const flush = async () => {
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
  await new Promise((done) => setTimeout(done, 0));
  await nextTick();
};

function mountPanel(recordId = 700) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(RecordDetailPanel, { recordId, embedded: true }) });
  app.mount(host);
}

beforeEach(async () => {
  vi.clearAllMocks();
  await setLocale('en', { persistRemote: false });
  currentUser.value = { id: 1, role: 'admin', name: 'Admin', login: 'admin', isStaff: true };
  objectTypeMock.mockResolvedValue({
    id: 2, key: 'deal', name: 'Deal', base: 'task', fields: [],
    statuses: [{ id: 1, key: 'new', name: 'New', color: '#3d85c6', active: true, is_initial: true, wip_limit: null }],
  });
}, 20_000);

afterEach(async () => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  await setLocale('ru', { persistRemote: false });
});

describe('RecordDetailPanel: форма контрагента в английской локали (#773)', () => {
  it('при создании контрагента держит канонический kind="Компания", показывает EN-подписи и отправляет kind="Компания"', async () => {
    const deal = makeDeal();
    recordMock.mockResolvedValue(deal);
    createRecordMock.mockResolvedValue({ id: 901, title: 'Acme LLC' });
    updateRecordMock.mockResolvedValue({ ...deal, counterpartyId: 901, counterpartyName: 'Acme LLC' });

    mountPanel(700);
    await flush();

    const createBtn = Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.includes('Create company'));
    expect(createBtn).toBeDefined();
    createBtn!.click();
    await flush();

    const dialog = host!.querySelector('[data-dialog-open="true"]');
    expect(dialog).not.toBeNull();
    const kindSelect = dialog!.querySelector('[data-select-value]');
    expect(kindSelect?.getAttribute('data-select-value')).toBe('Компания');
    expect(dialog!.querySelector('[data-select-item="Компания"]')?.textContent?.trim()).toBe('Company');
    expect(dialog!.querySelector('[data-select-item="ИП"]')?.textContent?.trim()).toBe('Sole Proprietor');

    const titleInput = dialog!.querySelector<HTMLInputElement>('input[maxlength="500"]')!;
    titleInput.value = 'Acme LLC';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    dialog!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(createRecordMock).toHaveBeenCalledWith({
      objectTypeKey: 'counterparty',
      title: 'Acme LLC',
      data: { kind: 'Компания' },
    });
    expect(updateRecordMock).toHaveBeenCalledWith(700, { counterpartyId: 901 });
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each(['Компания', 'ИП'] as const)('при редактировании контрагента с kind=%s селект в EN локали выбирает каноническое значение', async (kind) => {
    const party = makeParty(810, kind);
    const deal = makeDeal({ counterpartyId: 810, counterpartyName: party.title });
    recordMock.mockImplementation(async (id: number) => (id === 810 ? party : deal));

    mountPanel(700);
    await flush();

    const editBtn = Array.from(host!.querySelectorAll('button')).find((b) => b.textContent?.includes('Edit details'));
    expect(editBtn).toBeDefined();
    editBtn!.click();
    await flush();

    const dialog = host!.querySelector('[data-dialog-open="true"]');
    expect(dialog).not.toBeNull();
    const kindSelect = dialog!.querySelector('[data-select-value]');
    expect(kindSelect?.getAttribute('data-select-value')).toBe(kind);
    expect(dialog!.querySelector(`[data-select-item="${kind}"]`)).not.toBeNull();
  });
});
