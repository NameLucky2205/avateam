// @vitest-environment happy-dom
// Экран «Моя работа» (GitLab #388): блоки из ответа сервера, пустые не видны, отборы и переходы на месте.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  read: vi.fn(), meetings: vi.fn(), taskList: vi.fn(), setStatus: vi.fn(), recordLinks: vi.fn(),
  user: { id: 1, name: 'Виктор', role: 'owner', isStaff: true } as Record<string, unknown>,
  record: vi.fn(), board: vi.fn(), intake: vi.fn(), releases: vi.fn(), created: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  devMyWork: { read: mocks.read, meetings: mocks.meetings }, boards: { taskList: mocks.taskList },
  setStatus: mocks.setStatus, recordLinks: mocks.recordLinks,
} }));
vi.mock('../auth', () => ({ currentUser: { get value() { return mocks.user; } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: vi.fn() }));
vi.mock('./DevQuickCard.vue', () => ({ default: {
  props: ['boardId', 'columnId', 'startOpen'], emits: ['created', 'closed'],
  render(this: { boardId: number; columnId: number; $emit: (e: string) => void }) {
    return h('button', { 'data-test': 'quick', onClick: () => { this.$emit('created'); this.$emit('closed'); } }, `${this.boardId}/${this.columnId}`);
  },
} }));
import { chooseOption, optionLabels, selectText } from './dev-select.test-helper';
import DevMyWork from './DevMyWork.vue';

const task = (id: number, title: string, over: Record<string, unknown> = {}) => ({
  id, seq: null, title, statusKey: 'in_progress', statusActive: true, dueAt: null, priority: null, boardId: 5, boardName: 'Разработка',
  projectName: 'Портал', columnName: 'В работе', path: { steps: ['К работе', 'В работе', 'На проверке', 'На проде'], current: 1 },
  since: null, returned: false, release: null, blockedBy: [], assignees: [], onProdSince: null, estimate: null, estimateScale: 'number', ...over,
});
const none = { items: [], total: 0 };
const EMPTY = { counts: { mine: 0, created: 0, watching: 0 }, decisions: none, sprint: none, waiting: none, released: none, sprints: [], releases: [], milestones: [] };
const FULL = {
  counts: { mine: 6, created: 4, watching: 9 },
  decisions: { total: 2, items: [
    { kind: 'delete', id: 31, key: 'AVA-31', title: 'Старый отчёт', projectId: 7, projectName: 'Портал', by: 'Анна', at: null },
    { kind: 'intake', id: 32, key: 'AVA-32', title: 'Падает вход', projectId: 7, projectName: 'Портал', by: null, at: null }] },
  sprint: { total: 1, items: [task(41, 'Починить импорт', { returned: true })] },
  waiting: { total: 25, items: [task(42, 'Ждёт человека')] },
  released: { total: 1, items: [task(43, 'Уже у людей', { path: { steps: ['На проде'], current: 0 }, onProdSince: '2026-12-12T09:00:00Z', since: '2026-12-12T09:00:00Z' })] },
  sprints: [{ id: 3, boardId: 5, boardName: 'Разработка', name: 'Спринт 24', startsOn: null, endsOn: null, tasks: 4, doneTasks: 1, points: 8, donePoints: 4 }],
  releases: [{ id: 52, kind: 'release', title: 'Релиз 3.5', projectId: 7, projectName: 'Портал', boardId: 9, dueAt: '2099-01-01T00:00:00Z', total: 4, completed: 1 }],
  milestones: [{ id: 51, kind: 'milestone', title: 'В4 · Импорт', projectId: 7, projectName: 'Портал', boardId: 6, dueAt: '2099-01-01T00:00:00Z', total: 4, completed: 1 }],
};
const boards = [
  { id: 6, name: 'Вехи', kind: 'milestones', projectId: 7, projectName: 'Портал', closedAt: null, endsOn: null, columns: [{ id: 60, stage: 'backlog', name: 'Б' }] },
  { id: 5, name: 'Разработка', kind: 'standard', projectId: 7, projectName: 'Портал', closedAt: null, endsOn: null, columns: [{ id: 50, stage: 'active', name: 'В работе' }, { id: 52, stage: 'backlog', name: 'Бэклог' }] },
];

let app: App;
let host: HTMLDivElement;
async function flush() {
  for (let i = 0; i < 4; i += 1) { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); }
}
async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(DevMyWork, {
    boards, users: [{ id: 7, name: 'Анна', login: 'anna', kind: 'staff', status: 'active' }, { id: 8, name: 'Клиент', kind: 'client', status: 'active' }], lastBoardId: null,
    onOpenRecord: mocks.record, onOpenBoard: mocks.board, onOpenIntake: mocks.intake, onOpenReleases: mocks.releases, onCreated: mocks.created,
  } as never) });
  app.mount(host);
  await flush();
}
const block = (name: string) => host.querySelector<HTMLElement>(`[data-test="block-${name}"]`);
const button = (label: string, root: ParentNode = host) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(label))!;
const BLOCKS = ['decisions', 'sprint', 'waiting', 'released', 'my-sprint', 'releases', 'milestones', 'meetings'];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user = { id: 1, name: 'Виктор', role: 'owner', isStaff: true };
  mocks.read.mockResolvedValue(FULL);
  mocks.meetings.mockResolvedValue({ items: [{ id: 'meeting:1', title: 'Планёрка', startAt: '2099-01-01T09:00:00Z', endAt: null, allDay: false, location: null, recordId: null }] });
  mocks.taskList.mockResolvedValue(none);
  mocks.recordLinks.mockResolvedValue([]);
  mocks.setStatus.mockResolvedValue({});
});
afterEach(() => { app.unmount(); host.remove(); });

