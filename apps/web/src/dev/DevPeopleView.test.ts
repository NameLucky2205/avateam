// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { PeopleLoad } from '../api';

const mocks = vi.hoisted(() => ({ peopleLoad: vi.fn(), reassign: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../api', () => ({ api: { devForecast: { peopleLoad: mocks.peopleLoad, reassign: mocks.reassign } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('./DevWorkloadView.vue', () => ({ default: { render: () => h('div', { 'data-test': 'weekly-view' }) } }));
vi.mock('./DevReportSlice.vue', () => ({ default: { render: () => null } }));

import DevPeopleView from './DevPeopleView.vue';

const capacity = {
  mode: 'tasks' as const, weeklyHours: 40, weeklyTasks: 5, vacationFrom: null, vacationTo: null, dutyHoursPerWeek: 0, hoursAfterDuty: 40,
  dutyFactor: 1, vacationDaysInWeek: 0, vacationFactor: 1, onVacation: false, effectiveWeeklyHours: 40, effectiveWeeklyTasks: 5,
};
function sample(): PeopleLoad {
  const task = (id: number, estimate: number, assigneeIds: number[], canChange = true) => ({
    id, key: `T-${id}`, title: `Задача ${id}`, sprintKey: 'sprint:1', estimate, done: false, cancelled: false, active: false, columnName: 'К работе',
    assigneeIds, blockedBy: [], canChange,
  });
  return {
    sprints: [{ key: 'sprint:1', boardId: 7, name: 'Спринт 1', startsOn: '2026-12-07', endsOn: '2026-12-20', capacity: 20, projectId: 1, projectName: 'Team ERP', product: null, teamIds: [1, 2] }],
    tasks: [task(10, 8, [1]), task(11, 8, [1]), task(12, 3, []), task(13, 1, [], false)],
    people: [
      { userId: 1, name: 'Анна', login: 'anna', kind: 'human', capacity, canEditCapacity: false, roles: ['developer'], openCount: 2, inProgressCount: 0 },
      { userId: 2, name: 'Робот', login: 'bot', kind: 'agent', capacity, canEditCapacity: false, roles: ['developer'], openCount: 0, inProgressCount: 0 },
    ],
  };
}

let app: App | undefined;
let host: HTMLDivElement;
const at = (name: string): HTMLElement | null => document.querySelector(`[data-test="${name}"]`);
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
}

beforeEach(async () => {
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.peopleLoad.mockImplementation(async () => sample());
  mocks.reassign.mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement('div'));
  app = createApp({ render: () => h(DevPeopleView, { boards: [] }) });
  app.mount(host);
  await flush();
});
afterEach(() => { app?.unmount(); document.body.innerHTML = ''; });

describe('«Люди и загрузка»', () => {
  it('перегруженный сверху, агент помечен, чужую задачу назначить нельзя', () => {
    const rows = [...host.querySelectorAll('[data-test^="load-row-"]')];
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['over', 'free']);
    expect(rows[0]!.textContent).toContain('перегруз 6');
    expect(rows[0]!.querySelector('[data-over]')).not.toBeNull();
    expect(rows[1]!.textContent).toContain('агент');
    expect((at('assign-13') as HTMLButtonElement).disabled).toBe(true);
    expect(at('people-totals')!.textContent).toContain('В спринтах 20 очков: на людях 16, без исполнителя 4');
  });

  it('«Раздать» назначает предложенных и перечитывает загрузку', async () => {
    at('people-share')!.click();
    await flush();
    at('share-apply')!.click();
    await flush();
    expect(mocks.reassign.mock.calls).toEqual([[{ recordId: 12, fromUserId: null, toUserId: 2 }]]);
    expect(mocks.peopleLoad).toHaveBeenCalledTimes(2);
  });

  it('отказ сервера виден с ключом задачи', async () => {
    mocks.reassign.mockRejectedValue(new Error('Исполнитель уже изменился'));
    at('people-share')!.click();
    await flush();
    at('share-apply')!.click();
    await flush();
    expect(mocks.error).toHaveBeenCalledWith('T-12: Исполнитель уже изменился');
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('чужой продукт: спринта у него нет, людей чужого спринта не показываем', async () => {
    app!.unmount();
    app = createApp({ render: () => h(DevPeopleView, { boards: [], projectIds: new Set([99]) }) });
    app.mount(host);
    await flush();
    expect(at('people-no-sprints')!.textContent).toContain('У выбранного продукта спринт сейчас не идёт');
    expect(host.querySelector('[data-test^="load-row-"]')).toBeNull();
  });

  it('недельный вид с прогнозом доступен отсюда же', async () => {
    at('people-weekly-open')!.click();
    await flush();
    expect(at('weekly-view')).not.toBeNull();
    at('people-back')!.click();
    await flush();
    expect(at('people-load')).not.toBeNull();
  });

  it('совет «Что можно сделать» не обрезается line-clamp (GitLab #426)', () => {
    const advice = at('load-advice')!;
    expect(advice.textContent).toContain('может взять ещё');
    expect(advice.querySelector('[class*="line-clamp-"]')).toBeNull();
    expect(advice.querySelector('.truncate')).toBeNull();
  });
});
