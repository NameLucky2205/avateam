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
  rejectCheck: vi.fn(),
  restore: vi.fn(),
  confirm: vi.fn(),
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
      rejectCheck: mocks.rejectCheck,
      restore: mocks.restore,
      mergeDuplicate: mocks.mergeDuplicate,
      getDuty: mocks.getDuty,
      saveDuty: mocks.saveDuty,
    },
  },
}));

vi.mock('../auth', () => ({ currentUser: { value: { id: 1 } } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirm }));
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
  return { Dialog, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogDescription: pass, DialogFooter: pass };
});

import DevIntakeView from './DevIntakeView.vue';
import { chooseOption, closeSelect, openSelect, optionLabels, selectText, selectTrigger } from './dev-select.test-helper';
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

function chooseReason(key: string): void {
  const radio = pick(`[data-test="reject-reason-${key}"]`) as HTMLInputElement;
  radio.checked = true;
  radio.dispatchEvent(new Event('change'));
}

const pageText = (): string => (host.textContent ?? '').replace(/\s+/g, ' ');

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

async function mountView(): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(DevIntakeView, { boards: sampleBoards, users: sampleUsers });
  app.mount(host);
  await flush();
}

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
    reasonKey: 'wont_do',
    reason: 'Не будем делать',
    statusTo: 'cancelled',
    authorNotified: true,
    gitlabSync: { synced: true, note: 'GitLab avateam/avateam#354 закрыто' },
  });
  mocks.rejectCheck.mockImplementation(async (ids: number[]) => ({ allowedIds: ids }));
  mocks.restore.mockResolvedValue({ ok: true, recordId: 501, state: 'open', statusTo: 'new', authorNotified: true, gitlabSync: null });
  mocks.confirm.mockResolvedValue(true);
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

