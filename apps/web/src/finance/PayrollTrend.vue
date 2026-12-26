<script setup lang="ts">
import { computed, ref } from 'vue';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { PayrollReport } from '../api';
import { monthTitle } from './money-view';
import { currentPeriod, previousPeriod, sum } from './payroll-view';
import { t } from '@/i18n';

const props = defineProps<{ report: PayrollReport }>();
const metrics = [
  { key: 'accrued', label: t('Начислено'), previous: 'previous' },
  { key: 'bonus', label: t('Премии'), previous: 'previousBonus' },
  { key: 'cost', label: t('Затраты работодателя'), previous: 'previousCost' },
] as const;
const periods = computed(() => [currentPeriod(props.report), previousPeriod(props.report)]);
const comparison = computed(() => metrics.map(metric => ({
  label: metric.label,
  values: [props.report.totals[metric.key], props.report.totals[metric.previous]],
})));
type TrendMetric = typeof metrics[number]['key'] | 'parts';
const showTrend = (props.report.trend?.length ?? 0) > 1;
const metric = ref<TrendMetric>(showTrend ? 'accrued' : 'parts');
const bars = computed(() => {
  const key = metric.value;
  if (key !== 'parts') {
    return (props.report.trend ?? []).map(point => ({ label: monthTitle(point.month), value: point[key] }));
  }
  const totals = props.report.totals;
  return [
    { label: t('Оклад'), value: totals.salary },
    { label: t('Премии'), value: totals.bonus },
    { label: t('Доплаты и надбавки'), value: totals.allowances },
    { label: t('Компенсации'), value: totals.compensation },
    { label: t('Прочие начисления'), value: totals.other },
  ];
});

// Корректировки могут быть отрицательными. Ноль на шкале общий для всех строк графика.
function scale(values: Array<number | null | undefined>) {
  const known = values.filter((v): v is number => v != null);
  const min = Math.min(0, ...known);
  const span = Math.max(0, ...known) - min || 1;
  return (value: number) => ({
    left: (Math.min(0, value) - min) / span * 100 + '%',
    width: Math.abs(value) / span * 100 + '%',
  });
}
const pairScale = computed(() => scale(comparison.value.flatMap(pair => pair.values)));
const barScale = computed(() => scale(bars.value.map(bar => bar.value)));
</script>

<template>
  <div class="mb-3 grid gap-3 lg:grid-cols-2">
    <section class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card" :aria-label="t('Сравнение периодов')">
      <h3 class="text-sm font-semibold">{{ t('Сравнение периодов') }}</h3>
      <div class="my-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span v-for="(period, i) in periods" :key="period" class="inline-flex items-center gap-1.5">
          <i class="size-2 rounded-sm" :class="i ? 'bg-muted-foreground/50' : 'bg-primary'"></i>{{ period }}
        </span>
      </div>
      <div v-for="pair in comparison" :key="pair.label" class="mt-2 text-xs">
        <h4 class="mb-1 flex flex-wrap justify-between gap-1 font-medium">
          {{ pair.label }}
          <span v-if="pair.label === 'Начислено'" class="tabular-nums text-muted-foreground"> {{ t('Изменение') }} {{ sum(report.totals.delta, true) }}
          </span>
        </h4>
        <div v-for="(value, i) in pair.values" :key="i" class="flex items-center gap-3 tabular-nums">
          <span class="sr-only">{{ periods[i] }}</span>
          <div class="relative h-2 flex-1 rounded-sm" :class="{ 'bg-muted': value != null }" aria-hidden="true">
            <div v-if="value != null" class="absolute h-full rounded-sm" :class="i ? 'bg-muted-foreground/50' : 'bg-primary'" :style="pairScale(value)"></div>
          </div>
          <span class="min-w-28 text-right" :class="{ 'text-muted-foreground': i }">{{ sum(value) }}</span>
        </div>
      </div>
    </section>
    <section class="min-w-0 rounded-card border border-border bg-card p-4 shadow-card" :aria-label="t('Начисления за выбранный период')">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold">{{ metric === 'parts' ? t('Состав начислений') : t('Динамика по месяцам') }}</h3>
        <Select v-if="showTrend" :model-value="metric" @update:model-value="(v) => { metric = String(v) as TrendMetric; }">
          <SelectTrigger :aria-label="t('Показатель графика')" class="h-8 w-auto min-w-[11rem] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="item in metrics" :key="item.key" :value="item.key">{{ item.label }}</SelectItem>
            <SelectItem value="parts">{{ t('Состав начислений') }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <ul class="max-h-56 space-y-3 overflow-y-auto pe-1 text-xs" :tabindex="bars.length > 5 ? 0 : undefined">
        <li v-for="bar in bars" :key="bar.label">
          <div class="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
            <span>{{ bar.label }}</span>
            <span class="font-medium tabular-nums">{{ sum(bar.value) }}</span>
          </div>
          <div class="relative h-2 rounded-sm" :class="{ 'bg-muted': bar.value != null }" aria-hidden="true">
            <div v-if="bar.value != null" class="absolute h-full rounded-sm bg-[var(--color-data-5)]" :style="barScale(bar.value)"></div>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
