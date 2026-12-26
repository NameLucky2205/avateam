// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { OverviewKpi, OverviewPeriod } from '../api';
import KpiCard from './KpiCard.vue';
import { previousPeriodLabel } from './overview-format';

let app: App;
const host = document.createElement('div');

function mount(patch: Partial<OverviewKpi> = {}) {
  const kpi: OverviewKpi = { key: 'todayDue', label: 'Срок сегодня', value: 4, prevValue: 0, format: 'number', ...patch };
  const period = ref<OverviewPeriod>('week');
  const select = vi.fn();
  app = createApp(() => h(KpiCard, { kpi, subtitle: previousPeriodLabel(period.value), onSelect: select }));
  app.mount(host);
  return { period, select };
}

afterEach(() => app.unmount());

describe('Динамика показателя в обзоре', () => {
  it('показывает календарь с часами, абсолютное изменение и выбранный период', async () => {
    const { period, select } = mount();
    expect(host.querySelector('.v5b-glass-icon[data-icon-name="calendar-clock"]')).not.toBeNull();
    expect(host.textContent).toContain('+4');
    expect(host.textContent).toContain('к прошлой неделе');
    expect(host.textContent).toContain('было 0');
    expect(host.textContent).not.toContain('сравнивать не с чем');
    for (const [key, label] of [
      ['today', 'ко вчерашнему дню'], ['month', 'к прошлому месяцу'], ['quarter', 'к прошлому кварталу'],
    ] as const) {
      period.value = key;
      await nextTick();
      expect(host.textContent).toContain(label);
      expect(host.textContent).not.toContain('к прошлой неделе');
    }
    host.querySelector<HTMLElement>('[role="button"]')!.click();
    expect(select).toHaveBeenCalledWith('todayDue');
  });

  it('показывает причину отсутствия сравнения только при неизвестной базе', () => {
    mount({ prevValue: null });
    expect(host.textContent).toContain('сравнивать не с чем');
    expect(host.textContent).not.toContain('было');
  });

  it('если текущей конверсии нет, сохраняет нулевую базу', () => {
    mount({ key: 'conversion', format: 'percent', value: null });
    expect(host.textContent).toContain('было 0%');
    expect(host.textContent).not.toContain('сравнивать не с чем');
  });
});
