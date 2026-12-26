// @vitest-environment happy-dom
// Релиз продукта на экранах (GitLab #386): доли, состав, карточка задачи и «ничего нового» у обычной доски.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App, type Component } from 'vue';
import { chooseOption, selectText } from './dev-select.test-helper';
import type { Board } from '../api';
import type { ProductRelease, ReleaseCard } from '../api/dev-product-releases';

const m = vi.hoisted(() => ({
  ofBoard: vi.fn(), tasksOf: vi.fn(), save: vi.fn(), start: vi.fn(), users: vi.fn(), candidates: vi.fn(), ofTask: vi.fn(), setTasks: vi.fn(), updateBoard: vi.fn(), ok: vi.fn(), fail: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  devProductReleases: { ofBoard: m.ofBoard, tasksOf: m.tasksOf, save: m.save, start: m.start, candidates: m.candidates, ofTask: m.ofTask, setTasks: m.setTasks },
  boards: { update: m.updateBoard }, users: m.users,
} }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: m.ok, error: m.fail } }));
vi.mock('@/components/ui/popover', () => {
  const pass = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  return { Popover: pass, PopoverContent: pass, PopoverTrigger: pass };
});

import DevReleaseCard from './DevReleaseCard.vue';
import DevTaskReleaseField from './DevTaskReleaseField.vue';
import { doneText, releaseOption, releasesOfProject, releaseSubtitle, showsShares, startChecks } from './product-release';

const head = { id: 3, boardId: 10, name: 'Осенний выпуск', version: '1.4', endsOn: '2026-12-30', closedAt: null, productId: 1, productName: 'Портал' };
const share = (projectId: number | null, projectName: string | null, total: number, closed: number) =>
  ({ projectId, projectName, total, closed, percent: total ? Math.floor(closed / total * 100) : 0 });
const release = (projects = [share(1, 'Портал', 4, 1), share(2, 'Мобильное приложение', 6, 3)]): ProductRelease =>
  ({ ...head, total: 10, closed: 4, percent: 40, projects });
/** Карточка запущенного релиза, у которого заполнено всё. */
const card = (over: Partial<ReleaseCard> = {}): ReleaseCard => ({
  ...release(), state: 'active', why: 'Вход без пароля', audience: 'Сотрудники заказчика', success: 'Обращений о входе вдвое меньше',
  owner: { id: 7, name: 'Анна Пример', active: true }, startedAt: '2026-12-01T09:00:00Z', releasedAt: null, missing: [],
  changes: { planned: 9, added: 3, removed: 2 }, forecast: null, canRun: true, ...over,
});
const draft = (over: Partial<ReleaseCard> = {}): ReleaseCard => card({
  state: 'draft', startedAt: null, changes: null, why: null, owner: null,
  missing: [{ key: 'why', text: '«Зачем»' }, { key: 'owner', text: 'ответственный' }], ...over,
});
const board = (over: Partial<Board> = {}): Board => ({
  id: 10, projectId: 1, projectName: 'Портал', name: 'Осенний выпуск', kind: 'milestones', startsOn: null, endsOn: '2026-12-30',
  goal: null, moveOnStatus: true, position: 0, closedAt: null, cardCount: 0, columns: [], release: { id: 3, version: '1.4' }, projectIsProduct: true, ...over,
} as Board);

const fill = (name: string, value: string): void => {
  const input = $<HTMLInputElement>(name)!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
let app: App | null = null;
let host: HTMLElement;
const $ = <T extends HTMLElement = HTMLElement>(name: string): T | null => host.querySelector<T>(`[data-test="${name}"]`);
const settle = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) { await Promise.resolve(); await nextTick(); } };
async function mount(component: Component, props: Record<string, unknown>): Promise<void> {
  app = createApp({ render: () => h(component, props) });
  app.mount(host);
  await settle();
}
beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset().mockResolvedValue({});
  m.users.mockResolvedValue([]);
  m.tasksOf.mockResolvedValue({ tasks: [], gone: [] });
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(() => { app?.unmount(); app = null; host.remove(); vi.useRealTimers(); });

describe('подписи', () => {
  it('доли показываются, только когда в релизе есть что-то кроме самого продукта', () => {
    expect(showsShares(release())).toBe(true);
    expect(showsShares(release([share(1, 'Портал', 4, 1)]))).toBe(false);
    expect(doneText(share(1, 'Портал', 0, 0))).toBe('задач нет');
    expect(releaseOption(head)).toContain('Осенний выпуск · 1.4 · до');
  });
  it('проекту достаются релизы, где есть его задачи; закрытые не показываются', () => {
    const list = [release(), { ...release(), id: 4, closedAt: '2026-12-01T00:00:00Z' }];
    expect(releasesOfProject(list, 2).map((r) => r.id)).toEqual([3]);
    expect(releasesOfProject(list, 1).map((r) => r.id)).toEqual([3]);
    expect(releasesOfProject(list, 9)).toEqual([]);
  });
});

