// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { BacklogData, BacklogItem, Board } from '../api';

const m = vi.hoisted(() => ({
  list: vi.fn(), archived: vi.fn(), reorder: vi.fn(), archive: vi.fn(), restore: vi.fn(), returnToIntake: vi.fn(),
  setTasks: vi.fn(), updateRecord: vi.fn(), setEstimate: vi.fn(), quickCard: vi.fn(), createBoard: vi.fn(), move: vi.fn(),
  assign: vi.fn(), remove: vi.fn(), start: vi.fn(), createSprint: vi.fn(), sprintList: vi.fn(), updateSprint: vi.fn(),
  success: vi.fn(), error: vi.fn(), confirm: vi.fn(), prompt: vi.fn(),
}));
vi.mock('../api', () => ({
  api: {
    devBacklog: { list: m.list, archived: m.archived, reorder: m.reorder, archive: m.archive, restore: m.restore, returnToIntake: m.returnToIntake },
    devSprints: { assignRecords: m.assign, removeRecords: m.remove, start: m.start, create: m.createSprint, list: m.sprintList, update: m.updateSprint },
    devProductReleases: { setTasks: m.setTasks },
    boards: { setEstimate: m.setEstimate, quickCard: m.quickCard, create: m.createBoard, move: m.move },
    updateRecord: m.updateRecord,
    recordLinks: () => Promise.resolve([]), recordPage: () => Promise.resolve({ content: '<p>Шаги</p>' }), record: () => Promise.resolve({ data: {} }),
  },
}));
vi.mock('../ui-prefs', () => ({ saveUiPrefs: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: m.success, error: m.error } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: m.confirm }));
vi.mock('@/lib/confirm-dialog', () => ({ openPromptDialog: m.prompt }));
vi.mock('../records/RecordHistory.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordLinks.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/dialog', () => {
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  const Dialog = defineComponent({ props: { open: Boolean }, setup: (p, { slots }) => () => (p.open ? h('div', { 'data-test': 'dialog' }, slots.default?.()) : null) });
  return { Dialog, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass };
});
vi.mock('@/components/ui/dropdown-menu', () => {
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  const DropdownMenuItem = defineComponent({
    props: { disabled: Boolean }, emits: ['select'],
    setup: (p, { slots, emit }) => () => h('button', { disabled: p.disabled, onClick: () => emit('select') }, slots.default?.()),
  });
  return { DropdownMenu: pass, DropdownMenuContent: pass, DropdownMenuTrigger: pass, DropdownMenuSeparator: pass, DropdownMenuItem };
});

import { chooseOption, selectText } from './dev-select.test-helper';
import DevBacklogView from './DevBacklogView.vue';

const column = { name: 'Бэклог', color: null, position: 0, statusKey: 'new', stage: 'backlog', wipLimit: null, wipMinutes: null };
const board = (id: number, kind: string): Board => ({
  id, projectId: 7, projectName: 'Team ERP', name: `Доска ${id}`, kind, startsOn: null, endsOn: null, goal: null, moveOnStatus: true,
  position: 0, closedAt: null, cardCount: 0, columns: [{ ...column, id: id * 10 }],
} as Board);
const item = (id: number, over: Partial<BacklogItem> = {}): BacklogItem => ({
  id, title: `Задача ${id}`, authorName: 'Анна К.', authorKind: 'person', triagedByName: null,
  since: '2026-12-11T09:00:00Z', updatedAt: '2026-12-11T09:00:00Z', estimate: 3, severity: null, component: null, labels: [],
  milestoneId: 50, parentId: null, sprintId: null, boardId: 1, hasDescription: true, hasAcceptance: true, blockers: 0, canChange: true, ...over,
});
const data = (over: Partial<BacklogData> = {}): BacklogData => ({
  projectId: 7, taskKey: 'ERP', total: 4, limit: 1000,
  items: [item(1), item(2), item(3, { milestoneId: null, estimate: null }), item(4, { sprintId: 25 })],
  milestones: [{ id: 50, title: 'Долги', dueAt: null, openTasks: 2, openPoints: 6, unestimated: 0 }],
  sprints: [{ id: 25, source: 'sprint', boardId: 1, name: 'Спринт 25', state: 'planned', startsOn: null, endsOn: null, tasks: 1, points: 3, donePoints: 0, doneTasks: 0 }],
  velocity: { points: 34, sprints: 5, perDay: 2 }, ...over,
});

