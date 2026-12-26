import { describe, expect, it } from 'vitest';
import type { EffectiveCapacity, LoadPerson, LoadSprint, LoadTask, PeopleLoad } from '../api';
import { adviceOf, barOf, loadView, shareCapacity, shareOut, stateMark, workdaysIn } from './people-load';

const capacity = (over: Partial<EffectiveCapacity> = {}): EffectiveCapacity => {
  const c = { mode: 'tasks' as const, weeklyHours: 40, weeklyTasks: 5, vacationFrom: null, vacationTo: null, dutyHoursPerWeek: 0, ...over };
  const hoursAfterDuty = c.weeklyHours - c.dutyHoursPerWeek;
  return {
    hoursAfterDuty, dutyFactor: hoursAfterDuty / c.weeklyHours, vacationDaysInWeek: 0, vacationFactor: 1, onVacation: false,
    effectiveWeeklyHours: hoursAfterDuty, effectiveWeeklyTasks: c.weeklyTasks, ...c,
  };
};
const person = (userId: number, over: Partial<LoadPerson> = {}): LoadPerson => ({
  userId, name: `Человек ${userId}`, login: `u${userId}`, kind: 'human', capacity: capacity(), canEditCapacity: false,
  roles: ['developer'], openCount: 0, inProgressCount: 0, ...over,
});
const sprint = (key: string, teamIds: number[], over: Partial<LoadSprint> = {}): LoadSprint => ({
  key, boardId: 1, name: key, startsOn: '2026-12-07', endsOn: '2026-12-20', capacity: 20, projectId: 1, projectName: 'Проект', product: null, teamIds, ...over,
});
let nextId = 0;
const task = (sprintKey: string, estimate: number | null, assigneeIds: number[], over: Partial<LoadTask> = {}): LoadTask => ({
  id: ++nextId, key: `T-${nextId}`, title: 'Задача', sprintKey, estimate, done: false, cancelled: false, active: false, columnName: 'К работе',
  assigneeIds, blockedBy: [], canChange: true, ...over,
});
const rowOf = (data: PeopleLoad, id: number, inTasks = false) => loadView(data, null, inTasks).rows.find((r) => r.person.userId === id)!;

