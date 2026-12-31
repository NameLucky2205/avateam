// @vitest-environment happy-dom
// Экран «Настройки проекта» на настоящих формах (GitLab #397): разделы, роли,
// колонки, прежние формы на странице. Правила — в project-settings.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import type { Board } from '../api';
import type { BoardColumn, ProjectMember } from '../api/boards';

const m = vi.hoisted(() => ({
  boards: {
    projectDetail: vi.fn(), projectAnalytics: vi.fn(), projectCode: vi.fn(), saveProjectCode: vi.fn(), projectMembers: vi.fn(),
    saveMemberRoles: vi.fn(), cards: vi.fn(), patchColumn: vi.fn(), reorderColumns: vi.fn(), deleteColumn: vi.fn(), addColumn: vi.fn(),
    update: vi.fn(), deployScheme: vi.fn(),
  },
  record: vi.fn(), updateRecord: vi.fn(), users: vi.fn(), addAssignee: vi.fn(), removeAssignee: vi.fn(), objectType: vi.fn(),
  devIntake: { getDuty: vi.fn(), saveDuty: vi.fn() },
  ok: vi.fn(), fail: vi.fn(), confirm: vi.fn(), request: vi.fn(),
}));
vi.mock('../api', () => ({ api: m }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1, role: 'member', isStaff: true }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: m.ok, error: m.fail, info: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: m.confirm }));
vi.mock('../tasks/task-settings-api', () => ({ taskSettingsRequest: m.request }));
vi.mock('../workflows/ProjectRules.vue', () => ({ __esModule: true, default: { render: () => '[ПРАВИЛА ПРОЕКТА]' } }));

import { currentUser } from '../auth';
import { setTaskScopeArea, setTaskViewScope } from '../tasks/task-view-scope';
import { chooseOption } from './dev-select.test-helper';
import DevProjectSettings from './DevProjectSettings.vue';

const col = (id: number, name: string, stage: BoardColumn['stage'] = 'active'): BoardColumn =>
  ({ id, name, stage, color: null, position: id, statusKey: null, wipLimit: null, wipMinutes: null } as BoardColumn);
const board = (id: number, over: Partial<Board> = {}): Board => ({
  id, projectId: 7, projectName: 'Портал', name: `Доска ${id}`, kind: 'standard', startsOn: null, endsOn: null, goal: null,
  position: id, closedAt: null, moveOnStatus: true, cardCount: 0, canManage: true,
  columns: [col(1, 'Бэклог', 'backlog'), col(2, 'В работе'), col(3, 'Готово', 'done')], ...over,
} as Board);
const member = (over: Partial<ProjectMember> = {}): ProjectMember =>
  ({ userId: 5, name: 'Анна Ким', isAgent: false, blocked: false, membership: ['participant'], roles: ['developer'], ...over });
const CODE = { kind: 'internal', isProduct: true, taskKey: 'PT', parentId: null, codeMode: 'gitlab', externalUrl: '', repos: [], repoOptions: [] };

let app: App | null = null;
let host: HTMLDivElement;
let state: Record<string, unknown>;
const changed = vi.fn();
const manage = vi.fn();
const unarchive = vi.fn();
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
};
const q = <T extends HTMLElement = HTMLElement>(test: string): T | null => host.querySelector<T>(`[data-test="${test}"]`);
const all = (test: string): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(`[data-test="${test}"]`)];
const click = async (el: HTMLElement | null): Promise<void> => { el!.click(); await flush(); };
async function set(el: HTMLInputElement | HTMLSelectElement, value: string, then: 'change' | 'blur'): Promise<void> {
  el.value = value;
  if (then === 'blur') el.dispatchEvent(new Event('input'));
  el.dispatchEvent(new Event(then));
  await flush();
}
async function mount(section = '', over: Record<string, unknown> = {}): Promise<void> {
  history.replaceState(null, '', `/#view=dev&screen=settings&project=7${section ? `&settings=${section}` : ''}`);
  state = reactive({
    projectId: 7, boards: [board(70), board(71), board(80, { projectId: 8 })], activeBoardId: 71, users: [], projectOptions: [],
    canCreateBoard: true, actions: { archive: true, remove: true }, ...over,
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(DevProjectSettings, { ...state, onChanged: changed, onManage: manage, onUnarchive: unarchive } as never) });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  setTaskScopeArea('dev');
  setTaskViewScope({ mode: 'all' });
  vi.resetAllMocks();
  currentUser.value = { id: 1, role: 'member', isStaff: true } as never;
  m.boards.projectDetail.mockResolvedValue({ projectId: 7, name: 'Портал', members: [], repositories: [], code: CODE, tasks: { total: 3 } });
  m.boards.projectAnalytics.mockResolvedValue([]);
  m.boards.projectCode.mockResolvedValue({ ...CODE, canManage: true });
  m.boards.projectMembers.mockResolvedValue({ members: [member()], canManage: true });
  m.boards.cards.mockResolvedValue([{ id: 1, columnId: 2 }, { id: 2, columnId: 2 }]);
  m.record.mockResolvedValue({ id: 7, title: 'Портал', projectVisibility: { mode: 'private', userIds: [], ownerId: 1, canManage: true } });
  m.users.mockResolvedValue([]);
  m.objectType.mockResolvedValue({ statuses: [] });
  m.devIntake.getDuty.mockResolvedValue({ userIds: [], cursorIndex: 0, canManage: true });
  m.request.mockResolvedValue({ autoArchiveDays: null, autoCancelDays: null });
  m.confirm.mockResolvedValue(true);
});
afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  history.replaceState(null, '', '/');
});

