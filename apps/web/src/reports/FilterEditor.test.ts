// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { ReportFilter } from '../api';
import FilterEditor from './FilterEditor.vue';
import DashboardChartCard from '../overview/DashboardChartCard.vue';

const mocks = vi.hoisted(() => ({
  runReport: vi.fn(),
  sectionOpen: vi.fn(() => true),
}));

vi.mock('../api', () => ({
  api: { runReport: mocks.runReport },
}));
vi.mock('../auth', () => ({
  sectionOpen: mocks.sectionOpen,
}));
vi.mock('./ReportDrillDialog.vue', () => ({ default: { template: '<div />' } }));

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.clearAllMocks();
});

async function mountFilter(initial: ReportFilter | undefined): Promise<{
  el: HTMLDivElement;
  model: ReturnType<typeof ref<ReportFilter | undefined>>;
}> {
  host = document.createElement('div');
  document.body.append(host);
  const model = ref<ReportFilter | undefined>(initial);
  app = createApp({
    render: () => h(FilterEditor, {
      modelValue: model.value,
      fields: [
        { id: 1, key: 'amount', name: 'Сумма сделки', type: 'money' } as never,
        { id: 2, key: 'tags', name: 'Теги', type: 'multilist' } as never,
        { id: 3, key: 'deadline', name: 'Дата оплаты', type: 'date' } as never,
        { id: 4, key: 'notes', name: 'Заметки', type: 'text' } as never,
      ],
      'onUpdate:modelValue': (v: ReportFilter | undefined) => { model.value = v; },
    }),
  });
  app.mount(host);
  await nextTick();
  return { el: host, model };
}

describe('#518 — FilterEditor: неполный оператор between помечается как незаполненный', () => {
  const INCOMPLETE_HINT = 'Условие не заполнено — в отчёте не учитывается';

  it.each([
    ['обе границы пустые', ['', '']],
    ['пустая верхняя граница', [10, '']],
    ['пустая нижняя граница', ['', 20]],
    ['пробельная граница', ['   ', '20']],
    ['null в границе', [null, 20]],
    ['undefined в границе', [10, undefined]],
    ['один элемент в массиве', [10]],
  ])('помечает between как незаполненное: %s', async (_name, value) => {
    const { el } = await mountFilter({
      logic: 'AND',
      items: [{ field: 'id', op: 'between', value }],
    });
    expect(el.textContent).toContain(INCOMPLETE_HINT);
  });

  it.each([
    ['числовые границы с нулём', [0, 10]],
    ['числовые границы', [10, 20]],
    ['границы дат', ['2026-01-01', '2026-02-01']],
  ])('не помечает заполненный between как незаполненный: %s', async (_name, value) => {
    const { el } = await mountFilter({
      logic: 'AND',
      items: [{ field: 'id', op: 'between', value }],
    });
    expect(el.textContent).not.toContain(INCOMPLETE_HINT);
  });

  it('снятие пометки происходит только после заполнения обеих границ between', async () => {
    const { el, model } = await mountFilter({
      logic: 'AND',
      items: [{ field: 'id', op: 'between', value: ['', ''] }],
    });
    expect(el.textContent).toContain(INCOMPLETE_HINT);

    const inputs = [...el.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs).toHaveLength(2);

    inputs[0]!.value = '10';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(model.value?.items[0]?.value).toEqual([10, '']);
    expect(el.textContent).toContain(INCOMPLETE_HINT);

    inputs[1]!.value = '20';
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(model.value?.items[0]?.value).toEqual([10, 20]);
    expect(el.textContent).not.toContain(INCOMPLETE_HINT);
  });

  it('is_null и eq=0 считаются заполненными, а eq с пробелами — нет', async () => {
    const { el } = await mountFilter({
      logic: 'AND',
      items: [
        { field: 'dueAt', op: 'is_null' },
        { field: 'id', op: 'eq', value: 0 },
      ],
    });
    expect(el.textContent).not.toContain(INCOMPLETE_HINT);

    app?.unmount();
    host?.remove();

    const { el: el2 } = await mountFilter({
      logic: 'AND',
      items: [{ field: 'title', op: 'eq', value: '   ' }],
    });
    expect(el2.textContent).toContain(INCOMPLETE_HINT);
  });

  it('#713: пустой и полупустой between на дате (createdAt) и тексте (title) помечается незаполненным', async () => {
    for (const item of [
      { field: 'createdAt', op: 'between' as const, value: ['', ''] },
      { field: 'createdAt', op: 'between' as const, value: ['2026-12-01', ''] },
      { field: 'title', op: 'between' as const, value: ['', ''] },
    ]) {
      app?.unmount();
      host?.remove();
      const { el } = await mountFilter({ logic: 'AND', items: [item] });
      expect(el.textContent).toContain(INCOMPLETE_HINT);
    }
  });
});

