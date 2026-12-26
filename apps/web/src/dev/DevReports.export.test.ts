// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

vi.mock('../api', () => ({
  api: { boards: {
    developerReport: async () => ({ cards: [], points: 0, inProgress: 0, overdue: 0, closedLast30: 0 }),
    managerReport: async () => ({
      load: [], unassigned: 0, risks: [{ kind: 'overdue', recordId: 9, title: 'Задача', detail: 'Срок' }],
    }),
    flowMetrics: async () => null,
    executiveReport: async () => [],
  }, devReports: { main: async () => reportMain(), tasks: async () => [] } },
}));
vi.mock('./DevExportMenu.vue', () => ({
  __esModule: true,
  default: {
    props: ['endpoint', 'params', 'cards', 'disabled'],
    setup: (props: object) => () => h('output', JSON.stringify(props)),
  },
}));
vi.mock('./DevCumulativeFlow.vue', () => ({ __esModule: true, default: { render: () => null } }));
vi.mock('./DevReleaseReport.vue', () => ({ __esModule: true, default: { render: () => null } }));
vi.mock('./DevWorkloadView.vue', () => ({ __esModule: true, default: { render: () => null } }));
import DevReports from './DevReports.vue';
import type { Board } from '../api';
import { reportMain } from './report-main.fixture';

const flush = async () => {
  for (let i = 0; i < 3; i += 1) {
    await vi.dynamicImportSettled();
    await new Promise(resolve => setTimeout(resolve, 0));
    await nextTick();
  }
};
let app: App;
const host = document.createElement('div');
afterEach(() => { app.unmount(); host.remove(); });

describe('Выгрузка отчётов (#347)', () => {
  it('учитывает отбор риска и убирает его с другой доски', async () => {
    const boards = [7, 9].map(id => ({ id, name: 'Доска ' + id, totalCount: 2 })) as Board[];
    document.body.append(host);
    app = createApp({ render: () => h(DevReports, { boards, results: [] }) });
    app.mount(host);
    await flush();
    const settings = (part = 'report-board') => JSON.parse(host.querySelector(`[data-test="${part}"] output`)!.textContent!);
    const click = async (label: string) => {
      const button = [...host.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(label))!;
      button.dispatchEvent(new MouseEvent('mousedown', { button: 0 }));
      button.click();
      await flush();
    };
    await click('Путь задачи');
    expect(settings().endpoint).toBe('/api/dev/export/board/7');
    await click('Просрочено');
    expect(settings()).toMatchObject({ endpoint: '/api/dev/export/risks', params: { boardId: 7, riskKind: 'overdue' } });
    await click('Доска 9');
    expect(settings().endpoint).toBe('/api/dev/export/board/9');
    await click('Скорость');
    expect(settings('report-now').endpoint).toBe('/api/dev/export/executive');
    await click('По людям');
    expect(settings('report-mine')).toMatchObject({ endpoint: '/api/dev/export/tasks', params: { scope: 'mine' }, cards: [] });
  });
});
