// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { RoadmapData } from '../api/dev-roadmap';
import { localDateInput } from './dev-dates';
import { localDayNumber, projectBar, releaseBar, shiftedDates, timeline } from './roadmap';

const mocks = vi.hoisted(() => ({
  list: vi.fn(), workload: vi.fn(), saveGoal: vi.fn(), updateRecord: vi.fn(), confirm: vi.fn(),
}));
vi.mock('../api', () => ({
  api: {
    devRoadmap: { list: mocks.list, saveGoal: mocks.saveGoal },
    devForecast: { workload: mocks.workload },
    updateRecord: mocks.updateRecord,
  },
}));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirm }));

import DevRoadmap from './DevRoadmap.vue';
import { chooseOption } from './dev-select.test-helper';

function sample(): RoadmapData {
  const now = new Date();
  const day = (delta: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + delta, 12).toISOString();
  return {
    projects: [{
      id: 1, title: 'Запуск', startAt: day(-1), dueAt: day(12), health: 'at_risk',
      summary: 'Ждём ответ', publishedAt: day(-1), done: false, cancelled: false, canEdit: true,
    }],
    milestones: [{ id: 2, projectId: 1, title: 'Проверка', dueAt: day(7), done: false, completed: 2, total: 3, percent: 66 }],
    links: [{ before: 2, after: 1 }], goals: [], canCreateGoal: true,
  };
}

describe('Календарь роадмапа', () => {
  it('строит шкалу через Новый год и учитывает високосный февраль', () => {
    const months = timeline(new Date(2028, 0, 1), 'months');
    expect(months.ticks).toHaveLength(6);
    expect(months.ticks[0]!.label).toContain('2027');
    expect(months.ticks[2]!.width / 100 * months.days).toBeCloseTo(29);
    expect(timeline(new Date(2028, 0, 1), 'quarters').ticks[0]!.label).toBe('4 кв. 2027');
    expect(projectBar({ startAt: '2027-01-02', dueAt: '2028-01-10' }, months)?.left).toBe('0%');
    expect(projectBar({ startAt: null, dueAt: null }, months)).toBeNull();
  });
  it('переносит обе границы на календарные дни и не создаёт начало без данных', () => {
    const startAt = new Date(2028, 1, 28, 12).toISOString();
    const dueAt = new Date(2028, 1, 29, 12).toISOString();
    const shifted = shiftedDates({ startAt, dueAt }, 1)!;
    expect(localDateInput(shifted.startAt)).toBe('2028-02-29');
    expect(localDateInput(shifted.dueAt)).toBe('2028-03-01');
    expect(shiftedDates({ startAt: null, dueAt }, -1)).toEqual({ dueAt: startAt });
    expect(shiftedDates({ startAt, dueAt }, 0)).toBeNull();
  });

  it('строит полосу релиза с заливкой прогресса и выравнивает правый край по сроку (#402)', () => {
    const months = timeline(new Date(2028, 0, 1), 'months');
    const early = releaseBar({ endsOn: '2027-12-10', percent: 20 }, months);
    expect(early).not.toBeNull();
    expect(early!.style.left).toBeTruthy();
    expect(early!.style.right).toBeUndefined();
    expect(early!.percent).toBe(20);

    const mid = releaseBar({ endsOn: '2028-01-20', percent: 45.4 }, months);
    expect(mid).not.toBeNull();
    expect(mid!.style.right).toBeTruthy();
    expect(mid!.style.left).toBeUndefined();
    expect(mid!.percent).toBe(45);

    const late = releaseBar({ endsOn: '2028-05-25', percent: 130 }, months);
    expect(late).not.toBeNull();
    expect(late!.style.right).toBeTruthy();
    expect(late!.percent).toBe(100);

    expect(releaseBar({ endsOn: null, percent: 50 }, months)).toBeNull();
    expect(releaseBar({ endsOn: '2027-01-01', percent: 50 }, months)).toBeNull();
    expect(releaseBar({ endsOn: '2028-06-05', percent: 50 }, months)).toBeNull();
  });
});

let app: App;
let host: HTMLDivElement;
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}
async function mount(data = sample()) {
  mocks.list.mockResolvedValue(data);
  app = createApp(DevRoadmap);
  app.mount(host);
  await flush();
}
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  mocks.workload.mockResolvedValue({ humans: [{ userId: 5, name: 'Ольга', openCount: 2, workloadUnits: 2, capacityUnits: 8, capacity: { mode: 'tasks' } }] });
});
afterEach(() => {
  app?.unmount();
  host.remove();
});

