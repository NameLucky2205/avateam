// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { mergeLocaleCatalog } from '@avateam/shared/i18n';
import { setLocale, t, tc } from '@/i18n';
import DevBacklogRow from './DevBacklogRow.vue';
import DevReportSlice from './DevReportSlice.vue';
import DevTaskMetaFields from './DevTaskMetaFields.vue';
import ReportBars from './ReportBars.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  await setLocale('en', { persistRemote: false });
  mergeLocaleCatalog('en', {
    'выложено задач': 'tasks deployed',
    'возвратов': 'returns',
    'workload\u0004Загрузка': 'Workload',
  });
});

afterEach(async () => {
  app?.unmount();
  app = null;
  host.remove();
  await setLocale('ru', { persistRemote: false });
});

describe('Dev Tracker EN localization fixes', () => {
  it('translates ReportBars what prop into EN for title and aria-label', async () => {
    app = createApp({
      render: () => h(ReportBars, {
        bars: [{ key: 's1', label: 'S1', title: 'Sprint 1', value: 4, ids: [1], tone: 'good' }],
        what: 'выложено задач',
        empty: 'Empty',
      }),
    });
    app.mount(host);
    await nextTick();
    const btn = host.querySelector<HTMLButtonElement>('[data-test="report-bar-s1"]')!;
    expect(btn.title).toBe('Sprint 1: tasks deployed 4');
    expect(btn.getAttribute('aria-label')).toBe('Sprint 1: tasks deployed 4. Show tasks');
    expect(btn.title).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('translates DevBacklogRow action="В бэклог" into EN', async () => {
    app = createApp({
      render: () => h(DevBacklogRow, {
        item: {
          id: 10,
          seq: 10,
          title: 'Task',
          labels: [],
          severity: null,
          component: null,
          canChange: true,
          boardId: 1,
          milestoneId: null,
          parentId: null,
          estimate: 3,
          since: new Date().toISOString(),
          authorName: 'Alice',
          authorKind: 'person',
        } as never,
        taskKey: 'DEV-10',
        selected: false,
        checked: false,
        busy: false,
        estimate: '3 pts',
        sprintName: 'Sprint 1',
        action: 'В бэклог',
        drop: null,
      }),
    });
    app.mount(host);
    await nextTick();
    const btn = host.querySelector<HTMLButtonElement>('[data-test="backlog-act-10"]')!;
    expect(btn.textContent?.trim()).toBe('To Backlog');
    expect(btn.title).toBe('To Backlog');
  });

  it('translates shared severity and discipline tables in DevTaskMetaFields and DevReportSlice', async () => {
    app = createApp({
      render: () => h('div', [
        h(DevTaskMetaFields, {
          recordId: 1,
          severity: 'P0',
          component: '',
          environment: '',
          discipline: 'docs',
          mayEdit: true,
        }),
        h(DevReportSlice, {
          slice: 'all',
          discipline: '',
        }),
      ]),
    });
    app.mount(host);
    await nextTick();
    expect(host.querySelector('[data-test="severity-select"]')?.textContent).toContain('P0 — Critical');
    expect(host.querySelector('[data-test="discipline-select"]')?.textContent).toContain('Documentation');
    expect(host.querySelector('[data-test="report-discipline"]')?.textContent).toContain('Discipline: all');
    expect(host.textContent).not.toMatch(/[А-Яа-яЁё]/);
  });

  it('disambiguates workload homonym Загрузка via tc() without altering Loading', () => {
    expect(tc('workload', 'Загрузка')).toBe('Workload');
    expect(t('Загрузка')).toBe('Loading');
  });
});