describe('DevReleaseCard', () => {
  it('релиз из двух проектов показывает долю готовности по каждому', async () => {
    m.ofBoard.mockResolvedValue({ release: card() });
    m.tasksOf.mockRejectedValue(new Error('Нет связи'));
    await mount(DevReleaseCard, { board: board(), cards: [] });
    expect($('release-summary')?.textContent).toContain('4 из 10 · 40%');
    expect($('release-share-1')?.textContent).toContain('1 из 4 · 25%');
    expect($('release-share-2')?.textContent).toContain('Мобильное приложение');
    expect($('release-share-2')?.textContent).toContain('3 из 6 · 50%');
    expect(host.textContent).toContain('по доступным вам задачам');
  });

  it('у доски вех обычного проекта нет ни строки и ни одного запроса', async () => {
    await mount(DevReleaseCard, { board: board({ release: null, projectIsProduct: false }), cards: [] });
    expect(host.textContent).toBe('');
    expect(m.ofBoard).not.toHaveBeenCalled();
  });

  it('продукт из одного проекта — без блока «По проектам»', async () => {
    m.ofBoard.mockResolvedValue({ release: card({ projects: [share(1, 'Портал', 4, 1)] }) });
    await mount(DevReleaseCard, { board: board(), cards: [] });
    expect($('release-shares')).toBeNull();
  });

  it('доска вех продукта становится релизом: версия и срок уходят одним запросом', async () => {
    const changed = vi.fn();
    await mount(DevReleaseCard, { board: board({ release: null }), cards: [], onChanged: changed });
    $('release-make')!.click();
    await settle();
    const version = $<HTMLInputElement>('release-version')!;
    version.value = ' 2.0 ';
    version.dispatchEvent(new Event('input'));
    const due = $<HTMLInputElement>('release-due')!;
    due.value = '2027-01-15';
    due.dispatchEvent(new Event('input'));
    await settle();
    $('release-form')!.dispatchEvent(new Event('submit'));
    await settle();
    expect(m.save).toHaveBeenCalledExactlyOnceWith(10, { version: '2.0', endsOn: '2027-01-15' });
    expect(m.updateBoard).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('отказ сервера оставляет форму открытой; очищенный срок уходит как null', async () => {
    m.ofBoard.mockResolvedValue({ release: card() });
    const changed = vi.fn();
    await mount(DevReleaseCard, { board: board(), cards: [], onChanged: changed });
    $('release-edit')!.click();
    await settle();
    const due = $<HTMLInputElement>('release-due')!;
    due.value = '';
    due.dispatchEvent(new Event('input'));
    await settle();
    m.save.mockRejectedValueOnce(new Error('Срок релиза не может быть раньше его начала'));
    $('release-form')!.dispatchEvent(new Event('submit'));
    await settle();
    expect(m.save).toHaveBeenCalledWith(10, { version: '1.4', endsOn: null });
    expect(m.fail).toHaveBeenCalledWith('Срок релиза не может быть раньше его начала');
    expect($('release-form')).not.toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it('закрытый релиз только показывает; кому сервер не разрешил — версию не меняет', async () => {
    m.ofBoard.mockResolvedValue({ release: card() });
    const current = ref(board({ closedAt: '2026-12-12T00:00:00Z' }));
    app = createApp({ render: () => h(DevReleaseCard, { board: current.value, cards: [] }) });
    app.mount(host);
    await settle();
    expect($('release-add-task')).toBeNull();
    expect($('release-edit')).toBeNull();
    m.ofBoard.mockResolvedValue({ release: card({ canRun: false }) });
    current.value = board({ canManage: false });
    await settle();
    expect($('release-edit')).toBeNull();
    expect($('release-add-task')).not.toBeNull();
  });

  it('задача другого проекта находится поиском и попадает в релиз, доли перечитываются', async () => {
    vi.useFakeTimers();
    m.ofBoard.mockResolvedValue({ release: card() });
    m.candidates.mockResolvedValue({ items: [{ id: 77, seq: null, title: 'Экран входа', statusName: 'Новая', projectName: 'Мобильное приложение', taskKey: null }] });
    await mount(DevReleaseCard, { board: board(), cards: [] });
    const query = $<HTMLInputElement>('release-add-query')!;
    query.value = 'вход';
    query.dispatchEvent(new Event('input'));
    await settle();
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    expect(m.candidates).toHaveBeenCalledWith(3, 'вход');
    expect($('release-add-77')?.textContent).toContain('Мобильное приложение');
    // Релиз идёт: без причины добавить нельзя.
    expect($<HTMLButtonElement>('release-add-77')!.disabled).toBe(true);
    fill('release-add-reason', ' Ломает вход ');
    await settle();
    $('release-add-77')!.click();
    await settle();
    expect(m.setTasks).toHaveBeenCalledWith([77], 3, { fromCard: true, reason: 'Ломает вход' });
    expect(m.ofBoard).toHaveBeenCalledTimes(2);
  });

  it('отказ сервера показан как есть, задача остаётся в списке', async () => {
    vi.useFakeTimers();
    m.ofBoard.mockResolvedValue({ release: card() });
    m.candidates.mockResolvedValue({ items: [{ id: 77, seq: null, title: 'Экран входа', statusName: null, projectName: 'П', taskKey: null }] });
    m.setTasks.mockRejectedValue(new Error('Задача «Экран входа» уже в другом релизе'));
    await mount(DevReleaseCard, { board: board(), cards: [] });
    const query = $<HTMLInputElement>('release-add-query')!;
    query.value = 'вход';
    query.dispatchEvent(new Event('input'));
    await settle();
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    fill('release-add-reason', 'Срочно');
    await settle();
    $('release-add-77')!.click();
    await settle();
    expect(m.fail).toHaveBeenCalledWith('Задача «Экран входа» уже в другом релизе');
    expect($('release-add-77')).not.toBeNull();
  });
});

describe('паспорт и запуск релиза', () => {
  it('в работе: бизнес-задача, ответственный, даты и изменения после старта', async () => {
    m.ofBoard.mockResolvedValue({ release: card() });
    await mount(DevReleaseCard, { board: board(), cards: [] });
    expect($('release-state')?.textContent).toBe('в работе');
    expect($('release-subtitle')?.textContent).toContain('ведёт Анна Пример');
    expect($('release-business')?.textContent).toContain('Обращений о входе вдвое меньше');
    expect($('release-start')).toBeNull();
    expect(host.textContent).toContain('по доступным вам задачам');
  });

  it('подписи: выпущенный, без изменений, срок прошёл', () => {
    expect(releaseSubtitle(card({ state: 'released', releasedAt: '2026-12-10T09:00:00Z' }))).toContain('выпущен');
    expect(releaseSubtitle(draft({ endsOn: null }))).toBe('Релиз продукта Портал · без срока · без ответственного');
    const checks = startChecks(draft({ total: 0, endsOn: '2026-12-01' }), '2026-12-13');
    expect(checks.map((c) => [c.key, c.state])).toEqual([
      ['business', 'missing'], ['version', 'ok'], ['owner', 'missing'], ['product', 'ok'], ['tasks', 'note'], ['late', 'note'],
    ]);
  });

  it('черновик не запустить, пока не заполнено обязательное: «Заполнить» открывает форму', async () => {
    m.ofBoard.mockResolvedValue({ release: draft() });
    await mount(DevReleaseCard, { board: board(), cards: [] });
    expect($('release-missing')?.textContent).toContain('«Зачем», ответственный');
    $('release-start')!.click();
    await settle();
    expect($<HTMLButtonElement>('release-start-confirm')!.disabled).toBe(true);
    expect($('release-check-business')?.textContent).toContain('заполните');
    $('release-start-fill')!.click();
    await settle();
    expect($('release-form')).not.toBeNull();
    expect(m.start).not.toHaveBeenCalled();
  });

  it('запуск: одно нажатие — один запрос, карточка показывает ответ сервера', async () => {
    m.ofBoard.mockResolvedValue({ release: draft({ state: 'planned', missing: [], why: 'Вход' }) });
    let answer: (v: unknown) => void = () => undefined;
    m.start.mockReturnValue(new Promise((done) => { answer = done; }));
    const changed = vi.fn();
    await mount(DevReleaseCard, { board: board(), cards: [], onChanged: changed });
    $('release-start')!.click();
    await settle();
    $('release-start-confirm')!.click();
    $('release-start-confirm')!.click();
    await settle();
    expect(m.start).toHaveBeenCalledExactlyOnceWith(10);
    answer({ release: card({ changes: { planned: 10, added: 0, removed: 0 } }) });
    await settle();
    expect($('release-state')?.textContent).toBe('в работе');
    expect($('release-changes')?.textContent).toContain('состав не менялся');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('отказ в запуске показан словами сервера, карточка перечитана', async () => {
    m.ofBoard.mockResolvedValue({ release: draft({ state: 'planned', missing: [] }) });
    m.start.mockRejectedValue(new Error('Релиз уже закрыт'));
    await mount(DevReleaseCard, { board: board(), cards: [] });
    $('release-start')!.click();
    await settle();
    $('release-start-confirm')!.click();
    await settle();
    expect(m.fail).toHaveBeenCalledWith('Релиз уже закрыт');
    expect(m.ofBoard).toHaveBeenCalledTimes(2);
  });

  it('кто доской не управляет, паспорт видит, но не меняет и не запускает', async () => {
    m.ofBoard.mockResolvedValue({ release: draft({ canRun: false }) });
    await mount(DevReleaseCard, { board: board({ canManage: false }), cards: [] });
    expect($('release-business')?.textContent).toContain('не заполнено');
    for (const name of ['release-start', 'release-edit', 'release-missing']) expect($(name)).toBeNull();
  });

  it('ответственный без права на доску правит и запускает, но релиз не передаёт', async () => {
    m.ofBoard.mockResolvedValue({ release: draft({ owner: { id: 7, name: 'Анна Пример', active: true } }) });
    await mount(DevReleaseCard, { board: board({ canManage: false }), cards: [] });
    expect($('release-start')).not.toBeNull();
    $('release-edit')!.click();
    await settle();
    expect($('release-owner')).toBeNull();
    expect($('release-owner-fixed')?.textContent).toBe('Анна Пример');
    expect(m.users).not.toHaveBeenCalled();
    $('release-form')!.dispatchEvent(new Event('submit'));
    await settle();
    expect(m.save).toHaveBeenCalledExactlyOnceWith(10, { version: '1.4' });
  });

  it('форма отправляет только изменённое; цель доски подставлена в пустое «Зачем»', async () => {
    m.ofBoard.mockResolvedValue({ release: draft() });
    await mount(DevReleaseCard, { board: board({ goal: 'Войти без пароля' }), cards: [] });
    $('release-edit')!.click();
    await settle();
    expect($<HTMLTextAreaElement>('release-why')!.value).toBe('Войти без пароля');
    const audience = $<HTMLTextAreaElement>('release-audience')!;
    audience.value = ' Все сотрудники ';
    audience.dispatchEvent(new Event('input'));
    await settle();
    $('release-form')!.dispatchEvent(new Event('submit'));
    await settle();
    expect(m.save).toHaveBeenCalledExactlyOnceWith(10, { version: '1.4', why: 'Войти без пароля', audience: 'Все сотрудники' });
  });

  it('ответственный ушёл из компании: у запущенного релиза это видно', async () => {
    m.ofBoard.mockResolvedValue({ release: card({ owner: { id: 7, name: 'Анна Пример', active: false }, missing: [{ key: 'owner', text: 'ответственный' }] }) });
    await mount(DevReleaseCard, { board: board(), cards: [] });
    expect($('release-missing')?.textContent).toContain('Не хватает: ответственный');
    $('release-edit')!.click();
    await settle();
    expect($('release-form')?.textContent).toContain('Анна Пример больше не работает');
  });
});

describe('DevTaskReleaseField', () => {
  it('нет релиза и выбирать не из чего — строки нет', async () => {
    m.ofTask.mockResolvedValue({ release: null, choices: [], canChange: true });
    await mount(DevTaskReleaseField, { recordId: 5 });
    expect(host.textContent).toBe('');
  });

  it('выбор другого релиза — явный перенос; при отказе возвращается прежний', async () => {
    const nextRelease = { ...head, id: 4, name: 'Зимний выпуск' };
    m.ofTask.mockResolvedValue({ release: { ...head, viaBoard: false }, choices: [head, nextRelease], canChange: true });
    const changed = vi.fn();
    await mount(DevTaskReleaseField, { recordId: 5, onChanged: changed });
    expect(selectText('product-release-select')).toBe(releaseOption(head));
    await chooseOption('product-release-select', releaseOption(nextRelease));
    await settle();
    expect(m.setTasks).toHaveBeenCalledWith([5], 4, { move: true });
    expect(changed).toHaveBeenCalledTimes(1);

    m.setTasks.mockRejectedValue(new Error('нельзя'));
    await chooseOption('product-release-select', 'Не выбран');
    await settle();
    expect(m.setTasks).toHaveBeenLastCalledWith([5], null, { move: true });
    expect(selectText('product-release-select')).toBe(releaseOption(head));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('задача с доски релиза и задача без права правки — только текст', async () => {
    m.ofTask.mockResolvedValue({ release: { ...head, viaBoard: true }, choices: [head], canChange: true });
    await mount(DevTaskReleaseField, { recordId: 5 });
    expect($('product-release-select')).toBeNull();
    expect($('product-release-text')?.textContent).toContain('Осенний выпуск');
  });
});
