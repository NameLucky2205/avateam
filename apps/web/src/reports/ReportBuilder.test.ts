// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReportConfig } from '../api';

const mocks = vi.hoisted(() => ({
  objectTypes: vi.fn(),
  objectType: vi.fn(),
  reportPreferences: vi.fn(),
  reportMetrics: vi.fn(),
  runReport: vi.fn(),
  saveReport: vi.fn(),
  req: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    objectTypes: mocks.objectTypes,
    objectType: mocks.objectType,
    reportPreferences: mocks.reportPreferences,
    reportMetrics: mocks.reportMetrics,
    runReport: mocks.runReport,
    saveReport: mocks.saveReport,
  },
}));
vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'admin', name: 'Admin' } } }));
vi.mock('@/components/ui/sonner', () => ({
  toast: Object.assign(vi.fn(), { success: mocks.toastSuccess, error: mocks.toastError }),
}));
vi.mock('./ReportChart.vue', () => ({
  default: { template: '<svg data-test="chart-svg"><rect width="10" height="10" /></svg>' },
}));
vi.mock('./ReportGrid.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./ReportDrillDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./FilterEditor.vue', () => ({ default: { template: '<div />' } }));

import ReportBuilder from './ReportBuilder.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

const SAMPLE_CONFIG: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'status' },
  metric: { kind: 'count' },
  chartType: 'bar',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.objectTypes.mockResolvedValue([{ id: 1, key: 'deal', name: 'Сделка', base: 'deal' }]);
  mocks.objectType.mockResolvedValue({ id: 1, key: 'deal', name: 'Сделка', base: 'deal', fields: [], statuses: [] });
  mocks.reportPreferences.mockResolvedValue({ organizationTimeZone: 'Europe/Moscow', timeZone: 'Europe/Moscow' });
  mocks.reportMetrics.mockResolvedValue([]);
  mocks.runReport.mockResolvedValue({
    rows: [{ label: 'Новая', value: 5, color: '#2563eb' }],
    total: 5,
    metricLabel: 'Количество',
  });
  mocks.req.mockResolvedValue({ id: 17, name: 'Воронка Q4', config: SAMPLE_CONFIG, createdAt: '2026-12-01T00:00:00Z' });
  mocks.saveReport.mockResolvedValue({ id: 18, name: 'Воронка Q4 (копия)', config: SAMPLE_CONFIG, createdAt: '2026-12-01T00:00:00Z' });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  document.querySelectorAll('iframe[data-print-frame="report"]').forEach((el) => el.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mountBuilder(props: Record<string, unknown>, onSaved = vi.fn()): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ReportBuilder, { ...props, onSaved }) });
  app.mount(host);
  await vi.waitFor(() => expect(mocks.runReport).toHaveBeenCalled());
  await nextTick();
  return host;
}

describe('ReportBuilder', () => {
  it('обновляет существующий отчёт через PUT /api/reports/:id вместо создания дубля', async () => {
    const onSaved = vi.fn();
    const el = await mountBuilder({
      initialConfig: SAMPLE_CONFIG,
      editingReportId: 17,
      initialName: 'Воронка Q4',
    }, onSaved);

    const saveBtn = el.querySelector<HTMLButtonElement>('[data-test="save-report-btn"]')!;
    const copyBtn = el.querySelector<HTMLButtonElement>('[data-test="save-report-copy-btn"]')!;
    expect(saveBtn.textContent).toContain('Сохранить');
    expect(copyBtn.textContent).toContain('Сохранить как копию');

    saveBtn.click();
    await vi.waitFor(() => expect(mocks.req).toHaveBeenCalledTimes(1));

    expect(mocks.req).toHaveBeenCalledWith('/api/reports/17', {
      method: 'PUT',
      body: JSON.stringify({ name: 'Воронка Q4', config: SAMPLE_CONFIG }),
    });
    expect(mocks.saveReport).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('печатает через скрытый iframe без window.open и без inline <script>', async () => {
    const windowOpenSpy = vi.spyOn(window, 'open');
    const el = await mountBuilder({
      initialConfig: SAMPLE_CONFIG,
      editingReportId: 17,
      initialName: 'Воронка Q4',
    });

    vi.useFakeTimers();
    const printBtn = [...el.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Печать / PDF'))!;
    printBtn.click();

    expect(windowOpenSpy).not.toHaveBeenCalled();
    const iframe = document.querySelector<HTMLIFrameElement>('iframe[data-print-frame="report"]');
    expect(iframe).not.toBeNull();

    const frameDoc = iframe!.contentDocument!;
    expect(frameDoc.querySelector('script')).toBeNull();
    expect(frameDoc.documentElement.innerHTML).not.toContain('<script');
    expect(frameDoc.body.textContent).toContain('Воронка Q4');
    expect(frameDoc.body.textContent).toContain('Новая');

    const frameWin = iframe!.contentWindow!;
    const printSpy = vi.spyOn(frameWin, 'print').mockImplementation(() => undefined);
    vi.advanceTimersByTime(200);
    expect(printSpy).toHaveBeenCalledTimes(1);

    frameWin.dispatchEvent(new Event('afterprint'));
    expect(document.querySelector('iframe[data-print-frame="report"]')).toBeNull();
  });

  it('C7-05 & C7-07: использует UI Kit Checkbox (size-6) для сравнения периодов и tabular-nums на цифрах сравнения', async () => {
    mocks.runReport
      .mockResolvedValueOnce({ rows: [{ label: 'Новая', value: 9786000 }], total: 9786000, metricLabel: 'Сумма' })
      .mockResolvedValueOnce({ rows: [{ label: 'Новая', value: 9786000 }], total: 9786000, metricLabel: 'Сумма' })
      .mockResolvedValueOnce({ rows: [{ label: 'Новая', value: 22232000 }], total: 22232000, metricLabel: 'Сумма' });

    const el = await mountBuilder({
      initialConfig: { ...SAMPLE_CONFIG, period: { preset: 'month', compare: false } },
    });

    // Нет нативных <input type="checkbox">
    expect(el.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    const compareBtn = el.querySelector<HTMLButtonElement>('[data-test="report-period-compare"]')!;
    expect(compareBtn).not.toBeNull();
    expect(compareBtn.getAttribute('role')).toBe('checkbox');
    expect(compareBtn.className).toContain('size-6');

    // Включаем сравнение с предыдущим периодом
    compareBtn.click();
    await vi.waitFor(() => expect(el.querySelector('[data-test="report-comparison"]')).not.toBeNull());

    const cmp = el.querySelector<HTMLElement>('[data-test="report-comparison"]')!;
    expect(cmp.className).toContain('tabular-nums');
    expect(cmp.textContent).toContain('-56.0%');
    const strongs = [...cmp.querySelectorAll('strong')];
    expect(strongs.length).toBe(2);
    for (const s of strongs) expect(s.className).toContain('tabular-nums');
  });
});
