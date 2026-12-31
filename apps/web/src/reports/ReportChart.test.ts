// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReportChartType, ReportMetricKind, ReportRow } from '../api';
import ReportChart from './ReportChart.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

async function mountLine(labels: string[]): Promise<Array<{ x: number; anchor: string; label: string }>> {
  host = document.createElement('div');
  document.body.append(host);
  const rows: ReportRow[] = labels.map((label, i) => ({
    key: String(i),
    label,
    value: (i + 1) * 10,
    color: null,
  }));
  app = createApp({
    render: () => h(ReportChart, { rows, type: 'line', metricLabel: 'Количество' }),
  });
  app.mount(host);
  await nextTick();
  const texts = [...host.querySelectorAll('svg[data-chart-kind="line"] text')];
  return texts.map((el) => {
    const title = el.querySelector('title');
    const text = [...el.childNodes]
      .filter((n) => n !== title && n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent ?? '')
      .join('')
      .trim();
    return {
      x: Number(el.getAttribute('x')),
      anchor: el.getAttribute('text-anchor') ?? 'middle',
      label: text,
    };
  });
}

function bounds(t: { x: number; anchor: string; label: string }): { left: number; right: number } {
  const width = Math.max(t.label.length * 8, 24);
  if (t.anchor === 'start') return { left: t.x, right: t.x + width };
  if (t.anchor === 'end') return { left: t.x - width, right: t.x };
  return { left: t.x - width / 2, right: t.x + width / 2 };
}

describe('ReportChart line X-axis ticks (C2C-02)', () => {
  it('для n = 7 русских ФИО не сталкивает предпоследнюю и последнюю подписи', async () => {
    const names = [
      'Александр Смирнов',
      'Мария Кузнецова',
      'Дмитрий Соколов',
      'Елена Морозова',
      'Сергей Волков',
      'Пётр Петров',
      'Борис Белов',
    ];
    const ticks = await mountLine(names);

    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks[0]!.anchor).toBe('start');
    expect(ticks.at(-1)!.anchor).toBe('end');
    expect(ticks.at(-1)!.label).toBe('Борис Белов');
    // Предпоследняя подпись «Пётр Петров» не должна прилипать к «Борис Белов».
    expect(ticks.map((t) => t.label)).not.toContain('Пётр Петров');

    for (const tick of ticks) {
      expect(tick.label.length).toBeLessThanOrEqual(14);
    }
    for (let i = 1; i < ticks.length; i++) {
      const prev = ticks[i - 1]!;
      const curr = ticks[i]!;
      expect(curr.x - prev.x).toBeGreaterThanOrEqual(95);
      expect(bounds(prev).right + 16).toBeLessThanOrEqual(bounds(curr).left);
    }
  });

  it.each([5, 6, 8, 12])('для n = %i длинных русских ФИО нет перекрытий подписей оси X', async (n) => {
    const names = Array.from({ length: n }, (_, i) => `Константин Александрович ${i + 1}`);
    const ticks = await mountLine(names);

    expect(ticks.length).toBeGreaterThanOrEqual(2);
    for (const tick of ticks) {
      expect(tick.label.length).toBeLessThanOrEqual(14);
    }
    for (let i = 1; i < ticks.length; i++) {
      const prev = ticks[i - 1]!;
      const curr = ticks[i]!;
      expect(curr.x - prev.x).toBeGreaterThanOrEqual(95);
      expect(bounds(prev).right + 16).toBeLessThanOrEqual(bounds(curr).left);
    }
  });

  it('для коротких дат при n = 7 сохраняет плотные 5 подписей без перекрытия', async () => {
    const dates = ['01.10', '02.10', '03.10', '04.10', '05.10', '06.10', '07.10'];
    const ticks = await mountLine(dates);

    expect(ticks).toHaveLength(5);
    expect(ticks[0]!.label).toBe('01.10');
    expect(ticks.at(-1)!.label).toBe('07.10');
  });
});