describe('#600 / #601 / #602 / #603 — FilterEditor: типизация ввода и операторов', () => {
  it('#603: contains и startswith на числовых полях (id, data.amount) передают строку, а не число', async () => {
    const { el, model } = await mountFilter({
      logic: 'AND',
      items: [
        { field: 'id', op: 'contains', value: '' },
        { field: 'data.amount', op: 'startswith', value: '' },
      ],
    });
    const inputs = [...el.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs).toHaveLength(2);

    inputs[0]!.value = '42';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    inputs[1]!.value = '050';
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    expect(model.value?.items[0]?.value).toBe('42');
    expect(typeof model.value?.items[0]?.value).toBe('string');
    expect(model.value?.items[1]?.value).toBe('050');
    expect(typeof model.value?.items[1]?.value).toBe('string');
  });

  it('#602: поля дат рендерят input[type=date] для YYYY-MM-DD и не приводят значение к числу', async () => {
    const { el, model } = await mountFilter({
      logic: 'AND',
      items: [
        { field: 'createdAt', op: 'lte', value: '' },
        { field: 'dueAt', op: 'gte', value: '2026-12-27T10:00:00Z' },
        { field: 'data.deadline', op: 'between', value: ['2026-01-01', ''] },
      ],
    });
    const inputs = [...el.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs).toHaveLength(4);
    expect(inputs[0]!.type).toBe('date');
    // Сохранённый полный ISO-timestamp остаётся текстовым, чтобы браузер не сбросил его в пустой input.
    expect(inputs[1]!.type).toBe('text');
    expect(inputs[2]!.type).toBe('date');
    expect(inputs[3]!.type).toBe('date');

    inputs[0]!.value = '2026-12-27';
    inputs[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(model.value?.items[0]?.value).toBe('2026-12-27');
  });

  it('#601: multilist-поле сохраняет строковое значение для eq и не приводит числа к Number', async () => {
    const { el, model } = await mountFilter({
      logic: 'AND',
      items: [{ field: 'data.tags', op: 'eq', value: '' }],
    });
    const input = el.querySelector<HTMLInputElement>('input')!;
    input.value = '100';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(model.value?.items[0]?.value).toBe('100');
    expect(typeof model.value?.items[0]?.value).toBe('string');
  });
});

describe('#743 — DashboardChartCard передаёт серверный total и agg в ReportChart', () => {
  it.each(['table', 'pie'] as const)('карточка дашборда (%s) с метрикой avg показывает 400 вместо суммы 1 000 и без %%', async (chartType) => {
    mocks.sectionOpen.mockReturnValue(true);
    mocks.runReport.mockResolvedValue({
      rows: [
        { key: 'a', label: 'Статус A', value: 200, color: null },
        { key: 'b', label: 'Статус B', value: 800, color: null },
      ],
      total: 400,
      metricLabel: 'Среднее: Сумма сделки',
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(DashboardChartCard, {
        title: 'Средний чек по статусам',
        config: {
          objectTypeKey: 'deal',
          dimension: { kind: 'status' },
          metric: { kind: 'avg', fieldKey: 'amount' },
          chartType,
        },
      }),
    });
    app.mount(host);
    await vi.waitFor(() => expect(mocks.runReport).toHaveBeenCalled());
    await nextTick();
    await Promise.resolve();
    await nextTick();

    if (chartType === 'table') {
      const footCells = [...host.querySelectorAll('tfoot td')].map((td) => td.textContent?.trim());
      expect(footCells).toEqual(['Итого', '400']);
      expect(host.textContent).not.toContain('%');
    } else {
      expect(host.querySelector('text[data-pie-label]')?.textContent?.trim()).toBe('Среднее');
      expect(host.querySelector('text[data-pie-total]')?.textContent?.trim()).toBe('400');
      expect(host.querySelector('ul')?.textContent).not.toContain('%');
    }
  });
});
