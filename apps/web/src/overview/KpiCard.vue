<script setup lang="ts">
// Карточка KPI с динамикой vs прошлый период. Кликабельна (drill-down).
import { computed } from 'vue';
import type { OverviewKpi } from '../api';
import { Card } from '@/components/ui/card';
import { computeDelta, formatKpiBase, formatKpiValue } from './overview-format';
import {
  TrendingUp, TrendingDown, Minus, GlassIcon, type GlassIconName, type LucideIcon,
} from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{ kpi: OverviewKpi; subtitle?: string }>();
const emit = defineEmits<{ (e: 'select', key: string): void }>();

type Tone = 'primary' | 'success' | 'destructive' | 'neutral';

// Иконка + базовый тон по ключу KPI (резервный — нейтральный).
interface KpiMeta { glass: GlassIconName; tone: Tone }
const KPI_META: Record<string, KpiMeta> = {
  open: { glass: 'tasks', tone: 'primary' },
  openTasks: { glass: 'tasks', tone: 'primary' },
  today: { glass: 'calendar-clock', tone: 'neutral' },
  todayDue: { glass: 'calendar-clock', tone: 'neutral' },
  overdue: { glass: 'alarm-clock', tone: 'destructive' },
  pipeline: { glass: 'sales', tone: 'primary' },
  conversion: { glass: 'star', tone: 'success' },
  conv: { glass: 'star', tone: 'success' },
};
const meta = computed<KpiMeta>(() => KPI_META[props.kpi.key] ?? { glass: 'overview', tone: 'neutral' });

const valueText = computed<string>(() => formatKpiValue(props.kpi));
const delta = computed(() => computeDelta(props.kpi));
const baseText = computed<string>(() => formatKpiBase(props.kpi));

const deltaIcon = computed<LucideIcon>(() => {
  if (delta.value.direction === 'up') return TrendingUp;
  if (delta.value.direction === 'down') return TrendingDown;
  return Minus;
});

const TOP_BAR_CLASS: Record<Tone, string> = {
  primary: 'bg-primary/65',
  success: 'bg-[var(--success)]/70',
  destructive: 'bg-destructive/75',
  neutral: 'bg-border',
};
const VALUE_CLASS: Record<Tone, string> = {
  primary: 'text-primary',
  success: 'text-[var(--success)]',
  destructive: 'text-destructive',
  neutral: 'text-foreground',
};

const deltaClass = computed<string>(() => {
  if (!delta.value.show) return 'text-muted-foreground';
  if (delta.value.direction === 'flat') return 'text-muted-foreground';
  return delta.value.positive ? 'text-[var(--success)]' : 'text-destructive';
});
</script>

<template>
  <Card
    role="button"
    tabindex="0"
    class="group relative flex cursor-pointer flex-col gap-2.5 overflow-hidden p-4 transition-[translate,box-shadow,border-color] motion-hover motion-safe:hover:-translate-y-0.5 hover:border-border hover:shadow-md outline-none focus-visible:focus-ring"
    @click="emit('select', props.kpi.key)"
    @keydown.enter="emit('select', props.kpi.key)"
    @keydown.space.prevent="emit('select', props.kpi.key)"
  >
    <span :class="['pointer-events-none absolute inset-x-0 top-0 h-[2px] opacity-60 transition-opacity motion-hover group-hover:opacity-100', TOP_BAR_CLASS[meta.tone]]" aria-hidden="true" />
    <div class="flex items-center justify-between gap-2">
      <span class="break-words text-[12px] font-medium text-muted-foreground">{{ props.kpi.label }}</span>
      <GlassIcon :name="meta.glass" :size="30" class="transition-transform motion-hover motion-safe:group-hover:scale-105" />
    </div>

    <span :class="['whitespace-nowrap text-xl font-semibold leading-tight tracking-[-0.02em] tabular-nums xl:text-[22px] 2xl:text-2xl', VALUE_CLASS[meta.tone]]" :title="valueText">{{ valueText }}</span>
    <!-- «Пайплайн —» без пояснения читался как сбой: пишем, у скольких сделок есть сумма (жучок №115). -->
    <span v-if="props.kpi.note" class="truncate text-xs text-muted-foreground" :title="props.kpi.note">{{ props.kpi.note }}</span>

    <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
      <span v-if="props.kpi.prevValue == null" class="text-muted-foreground" :title="t('За прошлый период нет значения')"> {{ t('сравнивать не с чем') }} </span>
      <template v-else>
        <span v-if="delta.show" :class="['inline-flex items-center gap-0.5 font-semibold tabular-nums', deltaClass]">
          <component :is="deltaIcon" class="size-3.5" />
          {{ delta.label }}
        </span>
        <span v-if="props.subtitle" class="text-muted-foreground">{{ props.subtitle }}</span>
        <span class="tabular-nums text-muted-foreground">· {{ baseText }}</span>
      </template>
    </div>
  </Card>
</template>