async function mountChart(props: {
  rows: ReportRow[];
  type: ReportChartType;
  metricLabel: string;
  total?: number;
  agg?: ReportMetricKind;
  pieTotal?: number;
}): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(ReportChart, props) });
  app.mount(host);
  await nextTick();
  return host;
}

describe('#743 — ReportChart: серверный total и неаддитивные метрики avg/min/max', () => {
  const sampleRows: ReportRow[] = [
    { key: 'a', label: 'Статус A', value: 200, color: null },
    { key: 'b', label: 'Статус B', value: 800, color: null },
  ];

  it.each([
    ['avg', 400],
    ['min', 100],
    ['max', 800],
  ] as const)('таблица (%s): в tfoot показывает серверный total (%i), не сумму 1 000 и без колонки долей %%', async (agg, serverTotal) => {
    const el = await mountChart({
      rows: sampleRows,
      type: 'table',
      metricLabel: 'Сумма сделки',
      total: serverTotal,
      agg,
    });

    const headers = [...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toEqual(['Значение', 'Сумма сделки']);
    expect(el.textContent).not.toContain('Доля');
    expect(el.textContent).not.toContain('%');

    const footCells = [...el.querySelectorAll('tfoot td')].map((td) => td.textContent?.trim());
    expect(footCells).toEqual(['Итого', String(serverTotal)]);
  });

  it.each([
    ['avg', 400, 'Среднее'],
    ['min', 100, 'Минимум'],
    ['max', 800, 'Максимум'],
  ] as const)('круговая (%s): в центре показывает %s и серверный total (%i), без ложных долей %%', async (agg, serverTotal, expectedLabel) => {
    const el = await mountChart({
      rows: sampleRows,
      type: 'pie',
      metricLabel: 'Сумма сделки',
      total: serverTotal,
      agg,
    });

    expect(el.querySelector('text[data-pie-label]')?.textContent?.trim()).toBe(expectedLabel);
    expect(el.querySelector('text[data-pie-total]')?.textContent?.trim()).toBe(String(serverTotal));
    expect(el.querySelector('ul')?.textContent).not.toContain('%');
    for (const path of el.querySelectorAll('svg[data-chart-kind="pie"] path')) {
      expect(path.getAttribute('aria-label')).not.toContain('%');
      expect(path.querySelector('title')?.textContent).not.toContain('%');
    }
  });

  it('столбцы (avg): подсказка строки не показывает ложную долю в процентах', async () => {
    const el = await mountChart({
      rows: sampleRows,
      type: 'bar',
      metricLabel: 'Среднее: Сумма сделки',
      total: 400,
      agg: 'avg',
    });

    const titles = [...el.querySelectorAll('[title]')].map((node) => node.getAttribute('title') ?? '');
    expect(titles.some((t) => t.includes('%'))).toBe(false);
  });

  it('неаддитивная метрика без переданного total никогда не складывает строки', async () => {
    const tableEl = await mountChart({
      rows: sampleRows,
      type: 'table',
      metricLabel: 'Среднее: Сумма сделки',
      agg: 'avg',
    });
    expect(tableEl.querySelector('tfoot')).toBeNull();
    expect(tableEl.textContent).not.toContain('1\u00a0000');
    expect(tableEl.textContent).not.toContain('1 000');

    app?.unmount();
    host?.remove();

    const pieEl = await mountChart({
      rows: sampleRows,
      type: 'pie',
      metricLabel: 'Среднее: Сумма сделки',
      agg: 'avg',
    });
    expect(pieEl.querySelector('text[data-pie-total]')?.textContent?.trim()).toBe('—');
  });

  it('аддитивная метрика (sum/count): таблица использует серверный total при усечении и сохраняет доли %%', async () => {
    const el = await mountChart({
      rows: sampleRows,
      type: 'table',
      metricLabel: 'Сумма сделки',
      total: 1500,
      agg: 'sum',
    });

    const headers = [...el.querySelectorAll('thead th')].map((th) => th.textContent?.trim());
    expect(headers).toEqual(['Значение', 'Сумма сделки', 'Доля']);
    const bodyText = el.querySelector('tbody')?.textContent ?? '';
    expect(bodyText).toContain('20%');
    expect(bodyText).toContain('80%');
    const footCells = [...el.querySelectorAll('tfoot td')].map((td) => td.textContent?.trim());
    expect(footCells[0]).toBe('Итого');
    expect(footCells[1]?.replace(/\s/g, '')).toBe('1500');
    expect(footCells[2]).toBe('100%');
  });
});

describe('#761 — ReportChart: столбчатая диаграмма не обрезает большие числа', () => {
  it('расширяет колонку значения по содержимому без фиксированного w-20 и показывает 123 456 789 012 целиком', async () => {
    const el = await mountChart({
      rows: [
        { key: 'big', label: 'Крупная группа', value: 123_456_789_012, color: null },
        { key: 'small', label: 'Малая группа', value: 50, color: null },
      ],
      type: 'bar',
      metricLabel: 'Сумма',
      agg: 'sum',
    });

    const valueEls = [...el.querySelectorAll<HTMLElement>('[data-bar-value]')];
    expect(valueEls).toHaveLength(2);
    const bigEl = valueEls[0]!;
    const smallEl = valueEls[1]!;

    expect(bigEl.textContent?.replace(/\s/g, '')).toBe('123456789012');
    expect(bigEl.getAttribute('title')?.replace(/\s/g, '')).toBe('123456789012');
    expect(bigEl.classList.contains('w-20')).toBe(false);
    expect(bigEl.classList.contains('whitespace-nowrap')).toBe(true);
    // Обе строки получают одинаковую минимальную ширину колонки значения,
    // достаточную для 15-символьного «123 456 789 012», чтобы бары были на одной шкале.
    expect(bigEl.style.minWidth).toBe('max(5rem, 16ch)');
    expect(smallEl.style.minWidth).toBe('max(5rem, 16ch)');
  });
});

describe('#760 — ReportChart: линейный график корректно отображает отрицательные значения', () => {
  const LINE_TOP = 18;
  const LINE_BASE = 190; // LINE_H (224) - LINE_PAD.bottom (34)

  it('для смешанных значений [100, -50, 0, -100] держит все точки внутри области графика и рисует линию нуля', async () => {
    const el = await mountChart({
      rows: [
        { key: 'a', label: 'Янв', value: 100, color: null },
        { key: 'b', label: 'Фев', value: -50, color: null },
        { key: 'c', label: 'Мар', value: 0, color: null },
        { key: 'd', label: 'Апр', value: -100, color: null },
      ],
      type: 'line',
      metricLabel: 'Баланс',
      agg: 'sum',
    });

    const circles = [...el.querySelectorAll('svg[data-chart-kind="line"] circle')];
    expect(circles).toHaveLength(4);
    const ys = circles.map((c) => Number(c.getAttribute('cy')));
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(LINE_TOP);
      expect(y).toBeLessThanOrEqual(LINE_BASE);
    }
    expect(ys[0]).toBeCloseTo(18, 3);   // +100
    expect(ys[1]).toBeCloseTo(147, 3);  // -50
    expect(ys[2]).toBeCloseTo(104, 3);  // 0
    expect(ys[3]).toBeCloseTo(190, 3);  // -100

    const zeroLine = el.querySelector('svg[data-chart-kind="line"] line[data-zero-line]');
    expect(zeroLine).not.toBeNull();
    expect(Number(zeroLine!.getAttribute('y1'))).toBeCloseTo(104, 3);

    expect(el.querySelector('[data-line-min]')?.textContent).toContain('-100');
    expect(el.querySelector('[data-line-max]')?.textContent).toContain('100');
  });

  it('когда все значения отрицательные [-10, -50, -100], все точки внутри SVG и «Макс» показывает -10, а не 0', async () => {
    const el = await mountChart({
      rows: [
        { key: 'a', label: 'A', value: -10, color: null },
        { key: 'b', label: 'B', value: -50, color: null },
        { key: 'c', label: 'C', value: -100, color: null },
      ],
      type: 'line',
      metricLabel: 'Отклонение',
      agg: 'sum',
    });

    const circles = [...el.querySelectorAll('svg[data-chart-kind="line"] circle')];
    expect(circles).toHaveLength(3);
    const ys = circles.map((c) => Number(c.getAttribute('cy')));
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(LINE_TOP);
      expect(y).toBeLessThanOrEqual(LINE_BASE);
    }
    expect(ys[0]).toBeCloseTo(35.2, 3); // -10 (шкала [-100..0])
    expect(ys[1]).toBeCloseTo(104, 3);  // -50
    expect(ys[2]).toBeCloseTo(190, 3);  // -100

    const zeroLine = el.querySelector('svg[data-chart-kind="line"] line[data-zero-line]');
    expect(zeroLine).not.toBeNull();
    expect(Number(zeroLine!.getAttribute('y1'))).toBeCloseTo(18, 3);

    expect(el.querySelector('[data-line-min]')?.textContent).toContain('-100');
    const maxText = el.querySelector('[data-line-max]')?.textContent ?? '';
    expect(maxText).toContain('-10');
    expect(maxText).not.toMatch(/Макс:\s*0$/);
  });

  it('для положительных и нулевых значений сохраняет прежнюю шкалу без линии отрицательных и без Мин', async () => {
    const el = await mountChart({
      rows: [
        { key: 'a', label: 'A', value: 0, color: null },
        { key: 'b', label: 'B', value: 50, color: null },
        { key: 'c', label: 'C', value: 100, color: null },
      ],
      type: 'line',
      metricLabel: 'Выручка',
      agg: 'sum',
    });

    const ys = [...el.querySelectorAll('svg[data-chart-kind="line"] circle')].map((c) => Number(c.getAttribute('cy')));
    expect(ys[0]).toBeCloseTo(190, 3);
    expect(ys[1]).toBeCloseTo(104, 3);
    expect(ys[2]).toBeCloseTo(18, 3);
    expect(el.querySelector('line[data-zero-line]')).toBeNull();
    expect(el.querySelector('[data-line-min]')).toBeNull();
    expect(el.querySelector('[data-line-max]')?.textContent).toContain('100');
  });
});

