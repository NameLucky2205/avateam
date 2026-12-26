// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import MyWorkRow from './MyWorkRow.vue';
import ReportReturnsBlock from './ReportReturnsBlock.vue';
import type { WorkTask } from '../api/dev-my-work';
import type { ReportMain } from '../api/dev-reports';

let host: HTMLDivElement;
let app: App;

afterEach(() => {
  app?.unmount();
  host?.remove();
});

describe('отображение причины возврата в Моей работе и Отчёте (#404)', () => {
  it('MyWorkRow показывает метку и подсказку причины возврата', async () => {
    const task: WorkTask = {
      id: 4041,
      seq: 12,
      title: 'Починить экспорт',
      statusKey: 'in_progress',
      statusActive: true,
      dueAt: null,
      priority: 2,
      boardId: 1,
      boardName: 'Спринт 1',
      projectName: 'Team ERP',
      columnName: 'В работе',
      path: { steps: ['В работе', 'На проверке', 'Готово'], current: 0 },
      since: null,
      returned: true,
      returnReason: { key: 'not_working', label: 'Не работает', note: 'Ошибка 500 при пустом фильтре' },
      release: null,
      blockedBy: [],
      assignees: [],
      onProdSince: null,
      estimate: null,
      estimateScale: 'number',
    };

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(MyWorkRow, { task }) });
    app.mount(host);
    await nextTick();

    const badge = host.querySelector<HTMLElement>('[data-test="work-returned"]')!;
    expect(badge.textContent).toContain('вернули с проверки · Не работает');
    expect(badge.getAttribute('title')).toBe('Ошибка 500 при пустом фильтре');
  });

  it('ReportReturnsBlock показывает распределение по причинам и эмитит pick по клику', async () => {
    const picked: Array<{ title: string; ids: number[] }> = [];
    const main: ReportMain = {
      mode: 'sprints',
      slice: 'all',
      discipline: null,
      periods: [{
        key: 's1', name: 'Спринт 1', startsOn: '2026-12-01', endsOn: '2026-12-14',
        state: 'active', value: 5, doneIds: [1], returns: 2, returnedIds: [10, 11], deliveredIds: [],
      }],
      speed: null,
      returns: {
        goal: 2,
        total: 2,
        ids: [10, 11],
        top: null,
        byReason: [
          { key: 'not_working', label: 'Не работает', count: 2, ids: [10, 11] },
        ],
      },
      path: {
        since: '2026-12-01',
        steps: [],
        bottleneck: null,
        cycle: { toProd: false, avgDays: null, previousDays: null, tasks: [] },
      },
      deliveries: { tracked: false, times: 0 },
      longest: [],
      release: null,
      releases: [],
    };

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(ReportReturnsBlock, { main, onPick: (p) => { picked.push(p); } }),
    });
    app.mount(host);
    await nextTick();

    const btn = host.querySelector<HTMLButtonElement>('[data-test="report-return-reason"]')!;
    expect(btn.textContent).toContain('Не работает');
    expect(btn.textContent).toContain('2');
    btn.click();
    expect(picked).toEqual([{ title: 'Возвраты: Не работает', ids: [10, 11] }]);
  });
});
