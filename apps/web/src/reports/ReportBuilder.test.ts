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
  reportCsv: vi.fn(),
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
    reportCsv: mocks.reportCsv,
    saveReport: mocks.saveReport,
  },
}));
vi.mock('../records/page-export', () => ({ downloadFile: vi.fn() }));
vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'admin', name: 'Admin' } } }));
vi.mock('@/components/ui/sonner', () => ({
  toast: Object.assign(vi.fn(), { success: mocks.toastSuccess, error: mocks.toastError }),
}));
vi.mock('./ReportChart.vue', () => ({
  default: {
    props: ['rows', 'type', 'metricLabel', 'total', 'agg', 'rowsTitle', 'drillable'],
    template: '<svg data-test="chart-svg" :data-total="total" :data-agg="agg"><rect width="10" height="10" /></svg>',
  },
}));
vi.mock('@/components/ui/select', async () => {
  const { h } = await import('vue');
  return {
    Select: {
      props: ['modelValue', 'disabled'],
      emits: ['update:modelValue'],
      setup(props: { modelValue?: string; disabled?: boolean }, { emit, slots }: { emit: (e: string, v: string) => void; slots: { default?: () => import('vue').VNodeChild } }) {
        return () => h('div', { 'data-select-root': '', 'data-value': props.modelValue ?? '' }, [
          h('select', {
            value: props.modelValue ?? '',
            disabled: props.disabled,
            onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
          }),
          slots.default?.(),
        ]);
      },
    },
    SelectTrigger: { template: '<div><slot /></div>' },
    SelectValue: { props: ['placeholder'], template: '<span>{{ placeholder }}</span>' },
    SelectContent: { template: '<div><slot /></div>' },
    SelectItem: { props: ['value'], template: '<div :data-select-item="value"><slot /></div>' },
  };
});
const drillDialogConfigs = vi.hoisted(() => [] as ReportConfig[]);
const gridFormulas = vi.hoisted(() => [] as unknown[]);
vi.mock('./ReportGrid.vue', () => ({
  default: {
    props: ['pivot', 'metricLabel', 'rowsTitle', 'columnsTitle', 'formulas'],
    setup(props: { formulas?: unknown }) {
      return () => {
        gridFormulas.push(props.formulas);
        return h('div', { 'data-test': 'report-grid' });
      };
    },
  },
}));
vi.mock('./ReportDrillDialog.vue', () => ({
  default: {
    props: ['open', 'config', 'request'],
    setup(props: { config: ReportConfig }) {
      return () => {
        drillDialogConfigs.push(props.config);
        return h('div', { 'data-test': 'report-drill' });
      };
    },
  },
}));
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
  drillDialogConfigs.length = 0;
  gridFormulas.length = 0;
  mocks.objectTypes.mockResolvedValue([{ id: 1, key: 'deal', name: 'Сделка', base: 'deal' }]);
  mocks.objectType.mockResolvedValue({ id: 1, key: 'deal', name: 'Сделка', base: 'deal', fields: [], statuses: [] });
  mocks.reportPreferences.mockResolvedValue({ organizationTimeZone: 'Europe/Moscow', timeZone: 'Europe/Moscow' });
  mocks.reportMetrics.mockResolvedValue([]);
  mocks.runReport.mockResolvedValue({
    rows: [{ label: 'Новая', value: 5, color: '#2563eb' }],
    total: 5,
    metricLabel: 'Количество',
  });
  mocks.reportCsv.mockResolvedValue('Статус;QA_CALC_X2;Итого\r\nВ работе;2;1');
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

  it('#743: передаёт серверный result.total и эффективный agg (avg) в ReportChart', async () => {
    mocks.runReport.mockResolvedValue({
      rows: [
        { label: 'Статус A', value: 200, color: null },
        { label: 'Статус B', value: 800, color: null },
      ],
      total: 400,
      metricLabel: 'Среднее: Сумма сделки',
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'deal',
        dimension: { kind: 'status' },
        metric: { kind: 'avg', fieldKey: 'amount' },
        chartType: 'table',
      },
    });

    const chart = el.querySelector<HTMLElement>('[data-test="chart-svg"]')!;
    expect(chart.getAttribute('data-total')).toBe('400');
    expect(chart.getAttribute('data-agg')).toBe('avg');
  });

  it('#743: при сохранённой метрике берёт agg из связанного определения метрики', async () => {
    mocks.reportMetrics.mockResolvedValue([
      {
        id: 42,
        name: 'Средний чек',
        objectTypeKey: 'deal',
        metric: { kind: 'avg', fieldKey: 'amount' },
        createdAt: '2026-12-01T00:00:00Z',
      },
    ]);
    mocks.runReport.mockResolvedValue({
      rows: [{ label: 'Статус A', value: 200, color: null }],
      total: 400,
      metricLabel: 'Среднее: Сумма сделки',
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'deal',
        dimension: { kind: 'status' },
        metric: { kind: 'sum', fieldKey: 'amount' },
        metricId: 42,
        chartType: 'pie',
      },
    });

    const chart = el.querySelector<HTMLElement>('[data-test="chart-svg"]')!;
    expect(chart.getAttribute('data-total')).toBe('400');
    expect(chart.getAttribute('data-agg')).toBe('avg');
  });

  it('#722: выбор в «Измерение (Поле…)» того же поля, что в «Колонки (сводная)», сбрасывает конфликтующую вторую ось', async () => {
    mocks.objectType.mockResolvedValue({
      id: 1,
      key: 'deal',
      name: 'Сделка',
      base: 'deal',
      fields: [
        { id: 1, key: 'amount', name: 'Сумма сделки', type: 'money' },
        { id: 2, key: 'interest', name: 'Интерес', type: 'list' },
      ],
      statuses: [],
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'deal',
        dimension: { kind: 'field', fieldKey: 'amount' },
        dimension2: { kind: 'field', fieldKey: 'interest' },
        metric: { kind: 'count' },
        chartType: 'table',
      },
    });
    mocks.runReport.mockClear();

    // Находим Select поля строк (текущее значение 'amount') и меняем его на 'interest'
    const dimFieldSelect = [...el.querySelectorAll<HTMLSelectElement>('select')]
      .find((s) => s.closest('[data-select-root]')?.getAttribute('data-value') === 'amount')!;
    expect(dimFieldSelect).toBeDefined();
    const opt = document.createElement('option');
    opt.value = 'interest';
    dimFieldSelect.append(opt);
    dimFieldSelect.value = 'interest';
    dimFieldSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    await vi.waitFor(() => expect(mocks.runReport).toHaveBeenCalledTimes(1));
    const sent = mocks.runReport.mock.calls[0]![0] as ReportConfig;
    expect(sent.dimension).toEqual({ kind: 'field', fieldKey: 'interest' });
    expect(sent.dimension2).toBeUndefined();
  });

  it('#725 и #611: смена «Тип объекта» очищает чужие data.* фильтры, fieldKey и чужой metricId (с защитой от гонки)', async () => {
    mocks.objectTypes.mockResolvedValue([
      { id: 1, key: 'deal', name: 'Сделка', base: 'deal' },
      { id: 2, key: 'task', name: 'Задача', base: 'task' },
    ]);
    mocks.reportMetrics.mockResolvedValue([
      {
        id: 42,
        name: 'Сумма сделок',
        objectTypeKey: 'deal',
        metric: { kind: 'sum', fieldKey: 'amount' },
        createdAt: '2026-12-01T00:00:00Z',
      },
    ]);
    mocks.objectType.mockImplementation(async (key: string) => {
      if (key === 'deal') {
        return {
          id: 1,
          key: 'deal',
          name: 'Сделка',
          base: 'deal',
          fields: [
            { id: 1, key: 'amount', name: 'Сумма сделки', type: 'money' },
            { id: 2, key: 'shared_tag', name: 'Общий тег', type: 'string' },
          ],
          statuses: [],
        };
      }
      return {
        id: 2,
        key: 'task',
        name: 'Задача',
        base: 'task',
        fields: [{ id: 3, key: 'shared_tag', name: 'Общий тег', type: 'string' }],
        statuses: [],
      };
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'deal',
        dimension: { kind: 'status' },
        metric: { kind: 'sum', fieldKey: 'amount' },
        metricId: 42,
        chartType: 'bar',
        filter: {
          logic: 'AND',
          items: [
            { field: 'data.amount', op: 'eq', value: 100 },
            { field: 'data.shared_tag', op: 'eq', value: 'ok' },
            { field: 'status', op: 'eq', value: 'new' },
          ],
        },
      },
    });
    mocks.runReport.mockClear();

    // Переключаем Тип объекта со «Сделка» ('deal') на «Задача» ('task')
    const typeSelect = [...el.querySelectorAll<HTMLSelectElement>('select')]
      .find((s) => s.closest('[data-select-root]')?.getAttribute('data-value') === 'deal')!;
    expect(typeSelect).toBeDefined();
    const opt = document.createElement('option');
    opt.value = 'task';
    typeSelect.append(opt);
    typeSelect.value = 'task';
    typeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    await vi.waitFor(() => expect(mocks.runReport).toHaveBeenCalledTimes(1));
    const sent = mocks.runReport.mock.calls[0]![0] as ReportConfig;
    expect(sent.objectTypeKey).toBe('task');
    // Чужая сохранённая метрика отвязана (#611)
    expect(sent.metricId).toBeUndefined();
    expect(sent.metric).toEqual({ kind: 'count' });
    // Чужой data.amount удалён, а общий data.shared_tag и системный status сохранены (#725)
    expect(sent.filter).toEqual({
      logic: 'AND',
      items: [
        { field: 'data.shared_tag', op: 'eq', value: 'ok' },
        { field: 'status', op: 'eq', value: 'new' },
      ],
    });
  });

  it('#742: экспорт CSV передаёт вычисляемые колонки formulas и отбрасывает пустые черновики', async () => {
    mocks.runReport.mockResolvedValue({
      rows: [{ label: 'В работе', value: 1, color: null }],
      total: 1,
      metricLabel: 'Количество',
      pivot: {
        columns: [{ key: '2026-10', label: 'октябрь 2026', color: null, total: 1 }],
        rows: [{ key: 'work', label: 'В работе', color: null, values: [1], total: 1 }],
        grandTotal: 1,
        truncatedRows: 0,
        truncatedColumns: 0,
      },
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'task',
        dimension: { kind: 'status' },
        dimension2: { kind: 'date', dateGranularity: 'month' },
        metric: { kind: 'count' },
        chartType: 'table',
        formulas: [
          { name: 'QA_CALC_X2', expr: 'total * 2' },
          { name: 'Черновик', expr: '   ' },
        ],
      },
    });

    const csvBtn = [...el.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Скачать CSV'))!;
    csvBtn.click();

    await vi.waitFor(() => expect(mocks.reportCsv).toHaveBeenCalledTimes(1));
    const exportedCfg = mocks.reportCsv.mock.calls[0]![0] as ReportConfig;
    expect(exportedCfg.formulas).toEqual([{ name: 'QA_CALC_X2', expr: 'total * 2' }]);
  });

  it('#725: смена типа очищает чужой dimension.fieldKey и игнорирует запоздавший ответ api.objectType', async () => {
    mocks.objectTypes.mockResolvedValue([
      { id: 1, key: 'deal', name: 'Сделка', base: 'deal' },
      { id: 2, key: 'task', name: 'Задача', base: 'task' },
      { id: 3, key: 'contact', name: 'Контакт', base: 'contact' },
    ]);
    let resolveTask!: (v: unknown) => void;
    mocks.objectType.mockImplementation((key: string) => {
      if (key === 'deal') {
        return Promise.resolve({
          id: 1,
          key: 'deal',
          name: 'Сделка',
          base: 'deal',
          fields: [{ id: 1, key: 'amount', name: 'Сумма сделки', type: 'money' }],
          statuses: [],
        });
      }
      if (key === 'task') {
        return new Promise((r) => { resolveTask = r; });
      }
      return Promise.resolve({
        id: 3,
        key: 'contact',
        name: 'Контакт',
        base: 'contact',
        fields: [{ id: 9, key: 'phone', name: 'Телефон', type: 'phone' }],
        statuses: [],
      });
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'deal',
        dimension: { kind: 'field', fieldKey: 'amount' },
        metric: { kind: 'count' },
        chartType: 'bar',
      },
    });
    mocks.runReport.mockClear();

    const typeSelect = [...el.querySelectorAll<HTMLSelectElement>('select')]
      .find((s) => s.closest('[data-select-root]')?.getAttribute('data-value') === 'deal')!;
    const setType = (val: string): void => {
      const opt = document.createElement('option');
      opt.value = val;
      typeSelect.append(opt);
      typeSelect.value = val;
      typeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    };

    // Быстро переключаем deal -> task (медленный) -> contact (быстрый)
    setType('task');
    await nextTick();
    setType('contact');
    await nextTick();

    // Показывается подсказка выбрать поле, а запрос со старым fieldKey='amount' не уходит
    await vi.waitFor(() => expect(el.textContent).toContain('Выберите поле для измерения (группировки).'));
    expect(mocks.runReport).not.toHaveBeenCalled();

    // Запоздавший ответ для 'task' не перетирает список полей 'contact'
    resolveTask({
      id: 2,
      key: 'task',
      name: 'Задача',
      base: 'task',
      fields: [{ id: 5, key: 'stale_task_field', name: 'Чужое поле задачи', type: 'string' }],
      statuses: [],
    });
    await nextTick();
    await Promise.resolve();
    await nextTick();

    expect(el.textContent).toContain('Телефон');
    expect(el.textContent).not.toContain('Чужое поле задачи');
  });

  it('передаёт часовой пояс организации в evalFormulaColumns и отбрасывает пустые черновики формул в drill/PUT/POST', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 2026-12-26 16:00 UTC = 2026-12-27 01:00 в Asia/Yakutsk (UTC+9)
    vi.setSystemTime(new Date('2026-12-26T16:00:00.000Z'));
    mocks.reportPreferences.mockResolvedValue({ organizationTimeZone: 'Asia/Yakutsk', timeZone: 'Asia/Yakutsk' });
    mocks.runReport.mockResolvedValue({
      rows: [{ label: 'В работе', value: 1, color: null }],
      total: 1,
      metricLabel: 'Количество',
      pivot: {
        columns: [{ key: '2026-12', label: 'декабрь 2026', color: null, total: 1 }],
        rows: [{ key: 'work', label: 'В работе', color: null, values: [1], total: 1 }],
        grandTotal: 1,
        truncatedRows: 0,
        truncatedColumns: 0,
      },
    });

    const el = await mountBuilder({
      initialConfig: {
        objectTypeKey: 'deal',
        dimension: { kind: 'status' },
        dimension2: { kind: 'date', dateGranularity: 'month' },
        metric: { kind: 'count' },
        chartType: 'table',
        formulas: [
          { name: 'День', expr: 'DAY(TODAY())' },
          { name: 'Черновик', expr: '   ' },
        ],
      },
      editingReportId: 17,
      initialName: 'Сводная Q4',
    });

    // 1. ReportGrid получил формулу, вычисленную в поясе Asia/Yakutsk (день 27, а не UTC 26)
    const latestFormulas = gridFormulas.at(-1) as Array<{ name: string; values: (number | null)[] }>;
    expect(latestFormulas[0]?.values).toEqual([27]);

    // 2. ReportDrillDialog получил конфиг без пустых черновиков формул
    const latestDrillCfg = drillDialogConfigs.at(-1)!;
    expect(latestDrillCfg.formulas).toEqual([{ name: 'День', expr: 'DAY(TODAY())' }]);

    // 3. saveExistingDirectly (PUT /api/reports/17) отбрасывает пустые черновики
    const saveBtn = el.querySelector<HTMLButtonElement>('[data-test="save-report-btn"]')!;
    const copyBtn = el.querySelector<HTMLButtonElement>('[data-test="save-report-copy-btn"]')!;
    saveBtn.click();
    await vi.waitFor(() => expect(mocks.req).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(copyBtn.disabled).toBe(false));
    const putBody = JSON.parse(String(mocks.req.mock.calls[0]![1].body)) as { config: ReportConfig };
    expect(putBody.config.formulas).toEqual([{ name: 'День', expr: 'DAY(TODAY())' }]);

    // 4. confirmSave (POST /api/reports — сохранение копии) тоже отбрасывает пустые черновики
    copyBtn.click();
    await vi.waitFor(() => expect(document.querySelector('#report-name')).not.toBeNull());
    const dialog = document.querySelector('#report-name')!.closest('[role="dialog"]')!;
    const dialogSaveBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === 'Сохранить')!;
    dialogSaveBtn.click();
    await vi.waitFor(() => expect(mocks.saveReport).toHaveBeenCalledTimes(1));
    const savedCfg = mocks.saveReport.mock.calls[0]![1] as ReportConfig;
    expect(savedCfg.formulas).toEqual([{ name: 'День', expr: 'DAY(TODAY())' }]);
  });
});