let app: App | null = null;
let root: HTMLElement;
const changed = vi.fn();
const $ = <T extends HTMLElement = HTMLElement>(name: string): T | null => root.querySelector<T>(`[data-test="${name}"]`);
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); await nextTick(); } };
async function click(name: string): Promise<void> {
  const el = $(name);
  if (!el) throw new Error(`нет ${name}`);
  el.click();
  await settle();
}
async function mount(next: BacklogData = data(), boards: Board[] = [board(1, 'standard'), board(2, 'milestones')]): Promise<void> {
  m.list.mockResolvedValue(next);
  root = document.body.appendChild(document.createElement('div'));
  app = createApp(DevBacklogView, { projectId: 7, projectName: 'Team ERP', boards, onChanged: changed });
  app.mount(root);
  await settle();
}

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset().mockResolvedValue({ ok: true });
  m.confirm.mockResolvedValue(true);
  changed.mockReset();
});
afterEach(() => { app?.unmount(); root?.remove(); });

describe('экран «Бэклог» (GitLab #380)', () => {
  it('очередь по вехам, набранное в спринт — отдельно', async () => {
    await mount();
    expect($('backlog-subtitle')?.textContent).toContain('3 задачи · 6 очков · 1 без оценки');
    expect($('backlog-group-m50')?.querySelectorAll('article')).toHaveLength(2);
    expect($('backlog-group-none')?.textContent).toContain('Задача 3');
    expect($('backlog-sprint-25')?.textContent).toContain('набрано 3 из ~34 очков');
    expect($('backlog-sprint-25')?.textContent).toContain('ERP-4');
  });

  it('главное действие: без вехи — «В веху», с вехой — «В спринт 25»', async () => {
    await mount();
    expect($('backlog-act-3')?.textContent?.trim()).toBe('В веху');
    await click('backlog-act-1');
    expect(m.assign).toHaveBeenCalledWith(1, 25, [1]);
    expect(changed).toHaveBeenCalled();
    await click('backlog-act-4');
    expect(m.remove).toHaveBeenCalledWith(1, 25, [4]);
  });

  it('веха назначается родителем задачи, новая заводится на доске вех', async () => {
    await mount();
    await click('backlog-act-3');
    await click('milestone-submit');
    expect(m.updateRecord).toHaveBeenCalledWith(3, { parentId: 50 });

    m.quickCard.mockResolvedValue({ recordId: 60 });
    await click('backlog-act-3');
    const radio = $<HTMLInputElement>('milestone-new')!;
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    await settle();
    const title = $<HTMLInputElement>('milestone-title')!;
    title.value = 'Запуск';
    title.dispatchEvent(new Event('input'));
    await settle();
    await click('milestone-submit');
    expect(m.quickCard).toHaveBeenCalledWith({ columnId: 20, title: 'Запуск', dueAt: null });
    expect(m.updateRecord).toHaveBeenLastCalledWith(3, { parentId: 60 });
  });

  it('подзадаче обычной задачи веху отсюда не меняют', async () => {
    await mount(data({ items: [item(1, { parentId: 900, milestoneId: null })] }));
    expect($<HTMLSelectElement>('backlog-f-milestone')?.disabled).toBe(true);
    expect($('backlog-parent-note')?.textContent).toContain('ERP-900');
    expect($('backlog-act-1')?.textContent?.trim()).toBe('В спринт 25');
  });

  it('отборы и честная подпись, когда показано не всё', async () => {
    await mount(data({ total: 1400 }));
    expect($('backlog-cut')?.textContent).toContain('первые 4 из 1400');
    await click('backlog-filter-no_estimate');
    expect(root.querySelectorAll('[data-test^="backlog-group-"] article')).toHaveLength(1);
  });

  it('длинная группа раскрывается по 50 строк', async () => {
    await mount(data({ items: Array.from({ length: 120 }, (_, i) => item(i + 1)), sprints: [] }));
    expect(root.querySelectorAll('article')).toHaveLength(50);
    await click('backlog-more-m50');
    expect(root.querySelectorAll('article')).toHaveLength(100);
  });

  it('«Ниже» отправляет соседей; отказ сервера возвращает порядок', async () => {
    await mount();
    m.reorder.mockRejectedValueOnce(new Error('Порядок успел измениться'));
    const down = [...root.querySelectorAll('button')].find((x) => x.textContent?.trim() === 'Ниже')!;
    down.click();
    await settle();
    expect(m.reorder).toHaveBeenCalledWith(1, { afterId: 2, beforeId: null });
    expect(m.error).toHaveBeenCalledWith('Порядок успел измениться');
    expect([...$('backlog-group-m50')!.querySelectorAll('article')].map((a) => a.getAttribute('data-test'))).toEqual(['backlog-item-1', 'backlog-item-2']);
  });

  it('пачка «В архив»: одна ошибка не отменяет остальных', async () => {
    await mount();
    await click('backlog-all-m50');
    expect($('backlog-bulk')?.textContent).toContain('Выбрано: 2');
    m.archive.mockRejectedValueOnce(new Error('нет права'));
    await click('backlog-bulk-archive');
    expect(m.archive.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    expect(m.error).toHaveBeenCalledWith('Не вышло с 1: ERP-1: нет права');
    expect(m.success).toHaveBeenCalled();
  });

  it('без согласия в архив ничего не уходит; из архива возвращают', async () => {
    await mount();
    m.confirm.mockResolvedValueOnce(false);
    await click('backlog-archive');
    expect(m.archive).not.toHaveBeenCalled();
    m.archived.mockResolvedValue({ items: [{ id: 8, title: 'Старая', archivedAt: '2026-12-01T00:00:00Z', archivedByName: 'Виктор Б.', canChange: true }] });
    await click('backlog-filter-archive');
    await click('backlog-restore-8');
    expect(m.restore).toHaveBeenCalledWith(8);
  });

  it('«Вернуть в Разбор»: отмена — ничего, причина — уходит с задачей', async () => {
    await mount();
    m.prompt.mockResolvedValueOnce(null);
    await click('backlog-return');
    expect(m.returnToIntake).not.toHaveBeenCalled();
    m.prompt.mockResolvedValueOnce('нет шагов');
    await click('backlog-return');
    expect(m.returnToIntake).toHaveBeenCalledWith(1, 'нет шагов');
  });

  it('оценка и критерий приёмки пишутся готовыми операциями', async () => {
    await mount(data({ items: [item(1, { hasAcceptance: false })] }));
    const est = $<HTMLInputElement>('backlog-f-estimate')!;
    est.value = '5';
    est.dispatchEvent(new Event('change'));
    await settle();
    expect(m.setEstimate).toHaveBeenCalledWith(1, 5);
    await click('backlog-acceptance-add');
    const text = $<HTMLTextAreaElement>('backlog-acceptance')!;
    text.value = 'Вход проходит';
    text.dispatchEvent(new Event('input'));
    await settle();
    await click('backlog-acceptance-save');
    expect(m.updateRecord).toHaveBeenCalledWith(1, { data: { acceptance: 'Вход проходит' } });
  });

  it('в доску-спринт прежнего образца берут переносом карточки', async () => {
    const s = data().sprints[0]!;
    await mount(data({ sprints: [{ ...s, source: 'board', id: 3, boardId: 3, name: 'Рывок' }] }), [board(1, 'standard'), board(3, 'sprint')]);
    await click('backlog-act-1');
    expect(m.move).toHaveBeenCalledWith(1, 30, undefined, 1, undefined);
  });

  it('запуск без цели и ёмкости сначала просит их заполнить, с ними — спрашивает и запускает', async () => {
    const full = { id: 25, name: 'Спринт 25', goal: '', startsOn: '2026-12-07', endsOn: '2026-12-18', capacity: null, state: 'planned' };
    m.sprintList.mockResolvedValueOnce([full]);
    m.confirm.mockResolvedValue(true);
    await mount(data());
    await click('backlog-start-25');
    expect(m.confirm).not.toHaveBeenCalled();
    expect($<HTMLButtonElement>('sprint-create-submit')!.disabled).toBe(true);
    for (const [key, value] of [['goal', 'Вход по ключу'], ['capacity', '40']] as const) {
      const input = $<HTMLInputElement>(`sprint-create-${key}`)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }
    await settle();
    await click('sprint-create-submit');
    expect(m.updateSprint).toHaveBeenCalledWith(1, 25, {
      name: 'Спринт 25', goal: 'Вход по ключу', startsOn: '2026-12-07', endsOn: '2026-12-18', capacity: 40,
    });
    expect(m.start).toHaveBeenCalledWith(1, 25);
    expect($('sprint-create-submit')).toBeNull();

    m.start.mockClear();
    m.sprintList.mockResolvedValueOnce([{ ...full, goal: 'Вход по ключу', capacity: 40 }]);
    await click('backlog-start-25');
    expect(m.confirm).toHaveBeenCalledTimes(1);
    expect(m.start).toHaveBeenCalledWith(1, 25);
  });

  it('нет открытого спринта — предлагаем создать', async () => {
    await mount(data({ sprints: [], items: [item(1)] }));
    await click('backlog-act-1');
    const title = $<HTMLInputElement>('create-title')!;
    title.value = 'Спринт 26';
    title.dispatchEvent(new Event('input'));
    await settle();
    await click('create-submit');
    expect(m.createSprint).toHaveBeenCalledWith(1, { name: 'Спринт 26', startsOn: null, endsOn: null });
  });
});

describe('релиз продукта в «Бэклоге» (GitLab #386)', () => {
  const autumn = { id: 3, boardId: 70, name: 'Осенний выпуск', version: null, endsOn: null, closedAt: null, productId: 1, productName: 'Портал' };
  const choose = async (name: string): Promise<void> => {
    const radio = $<HTMLInputElement>(name)!;
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    await settle();
  };
  it('задача уходит в релиз из окна «В веху»: веха и проект задачи не меняются', async () => {
    await mount(data({ releases: [autumn] }));
    await click('backlog-act-3');
    expect($('milestone-releases')?.textContent).toContain('Портал');
    await choose('release-3');
    await click('milestone-submit');
    expect(m.setTasks).toHaveBeenCalledWith([3], 3, { move: true });
    expect(m.updateRecord).not.toHaveBeenCalled();
  });
  it('в боковой панели релиз меняют и снимают; с доски релиза — нельзя', async () => {
    await mount(data({ releases: [autumn], items: [item(1, { release: { ...autumn, viaBoard: false } }), item(2, { release: { ...autumn, viaBoard: true } })] }));
    expect(selectText('backlog-f-release')).toContain(autumn.name);
    await chooseOption('backlog-f-release', 'Не выбран');
    await settle();
    expect(m.setTasks).toHaveBeenCalledWith([1], null, { move: true });
  });
  it('у проекта без продукта — ни строки, ни группы в окне', async () => {
    await mount();
    expect($('backlog-f-release')).toBeNull();
    await click('backlog-act-3');
    expect($('milestone-releases')).toBeNull();
  });
});

describe('быстрая оценка бэклога списком и пачкой (GitLab #442)', () => {
  it('выбирает несколько задач и ставит оценку всем сразу, одна ошибка не отменяет остальных', async () => {
    await mount();
    await click('backlog-all-m50');
    await click('backlog-bulk-estimate');
    await click('bulk-est-opt-5');
    m.setEstimate.mockRejectedValueOnce(new Error('нет доступа'));
    await click('bulk-est-submit');
    expect(m.setEstimate.mock.calls).toEqual([[1, 5], [2, 5]]);
    expect(m.error).toHaveBeenCalledWith('Не вышло с 1: ERP-1: нет доступа');
    expect(m.success).toHaveBeenCalled();
    expect($('backlog-bulk')).toBeNull();
  });

  it('пачка позволяет снять оценку со всех выбранных задач', async () => {
    await mount();
    await click('backlog-all-m50');
    await click('backlog-bulk-estimate');
    await click('bulk-est-clear');
    await click('bulk-est-submit');
    expect(m.setEstimate.mock.calls).toEqual([[1, null], [2, null]]);
  });

  it('режим быстрой оценки в отборе «Без оценки» ставит оценку с клавиатуры и переходит к следующей задаче', async () => {
    const unestimated = [
      item(10, { estimate: null }),
      item(11, { estimate: null }),
      item(12, { estimate: null }),
    ];
    await mount(data({ items: unestimated, sprints: [] }));
    await click('backlog-filter-no_estimate');
    expect(root.querySelectorAll('[data-test^="backlog-group-"] article')).toHaveLength(3);

    await click('backlog-quick-estimate');
    expect($('backlog-estimate-bar')).not.toBeNull();
    expect($('quick-estimate-current')?.textContent).toContain('ERP-10');

    // Клавиша 3 ставит 3 очка задаче 10 и сразу переводит выбор на задачу 11
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', cancelable: true }));
    await nextTick();
    expect($('quick-estimate-current')?.textContent).toContain('ERP-11');
    expect(m.setEstimate).toHaveBeenCalledWith(10, 3);

    // Ввод своего числа + Enter ставит оценку задаче 11 и переводит выбор на задачу 12
    const input = $<HTMLInputElement>('quick-estimate-input')!;
    input.value = '4';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    await nextTick();
    expect(m.setEstimate).toHaveBeenCalledWith(11, 4);
    expect($('quick-estimate-current')?.textContent).toContain('ERP-12');

    // Escape закрывает режим быстрой оценки
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await nextTick();
    expect($('backlog-estimate-bar')).toBeNull();
  });

  it('откатывает оптимистичную оценку при ошибке сервера и показывает ошибку', async () => {
    const listData = data({ items: [item(10, { estimate: null }), item(11, { estimate: null })], sprints: [] });
    await mount(listData);
    m.setEstimate.mockRejectedValueOnce(new Error('Сервер недоступен'));
    await click('backlog-quick-estimate');
    await click('quick-est-btn-5');
    await settle();
    expect(m.error).toHaveBeenCalledWith('ERP-10: Сервер недоступен');
    expect($('backlog-est-10')?.textContent?.trim()).toBe('—');
  });

  it('при двух быстрых ошибках подряд на одну задачу откатывает к реальному серверному null и не теряет порядок', async () => {
    const listData = data({ items: [item(10, { estimate: null }), item(11, { estimate: null })], sprints: [] });
    await mount(listData);
    let rejectFirst!: (err: Error) => void;
    m.setEstimate
      .mockImplementationOnce(() => new Promise((_res, rej) => { rejectFirst = rej; }))
      .mockRejectedValueOnce(new Error('вторая ошибка'));
    await click('backlog-quick-estimate');
    await click('quick-est-btn-3');
    // Вернулись на задачу 10 и сразу исправили на 5, пока первый запрос ещё идёт
    await click('quick-est-prev');
    await click('quick-est-btn-5');
    rejectFirst(new Error('первая ошибка'));
    await settle();
    expect($('backlog-est-10')?.textContent?.trim()).toBe('—');
  });

  it('игнорирует клавиши при repeat, в combobox/input, при canChange=false, а кириллица о/л и смена фильтра синхронны', async () => {
    const listData = data({
      items: [
        item(10, { estimate: 3, canChange: false }),
        item(11, { estimate: null }),
        item(12, { estimate: null }),
      ],
      sprints: [],
    });
    await mount(listData);
    await click('backlog-quick-estimate');
    // Задача 10 недоступна для правки — клавиша не отправляет запрос
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', cancelable: true }));
    await nextTick();
    expect(m.setEstimate).not.toHaveBeenCalled();

    // Кириллица «о» переводит на задачу 11, «л» — обратно
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'о', cancelable: true }));
    await nextTick();
    expect($('quick-estimate-current')?.textContent).toContain('ERP-11');

    // repeat для оценки игнорируется
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', repeat: true, cancelable: true }));
    await nextTick();
    expect(m.setEstimate).not.toHaveBeenCalled();

    // Нажатие внутри role="combobox" (DevSelect) не перехватывается
    const combo = document.createElement('button');
    combo.setAttribute('role', 'combobox');
    root.appendChild(combo);
    combo.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true }));
    await nextTick();
    expect(m.setEstimate).not.toHaveBeenCalled();
    combo.remove();

    // Смена фильтра на «Без оценки» синхронизирует панель и полосу
    await click('backlog-filter-no_estimate');
    expect($('quick-estimate-current')?.textContent).toContain('ERP-11');
    expect($('backlog-panel')?.textContent).toContain('ERP-11');
  });

  it('смешение шкал в массовом диалоге показывает предупреждение, валидирует 0..999 и не снимает галочки при полном сбое', async () => {
    const tshirtBoard = { ...board(3, 'standard'), estimateScale: 'tshirt' } as Board;
    await mount(
      data({ items: [item(1, { boardId: 1 }), item(2, { boardId: 3 })], sprints: [] }),
      [board(1, 'standard'), tshirtBoard],
    );
    await click('backlog-all-m50');
    await click('backlog-bulk-estimate');
    expect($('bulk-estimate-mixed')).not.toBeNull();
    const input = $<HTMLInputElement>('bulk-est-input')!;
    input.value = '1000';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect($('bulk-est-error')).not.toBeNull();
    expect($<HTMLButtonElement>('bulk-est-submit')!.disabled).toBe(true);

    input.value = '6';
    input.dispatchEvent(new Event('input'));
    await settle();
    m.setEstimate.mockRejectedValue(new Error('ошибка'));
    await click('bulk-est-submit');
    expect(m.setEstimate.mock.calls).toEqual([[1, 6], [2, 6]]);
    // При 0 успешных галочки остаются на месте, чтобы человек мог повторить
    expect($('backlog-bulk')?.textContent).toContain('Выбрано: 2');
  });

  it('#659: фильтр «Ждут клиенты» сбрасывает выделение скрытых задач и не даёт массовым действиям затронуть их', async () => {
    await mount(data({
      items: [
        item(1, { waitingTicketCount: 2 }),
        item(2, { waitingTicketCount: 0 }),
      ],
      sprints: [],
    }));

    // В отборе «Все» отмечаем обе задачи (A и B).
    await click('backlog-all-m50');
    expect($('backlog-bulk')?.textContent).toContain('Выбрано: 2');

    // Включаем «Ждут клиенты»: остаётся только задача 1, выделение сбрасывается.
    await click('backlog-filter-waiting-tickets');
    expect(root.querySelectorAll('[data-test^="backlog-group-"] article')).toHaveLength(1);
    expect($('backlog-bulk')).toBeNull();

    // Отмечаем видимую задачу 1 и архивируем — массовое действие затрагивает только её, не скрытую задачу 2.
    await click('backlog-all-m50');
    expect($('backlog-bulk')?.textContent).toContain('Выбрано: 1');
    await click('backlog-bulk-archive');
    expect(m.archive.mock.calls.map((c) => c[0])).toEqual([1]);

    // Отключение «Ждут клиенты» также сбрасывает активное выделение.
    await click('backlog-all-m50');
    expect($('backlog-bulk')?.textContent).toContain('Выбрано: 1');
    await click('backlog-filter-waiting-tickets');
    expect($('backlog-bulk')).toBeNull();
  });
});
