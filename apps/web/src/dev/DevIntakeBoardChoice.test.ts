// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board, IntakeItem, Person } from '../api';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  recordLinks: vi.fn(),
  duplicates: vi.fn(),
  accept: vi.fn(),
  snooze: vi.fn(),
  reject: vi.fn(),
  mergeDuplicate: vi.fn(),
  getDuty: vi.fn(),
  saveDuty: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  saveUiPrefs: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    recordLinks: mocks.recordLinks,
    devIntake: {
      list: mocks.list,
      duplicates: mocks.duplicates,
      accept: mocks.accept,
      snooze: mocks.snooze,
      reject: mocks.reject,
      mergeDuplicate: mocks.mergeDuplicate,
      getDuty: mocks.getDuty,
      saveDuty: mocks.saveDuty,
    },
  },
}));

vi.mock('../ui-prefs', () => ({ saveUiPrefs: mocks.saveUiPrefs }));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: mocks.toastInfo },
}));

// Модалки без порталов — рендерим прямо внутри контейнера.
vi.mock('@/components/ui/dialog', () => {
  const Dialog = defineComponent({
    props: { open: Boolean },
    setup(props, { slots }) {
      return () => (props.open ? h('div', { 'data-test': 'dialog-root' }, slots.default?.()) : null);
    },
  });
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass };
});

import DevIntakeView from './DevIntakeView.vue';
import { chooseOption, selectText, selectTrigger } from './dev-select.test-helper';
import { intakeBoards } from './board-prefs-store';

const sampleBoards: Board[] = [
  {
    id: 10,
    projectId: 5,
    projectName: 'AVATEAM',
    name: 'Спринт 24',
    kind: 'sprint',
    startsOn: null,
    endsOn: null,
    goal: null,
    position: 0,
    closedAt: null,
    moveOnStatus: false,
    cardCount: 0,
    columns: [
      { id: 101, name: 'Бэклог', color: null, position: 0, statusKey: 'new', stage: 'backlog', wipLimit: null, wipMinutes: null },
      { id: 103, name: 'Готово', color: null, position: 2, statusKey: 'done', stage: 'done', wipLimit: null, wipMinutes: null },
      { id: 102, name: 'В работе', color: null, position: 1, statusKey: 'in_progress', stage: 'active', wipLimit: null, wipMinutes: null },
    ],
  },
];

const sampleUsers: Person[] = [
  { id: 9, name: 'Поддержка', login: 'agent', role: 'member', kind: 'agent', status: 'active', type: 'user', canBeAssignee: false },
  { id: 1, name: 'Иван Петров', login: 'ivan', role: 'admin', kind: 'person', status: 'active' } as Person,
  { id: 2, name: 'Анна Смирнова', login: 'anna', role: 'member', kind: 'person', status: 'active' } as Person,
];

const sampleItem = (over: Partial<IntakeItem> = {}): IntakeItem => ({
  id: 501,
  title: 'Падает выгрузка счёта в PDF',
  statusKey: 'new',
  projectId: 5,
  projectName: 'AVATEAM',
  priority: 1,
  severity: 'critical',
  area: 'billing',
  module: 'billing',
  assignees: [{ id: 1, name: 'Иван Петров', role: 'assignee' }],
  gitIssueUrl: 'https://git.example.com/avateam/avateam/-/issues/354',
  gitRepoPath: 'avateam/avateam',
  gitIssueIid: 354,
  intakeState: 'open',
  snoozedUntil: null,
  waitAuthorReply: false,
  createdAt: '2026-12-11T10:00:00.000Z',
  duplicateHints: [
    {
      id: 400,
      title: 'Ошибка выгрузки счетов в PDF',
      statusKey: 'in_progress',
      projectId: 5,
      projectName: 'AVATEAM',
      similarityPct: 82,
    },
  ],
  authorId: 2,
  authorName: 'Анна Смирнова',
  authorKind: 'person',
  labels: ['Баг', 'Модуль::Биллинг', 'frontend'],
  excerpt: 'Шаги: открыть счёт, нажать «PDF». Получили: ошибка 500.',
  rejectReason: null,
  resolution: null,
  triagedAt: null,
  rejectCode: null,
  triagedByName: null,
  gitlabClosed: null,
  gitlabState: null,
  ...over,
});

