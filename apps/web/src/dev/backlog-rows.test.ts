import { describe, expect, it } from 'vitest';
import type { BacklogItem, BacklogMilestone, BacklogSprint } from '../api';
import {
  backlogSubtitle, daysSince, defaultSprint, groupBacklog, intoSprint, isReady, lyingFor, matchesBacklogFilter, milestoneForecast,
  moveLocally, neighboursAt, pointsText, readinessBadge, sprintDates, sprintDone, sprintFit, workdaysLeft,
} from './backlog-rows';

const now = new Date(2026, 11, 13, 15);
const item = (id: number, over: Partial<BacklogItem> = {}): BacklogItem => ({
  id, title: `Задача ${id}`, authorName: 'Анна К.', authorKind: 'person', triagedByName: null,
  since: new Date(2026, 11, 11, 9).toISOString(), updatedAt: new Date(2026, 11, 11, 9).toISOString(),
  estimate: 3, severity: null, component: null, labels: [], milestoneId: 1, parentId: null, sprintId: null, boardId: 10,
  hasDescription: true, hasAcceptance: true, blockers: 0, canChange: true, ...over,
});
const milestone = (id: number, over: Partial<BacklogMilestone> = {}): BacklogMilestone => ({
  id, title: `Веха ${id}`, dueAt: new Date(2027, 0, 15).toISOString(), openTasks: 2, openPoints: 41, unestimated: 0, ...over,
});
const sprint = (id: number, over: Partial<BacklogSprint> = {}): BacklogSprint => ({
  id, source: 'sprint', boardId: 10, name: `Спринт ${id}`, state: 'planned', startsOn: '2026-12-21', endsOn: '2027-01-15',
  tasks: 4, points: 26, donePoints: 0, doneTasks: 0, ...over,
});

describe('возраст и отборы', () => {
  it('дни считаются по календарю, а не по 24 часа', () => {
    expect(daysSince(new Date(2026, 11, 12, 23, 59).toISOString(), now)).toBe(1);
    expect(lyingFor(new Date(2026, 11, 11, 9).toISOString(), now)).toBe('в бэклоге 2 дня');
    expect(lyingFor(now.toISOString(), now)).toBe('в бэклоге с сегодня');
  });

  it('«Не трогали 60 дней» — по последней правке, а не по дню создания', () => {
    const old = new Date(2026, 5, 1).toISOString();
    expect(matchesBacklogFilter(item(1, { since: old }), 'stale', now)).toBe(false);
    expect(matchesBacklogFilter(item(1, { updatedAt: new Date(2026, 9, 14).toISOString() }), 'stale', now)).toBe(true);
    expect(matchesBacklogFilter(item(1, { updatedAt: new Date(2026, 9, 15).toISOString() }), 'stale', now)).toBe(false);
  });

  it('остальные отборы', () => {
    expect(matchesBacklogFilter(item(1, { labels: ['type::bug'] }), 'bugs')).toBe(true);
    expect(matchesBacklogFilter(item(1, { estimate: null }), 'no_estimate')).toBe(true);
    expect(matchesBacklogFilter(item(1, { estimate: 0 }), 'no_estimate')).toBe(false);
    expect(matchesBacklogFilter(item(1, { milestoneId: null }), 'no_milestone')).toBe(true);
  });
});

describe('готовность к спринту', () => {
  it('готова — только когда выполнены все пять условий', () => {
    expect(isReady(item(1))).toBe(true);
    for (const miss of [{ estimate: null }, { milestoneId: null }, { hasDescription: false }, { hasAcceptance: false }, { blockers: 1 }]) {
      expect(isReady(item(1, miss))).toBe(false);
    }
  });

  it('в строке — самое важное из недостающего', () => {
    expect(readinessBadge(item(1)).label).toBe('готова');
    expect(readinessBadge(item(1, { estimate: null, milestoneId: null })).label).toBe('нет оценки');
    expect(readinessBadge(item(1, { milestoneId: null, hasAcceptance: false })).label).toBe('нет вехи');
    expect(readinessBadge(item(1, { hasAcceptance: false })).label).toBe('нет критерия');
    expect(readinessBadge(item(1, { blockers: 2, estimate: null })).label).toBe('ждёт другую задачу');
  });
});

describe('группы', () => {
  it('вехи по сроку, «Без вехи» последней; порядок внутри — порядок очереди', () => {
    const groups = groupBacklog([item(5, { milestoneId: null }), item(4, { milestoneId: 2 }), item(3), item(9)], [milestone(1), milestone(2), milestone(3)]);
    expect(groups.map((g) => [g.key, g.items.map((i) => i.id)])).toEqual([['m1', [3, 9]], ['m2', [4]], ['none', [5]]]);
  });

  it('задача вехи, которую человеку не видно, не выдаётся за «Без вехи»', () => {
    expect(groupBacklog([item(1, { milestoneId: 77 })], [])).toMatchObject([{ key: 'm77', kind: 'milestone', milestone: null }]);
  });
});