describe('разделы', () => {
  it('раздел берётся из адреса, щелчок пишет его шагом истории', async () => {
    await mount('team');
    expect(q('settings-team')!.getAttribute('aria-current')).toBe('page');
    const push = vi.spyOn(history, 'pushState');
    await click(q('settings-archive'));
    expect(location.hash).toContain('settings=archive');
    expect(push).toHaveBeenCalledTimes(1);
    push.mockRestore();
  });

  it('«Основное»: название, описание, тип с ключом и видимость — без окна поверх страницы', async () => {
    await mount();
    expect(q<HTMLInputElement>('settings-name')!.value).toBe('Портал');
    expect(q('project-kind')).not.toBeNull();
    expect(q<HTMLInputElement>('project-task-key')!.value).toBe('PT');
    expect(q('project-code-mode')).toBeNull();
    expect(q('settings-visibility')!.querySelector('input[value="selected"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await set(q<HTMLInputElement>('settings-name')!, 'Новый портал', 'blur');
    q('settings-name-save')!.closest('form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(m.updateRecord).toHaveBeenCalledWith(7, { title: 'Новый портал' });
    expect(changed).toHaveBeenCalled();
  });

  it('«Код и репозиторий» показывает только код', async () => {
    await mount('code');
    expect(q('project-code-mode')).not.toBeNull();
    expect(q('project-kind')).toBeNull();
  });

  it('сохранение описания после правки блока «Тип, вложенность и ключ задач» не откатывает изменения соседнего блока (#756)', async () => {
    m.boards.saveProjectCode
      .mockResolvedValueOnce({ ...CODE, kind: 'external', isProduct: false, taskKey: 'QTB', parentId: null, canManage: true })
      .mockResolvedValueOnce({ ...CODE, kind: 'external', isProduct: false, taskKey: 'QTB', parentId: null, summary: 'Новое описание', canManage: true });
    await mount();

    // 1. Открываем форму описания в DevProjectHeader и меняем текст, не сохраняя.
    await click(q('project-header-edit'));
    const summaryInput = q<HTMLTextAreaElement>('project-header-summary-input')!;
    summaryInput.value = 'Новое описание';
    summaryInput.dispatchEvent(new Event('input'));
    await nextTick();

    // 2. В соседнем блоке DevProjectCode меняем тип и ключ задач и сохраняем.
    await chooseOption(q<HTMLButtonElement>('project-kind')!, 'Внешний');
    const keyInput = q<HTMLInputElement>('project-task-key')!;
    keyInput.value = 'QTB';
    keyInput.dispatchEvent(new Event('input'));
    await nextTick();
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();

    // 3. Возвращаемся к описанию и сохраняем его.
    q<HTMLFormElement>('project-header-form')!.dispatchEvent(new Event('submit'));
    await flush();

    expect(m.boards.saveProjectCode).toHaveBeenCalledTimes(2);
    expect(m.boards.saveProjectCode.mock.calls[0]).toEqual([7, {
      kind: 'external', isProduct: false, taskKey: 'QTB', parentId: null,
    }]);
    expect(m.boards.saveProjectCode.mock.calls[1]).toEqual([7, {
      summary: 'Новое описание', customer: '',
    }]);
  });

  it('проект не загрузился — ошибка с «Повторить», а не пустые формы', async () => {
    m.boards.projectDetail.mockRejectedValueOnce(new Error('Проект не найден'));
    await mount();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Проект не найден');
    await click([...host.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Повторить')!);
    expect(q('settings-name')).not.toBeNull();
  });
});

describe('команда и роли', () => {
  it('роль добавляется к прежним и уходит на сервер целым списком', async () => {
    m.boards.saveMemberRoles.mockResolvedValue({ members: [member({ roles: ['developer', 'team_lead'] })], canManage: true });
    await mount('team');
    expect(q('team-roles')!.textContent).toBe('Разработчик');
    const trigger = q('team-roles-edit')!;
    trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    trigger.click();
    await flush();
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
    expect(items.map((i) => i.textContent!.trim())).toEqual(['Разработчик', 'Тимлид', 'DevOps', 'Дизайнер', 'QA', 'Менеджер продукта', 'CTO']);
    await click(items[1]!);
    expect(m.boards.saveMemberRoles).toHaveBeenCalledWith(7, 5, ['developer', 'team_lead']);
    expect(q('team-roles')!.textContent).toContain('Тимлид');
    expect(m.addAssignee).not.toHaveBeenCalled();
  });

  it('смена отношения: сначала новое, потом снимаем прежнее', async () => {
    const order: string[] = [];
    m.addAssignee.mockImplementation(async () => { order.push('add'); });
    m.removeAssignee.mockImplementation(async () => { order.push('remove'); });
    await mount('team');
    await chooseOption(q<HTMLButtonElement>('team-membership')!, 'Ответственный');
    await flush();
    expect(order).toEqual(['add', 'remove']);
    expect(m.addAssignee).toHaveBeenCalledWith(7, 5, 'assignee');
    expect(m.removeAssignee).toHaveBeenCalledWith(7, 5, 'participant');
  });

  it('видно, кто из команды не увидит закрытый проект', async () => {
    await mount('team');
    expect(q('team-blind')!.textContent).toContain('не видит проект');
  });

  it('без права править — только чтение', async () => {
    m.boards.projectMembers.mockResolvedValue({ members: [member()], canManage: false });
    await mount('team');
    for (const test of ['team-add', 'team-roles-edit', 'team-membership', 'team-remove']) expect(q(test)).toBeNull();
    expect(q('team-readonly')).not.toBeNull();
  });
});

describe('доска и колонки', () => {
  it('доски только этого проекта; открыта та, с которой пришли', async () => {
    await mount('board');
    expect(all('settings-pick-board').map((b) => [b.textContent!.trim(), b.getAttribute('aria-pressed')])).toEqual([['Доска 70', 'false'], ['Доска 71', 'true']]);
    expect(host.querySelector<HTMLInputElement>('#bs-name')!.value).toBe('Доска 71');
    await click(all('settings-pick-board')[0]!);
    expect(host.querySelector<HTMLInputElement>('#bs-name')!.value).toBe('Доска 70');
  });

  it('название, шаг пути, предел и порядок сохраняются', async () => {
    await mount('board');
    await set(all('column-name')[1] as HTMLInputElement, 'Делаем', 'blur');
    await chooseOption(all('column-stage')[1] as HTMLButtonElement, 'На проверке');
    await flush();
    await set(all('column-limit')[1] as HTMLInputElement, '4', 'blur');
    await set(all('column-limit')[2] as HTMLInputElement, '0', 'blur');
    expect(m.boards.patchColumn.mock.calls).toEqual([[2, { name: 'Делаем' }], [2, { stage: 'review' }], [2, { wipLimit: 4 }]]);
    expect(m.fail).toHaveBeenCalledWith('Предел — целое число задач');
    await click(all('column-up')[2]!);
    expect(m.boards.reorderColumns).toHaveBeenCalledWith(71, [1, 3, 2]);
  });

  it('набираемый предел не стирается ответом на соседнюю правку', async () => {
    let finish = (): void => {};
    m.boards.patchColumn.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await mount('board');
    await set(all('column-name')[1] as HTMLInputElement, 'Делаем', 'blur');
    const limit = all('column-limit')[1] as HTMLInputElement;
    limit.value = '4';
    limit.dispatchEvent(new Event('input'));
    finish();
    state.boards = [board(71, { columns: [col(1, 'Бэклог', 'backlog'), col(2, 'Делаем'), col(3, 'Готово', 'done')] })];
    await flush();
    expect(limit.value).toBe('4');
  });

  it('колонку с задачами не удалить, пока не сказано, куда их перенести', async () => {
    m.boards.deleteColumn.mockResolvedValue({ moved: 2 });
    await mount('board');
    expect(all('column-count').map((c) => c.textContent!.replace('карт.', '').trim())).toEqual(['0', '2', '0']);
    await click(all('column-remove')[1]!);
    expect(m.boards.deleteColumn).not.toHaveBeenCalled();
    await chooseOption(q<HTMLButtonElement>('column-move-to')!, 'Готово');
    await click(q('column-move-run'));
    expect(m.boards.deleteColumn).toHaveBeenCalledWith(71, 2, 3);
    expect(changed).toHaveBeenLastCalledWith(true);
  });

  it('число карточек неизвестно — тоже спрашиваем, а не считаем колонку пустой', async () => {
    m.boards.cards.mockRejectedValue(new Error('503'));
    await mount('board');
    expect(all('column-count')[0]!.textContent).toContain('—');
    await click(all('column-remove')[0]!);
    expect(q('column-move')).not.toBeNull();
    expect(m.confirm).not.toHaveBeenCalled();
  });

  it('при просмотре «Мои» числа карточек нет: чужие задачи в него не попали бы', async () => {
    setTaskViewScope({ mode: 'mine' });
    await mount('board');
    expect(all('column-count')[0]!.textContent).toContain('—');
    await click(all('column-remove')[0]!);
    expect(q('column-move')).not.toBeNull();
  });

  it('чужую доску не меняют', async () => {
    await mount('board', { boards: [board(70, { canManage: false })] });
    expect(q('column-remove')).toBeNull();
    expect((q('column-name') as HTMLInputElement).disabled).toBe(true);
    expect(host.querySelector('#bs-name')).toBeNull();
  });

  it('предупреждает, когда название колонки спорит с её значением, и даёт исправить в один клик (#408)', async () => {
    await mount('board', {
      boards: [board(71, {
        columns: [
          col(1, 'Бэклог', 'backlog'),
          col(2, 'Дизайн', 'active'),
          col(3, 'Готово', 'active'),
        ],
      })],
    });
    const warnings = all('column-stage-warning');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.textContent).toContain('Название похоже на «Готово», а значение колонки — «В работе»');

    // Предупреждение появляется на лету при наборе нового названия
    const designInput = all('column-name')[1] as HTMLInputElement;
    designInput.value = 'На проверке';
    designInput.dispatchEvent(new Event('input'));
    await flush();
    expect(all('column-stage-warning')).toHaveLength(2);

    // Исправление в один клик отправляет patchColumn со стадией из подсказки,
    // даже если прямо перед щелчком blur отправил переименование и оно ещё идёт.
    let finishRename = (): void => {};
    m.boards.patchColumn.mockImplementationOnce(() => new Promise<void>((resolve) => { finishRename = resolve; }));
    designInput.dispatchEvent(new Event('blur'));
    await nextTick();
    const fixFirst = all('column-stage-fix')[0] as HTMLButtonElement;
    expect(fixFirst.disabled).toBe(false);
    fixFirst.click();
    finishRename();
    await flush();
    expect(m.boards.patchColumn.mock.calls).toEqual([
      [2, { name: 'На проверке' }],
      [2, { stage: 'review' }],
    ]);

    await click(all('column-stage-fix')[0]!);
    expect(m.boards.patchColumn).toHaveBeenLastCalledWith(3, { stage: 'done' });
  });

  it('в режиме только чтения предупреждение видно, но кнопки исправления нет (#408)', async () => {
    await mount('board', {
      boards: [board(71, {
        canManage: false,
        columns: [col(1, 'Готово', 'active')],
      })],
    });
    expect(all('column-stage-warning')).toHaveLength(1);
    expect(q('column-stage-fix')).toBeNull();
  });
});

describe('остальные разделы', () => {
  it('автоматизация: правила доски — всем, кто её ведёт, правила проекта — администратору', async () => {
    await mount('automation');
    expect(q('ba-auto-archive-toggle')).not.toBeNull();
    expect(q('ba-project')).toBeNull();
    expect(q('settings-project-rules')!.textContent).not.toContain('[ПРАВИЛА ПРОЕКТА]');
    app!.unmount(); host.remove();
    currentUser.value = { id: 1, role: 'admin', isStaff: true } as never;
    await mount('automation');
    expect(q('settings-project-rules')!.textContent).toContain('[ПРАВИЛА ПРОЕКТА]');
  });

  it('разбор: дежурные проекта', async () => {
    await mount('intake');
    expect(m.devIntake.getDuty).toHaveBeenCalledWith(7);
    expect(q('duty-save')).not.toBeNull();
  });

  it('архив: вернуть доску, убрать проект; с задачами удаления нет', async () => {
    await mount('archive', { boards: [board(70), board(71, { closedAt: '2026-10-21' })] });
    await click(q('settings-unarchive'));
    expect(unarchive).toHaveBeenCalledWith([71]);
    await click(q('settings-archive-run'));
    expect(manage).toHaveBeenCalledWith('archive', 7);
    expect(q('settings-remove')).toBeNull();
  });
});