describe('Экран роадмапа', () => {
  it('выводит шкалу, веху, апдейт, зависимость и ёмкость выбранного проекта', async () => {
    await mount();
    expect(host.querySelector('[data-test="today"]')).not.toBeNull();
    for (const value of ['Проверка', '66%', 'блокирует', 'Ждём ответ', 'Ольга', 'Под риском']) expect(host.textContent).toContain(value);
    expect(mocks.workload).toHaveBeenCalledWith({ projectId: 1 });
    const quarters = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Кварталы')!;
    quarters.click();
    await flush();
    expect(host.textContent).toContain('кв.');
  });

  it.each([
    { from: 435, labelWidth: 180, markerX: -90, expected: 69 },
    { from: 0, labelWidth: 200, markerX: 388, expected: 102 },
  ])('«Сегодня» центрирует маркер справа от названий, исходная прокрутка $from', async ({ from, labelWidth, markerX, expected }) => {
    await mount();
    const strip = host.querySelector<HTMLElement>('[data-test="timeline"]')!;
    const label = strip.querySelector('strong')!;
    const marker = strip.querySelector<HTMLElement>('[data-test="today"]')!;
    Object.defineProperties(strip, { clientWidth: { value: 332 }, scrollWidth: { value: 768 } });
    vi.spyOn(label, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 0, labelWidth, 32));
    vi.spyOn(marker, 'getBoundingClientRect').mockReturnValue(new DOMRect(markerX, 0, 0, 180));
    strip.scrollLeft = from;
    strip.scrollTop = 42;

    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Сегодня')!.click();
    await flush();
    expect(strip.scrollLeft).toBe(expected);
    expect(strip.scrollTop).toBe(42);
  });

  it('не записывает сдвиг перетаскиванием до подтверждения', async () => {
    const data = sample();
    const project = data.projects[0]!;
    await mount(data);
    const bar = host.querySelector<HTMLButtonElement>('[data-test="bar-1"]')!;
    bar.setPointerCapture = vi.fn();
    const width = timeline(new Date(), 'months').days * 4;
    vi.spyOn(bar.parentElement!, 'getBoundingClientRect').mockReturnValue({ width } as DOMRect);
    const drag = () => {
      for (const [type, x] of [['pointerdown', 10], ['pointermove', 22], ['pointerup', 22]] as const) {
        bar.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, button: 0 }));
      }
    };
    mocks.confirm.mockResolvedValueOnce(false);
    drag();
    await flush();
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.updateRecord).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce(true);
    drag();
    await flush();
    expect(mocks.updateRecord).toHaveBeenCalledWith(1, shiftedDates(project, 3));
    expect(localDayNumber(mocks.updateRecord.mock.calls[0]![1].dueAt) - localDayNumber(project.dueAt!)).toBe(3);
  });

  async function editGoal() {
    const data = sample();
    const goal = {
      id: 8, title: 'Пилот', quarter: '2027-Q2', owner: 'Ольга', ownerId: 5, revision: 3,
      health: null, state: 'active' as const, canEdit: true, percent: 0, projectIds: [1],
    };
    data.goals = [goal];
    mocks.saveGoal.mockResolvedValue({ id: goal.id });
    await mount(data);
    await chooseOption('roadmap-goal-filter', `${goal.quarter} · ${goal.title}`);
    await flush();
    expect(host.textContent).toContain('по доступным проектам');
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Изменить цель')!.click();
    await flush();
    return { data, goal };
  }

  it('передаёт в редактор цели только выбранные проекты и проверяет версию', async () => {
    await editGoal();
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await flush();
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(mocks.saveGoal).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Пилот', projectIds: [] }),
      expect.objectContaining({ id: 8, revision: 3 }),
    );
  });

  it('после конфликта 409 обновляет черновик вместе с версией', async () => {
    const { data, goal } = await editGoal();
    const title = host.querySelector<HTMLInputElement>('form input')!;
    title.value = 'Мой черновик';
    title.dispatchEvent(new Event('input'));
    mocks.saveGoal.mockRejectedValueOnce(Object.assign(new Error('Цель изменена'), { status: 409 }));
    const submit = () => host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    submit();
    await flush();
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Цель изменена');
    const fresh = { ...goal, title: 'Новый результат', revision: 4, projectIds: [] };
    mocks.list.mockResolvedValue({ ...data, goals: [fresh] });
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Обновить')!.click();
    await flush();
    expect(host.querySelector('[role=alert]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('form input')!.value).toBe(fresh.title);
    expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
    submit();
    await flush();
    expect(mocks.saveGoal).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: fresh.title, projectIds: [] }),
      expect.objectContaining({ id: 8, revision: 4 }),
    );
  });

  it('при отзыве доступа к цели закрывает форму, не превращая её в создание новой', async () => {
    const { data } = await editGoal();
    mocks.list.mockResolvedValue({ ...data, goals: [] });
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Обновить')!.click();
    await flush();
    expect(host.querySelector('form fieldset')).toBeNull();
  });

  it('скрывает недоступные изменения и создание цели', async () => {
    const data = sample();
    data.canCreateGoal = false;
    data.projects[0]!.canEdit = false;
    await mount(data);
    expect(host.querySelector('[aria-label="Новый срок"]')).toBeNull();
    expect(host.textContent).not.toContain('+ Цель');
  });
});

