// Правила «Отчётов» без базы (GitLab #396): время на шаге, узкое место, единица скорости, темп.
import { describe, expect, it } from 'vitest';
import {
  bottleneckOf, cycleTime, pathStep, paceOf, speedUnit, standsSince, weekWindows, type FlowTask, type PathStep, type StageEvent,
} from './report-main-rules.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 14, 12);
const ago = (days: number): number => NOW - days * DAY;
const move = (days: number, stage: StageEvent['stage']): StageEvent => ({ at: ago(days), stage });
const task = (id: number, o: Partial<FlowTask> = {}): FlowTask => ({
  id, createdAt: ago(30), open: true, done: false, cancelled: false, stage: 'backlog', stageSince: ago(30), estimate: null,
  inTriage: false, triagedAt: null, sprintAt: null, testAt: null, prodAt: null, events: [], returns: [], ...o,
});
const closed = { open: false, done: true, stage: 'done' as const };
const month = { from: ago(28), to: NOW + 1 };

describe('время на шаге пути', () => {
  it('повторный заход прибавляется, а не считается новой задачей', () => {
    const t = task(1, { ...closed, events: [move(10, 'active'), move(8, 'review'), move(7, 'active'), move(6, 'review'), move(3, 'done')] });
    expect(pathStep([t], 'work', month, NOW)).toMatchObject({ avgDays: 3, passed: [{ id: 1, days: 3 }], standing: 0 });
    expect(pathStep([t], 'review', month, NOW)).toMatchObject({ avgDays: 4, passed: [{ id: 1, days: 4 }] });
  });

  it('кто стоит на шаге сейчас, в среднее не входит и виден отдельно', () => {
    const waits = task(1, { events: [move(9, 'active'), move(3, 'review')] });
    const passed = task(2, { ...closed, events: [move(9, 'active'), move(5, 'review'), move(4, 'done')] });
    expect(pathStep([waits, passed], 'review', month, NOW)).toMatchObject({ avgDays: 1, standing: 1, standingTasks: [{ id: 1, days: 3 }] });
  });

  it('прошедшие шаг до начала отрезка, отменённые и проведённые одним махом не считаются', () => {
    const old = task(1, { ...closed, createdAt: ago(90), events: [move(80, 'active'), move(70, 'done')] });
    const cancelled = task(2, { open: false, cancelled: true, stage: 'cancelled', events: [move(9, 'active'), move(2, 'cancelled')] });
    const jumped = task(3, { ...closed, events: [move(5, 'active'), { at: ago(5) + 1000, stage: 'done' }] });
    expect(pathStep([old, cancelled, jumped], 'work', month, NOW)).toMatchObject({ avgDays: null, passed: [], standing: 0 });
  });

  it('разбор, ожидание спринта и дорога до прода берут свои границы', () => {
    const t = task(1, { triagedAt: ago(28.5), sprintAt: ago(20), testAt: ago(4), prodAt: ago(2), events: [move(18, 'active')] });
    expect(pathStep([t], 'triage', { from: ago(40), to: NOW }, NOW).avgDays).toBe(1.5);
    expect(pathStep([t], 'backlog', month, NOW).avgDays).toBe(8.5);
    expect(pathStep([t], 'release', month, NOW).avgDays).toBe(2);
    const inTriage = task(2, { inTriage: true });
    expect(standsSince(inTriage, 'triage')).toBe(ago(30));
    expect(standsSince(inTriage, 'backlog')).toBeNull();
  });

  it('без истории переходов стадию берём из статуса', () => {
    expect(standsSince(task(1, { stage: 'review', stageSince: ago(6) }), 'review')).toBe(ago(6));
    expect(standsSince(task(2, { stage: 'review', stageSince: ago(6) }), 'backlog')).toBeNull();
  });
});

describe('узкое место', () => {
  const step = (key: PathStep['key'], avgDays: number | null, normDays: number | null, n = 5): PathStep => ({
    key, avgDays, normDays, passed: Array.from({ length: n }, (_, i) => ({ id: i + 1, days: 1 })), standing: 0, standingTasks: [],
  });
  it('шаг, сильнее других вышедший за норму, а не самый долгий', () => {
    expect(bottleneckOf([step('backlog', 9, null), step('work', 6, 5), step('review', 1.6, 1)])).toBe('review');
  });
  it('в норме или по паре задач — не называем', () => {
    expect(bottleneckOf([step('work', 4, 5), step('review', 8, 1, 2), step('release', null, 2)])).toBeNull();
  });
});

describe('скорость', () => {
  const est = (map: Record<number, number>) => (id: number): number | null => map[id] ?? null;
  it('очки — если оценена половина сделанного в каждом спринте, иначе задачи', () => {
    const p = (key: string, ...doneIds: number[]) => ({ key, state: 'closed' as const, doneIds });
    expect(speedUnit([p('a', 1, 2), p('b', 3), p('c')], est({ 1: 3, 3: 5 }))).toEqual({ unit: 'points', estimated: 'all' });
    expect(speedUnit([p('a', 1, 2), p('b', 3)], est({ 1: 3, 2: 2 }))).toEqual({ unit: 'tasks', estimated: 'some' });
    expect(speedUnit([p('a', 1)], est({}))).toEqual({ unit: 'tasks', estimated: 'none' });
    expect(speedUnit([p('a')], est({}))).toEqual({ unit: 'tasks', estimated: 'none' });
  });
  it('темп не обещает больше, чем осталось в спринте', () => {
    const history = [{ value: 28, days: 14 }, { value: 28, days: 14 }];
    expect(paceOf({ done: 24, open: 30, endsOn: '2026-12-18' }, history, NOW)).toBe(34);
    expect(paceOf({ done: 24, open: 3, endsOn: '2026-12-18' }, history, NOW)).toBe(27);
    expect(paceOf({ done: 24, open: 3, endsOn: null }, history, NOW)).toBeNull();
  });
});

describe('от работы до прода', () => {
  const previous = { from: ago(56), to: ago(28) };
  it('сравнивает с прошлым отрезком; без выкладок считает до «Готово»', () => {
    const now = task(1, { ...closed, events: [move(6, 'active'), move(3, 'done')] });
    const before = task(2, { ...closed, createdAt: ago(60), events: [move(45, 'active'), move(40, 'done')] });
    expect(cycleTime([now, before], month, previous)).toEqual({ toProd: false, avgDays: 3, previousDays: 5, tasks: [{ id: 1, days: 3 }] });
    const shipped = { ...now, prodAt: ago(2) };
    expect(cycleTime([shipped, before], month, previous)).toMatchObject({ toProd: true, avgDays: 4, previousDays: null });
  });
});

it('недели начинаются с понедельника, последняя — нынешняя', () => {
  expect(weekWindows(3, NOW).map((w) => w.monday)).toEqual(['2026-11-30', '2026-12-07', '2026-12-14']);
});