describe('DevIntakeView (#354, #157, макет R1 v2)', () => {
  it('строка: автор, репозиторий, тип, серьёзность, компонент, метки и подсказка «уже в ERP»', async () => {
    // Подсказку дубля в строке видно, пока строка не выбрана: у выбранной её показывает панель.
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem({ id: 500, title: 'Первая строка', duplicateHints: [] }), sampleItem()],
      counts: { open: 2, snoozed: 2, rejected: 31 },
      agentStats: {},
    });
    await mountView();

    const txt = pageText();
    // Экран называется «Разбор»: «Входящие» в ERP — это почта и задачи.
    expect(host.querySelector('h2')?.textContent).toBe('Разбор');
    expect(txt).not.toContain('Входящие');
    expect(txt).toContain('Все · 2');
    expect(txt).toContain('Отложенные · 2');
    expect(txt).toContain('Отклонённые · 31');
    expect(txt).toContain('От людей · 2');
    expect(txt).toContain('Анна Смирнова · avateam/avateam #354');
    expect(txt).toContain('Падает выгрузка счёта в PDF');
    expect(txt).toContain('Баг');
    expect(txt).toContain('P0 · блокер');
    expect(txt).toContain('billing');
    expect(txt).toContain('frontend');
    expect(txt).not.toContain('Модуль::Биллинг');
    expect(txt).toContain('Уже в ERP: AVA-400 · 82%');
    expect(pick('[data-test="intake-row-open-501"]').textContent).toContain('Открыть в ERP');
    expect(pick('[data-test="intake-subtitle"]').textContent).toContain('2 задачи ждут разбора');
    expect(pick('[data-test="intake-subtitle"]').textContent).toContain('разбирает: Иван Петров');
  });

  it('панель разбора: описание, дубль с % и склейка в один клик', async () => {
    await mountView();

    const panel = pick('[data-test="intake-panel"]').textContent ?? '';
    expect(panel).toContain('Шаги: открыть счёт');
    expect(panel).toContain('от человека');
    expect(panel.replace(/\s+/g, ' ')).toContain('AVA-400 «Ошибка выгрузки счетов в PDF» · совпадение 82%');
    expect(panel.replace(/\s+/g, ' ')).toContain('AVA-501 закроется как дубль AVA-400');

    pick('[data-test="intake-quick-merge-501"]').click();
    await flush();

    expect(mocks.mergeDuplicate).toHaveBeenCalledWith(501, 400, undefined);
  });

  it('два похожих во входящих: закрывается более новая, в строке — «Похоже на» и «Склеить»', async () => {
    const older = sampleItem({ id: 412, createdAt: '2026-12-10T10:00:00.000Z', duplicateHints: [] });
    const newer = sampleItem({
      id: 415,
      createdAt: '2026-12-11T10:00:00.000Z',
      duplicateHints: [{ id: 412, title: older.title, statusKey: 'new', projectId: 5, projectName: 'AVATEAM', similarityPct: 91 }],
    });
    mocks.list.mockResolvedValue({ tab: 'open', items: [older, newer], counts: { open: 2, snoozed: 0, rejected: 0 }, agentStats: {} });
    await mountView();

    expect(pageText()).toContain('Похоже на AVA-412 · 91%');
    pick('[data-test="intake-row-merge-415"]').click();
    await flush();

    expect(mocks.mergeDuplicate).toHaveBeenCalledWith(415, 412, undefined);
  });

  it('сходство ниже 80% — только подсказка: задачу по-прежнему принимают из строки', async () => {
    const hint = { id: 400, title: 'Соседняя задача серии', statusKey: 'new', projectId: 5, projectName: 'AVATEAM', similarityPct: 62 };
    mocks.list.mockResolvedValue({
      tab: 'open', items: [sampleItem({ id: 500, duplicateHints: [] }), sampleItem({ id: 501, duplicateHints: [hint] })],
      counts: { open: 2, snoozed: 0, rejected: 0 }, agentStats: {},
    });
    await mountView();

    expect(pageText()).toContain('Похоже на AVA-400 · 62%');
    expect(pageText()).not.toContain('Уже в ERP');
    expect(pick('[data-test="intake-accept-501"]').textContent).toContain('Принять');
  });

  it('фильтр «Отложенные» запрашивает tab=snoozed, «Отклонённые» — tab=rejected: принять там нельзя', async () => {
    await mountView();
    pick('[data-test="intake-filter-snoozed"]').click();
    await flush();
    expect(mocks.list).toHaveBeenLastCalledWith({ tab: 'snoozed', projectId: null, limit: 200 });

    mocks.list.mockResolvedValue({
      tab: 'rejected',
      counts: { open: 1, snoozed: 2, rejected: 1 },
      agentStats: {},
      items: [sampleItem({
        intakeState: 'rejected', rejectReason: 'Уже сделано: исправлено 10.12', resolution: 'done',
        triagedAt: '2026-12-12T09:00:00.000Z', duplicateHints: [],
      })],
    });
    pick('[data-test="intake-filter-rejected"]').click();
    await flush();

    expect(mocks.list).toHaveBeenLastCalledWith({ tab: 'rejected', projectId: null, limit: 200 });
    expect(pick('[data-test="intake-reason-501"]').textContent).toContain('Причина: Уже сделано');
    expect(pick('[data-test="intake-panel-rejected"]').textContent).toContain('Сделано');
    expect(host.querySelector('[data-test="accept-submit"]')).toBeNull();
    expect(host.querySelector('[data-test="intake-accept-501"]')).toBeNull();
  });

  it('фильтры «От людей» и «От агентов» делят загруженный список, прогон агента — отдельной группой', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem(), ...agentRun()],
      counts: { open: 4, snoozed: 0, rejected: 0 },
      agentStats: { 9: { triaged: 9, accepted: 4 } },
    });
    await mountView();

    const txt = pageText();
    expect(txt).toContain('От людей · 1');
    expect(txt).toContain('От агентов · 3');
    expect(txt).toContain('Похоже на дубль · 1');
    expect(txt).toContain('Прогон: QA-агент');
    expect(txt).toContain('3 задачи');
    expect(txt).toContain('у этого агента принимают 44 % задач');

    pick('[data-test="intake-filter-agents"]').click();
    await flush();
    expect(host.querySelector('[data-test="intake-item-501"]')).toBeNull();
    expect(host.querySelector('[data-test="intake-item-602"]')).not.toBeNull();

    pick('[data-test="intake-filter-people"]').click();
    await flush();
    expect(host.querySelector('[data-test="intake-item-501"]')).not.toBeNull();
    expect(host.querySelector('[data-test="intake-item-602"]')).toBeNull();
  });

  it('отклонение: без причины кнопка закрыта; причина, пояснение и итог уходят в reject', async () => {
    await mountView();
    pick('[data-test="intake-reject-501"]').click();
    await flush();

    const submit = pick('[data-test="reject-submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    chooseReason('wont_do');
    const textarea = pick('[data-test="reject-note"]') as HTMLTextAreaElement;
    textarea.value = 'Не входит в план релиза';
    textarea.dispatchEvent(new Event('input'));
    await nextTick();

    expect(submit.disabled).toBe(false);
    submit.click();
    await flush();

    expect(mocks.reject).toHaveBeenCalledWith(501, {
      reasonKey: 'wont_do', note: 'Не входит в план релиза', closeGitlab: true, notifyAuthor: true,
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Задача AVA-501 отклонена, автору сообщили');
  });

  it('отклонение: можно не закрывать задачу в GitLab; не сообщать автору', async () => {
    await mountView();
    pick('[data-test="intake-row-reject-501"]').click();
    await flush();

    chooseReason('done');
    pick('[data-test="reject-close-gitlab"]').click();
    pick('[data-test="reject-notify-author"]').click();
    await nextTick();
    pick('[data-test="reject-submit"]').click();
    await flush();

    expect(mocks.reject).toHaveBeenCalledWith(501, { reasonKey: 'done', closeGitlab: false, notifyAuthor: false });
  });

  it('прогон агента: «Отклонить все» отклоняет каждую задачу с одной причиной', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open', items: agentRun(), counts: { open: 3, snoozed: 0, rejected: 0 }, agentStats: {},
    });
    await mountView();
    pick('[data-test="intake-run-reject"]').click();
    await flush();

    expect(pageText()).toContain('Отклонить весь прогон — 3 задачи');
    chooseReason('not_reproduced');
    await nextTick();
    pick('[data-test="reject-submit"]').click();
    await flush();

    expect(mocks.reject.mock.calls.map((c) => c[0])).toEqual([603, 602, 601]);
    expect(mocks.reject).toHaveBeenCalledWith(602, { reasonKey: 'not_reproduced', closeGitlab: true, notifyAuthor: true });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Отклонено: 3 задачи, автору сообщили');
  });

  it('одна задача прогона: флажок «остальные» отклоняет и соседей', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open', items: agentRun(), counts: { open: 3, snoozed: 0, rejected: 0 }, agentStats: {},
    });
    await mountView();
    pick('[data-test="intake-reject-603"]').click();
    await flush();

    expect(pageText()).toContain('Отклонить так же остальные 2 задачи этого прогона');
    chooseReason('no_data');
    pick('[data-test="reject-also-rest"]').click();
    await nextTick();
    pick('[data-test="reject-submit"]').click();
    await flush();

    expect(mocks.reject).toHaveBeenCalledTimes(3);
  });

  it('остальные задачи прогона: отклоняются только те, на которые есть право; без проверки — не обещаем', async () => {
    mocks.list.mockResolvedValue({ tab: 'open', items: agentRun(), counts: { open: 3, snoozed: 0, rejected: 0 }, agentStats: {} });
    mocks.rejectCheck.mockRejectedValueOnce(new Error('нет связи')).mockResolvedValue({ allowedIds: [602] });
    await mountView();
    pick('[data-test="intake-reject-603"]').click();
    await flush();
    expect(host.querySelector('[data-test="reject-also-rest"]')).toBeNull();
    pick('[data-test="reject-check-error"] button').click();
    await flush();

    expect(mocks.rejectCheck).toHaveBeenLastCalledWith([602, 601]);
    expect(pageText()).toContain('Отклонить так же ещё 1 задачу этого прогона');
    expect(pick('[data-test="reject-denied"]').textContent).toContain('у вас нет права');
    chooseReason('no_data');
    pick('[data-test="reject-also-rest"]').click();
    await nextTick();
    pick('[data-test="reject-submit"]').click();
    await flush();
    expect(mocks.reject.mock.calls.map((c) => c[0])).toEqual([603, 602]);
  });

  it('«Отклонить все» без права ни на одну задачу не отправляет ничего', async () => {
    mocks.list.mockResolvedValue({ tab: 'open', items: agentRun(), counts: { open: 3, snoozed: 0, rejected: 0 }, agentStats: {} });
    mocks.rejectCheck.mockResolvedValue({ allowedIds: [] });
    await mountView();
    pick('[data-test="intake-run-reject"]').click();
    await flush();
    chooseReason('done');
    await nextTick();
    expect((pick('[data-test="reject-submit"]') as HTMLButtonElement).disabled).toBe(true);
    expect(pageText()).toContain('У вас нет права менять эти задачи');
  });

  it('GitLab недоступен: флажок закрыт, причина названа, в ERP задача всё равно отклоняется', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open', items: [sampleItem()], counts: { open: 1, snoozed: 0, rejected: 0 }, agentStats: {},
      gitlab: { available: false, reason: 'на сервере не настроен доступ к GitLab' },
    });
    await mountView();
    pick('[data-test="intake-reject-501"]').click();
    await flush();
    expect((pick('[data-test="reject-close-gitlab"]') as HTMLButtonElement).disabled).toBe(true);
    expect(pick('[data-test="reject-gitlab-why"]').textContent).toContain('не настроен доступ к GitLab');
    chooseReason('done');
    await nextTick();
    pick('[data-test="reject-submit"]').click();
    await flush();
    expect(mocks.reject).toHaveBeenCalledWith(501, { reasonKey: 'done', closeGitlab: false, notifyAuthor: true });
  });

  describe('«Отклонённые»', () => {
    const gone = (over: Partial<IntakeItem> = {}): IntakeItem => sampleItem({
      intakeState: 'rejected', statusKey: 'cancelled', rejectReason: 'Уже сделано: см. выпуск', rejectCode: 'done', resolution: 'done',
      triagedAt: '2026-12-12T13:40:00.000Z', triagedByName: 'Иван Петров', gitlabClosed: true, duplicateHints: [], ...over,
    });
    const agentGone = (id: number, code: string, reason: string): IntakeItem =>
      gone({ id, authorId: 9, authorName: 'QA-агент', authorKind: 'agent', rejectCode: code, rejectReason: reason });
    async function openRejected(): Promise<void> {
      mocks.list.mockResolvedValue({
        tab: 'rejected',
        items: [gone(), agentGone(602, 'done', 'Уже сделано'), agentGone(603, 'no_data', 'Мало данных')],
        counts: { open: 1, snoozed: 2, rejected: 31, rejectedRecent: 3 },
        gitlab: { available: true, reason: null },
        agentStats: { 9: { triaged: 9, accepted: 4, rejected: 5, reasons: { done: 3, no_data: 1 } } },
      });
      await mountView();
      pick('[data-test="intake-filter-rejected"]').click();
      await flush();
    }

    it('группы, причины по агенту, отбор и отчёт', async () => {
      await openRejected();
      const txt = pageText();
      expect(txt).toContain('3 задачи отклонены за 30 дней · ничего не удалено');
      expect(txt).toContain('От людей · 1 отклонена');
      expect(txt).toContain('QA-агент · 2 отклонено');
      expect(txt).toContain('принимают 44 % · чаще всего: уже сделано — 60 %');

      pick('[data-test="intake-agent-report-btn"]').click();
      await flush();
      expect(pick('[data-test="intake-agent-report"]').textContent).toContain('Другая причина');

      await chooseOption('intake-reason-filter', 'Мало данных');
      await flush();
      expect(host.querySelector('[data-test="intake-item-501"]')).toBeNull();
      expect(host.querySelector('[data-test="intake-item-603"]')).not.toBeNull();
    });

    it('«Вернуть» из строки — сразу; все задачи агента и выбранные — после вопроса', async () => {
      await openRejected();
      expect(pick('[data-test="intake-restore-effect"]').textContent).toContain('откроется в GitLab');
      pick('[data-test="intake-restore-602"]').click();
      await flush();
      expect(mocks.restore.mock.calls).toEqual([[602]]);
      expect(mocks.confirm).not.toHaveBeenCalled();

      mocks.confirm.mockResolvedValueOnce(false);
      pick('[data-test="intake-agent-restore"]').click();
      await flush();
      expect(mocks.restore).toHaveBeenCalledTimes(1);

      pick('[data-test="intake-check-501"]').click();
      pick('[data-test="intake-check-603"]').click();
      await nextTick();
      pick('[data-test="intake-restore-checked"]').click();
      await flush();
      expect(mocks.restore.mock.calls.slice(1)).toEqual([[501], [603]]);
    });

    it('сбой загрузки — это ошибка с «Повторить», а не «отклонённых нет»', async () => {
      await mountView();
      mocks.list.mockRejectedValue(new Error('Сервер недоступен'));
      pick('[data-test="intake-filter-rejected"]').click();
      await flush();
      expect(pick('[role="alert"]').textContent).toContain('Сервер недоступен');
      expect(pageText()).not.toContain('Отклонённых задач нет');
      expect(host.querySelector('[data-test="intake-item-501"]')).toBeNull();
    });
  });

  it('прогон агента: «Принять все» принимает каждую в бэклог доски проекта', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open', items: agentRun(), counts: { open: 3, snoozed: 0, rejected: 0 }, agentStats: {},
    });
    await mountView();
    pick('[data-test="intake-run-accept"]').click();
    await flush();

    expect(mocks.accept).toHaveBeenCalledTimes(3);
    expect(mocks.accept).toHaveBeenCalledWith(602, { boardId: 10, columnId: 101, area: 'billing' });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Принято: 3 задачи');
  });

  it('«Принять выбранные» принимает отмеченные флажком строки', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem({ duplicateHints: [] }), sampleItem({ id: 502, duplicateHints: [] })],
      counts: { open: 2, snoozed: 0, rejected: 0 },
      agentStats: {},
    });
    await mountView();
    const bulk = pick('[data-test="intake-accept-checked"]') as HTMLButtonElement;
    expect(bulk.disabled).toBe(true);

    pick('[data-test="intake-check-502"]').click();
    await flush();
    expect(bulk.disabled).toBe(false);
    bulk.click();
    await flush();

    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.accept.mock.calls[0]![0]).toBe(502);
  });

  it('отложить: требует дату или флажок «До ответа автора» и отправляет snooze', async () => {
    await mountView();
    pick('[data-test="intake-snooze-501"]').click();
    await flush();

    const submit = pick('[data-test="snooze-submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    const cb = pick('[data-test="snooze-wait-reply"]') as HTMLInputElement;
    cb.checked = true;
    cb.dispatchEvent(new Event('change'));
    await nextTick();

    expect(submit.disabled).toBe(false);
    submit.click();
    await flush();

    expect(mocks.snooze).toHaveBeenCalledWith(501, {
      snoozedUntil: null,
      waitAuthorReply: true,
    });
  });

  it('клавиши: X открывает отклонение, S — «Отложить» с датой через 2 недели, A принимает', async () => {
    await mountView();

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', bubbles: true }));
    await flush();
    expect((pick('[data-test="snooze-date"]') as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((pick('[data-test="snooze-submit"]') as HTMLButtonElement).disabled).toBe(false);
    const cancel = [...host.querySelectorAll<HTMLButtonElement>('[data-test="dialog-root"] button')]
      .find((b) => b.textContent?.trim() === 'Отмена')!;
    cancel.click();
    await flush();

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    await flush();
    expect(pageText()).toContain('Отклонить задачу');
    expect(host.querySelector('[data-test="reject-submit"]')).not.toBeNull();

    // В поле ввода клавиши не срабатывают.
    const note = pick('[data-test="reject-note"]');
    note.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();

    document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', bubbles: true }));
    await flush();
    expect(mocks.accept).toHaveBeenCalledWith(501, expect.objectContaining({ boardId: 10, columnId: 101 }));
  });

  it('клавиши A, S, D, X молчат, пока открыт список выбора или фокус стоит на нём', async () => {
    await mountView();
    const pressAll = async (el: Element): Promise<void> => {
      for (const code of ['KeyA', 'KeyS', 'KeyD', 'KeyX']) {
        el.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true }));
      }
      await flush();
    };
    const untouched = (): void => {
      expect(mocks.accept).not.toHaveBeenCalled();
      expect(mocks.snooze).not.toHaveBeenCalled();
      expect(mocks.duplicates).not.toHaveBeenCalled();
      expect(host.querySelector('[data-test="dialog-root"]')).toBeNull();
    };

    const options = await openSelect('accept-assignee');
    await pressAll(options[0]!);
    untouched();
    await closeSelect();
    await pressAll(selectTrigger('accept-assignee'));
    untouched();
  });

  async function acceptDone() {
    await mountView();
    await chooseOption('accept-column', 'Готово');
    await nextTick();
    const submit = pick('[data-test="accept-submit"]') as HTMLButtonElement;
    submit.focus();
    submit.click();
    await flush();
    return { submit };
  }

  it('в «Готово» спрашивает про блокеры до принятия и возвращает фокус при отмене', async () => {
    mocks.recordLinks.mockResolvedValue([{ kind: 'blocks', dir: 'in', otherId: 9, otherTitle: 'Сборка', otherOpen: true }]);
    const { submit } = await acceptDone();
    expect(mocks.recordLinks).toHaveBeenCalledWith(501);
    expect(host.querySelector('[data-test="blocked-drop-dialog"]')?.textContent).toContain('Ждёт AVA-9');
    pick('[data-test="blocked-drop-cancel"]').click();
    await flush();
    expect(document.activeElement).toBe(submit);
    expect(mocks.accept).not.toHaveBeenCalled();
    submit.click();
    await flush();
    pick('[data-test="blocked-drop-confirm"]').click();
    await flush();
    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.accept).toHaveBeenCalledWith(501, expect.objectContaining({ boardId: 10, columnId: 103 }));
  });

  it('после смены колонки игнорирует запоздалую проверку блокеров', async () => {
    let finish!: (links: unknown[]) => void;
    mocks.recordLinks.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await acceptDone();
    await chooseOption('accept-column', 'Бэклог');
    await nextTick();
    finish([]);
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();
  });

  it('при смене задачи не принимает ни прежнюю, ни новую по старому ответу', async () => {
    mocks.list.mockResolvedValueOnce({
      tab: 'open', items: [sampleItem(), sampleItem({ id: 502 })], counts: { open: 2, snoozed: 0, rejected: 0 }, agentStats: {},
    });
    let finish!: (links: unknown[]) => void;
    mocks.recordLinks.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await acceptDone();
    pick('[data-test="intake-item-502"]').click();
    await nextTick();
    finish([]);
    await flush();
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(pick('[data-test="intake-item-502"]').getAttribute('aria-current')).toBe('true');
  });

  it('при ошибке проверки блокеров оставляет форму без записи', async () => {
    mocks.recordLinks.mockRejectedValueOnce(new Error('Связи недоступны'));
    const { submit } = await acceptDone();
    expect(mocks.toastError).toHaveBeenCalledWith('Связи недоступны');
    expect(mocks.accept).not.toHaveBeenCalled();
    expect(submit.isConnected).toBe(true);
    expect(submit.disabled).toBe(false);
  });

  it('принять из панели: поля предзаполнены из задачи, доска проекта и колонка бэклога', async () => {
    await mountView();
    expect(pick('[data-test="accept-submit"]').textContent).toContain('Принять в бэклог');

    pick('[data-test="accept-submit"]').click();
    await flush();

    expect(mocks.accept).toHaveBeenCalledWith(501, {
      boardId: 10,
      columnId: 101,
      severity: 'critical',
      area: 'billing',
      assigneeId: 1,
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Задача AVA-501 принята');
  });

  it('«Принять» в строке невыбранной задачи выбирает её и принимает с её значениями', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem({ duplicateHints: [] }), sampleItem({ id: 502, severity: 'low', area: 'почта', assignees: [], duplicateHints: [] })],
      counts: { open: 2, snoozed: 0, rejected: 0 },
      agentStats: {},
    });
    await mountView();
    pick('[data-test="intake-accept-502"]').click();
    await flush();

    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.accept).toHaveBeenCalledWith(502, { boardId: 10, columnId: 101, severity: 'low', area: 'почта' });
  });

  it('«Без размещения на доске» принимает без доски и колонки', async () => {
    await mountView();
    await chooseOption('accept-board', 'Без размещения на доске');
    await nextTick();
    expect(pick('[data-test="accept-submit"]').textContent).toContain('Принять без доски');
    pick('[data-test="accept-submit"]').click();
    await flush();

    const payload = mocks.accept.mock.calls[0]![1];
    expect(payload).not.toHaveProperty('boardId');
    expect(payload).not.toHaveProperty('columnId');
  });

  it('показывает прежнего служебного исполнителя и не назначает его повторно', async () => {
    mocks.list.mockResolvedValueOnce({
      tab: 'open', counts: { open: 1, snoozed: 0, rejected: 0 }, agentStats: {},
      items: [sampleItem({ assignees: [{ id: 9, name: 'Поддержка', role: 'assignee' }] })],
    });
    await mountView();
    expect(host.textContent).toContain('Исполнитель: Поддержка');
    const people = await optionLabels('accept-assignee');
    expect(people).toContain('Анна Смирнова');
    expect(people.join()).not.toContain('Поддержка');
    pick('[data-test="accept-submit"]').click();
    await flush();
    expect(mocks.accept).toHaveBeenCalledOnce();
    expect(mocks.accept.mock.calls[0]![1]).not.toHaveProperty('assigneeId');
  });

  it('при сохранении убирает из дежурства только служебную учётку и пропускает её очередь', async () => {
    // 77 нет в загруженном справочнике. Это не основание исключать его из дежурства.
    mocks.getDuty.mockResolvedValue({ projectId: 0, userIds: [1, 77, 9, 2], cursorIndex: 2, canManage: true });
    await mountView();
    pick('[data-test="intake-duty-btn"]').click();
    await flush();
    const dialog = pick('[data-test="dialog-root"]');
    expect(dialog.textContent).not.toContain('Поддержка');
    const next = [...dialog.querySelectorAll('label')].find((label) => label.textContent?.includes('следующий'));
    expect(next?.textContent).toContain('Анна Смирнова');
    (dialog.querySelector('[data-test="duty-save"]') as HTMLButtonElement).click();
    await flush();
    expect(mocks.saveDuty).toHaveBeenCalledWith([1, 77, 2], 0);
  });

  it('правила разбора: открывает дежурных по кругу, переключает сотрудника и сохраняет список', async () => {
    await mountView();
    pick('[data-test="intake-duty-btn"]').click();
    await flush();

    expect(mocks.getDuty).toHaveBeenCalledWith(0);

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>('[data-test="dialog-root"] input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(2);
    checkboxes[1]!.checked = true;
    checkboxes[1]!.dispatchEvent(new Event('change'));
    await nextTick();

    pick('[data-test="duty-save"]').click();
    await flush();

    expect(mocks.saveDuty).toHaveBeenCalledWith([1, 2], 0);
  });

  it('склейка дубля через окно: загружает кандидатов с % и позволяет ввести номер вручную', async () => {
    await mountView();
    pick('[data-test="intake-merge-501"]').click();
    await flush();

    expect(mocks.duplicates).toHaveBeenCalledWith(501);
    expect(pageText()).toContain('82%');

    const idInput = pick('[data-test="merge-target-id"]') as HTMLInputElement;
    idInput.value = '777';
    idInput.dispatchEvent(new Event('input'));
    await nextTick();

    pick('[data-test="merge-submit"]').click();
    await flush();

    expect(mocks.mergeDuplicate).toHaveBeenCalledWith(501, 777, undefined);
  });

  it('в выбранном продукте показывает только его задачи, а счётчики чипов берёт с сервера по тем же проектам', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem(), sampleItem({ id: 502, projectId: 8, projectName: 'Другой' })],
      counts: { open: 1, snoozed: 4, rejected: 7 },
      agentStats: {},
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevIntakeView, { boards: sampleBoards, users: sampleUsers, projectIds: new Set([5]) });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="intake-item-501"]')).not.toBeNull();
    expect(host.querySelector('[data-test="intake-item-502"]')).toBeNull();
    // Сервер считает все три числа по проектам продукта — «Все» больше не считается отдельно на экране.
    expect(mocks.list.mock.calls[0]![0].projectIds).toEqual(new Set([5]));
    expect(pageText()).toContain('Все · 1');
    expect(pageText()).toContain('Отложенные · 4');
    expect(pageText()).toContain('Отклонённые · 7');
  });

  it('на узком экране выбор строки прокручивает к панели, на широком — нет', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem({ duplicateHints: [] }), sampleItem({ id: 502, duplicateHints: [] })],
      counts: { open: 2, snoozed: 0, rejected: 0 },
      agentStats: {},
    });
    const scrolled = vi.fn();
    const narrow = { matches: false };
    vi.stubGlobal('matchMedia', () => narrow);
    try {
      await mountView();
      (pick('[data-test="intake-panel"]') as HTMLElement).scrollIntoView = scrolled;

      pick('[data-test="intake-item-502"]').click();
      await flush();
      expect(scrolled).not.toHaveBeenCalled();

      narrow.matches = true;
      pick('[data-test="intake-item-501"]').click();
      await flush();
      expect(scrolled).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('проект в форме «Принять»', () => {
    const otherBoard: Board = { ...sampleBoards[0]!, id: 20, projectId: 6, projectName: 'Портал', name: 'Доска портала' };

    async function mountWith(boards: Board[]): Promise<void> {
      host = document.createElement('div');
      document.body.appendChild(host);
      app = createApp(DevIntakeView, { boards, users: sampleUsers });
      app.mount(host);
      await flush();
    }

    it('без доски проект возвращается к проекту задачи, и на сервер он не уходит', async () => {
      await mountWith([...sampleBoards, otherBoard]);
      await chooseOption('accept-project', 'Портал');
      await nextTick();
      expect(selectText('accept-board')).toContain('Доска портала');
      expect(pick('[data-test="accept-project-note"]').textContent).toContain('её проект останется «AVATEAM»');

      await chooseOption('accept-board', 'Без размещения на доске');
      await nextTick();

      expect(selectText('accept-project')).toBe('AVATEAM');
      expect(pick('[data-test="accept-project-note"]').textContent).toContain('Без доски проект задачи не меняется');
      pick('[data-test="accept-submit"]').click();
      await flush();
      const payload = mocks.accept.mock.calls[0]![1];
      expect(payload).not.toHaveProperty('boardId');
      expect(payload).not.toHaveProperty('projectId');
    });

    it('проект без открытых досок выбрать нельзя: остаётся проект задачи', async () => {
      await mountWith([...sampleBoards, { ...otherBoard, closedAt: '2026-12-01T00:00:00.000Z' }]);
      await chooseOption('accept-project', 'Портал');
      await nextTick();

      expect(selectText('accept-project')).toBe('AVATEAM');
      expect(selectText('accept-board')).toContain('Спринт 24');
      expect(host.querySelector('[data-test="accept-project-note"]')).toBeNull();
    });
  });

  it('W1-01 & P2: длинный заголовок в панели разбора переносится по любым словам, а на вкладке L2 проекта фильтр «Все проекты» скрыт', async () => {
    mocks.list.mockResolvedValue({
      tab: 'open',
      items: [sampleItem({ title: 'a'.repeat(40) + '_'.repeat(103) })],
      counts: { open: 1, snoozed: 0, rejected: 0 },
      agentStats: {},
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(DevIntakeView, { boards: sampleBoards, users: sampleUsers, projectId: 5, projectIds: new Set([5]) });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="intake-project-filter"]')).toBeNull();
    const titleBtn = host.querySelector<HTMLButtonElement>('[data-test="intake-panel"] header button')!;
    expect(titleBtn.className).toContain('break-words');
    expect(titleBtn.className).toContain('[overflow-wrap:anywhere]');
    expect(titleBtn.className).toContain('min-w-0');
  });
});
