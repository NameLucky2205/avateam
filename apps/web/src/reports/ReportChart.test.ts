// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReportRow } from '../api';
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