describe('блоки', () => {
  it('показывает все блоки с данными и не повторяет их задачи в списке ниже', async () => {
    await mount();
    for (const name of BLOCKS) expect(block(name), name).not.toBeNull();
    expect(host.querySelector('[data-test="my-work-subtitle"]')!.textContent).toContain('2 дела ждут вас');
    expect(block('sprint')!.textContent).toContain('осталось 4 из 8 очков');
    expect(block('sprint')!.textContent).toContain('вернули с проверки');
    expect(mocks.taskList).toHaveBeenLastCalledWith('mine', false, 0, { exclude: [41, 43] });
  });

  it('блок без данных не виден, а когда пусто всё — сказано словами', async () => {
    mocks.read.mockResolvedValue(EMPTY);
    mocks.meetings.mockResolvedValue({ items: [] });
    await mount();
    for (const name of BLOCKS) expect(block(name), name).toBeNull();
    expect(host.querySelector('[data-test="my-work-empty"]')!.textContent).toContain('Сейчас вас ничего не ждёт');
  });

  it('свои задачи на досках стоят выше ожиданий, порядок блоков — решения, спринт, свои, ожидания, прод', async () => {
    mocks.taskList.mockResolvedValue({ items: [task(61, 'Вне спринта')], total: 1, limit: 100 });
    await mount();
    const text = host.textContent!;
    const at = ['Ждёт вашего решения', 'Мои задачи · Спринт 24', 'Остальные мои задачи', 'Я жду от других', 'Моё дошло до прода'].map((t) => text.indexOf(t));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('без спринта список назван «Мои задачи на досках» и тоже стоит выше ожиданий', async () => {
    mocks.read.mockResolvedValue({ ...FULL, sprint: none, sprints: [] });
    mocks.taskList.mockResolvedValue({ items: [task(61, 'Своя задача')], total: 1, limit: 100 });
    await mount();
    expect(host.textContent).toContain('Мои задачи на досках');
    expect(host.textContent!.indexOf('Своя задача')).toBeLessThan(host.textContent!.indexOf('Я жду от других'));
  });

  it('ожидания: сначала пять строк, кнопка раскрывает остальные, обновление не сворачивает', async () => {
    const items = Array.from({ length: 20 }, (_, i) => task(100 + i, `Жду ${i}`));
    mocks.read.mockResolvedValue({ ...FULL, waiting: { total: 36, items } });
    await mount();
    const rows = () => block('waiting')!.querySelectorAll('article').length;
    expect(rows()).toBe(5);
    expect(block('waiting')!.textContent).toContain('Я жду от других · 36');
    expect(button('Показать ещё').textContent!.trim()).toBe('Показать ещё 15');
    button('Показать ещё').click(); await flush();
    expect(rows()).toBe(20);
    button('Обновить всё').click(); await flush();
    expect(rows()).toBe(20);
    button('Свернуть').click(); await flush();
    expect(rows()).toBe(5);
    button('Все поставленные мной').click(); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('created', false, 0, {});
  });

  it('ожиданий не больше пяти — кнопки нет', async () => {
    mocks.read.mockResolvedValue({ ...FULL, waiting: { total: 5, items: Array.from({ length: 5 }, (_, i) => task(100 + i, `Жду ${i}`)) } });
    await mount();
    expect(block('waiting')!.querySelectorAll('article')).toHaveLength(5);
    expect(button('Показать ещё')).toBeUndefined();
  });

  it('есть задачи вне спринта — пустым экран не называет', async () => {
    mocks.read.mockResolvedValue(EMPTY);
    mocks.taskList.mockResolvedValue({ items: [task(61, 'Вне спринта')], total: 1, limit: 100 });
    await mount();
    expect(host.querySelector('[data-test="my-work-empty"]')).toBeNull();
    expect(host.textContent).toContain('Вне спринта');
  });

  it('сбой блоков не прячет задачи, сбой календаря не мешает ничему', async () => {
    mocks.read.mockRejectedValue(new Error('Сервер занят'));
    mocks.meetings.mockRejectedValue(new Error('нет'));
    mocks.taskList.mockResolvedValue({ items: [task(61, 'Моя задача')], total: 1, limit: 100 });
    await mount();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Сервер занят');
    expect(host.textContent).toContain('Моя задача');
    expect(block('meetings')).toBeNull();
  });
});

describe('переходы', () => {
  it('каждая строка и кнопка ведёт в задачу, спринт, разбор или релизы', async () => {
    await mount();
    for (const [name, id] of [['sprint', 41], ['waiting', 42], ['released', 43]] as const) {
      block(name)!.querySelector('article')!.click();
      expect(mocks.record).toHaveBeenLastCalledWith(id);
    }
    button('Открыть спринт').click();
    expect(mocks.board).toHaveBeenCalledWith(5);
    button('Разобрать').click();
    expect(mocks.intake).toHaveBeenCalledWith(7);
    button('Открыть', block('decisions')!).click();
    expect(mocks.record).toHaveBeenLastCalledWith(31);
    button('Все', block('releases')!).click();
    expect(mocks.releases).toHaveBeenCalled();
    button('Релиз 3.5', block('releases')!).click();
    expect(mocks.board).toHaveBeenLastCalledWith(9);
    button('Веха', block('milestones')!).click();
    expect(mocks.record).toHaveBeenLastCalledWith(51);
    expect(button('Назначить')).toBeTruthy();
  });

  it('«Завершить» у доехавшей задачи закрывает её и перечитывает экран', async () => {
    await mount();
    expect(block('released')!.textContent).toContain('на проде — проверьте и закройте');
    button('Завершить').click(); await flush();
    expect(mocks.setStatus).toHaveBeenCalledWith(43, 'done', undefined, {});
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('открытая задача спринта, уже дошедшая до прода, помечена и предлагает «Проверить» (#402)', async () => {
    mocks.read.mockResolvedValue({
      ...FULL,
      sprint: { total: 1, items: [task(41, 'Уже на проде', { onProdSince: '2026-12-12T09:00:00Z', statusActive: true })] },
    });
    await mount();
    expect(block('sprint')!.textContent).toContain('на проде — проверьте и закройте');
    button('Проверить', block('sprint')!).click();
    expect(mocks.record).toHaveBeenCalledWith(41);
  });
});

describe('отборы и новая задача', () => {
  it('все прежние отборы на месте, с числами', async () => {
    await mount();
    const pills = [...host.querySelectorAll('[role="group"] button:not([role="combobox"])')].map((b) => b.textContent!.trim());
    expect(pills).toEqual(['На мне · 6', 'Я постановщик · 4', 'Наблюдаю · 9', 'Все задачи']);
    for (const [label, scope] of [['Я постановщик', 'created'], ['Наблюдаю', 'watching'], ['Все задачи', 'all']] as const) {
      button(label).click(); await flush();
      expect(mocks.taskList).toHaveBeenLastCalledWith(scope, false, 0, {});
      expect(button(label).getAttribute('aria-pressed')).toBe('true');
      expect(block('sprint')).toBeNull();
    }
    button('На мне').click(); await flush();
    expect(block('sprint')).not.toBeNull();
  });

  it('задачи сотрудника — администратору; клиентов в выборе нет', async () => {
    await mount();
    expect(selectText('my-work-employee')).toBe('Задачи сотрудника');
    expect(await optionLabels('my-work-employee')).toEqual(['Анна']);
    await chooseOption('my-work-employee', 'Анна'); await flush();
    expect(mocks.taskList).toHaveBeenLastCalledWith('user', false, 0, { userId: 7 });
    expect(host.textContent).toContain('Задачи: Анна');
  });

  it('участнику выбор сотрудника, а клиенту и общий список не предлагает', async () => {
    mocks.user = { ...mocks.user, role: 'member' };
    await mount();
    expect(host.querySelector('[data-test="my-work-employee"]')).toBeNull();
    expect(button('Все задачи')).toBeTruthy();
    app.unmount(); host.remove();
    mocks.user = { ...mocks.user, isStaff: false };
    await mount();
    expect(button('Все задачи')).toBeUndefined();
  });

  it('новая задача: доска вех не предлагается, карточка ложится в бэклог, экран обновляется', async () => {
    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="my-work-create"]')!.click(); await flush();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(await optionLabels('my-work-new-task-board')).toEqual(['Разработка']);
    const quick = dialog.querySelector<HTMLButtonElement>('[data-test="quick"]')!;
    expect(quick.textContent).toBe('5/52');
    quick.click(); await flush();
    expect(mocks.created).toHaveBeenCalled();
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

describe('релиз продукта и вехи раздельно (GitLab #386, #425)', () => {
  it('в «Релизах продуктов» только релизы, а вехи со сроком — отдельным блоком с подписью «Веха»', async () => {
    await mount();
    expect(host.querySelector('[data-test="releases-scope"]')?.textContent).toContain('по доступным вам задачам');
    expect(block('releases')!.textContent).toContain('Релиз 3.5');
    expect(block('releases')!.textContent).not.toContain('В4 · Импорт');
    expect(block('milestones')!.textContent).toContain('Веха');
    expect(block('milestones')!.textContent).toContain('В4 · Импорт');
    button('Релиз 3.5', block('releases')!).click();
    expect(mocks.board).toHaveBeenCalledWith(9);
    expect(mocks.record).not.toHaveBeenCalled();
    button('Веха', block('milestones')!).click();
    expect(mocks.record).toHaveBeenCalledWith(51);
  });

  it('без открытых релизов блок «Релизы продуктов» скрыт, а просроченная веха видна с подписью «Веха»', async () => {
    const overdue = { id: 60, kind: 'milestone', title: 'В6 · Пилот', projectId: 7, projectName: 'Портал', boardId: 6, dueAt: '2020-01-01T00:00:00Z', total: 3, completed: 1 };
    mocks.read.mockResolvedValue({ ...FULL, releases: [], milestones: [overdue] });
    await mount();
    expect(block('releases')).toBeNull();
    expect(block('milestones')!.textContent).toContain('Веха');
    expect(block('milestones')!.textContent).toContain('В6 · Пилот');
    expect(block('milestones')!.textContent).toContain('просрочен');
  });

  it('со старым ответом сервера (веха внутри releases без поля milestones) веха всё равно не попадает в «Релизы продуктов»', async () => {
    const { milestones: _m, ...legacy } = FULL;
    mocks.read.mockResolvedValue({
      ...legacy,
      releases: [{ id: 51, kind: 'milestone', title: 'В4', projectId: 7, projectName: 'Портал', boardId: 6, dueAt: '2099-01-01T00:00:00Z', total: 2, completed: 0 }],
    });
    await mount();
    expect(block('releases')).toBeNull();
    expect(block('milestones')!.textContent).toContain('Веха');
    expect(block('milestones')!.textContent).toContain('В4');
  });
});

describe('ревью и роли в «Моей работе» (GitLab #388)', () => {
  it('показывает блок «Ждут моего ревью» со ссылкой на MR и открытием связанной задачи', async () => {
    mocks.read.mockResolvedValue({
      ...FULL,
      reviews: {
        total: 1,
        items: [{
          repoId: 10,
          repoName: 'Team ERP',
          iid: 287,
          title: 'Запрет круговых блокировок',
          url: 'https://git.example.com/avateam/avateam/-/merge_requests/287',
          author: 'Виктор',
          sourceBranch: 'feat/407',
          targetBranch: 'main',
          updatedAt: '2026-12-14T10:00:00Z',
          projectId: 7,
          projectName: 'Портал',
          recordId: 62501,
          recordKey: 'AVA-62501',
          recordTitle: 'Круговые блокировки',
        }],
      },
    });
    await mount();
    const rev = block('reviews');
    expect(rev).not.toBeNull();
    expect(rev!.textContent).toContain('Ждут моего ревью · 1');
    expect(rev!.textContent).toContain('!287');
    expect(rev!.textContent).toContain('Запрет круговых блокировок');
    expect(host.querySelector('[data-test="my-work-subtitle"]')!.textContent).toContain('1 на ревью');
    const link = rev!.querySelector<HTMLAnchorElement>('[data-test="review-open-mr"]')!;
    expect(link.href).toBe('https://git.example.com/avateam/avateam/-/merge_requests/287');
    rev!.querySelector<HTMLButtonElement>('[data-test="review-open-task"]')!.click();
    expect(mocks.record).toHaveBeenCalledWith(62501);
  });

  it('подстраивает порядок блоков под роль в проекте и показывает метку ролей в шапке', async () => {
    mocks.read.mockResolvedValue({ ...FULL, roles: ['qa'] });
    await mount();
    expect(host.querySelector('[data-test="my-work-roles"]')?.textContent?.trim()).toBe('QA');
    const text = host.textContent!;
    expect(text.indexOf('Моё дошло до прода')).toBeLessThan(text.indexOf('Мои задачи · Спринт 24'));
    expect(text.indexOf('Релизы продуктов')).toBeLessThan(text.indexOf('Мой спринт · Спринт 24'));
  });
});
