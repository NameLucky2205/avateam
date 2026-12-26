import { describe, expect, it } from 'vitest';
import { computeDelta, formatKpiBase } from './overview-format';
import type { OverviewKpi } from '../api';

/**
 * Жучок №203: «Открытые задачи (мои) 11 · +57%» одинаково для «Сегодня»,
 * «Недели» и «Квартала». Процент считается к своей точке сравнения, но саму
 * базу плитка не показывала — проверить, верно ли, было нечем. Теперь рядом с
 * процентом — «было N».
 */
const kpi = (over: Partial<OverviewKpi>): OverviewKpi =>
  ({ key: 'openTasks', label: 'Открытые задачи', value: 11, prevValue: 7, format: 'number', ...over } as OverviewKpi);

describe('formatKpiBase', () => {
  it('база сравнения в формате плитки', () => {
    expect(formatKpiBase(kpi({}))).toBe('было 7');
    expect(formatKpiBase(kpi({ format: 'money', value: 2_000_000, prevValue: 1_500_000 }))).toMatch(/^было 1\s?500\s?000 ₽$/);
  });

  it('нулевая база форматируется как «было 0», а null — пусто', () => {
    expect(formatKpiBase(kpi({ value: 2, prevValue: 0 }))).toBe('было 0');
    expect(formatKpiBase(kpi({ prevValue: null }))).toBe('');
  });
});

describe('computeDelta', () => {
  it('неизменный пайплайн 12 000 ₽ ко вчерашнему дню показывает 0% и базу', () => {
    const d = computeDelta(kpi({ key: 'pipeline', format: 'money', value: 12_000, prevValue: 12_000 }));
    expect(d).toMatchObject({ show: true, percent: 0, direction: 'flat', label: '0%' });
  });

  it('к нулю показывает абсолютное изменение и учитывает обратную оценку просрочек', () => {
    expect(computeDelta(kpi({ key: 'todayDue', value: 2, prevValue: 0 }))).toEqual({
      show: true, percent: null, direction: 'up', positive: true, label: '+2',
    });
    expect(computeDelta(kpi({ key: 'overdue', value: 3, prevValue: 0, invertDelta: true })))
      .toMatchObject({ label: '+3', direction: 'up', positive: false });
  });

  it('показывает знак, рубли и процентные пункты только при нулевой базе', () => {
    const money = computeDelta(kpi({ format: 'money', value: -12_345.5, prevValue: 0 }));
    expect(money).toMatchObject({ direction: 'down', positive: false, percent: null });
    expect(money.label).toMatch(/^-12\s345,5 ₽$/);
    expect(computeDelta(kpi({ format: 'money', value: 40, prevValue: 0 })).label).toBe('+40 ₽');
    expect(computeDelta(kpi({ format: 'percent', value: 12.5, prevValue: 0 })).label).toBe('+12,5 п.п.');
    expect(computeDelta(kpi({ format: 'percent', value: 0.0025, prevValue: 0 })).label).toBe('+0,0025 п.п.');
    expect(computeDelta(kpi({ format: 'percent', value: 15, prevValue: 20 })).label).toBe('-25%');
  });

  it('различает два нуля и отсутствие данных', () => {
    expect(computeDelta(kpi({ value: 0, prevValue: 0 }))).toMatchObject({
      show: true, direction: 'flat', label: 'без изменений', percent: null,
    });
    expect(computeDelta(kpi({ value: null, prevValue: 0 })).show).toBe(false);
    expect(computeDelta(kpi({ value: 0, prevValue: null })).show).toBe(false);
  });
});
