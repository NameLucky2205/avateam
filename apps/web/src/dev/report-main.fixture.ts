// Ответ «Отчётов» для тестов экрана.
import type { ReportMain } from '../api/dev-reports';
import { t } from '@/i18n';

export function reportMain(over: Partial<ReportMain> = {}): ReportMain {
  return {
    mode: 'sprints', slice: 'all', discipline: null,
    periods: [
      { key: 'sprint-1', name: t('Спринт 23'), startsOn: '2026-11-21', endsOn: '2026-12-04', state: 'closed', value: 8, doneIds: [11, 12], returns: 3, returnedIds: [12], deliveredIds: [11] },
      { key: 'sprint-2', name: t('Спринт 24'), startsOn: '2026-12-05', endsOn: '2026-12-18', state: 'active', value: 5, doneIds: [13], returns: 0, returnedIds: [], deliveredIds: [] },
    ],
    speed: { unit: 'points', estimated: 'all', average: 8, averageOver: 1, previousAverage: null, previousOver: 0, pace: 8 },
    returns: { goal: 2, total: 3, ids: [12], top: { id: 12, key: 'ERP-12', count: 3 } },
    path: {
      since: '2026-11-16', bottleneck: 'review', cycle: { toProd: true, avgDays: 4.2, previousDays: 5.1, tasks: [{ id: 11, days: 4.2 }] },
      steps: [
        { key: 'triage', avgDays: 0.8, normDays: 1, passed: [{ id: 11, days: 0.8 }], standing: 0, standingTasks: [] },
        { key: 'review', avgDays: 1.6, normDays: 1, passed: [{ id: 12, days: 1.6 }], standing: 1, standingTasks: [{ id: 14, days: 3.2 }] },
      ],
    },
    deliveries: { tracked: true, times: 4 }, longest: [{ id: 14, key: 'ERP-14', title: t('Ждёт проверки') }],
    release: {
      id: 3, boardId: 30, name: t('Зимний'), version: '0.7', endsOn: '2027-01-30', productName: 'ERP', remainingIds: [14, 15], total: 9,
      p50: '2027-01-20', p85: '2027-01-24', p95: '2027-01-29', chancePct: 96, weeklyThroughput: 4, historyWeeks: 12, minWeeks: 6,
    },
    releases: [{ id: 3, name: t('Зимний'), version: '0.7', productName: 'ERP' }, { id: 4, name: t('Весенний'), version: null, productName: 'ERP' }],
    ...over,
  };
}