let app: App | null = null;
let host: HTMLDivElement;

/** Три находки одного агента, заведённые за несколько минут, — один прогон. */
const agentRun = (): IntakeItem[] => [601, 602, 603].map((id, n) => sampleItem({
  id,
  title: `Находка агента ${id}`,
  authorId: 9,
  authorName: 'QA-агент',
  authorKind: 'agent',
  severity: null,
  assignees: [],
  duplicateHints: [],
  createdAt: `2026-12-13T11:2${n}:00.000Z`,
}));

function pick(selector: string): HTMLElement {
  const el = host.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Нет элемента ${selector}`);
  return el;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

beforeEach(() => {
  vi.clearAllMocks();
  intakeBoards.value = {};
  localStorage.clear();
  mocks.list.mockResolvedValue({
    tab: 'open',
    items: [sampleItem()],
    counts: { open: 1, snoozed: 2, rejected: 31 },
    agentStats: {},
  });
  mocks.duplicates.mockResolvedValue({
    recordId: 501,
    candidates: sampleItem().duplicateHints,
  });
  mocks.accept.mockResolvedValue({ ok: true, recordId: 501, state: 'accepted' });
  mocks.snooze.mockResolvedValue({ ok: true, recordId: 501, state: 'snoozed' });
  mocks.reject.mockResolvedValue({
    ok: true,
    recordId: 501,
    state: 'rejected',
    resolution: 'wont_do',
    reason: 'Не входит в план',
    statusTo: 'cancelled',
    gitlabSync: { synced: true, note: 'GitLab avateam/avateam#354 закрыто' },
  });
  mocks.mergeDuplicate.mockResolvedValue({
    ok: true,
    recordId: 501,
    targetRecordId: 400,
    state: 'duplicate',
    resolution: 'duplicate',
    transferredAttachments: 1,
    transferredWatchers: 2,
    transferredLinks: 0,
    sourceGitIssueUrl: null,
    statusTo: 'cancelled',
  });
  mocks.getDuty.mockResolvedValue({ projectId: 0, userIds: [1], cursorIndex: 0, canManage: true });
  mocks.saveDuty.mockResolvedValue({ projectId: 0, userIds: [1, 2], cursorIndex: 0, canManage: true });
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('выбор доски, когда у проекта их несколько', () => {
  const second: Board = { ...sampleBoards[0]!, id: 11, name: 'Релиз 3.3.0', position: 1 };
  const other: Board = { ...sampleBoards[0]!, id: 20, projectId: 6, projectName: 'Портал', name: 'Доска портала' };
  const boardSelect = (): HTMLButtonElement => selectTrigger('accept-board');
  const submitText = (): string => pick('[data-test="accept-submit"]').textContent!.replace(/\s+/g, ' ').trim();

  async function mountWith(boards: Board[]): Promise<void> {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevIntakeView, { boards, users: sampleUsers });
    app.mount(host);
    await flush();
  }

  it('одна доска у проекта — подставляется сама, кнопка без названия доски', async () => {
    await mountWith([...sampleBoards, other]);
    expect(selectText('accept-board')).toContain('Спринт 24');
    expect(submitText()).toBe('Принять в бэклог');
    expect(host.querySelector('[data-test="accept-board-ask"]')).toBeNull();
  });

  it('выбора ещё не было — «Куда» пустое, «Принять» в строке и клавиша A ничего не отправляют и ведут к полю', async () => {
    await mountWith([second, ...sampleBoards]);
    expect(selectText('accept-board')).toBe('Выберите доску');
    expect(pick('[data-test="accept-board-ask"]').textContent).toContain('У проекта несколько досок');
    expect(submitText()).toBe('Выберите доску');

    pick('[data-test="intake-accept-501"]').click();
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(boardSelect());

    boardSelect().blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(boardSelect());

    boardSelect().blur();
    pick('[data-test="accept-submit"]').click();
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(boardSelect());
  });

  it('выбор доски запоминается для проекта, кнопка называет доску, задача уходит на неё', async () => {
    await mountWith([second, ...sampleBoards]);
    await chooseOption('accept-board', 'Спринт 24 · AVATEAM');
    await nextTick();

    expect(intakeBoards.value).toEqual({ p5: 10 });
    expect(mocks.saveUiPrefs).toHaveBeenCalledWith({ devIntakeBoards: { p5: 10 } });
    expect(submitText()).toBe('Принять в бэклог · Спринт 24');
    expect(host.querySelector('[data-test="accept-board-ask"]')).toBeNull();

    pick('[data-test="accept-submit"]').click();
    await flush();
    expect(mocks.accept.mock.calls[0]![1]).toMatchObject({ boardId: 10, columnId: 101 });
  });

  it('прошлый выбор подставляется сам, и «Принять» в строке принимает на эту доску', async () => {
    intakeBoards.value = { p5: 10 };
    await mountWith([second, ...sampleBoards]);
    expect(selectText('accept-board')).toContain('Спринт 24');
    expect(submitText()).toBe('Принять в бэклог · Спринт 24');

    pick('[data-test="intake-accept-501"]').click();
    await flush();
    expect(mocks.accept).toHaveBeenCalledWith(501, expect.objectContaining({ boardId: 10, columnId: 101 }));
  });

  it('«Без размещения на доске» остаётся отдельным выбором и не запоминается', async () => {
    await mountWith([second, ...sampleBoards]);
    await chooseOption('accept-board', 'Без размещения на доске');
    await nextTick();

    expect(submitText()).toBe('Принять без доски');
    expect(mocks.saveUiPrefs).not.toHaveBeenCalled();
    pick('[data-test="accept-submit"]').click();
    await flush();
    expect(mocks.accept.mock.calls[0]![1]).not.toHaveProperty('boardId');
  });

  it('«Принять выбранные» и «Принять все» принимают задачи с известной доской, про остальные пишут', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [
        sampleItem({ duplicateHints: [] }),
        sampleItem({ id: 502, projectId: 6, projectName: 'Портал', duplicateHints: [] }),
        ...agentRun(),
      ],
      counts: { open: 5, snoozed: 0, rejected: 0 },
      agentStats: {},
    });
    await mountWith([second, ...sampleBoards, other]);
    pick('[data-test="intake-check-501"]').click();
    pick('[data-test="intake-check-502"]').click();
    await flush();
    pick('[data-test="intake-accept-checked"]').click();
    await flush();

    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.accept).toHaveBeenCalledWith(502, expect.objectContaining({ boardId: 20 }));
    expect(mocks.toastInfo).toHaveBeenCalledWith(expect.stringContaining('Пропущено: 1 — не выбрана доска'));

    mocks.accept.mockClear();
    mocks.toastInfo.mockClear();
    pick('[data-test="intake-run-accept"]').click();
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(mocks.toastInfo).toHaveBeenCalledWith(expect.stringContaining('Пропущено: 3 — не выбрана доска'));
  });

  it('задача без проекта: чужая доска не подставляется, её просят выбрать', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem({ projectId: null, projectName: null, duplicateHints: [] })],
      counts: { open: 1, snoozed: 0, rejected: 0 },
      agentStats: {},
    });
    await mountWith([...sampleBoards]);
    expect(selectText('accept-board')).toBe('Выберите доску');
    expect(pick('[data-test="accept-board-ask"]').textContent).toContain('У задачи нет своей доски');

    pick('[data-test="intake-accept-501"]').click();
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();

    await chooseOption('accept-board', 'Спринт 24 · AVATEAM');
    await nextTick();
    // Доска чужого проекта для задачи без проекта не запоминается.
    expect(mocks.saveUiPrefs).not.toHaveBeenCalled();
    pick('[data-test="accept-submit"]').click();
    await flush();
    expect(mocks.accept).toHaveBeenCalledWith(501, expect.objectContaining({ boardId: 10 }));
  });
});