describe('прогноз', () => {
  const velocity = { points: 34, sprints: 5, perDay: 2 };
  it('веха: успеваем, не успеваем, и молчим, пока не всё оценено', () => {
    expect(milestoneForecast(milestone(1), velocity, now)).toEqual({ text: 'до срока 33 дня, войдёт ~66 очков · успеваем', tone: 'ok' });
    expect(milestoneForecast(milestone(1, { openPoints: 90 }), velocity, now).tone).toBe('warn');
    expect(milestoneForecast(milestone(1, { unestimated: 2 }), velocity, now).text).toContain('2 без оценки');
    expect(milestoneForecast(milestone(1), null, now).text).toBe('до срока 33 дня');
    expect(milestoneForecast(milestone(1, { dueAt: null }), velocity, now).text).toBe('срок не задан');
    expect(milestoneForecast(milestone(1, { dueAt: new Date(2026, 11, 10).toISOString() }), velocity, now).text).toBe('срок прошёл 3 дня назад');
  });

  it('спринт: сколько ещё войдёт и перегруз', () => {
    expect(sprintFit(sprint(25), velocity)).toEqual({ text: 'войдёт ещё 8', overload: false, percent: 76 });
    expect(sprintFit(sprint(25), velocity, 3).text).toBe('войдёт');
    expect(sprintFit(sprint(25), velocity, 12)).toMatchObject({ text: 'перегруз на 4', overload: true, percent: 100 });
    expect(sprintFit(sprint(25), null).text).toBe('набрано 26 очков');
  });

  it('рабочие дни до конца спринта — без выходных, вместе с сегодняшним', () => {
    expect(workdaysLeft('2026-12-18', now)).toBe(5);
    expect(workdaysLeft('2026-12-12', now)).toBe(0);
    expect(workdaysLeft(null, now)).toBeNull();
  });
});

describe('куда взять', () => {
  it('ближайший запланированный спринт своей доски, потом любой, потом идущий', () => {
    const active = sprint(24, { state: 'active' });
    expect(defaultSprint(item(1, { boardId: 11 }), [active, sprint(25), sprint(26, { boardId: 11 })])?.id).toBe(26);
    expect(defaultSprint(item(1, { boardId: 99 }), [active, sprint(25)])?.id).toBe(25);
    expect(defaultSprint(item(1), [active])?.id).toBe(24);
    expect(defaultSprint(item(1), [])).toBeNull();
  });
  it('подписи', () => {
    expect(intoSprint('Спринт 25')).toBe('В спринт 25');
    expect(intoSprint('Осенний рывок')).toBe('В «Осенний рывок»');
    expect(sprintDates(sprint(25))).toBe('21.12–15.01');
    expect([1, 2, 5, 2.5].map(pointsText)).toEqual(['1 очко', '2 очка', '5 очков', '2,5 очка']);
  });
});

describe('перестановка', () => {
  const list = [item(1), item(2), item(3), item(4)];
  it('соседи — те, между кем задача встанет', () => {
    expect(neighboursAt(list, 1, 3, 'after')).toEqual({ afterId: 3, beforeId: 4 });
    expect(neighboursAt(list, 4, 1, 'before')).toEqual({ afterId: null, beforeId: 1 });
    expect(neighboursAt(list, 9, 2, 'before')).toEqual({ afterId: 1, beforeId: 2 });
  });
  it('на своё же место ничего не отправляем', () => {
    expect(neighboursAt(list, 2, 1, 'after')).toBeNull();
    expect(neighboursAt(list, 2, 3, 'before')).toBeNull();
    expect(neighboursAt(list, 2, 2, 'after')).toBeNull();
  });
  it('задача без доски соседом не бывает: ранга у неё нет', () => {
    expect(neighboursAt([item(1), item(2, { boardId: null }), item(3)], 3, 2, 'before')).toEqual({ afterId: 1, beforeId: null });
    expect(neighboursAt([item(2, { boardId: null }), item(3)], 3, 2, 'before')).toBeNull();
  });
  it('на экране порядок меняется сразу', () => {
    expect(moveLocally(list, 1, { afterId: 3, beforeId: 4 }).map((i) => i.id)).toEqual([2, 3, 1, 4]);
    expect(moveLocally(list, 1, { afterId: 4, beforeId: null }).map((i) => i.id)).toEqual([2, 3, 4, 1]);
  });
});

it('подзаголовок считает очередь без набранного в спринт', () => {
  const data = { projectId: 7, taskKey: 'ERP', total: 3, limit: 1000, milestones: [], sprints: [], velocity: null,
    items: [item(1), item(2, { estimate: null }), item(3, { sprintId: 25 })] };
  expect(backlogSubtitle(data)).toBe('2 задачи · 3 очка · 1 без оценки · сверху то, что брать первым');
  expect(backlogSubtitle({ ...data, items: [] })).toBe('Очередь пуста');
});

describe('готовность спринта (GitLab #402)', () => {
  it('с оценками — в очках, без единой оценки — в задачах', () => {
    expect(sprintDone({ points: 38, donePoints: 21, tasks: 19, doneTasks: 9 })).toBe('готово 21 из 38 очков');
    expect(sprintDone({ points: 0, donePoints: 0, tasks: 146, doneTasks: 73 })).toBe('готово 73 из 146 задач');
    expect(sprintDone({ points: 0, donePoints: 0, tasks: 1, doneTasks: 0 })).toBe('готово 0 из 1 задачи');
  });
});
