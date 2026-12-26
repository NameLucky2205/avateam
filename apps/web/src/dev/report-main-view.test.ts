// Слова экрана «Отчёты» (GitLab #396): единица скорости, узкое место с причиной, срок релиза.
import { describe, expect, it } from 'vitest';
import type { ReportMain, ReportRelease, ReportStep } from '../api/dev-reports';
import {
  bottleneckText, forecastDay, isEmptyReport, noForecast, paceText, periodLabel, releaseVerdict, returnBars, speedNote, speedValue, stepMark, stepReason,
} from './report-main-view';

const step = (key: ReportStep['key'], avgDays: number | null, normDays: number | null, o: Partial<ReportStep> = {}): ReportStep => ({
  key, avgDays, normDays, passed: avgDays == null ? [] : [{ id: 1, days: avgDays }], standing: 0, standingTasks: [], ...o,
});
const period = (n: number, value: number, returns: number, state: 'closed' | 'active' = 'closed') => ({
  key: `s${n}`, name: `Спринт ${n}`, startsOn: '2026-12-05', endsOn: '2026-12-18', state, value, doneIds: [n], returns, returnedIds: returns ? [n] : [], deliveredIds: [],
});
const main = (o: Partial<ReportMain> = {}): ReportMain => ({
  mode: 'sprints', slice: 'all', discipline: null, periods: [period(23, 35, 3), period(24, 21, 4, 'active')],
  speed: { unit: 'points', estimated: 'all', average: 34, averageOver: 5, previousAverage: 30, previousOver: 5, pace: 34 },
  returns: { goal: 2, total: 7, ids: [23, 24], top: null },
  path: {
    since: '2026-10-01', bottleneck: 'review', cycle: { toProd: true, avgDays: 4.2, previousDays: 5.1, tasks: [] },
    steps: [step('work', 1.9, 5), step('review', 1.6, 1, { standing: 2, standingTasks: [{ id: 401, days: 3.4 }, { id: 5, days: 0.2 }] })],
  },
  deliveries: { tracked: true, times: 12 }, longest: [{ id: 401, key: 'ERP-401', title: 'Ждёт' }], release: null, releases: [], ...o,
});
const release = (o: Partial<ReportRelease> = {}): ReportRelease => ({
  id: 1, boardId: 2, name: 'Зимний', version: '0.7', endsOn: '2027-01-30', productName: 'ERP', remainingIds: [1], total: 5,
  p50: '2027-01-20', p85: '2027-01-24', p95: '2027-01-29', chancePct: 96, weeklyThroughput: 4, historyWeeks: 12, minWeeks: 6, ...o,
});

describe('скорость', () => {
  it('без оценок — задачами и словами почему, а не нулём очков', () => {
    expect(speedValue(34, 'points')).toBe('34 очка');
    expect(speedValue(7.5, 'tasks')).toBe('7,5 задачи');
    expect(speedNote(main().speed!)).toBeNull();
    expect(speedNote({ ...main().speed!, unit: 'tasks', estimated: 'none' })).toBe('Считаем задачами: оценок в очках у сделанного нет.');
    expect(speedNote({ ...main().speed!, unit: 'tasks', estimated: 'some' })).toContain('у меньшей части сделанного');
  });
  it('идущий спринт — своим цветом и с темпом; возвраты выше цели выделены', () => {
    expect(paceText(main())).toBe('Спринт 24 закончится 18.12, по темпу выйдет около 34.');
    expect(returnBars(main()).map((b) => b.tone)).toEqual(['over', 'current']);
    expect(periodLabel({ name: 'Запуск портала', startsOn: null })).toBe('Запуск портала');
    expect(periodLabel({ name: null, startsOn: '2026-12-07' })).toBe('07.12');
  });
});

describe('узкое место', () => {
  it('названо вместе с целью, возвратами и задачей, которая ждёт дольше всех', () => {
    expect(bottleneckText(main())).toBe('Узкое место — «Проверка и ревью»: 1,6 дня при цели 1.');
    const review = main().path.steps[1]!;
    expect(stepMark(review, 'review')).toEqual({ tone: 'warning', label: 'узкое место' });
    expect(stepReason(review, main())).toEqual({
      text: 'цель — 1 день · 7 раз возвращали', longest: { id: 401, key: 'ERP-401', title: 'Ждёт', text: 'ждёт уже 3 дня' },
    });
  });
  it('шаг в норме не обвиняем, шаг без данных не называем нормой', () => {
    expect(stepMark(step('work', 1.9, 5), 'review').label).toBe('норма');
    expect(stepMark(step('work', null, 5), null).label).toBe('нет данных');
    expect(stepMark(step('backlog', 9, null), null).label).toBe('ожидаемо');
    expect(stepReason(step('release', null, 2), main({ deliveries: { tracked: false, times: 0 } })).text).toBe('выкладок на прод не видно');
  });
});

describe('релиз', () => {
  it('срок сравниваем с датой на 85%', () => {
    expect(releaseVerdict(release())).toMatchObject({ tone: 'success', spare: 'запас 6 дней' });
    expect(releaseVerdict(release({ endsOn: '2027-01-21' }))).toMatchObject({ tone: 'warning', spare: 'можем опоздать на 3 дня' });
    expect(releaseVerdict(release({ endsOn: '2027-01-10' }))).toMatchObject({ tone: 'danger', label: 'срок, не успеваем' });
    expect(releaseVerdict(release({ endsOn: null }))).toBeNull();
  });
  it('нет прогноза — говорим почему', () => {
    expect(noForecast(release())).toBeNull();
    expect(noForecast(release({ p85: null, historyWeeks: 2 }))).toContain('за 6 недель, а есть за 2');
    expect(noForecast(release({ p85: null, weeklyThroughput: 0 }))).toContain('не закрыл ни одной задачи');
    expect(noForecast(release({ p85: null, total: 0 }))).toContain('нет задач');
  });
  it('дату через полгода и прошедшую пишем с годом', () => {
    const now = new Date(2026, 11, 14);
    expect(forecastDay('2027-01-24', now)).toBe('24.01');
    expect(forecastDay('2027-09-01', now)).toBe('01.09.2027');
    expect(forecastDay('2026-11-01', now)).toBe('01.11.2026');
  });
});

it('пустой отчёт — когда нет ни задач, ни шагов, ни релиза', () => {
  expect(isEmptyReport(main())).toBe(false);
  expect(isEmptyReport(main({ periods: [], path: { ...main().path, steps: [step('work', null, 5)] } }))).toBe(true);
});