describe('счёт загрузки', () => {
  it('сумма по людям сходится со спринтом: отвечает первый, отменённое и неоценённое видно отдельно', () => {
    const data: PeopleLoad = {
      sprints: [sprint('a', [1, 2])], people: [person(1), person(2)],
      tasks: [task('a', 12, [1, 2]), task('a', 4, [2], { done: true }), task('a', 3, []), task('a', 5, [1], { cancelled: true }), task('a', null, [2])],
    };
    const view = loadView(data);
    expect(view.unit).toBe('points');
    expect(view.sums[0]).toMatchObject({ total: 24, onPeople: 16, unassigned: 3, cancelled: 5, unestimated: 1 });
    expect(view.rows.reduce((n, r) => n + r.taken, 0)).toBe(16);
    expect(view.rows.reduce((n, r) => n + r.capacity, 0)).toBe(20);
    expect(rowOf(data, 1)).toMatchObject({ taken: 12, capacity: 10, free: -2, state: 'over' });
    expect(stateMark(rowOf(data, 1), 'points').title).toBe('Перегруз на 2 очка: 12 из 10');
    expect(rowOf(data, 2)).toMatchObject({ taken: 4, free: 6, state: 'free', unestimated: 1, helps: 1 });
  });

  it('без оценок считает в задачах и говорит почему', () => {
    const view = loadView({ sprints: [sprint('a', [1])], people: [person(1)], tasks: [task('a', null, [1]), task('a', null, [])] });
    expect(view).toMatchObject({ unit: 'tasks', why: 'нет оценок: Проект · a' });
    expect(view.rows[0]).toMatchObject({ taken: 1, capacity: 10 });
  });

  it('отпуск и дежурства уменьшают место, а два спринта не удваивают человека', () => {
    const away = person(2, { capacity: capacity({ vacationFrom: '2026-12-14', vacationTo: '2026-12-27' }) });
    const duty = person(3, { capacity: capacity({ dutyHoursPerWeek: 20 }) });
    const data: PeopleLoad = {
      sprints: [sprint('a', [1, 2, 3]), sprint('b', [1, 4], { projectId: 2 })], people: [person(1), away, duty, person(4)],
      tasks: [task('a', 1, [1]), task('b', 1, [4])],
    };
    expect(workdaysIn(data.sprints[0]!, away)).toBe(5);
    expect([1, 2, 3].map((id) => rowOf(data, id, true).capacity)).toEqual([10, 5, 5]);
    // В «a» все трое весят поровну, в «b» половина времени первого против целого четвёртого.
    expect([1, 2, 3, 4].map((id) => rowOf(data, id).capacity).reduce((x, y) => x + y)).toBe(40);
    expect(rowOf(data, 4).capacity).toBe(13);
  });

  it('ответственный без роли и задач — не исполнитель спринта', () => {
    const lead = person(2, { roles: [] });
    const data: PeopleLoad = { sprints: [sprint('a', [1, 2], { leadIds: [2] })], people: [person(1), lead], tasks: [task('a', 15, [1])] };
    expect(rowOf(data, 1).capacity).toBe(20);
    expect(rowOf(data, 2)).toBeUndefined();
    // Сам делает задачу или назван разработчиком — считается как все.
    expect(rowOf({ ...data, tasks: [...data.tasks, task('a', 1, [2])] }, 2)).toMatchObject({ taken: 1, capacity: 10 });
    expect(rowOf({ ...data, people: [person(1), person(2)] }, 2).capacity).toBe(10);
  });

  it('выбранный продукт оставляет только свои спринты, ёмкость от выбора не меняется', () => {
    const data: PeopleLoad = {
      sprints: [sprint('a', [1, 2]), sprint('b', [1], { projectId: 2 })], people: [person(1), person(2)],
      tasks: [task('a', 3, [2]), task('b', 5, [1])],
    };
    const view = loadView(data, null, false, new Set([1]));
    expect(view.sums.map((s) => s.sprint.key)).toEqual(['a']);
    expect(view.rows.map((r) => [r.person.userId, r.taken, r.capacity])).toEqual(
      loadView(data, 'a').rows.map((r) => [r.person.userId, r.taken, r.capacity]));
    expect(loadView(data, 'b', false, new Set([1])).rows).toEqual([]);
  });

  it('доли ёмкости — целые, сумма не теряется', () => {
    expect([...shareCapacity(10, new Map([[1, 1], [2, 1], [3, 1]])).values()]).toEqual([4, 3, 3]);
  });

  it('всё правее границы ёмкости — перегруз', () => {
    const data: PeopleLoad = { sprints: [sprint('a', [1], { capacity: 10 })], people: [person(1)], tasks: [task('a', 15, [1])] };
    const bar = barOf(rowOf(data, 1), 20);
    expect(bar.capacity).toBe(50);
    expect(bar.pieces.map((p) => [p.left, p.width, p.over])).toEqual([[0, 50, false], [50, 25, true]]);
  });
});

describe('что можно сделать', () => {
  it('предлагает только свободного из той же команды, не трогая начатое и чужое', () => {
    const started = task('a', 4, [1], { active: true });
    const locked = task('a', 4, [1], { canChange: false });
    const movable = task('a', 5, [1]);
    const free = task('a', 2, []);
    const view = loadView({
      sprints: [sprint('a', [1, 2]), sprint('b', [3], { projectId: 2 })], people: [person(1), person(2), person(3)],
      tasks: [started, locked, movable, free, task('b', 1, [3])],
    });
    const advice = adviceOf(view, view.sums.map((s) => s.sprint));
    expect(advice[0]).toMatchObject({ kind: 'transfer', to: { person: { userId: 2 } }, left: 0 });
    expect(advice[0]!.kind === 'transfer' && advice[0]!.tasks.map((t) => t.id)).toEqual([movable.id]);
    expect(shareOut(view).get(free.id)?.person.userId).toBe(2);
  });

  it('свободных нет — так и говорит', () => {
    const view = loadView({ sprints: [sprint('a', [1], { capacity: 5 })], people: [person(1)], tasks: [task('a', 8, [1])] });
    expect(adviceOf(view, [view.sums[0]!.sprint])).toMatchObject([{ kind: 'stuck' }]);
  });
});