describe('релизы продукта в роадмапе (GitLab #386)', () => {
  const withRelease = (): RoadmapData => {
    const base = sample();
    const day = (delta: number) => { const d = new Date(); d.setDate(d.getDate() + delta); return localDateInput(d.toISOString()); };
    const share = (projectId: number, projectName: string, total: number, closed: number) =>
      ({ projectId, projectName, total, closed, percent: Math.floor(closed / total * 100) });
    return {
      ...base,
      projects: [...base.projects, { ...base.projects[0]!, id: 8, title: 'Приложение' }],
      releases: [{
        id: 3, boardId: 10, name: 'Осенний выпуск', version: '1.4', endsOn: day(5), closedAt: null, productId: 1, productName: 'Запуск',
        total: 10, closed: 4, percent: 40, projects: [share(1, 'Запуск', 4, 1), share(8, 'Приложение', 6, 3)],
      }],
    };
  };
  it('строка релиза под продуктом открывает его доску, в панели — доли проектов', async () => {
    const openBoard = vi.fn();
    mocks.list.mockResolvedValue(withRelease());
    app = createApp(DevRoadmap, { onOpenBoard: openBoard });
    app.mount(host);
    await flush();
    const row = host.querySelector('[data-test="roadmap-release-3"]')!;
    expect(row.textContent).toContain('40%');
    const bar = host.querySelector<HTMLButtonElement>('[data-test="roadmap-release-bar-3"]')!;
    expect(bar.textContent).toContain('1.4');
    expect(bar.textContent).toContain('40%');
    bar.click();
    expect(openBoard).toHaveBeenCalledWith(10);
    const side = host.querySelector('[data-test="roadmap-project-releases"]')!;
    expect(side.textContent).toContain('1 из 4 · 25%');
    expect(side.textContent).toContain('3 из 6 · 50%');
    expect(side.textContent).toContain('по доступным вам задачам');
    expect(host.querySelector('[data-test="today"]')!.textContent).toMatch(/^Сегодня \d{2}\.\d{2}$/);
  });
  it('без релизов и со старым сервером экран прежний', async () => {
    await mount();
    expect(host.textContent).not.toContain('Релизы продукта');
    expect(host.querySelector('[data-test^="roadmap-release-"]')).toBeNull();
  });
});

describe('проекты без сроков сворачиваются в одну строку (GitLab #424)', () => {
  const undated = (id: number, title: string) => ({
    id, title, startAt: null, dueAt: null, health: null,
    summary: null, publishedAt: null, done: false, cancelled: false, canEdit: true,
  });

  it('проекты без сроков свёрнуты по умолчанию, раскрываются по щелчку и выбираются', async () => {
    const data = sample();
    data.projects.push(undated(20, 'Инструменты'), undated(21, 'Архив идей'));
    await mount(data);
    const toggle = host.querySelector<HTMLButtonElement>('[data-test="roadmap-undated-toggle"]')!;
    expect(toggle.textContent).toContain('Без сроков · 2');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-test="roadmap-undated-item-20"]')).toBeNull();

    toggle.click();
    await flush();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const row21 = host.querySelector<HTMLElement>('[data-test="roadmap-undated-item-21"]')!;
    expect(row21.textContent).toContain('Архив идей');
    row21.querySelector('button')!.click();
    await flush();
    expect(mocks.workload).toHaveBeenLastCalledWith({ projectId: 21 });
    expect(host.querySelector('aside')!.textContent).toContain('Архив идей');
  });

  it('при выборе одного проекта без срока он виден сразу, без сворачивания', async () => {
    const data = sample();
    data.projects.push(undated(20, 'Инструменты'));
    mocks.list.mockResolvedValue(data);
    app = createApp(DevRoadmap, { projectIds: new Set([20]) });
    app.mount(host);
    await flush();
    expect(host.querySelector('[data-test="roadmap-undated-toggle"]')).toBeNull();
    expect(host.textContent).toContain('Инструменты');
    expect(mocks.workload).toHaveBeenCalledWith({ projectId: 20 });
  });
});