describe('L3 — ReportChart: валидация row.color против CSS-инъекции', () => {
  it('принимает только безопасный hex-цвет (#RGB..#RRGGBBAA), а произвольные строки заменяет палитрой', async () => {
    const rows: ReportRow[] = [
      { key: 'ok', label: 'Валидный', value: 10, color: '#2563eb' },
      { key: 'bad1', label: 'Инъекция', value: 10, color: 'red; background-image: url(https://evil.test/x)' },
      { key: 'bad2', label: 'Функция', value: 10, color: 'url(javascript:alert(1))' },
      { key: 'bad3', label: 'RGB', value: 10, color: 'rgb(255, 0, 0)' },
    ];

    const tableEl = await mountChart({ rows, type: 'table', metricLabel: 'Количество', agg: 'count' });
    const dots = [...tableEl.querySelectorAll<HTMLElement>('tbody span.rounded-full')];
    expect(dots).toHaveLength(4);
    expect(dots[0]!.style.background).toMatch(/#2563eb|rgb\(37,\s*99,\s*235\)/i);
    for (const dot of dots.slice(1)) {
      expect(dot.style.background).toContain('var(--color-data-');
      expect(dot.getAttribute('style') ?? '').not.toContain('evil.test');
      expect(dot.getAttribute('style') ?? '').not.toContain('javascript:');
    }

    app?.unmount();
    host?.remove();

    const pieEl = await mountChart({ rows, type: 'pie', metricLabel: 'Количество', agg: 'count' });
    const fills = [...pieEl.querySelectorAll('svg[data-chart-kind="pie"] path')].map((p) => p.getAttribute('fill'));
    expect(fills[0]).toBe('#2563eb');
    expect(fills[1]).toMatch(/^var\(--color-data-/);
    expect(fills[2]).toMatch(/^var\(--color-data-/);
    expect(fills[3]).toMatch(/^var\(--color-data-/);
  });
});
