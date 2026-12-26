<script setup lang="ts">
// Сводка по спринту: очки, прогресс и сгорание по дням.
//
// График строится по журналу переносов, а не по текущему положению карточек:
// иначе он показал бы, что всё закрылось в последний день, и по нему нельзя
// было бы понять, шла работа ровно или встала и делалась в ночь перед сдачей.
//
// Идеальная линия рисуется только у спринта с датами — у постоянной доски
// «к какому дню что должно быть готово» не определено, и рисовать её значило
// бы придумывать план, которого нет.
import { computed, ref } from 'vue';
import type { BoardSummary } from '../api';
import { AlertTriangle } from '@/components/icons';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { burnDomain, burnPath, idealPath, type BurnMetric } from './burn-chart';
import { dayWithYear } from './dev-dates';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{ summary: BoardSummary }>();

const CHART_W = 560;
const CHART_H = 120;

const percent = computed<number>(() => {
  const total = props.summary.totalPoints;
  return total > 0 ? Math.round((props.summary.donePoints / total) * 100) : 0;
});

const daysLeft = computed<number | null>(() => {
  if (!props.summary.endsOn) return null;
  const end = new Date(`${props.summary.endsOn}T23:59:59`).getTime();
  return Math.ceil((end - Date.now()) / (24 * 60 * 60 * 1000));
});

// Масштаб по дням спринта, а не по числу точек: сервер обрезает их сегодняшним
// днём, и растянутые на всю ширину они рисовали спринт законченным. Геометрия —
// в burn-chart.ts, там же разбор (аудит QA 16.10.2026, M13).
const SIZE = { width: CHART_W, height: CHART_H } as const;
const METRIC_OPTIONS: ReadonlyArray<SegmentedOption<BurnMetric>> = [
  { value: 'remaining', label: t('Осталось') },
  { value: 'done', label: t('Выполнено') },
];
const metric = ref<BurnMetric>('remaining');
// Срез по статусам в сводке включает закрытия без смены колонки.
const chartPoints = computed(() => {
  const { burn, totalPoints } = props.summary;
  const done = Math.max(0, Math.min(totalPoints, burn.at(-1)?.done ?? 0));
  return metric.value === 'remaining' ? totalPoints - done : done;
});
const actualPathD = computed(() => burnPath(props.summary, SIZE, metric.value));
const idealPathD = computed(() => idealPath(props.summary, SIZE, metric.value));
/** Подписи краёв графика — края оси, с годом: сырой «2026-10-16» не читается. */
const edges = computed(() => {
  const d = burnDomain(props.summary);
  return d ? { from: dayWithYear(d.from), to: dayWithYear(d.to) } : null;
});
</script>

<template>
  <section class="rounded-lg border border-border bg-background p-3">
    <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
      <span v-if="summary.totalPoints > 0" class="font-semibold">
        {{ summary.donePoints }} {{ t('из') }} {{ summary.totalPoints }} {{ t('очков') }} </span>
      <span v-else class="text-muted-foreground"> {{ t('Оценок пока нет — поставьте очки через «?» на карточке, и спринт начнёт считаться') }} </span>
      <span class="text-muted-foreground">
        {{ summary.doneCards }} {{ t('из') }} {{ summary.totalCards }} {{ t('задач') }} </span>
      <span v-if="daysLeft !== null" class="text-muted-foreground">
        {{ daysLeft > 0 ? t('осталось дней: {v0}', { v0: daysLeft }) : daysLeft === 0 ? t('последний день') : t('просрочен на {v0} дн.', { v0: -daysLeft }) }}
      </span>
      <span class="flex-1"></span>
      <span class="text-lg font-semibold tabular-nums">{{ percent }}%</span>
    </div>

    <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
      <div class="h-full rounded-full bg-primary transition-[width] duration-200" :style="{ width: `${percent}%` }"></div>
    </div>

    <p
      v-if="summary.unestimated > 0"
      class="mt-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <AlertTriangle class="size-3.5" /> {{ t('Без оценки задач:') }} {{ summary.unestimated }} {{ t('— они не попадают в очки') }} </p>

    <div v-if="summary.totalPoints > 0 && summary.burn.length > 1" class="mt-3">
      <div class="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <strong>{{ t('Сгорание спринта') }}</strong>
        <SegmentedControl
          v-model="metric"
          :options="METRIC_OPTIONS"
          mode="toggle"
          size="xs"
          :aria-label="t('График спринта')"
        />
        <span>{{ t('По журналу переносов ·') }} {{ chartPoints.toLocaleString(intlLocale()) }} {{ t('оч.') }}</span>
        <span v-if="idealPathD" class="text-muted-foreground">{{ t('Пунктиром показан план') }}</span>
      </div>
      <svg
        :viewBox="`0 0 ${CHART_W} ${CHART_H}`"
        class="h-24 w-full"
        preserveAspectRatio="none"
        role="img"
        :aria-label="metric === 'remaining' ? t('Оставшиеся очки спринта по дням') : t('Выполненные очки спринта по дням')"
      >
        <path
          v-if="idealPathD"
          :d="idealPathD"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
          stroke-dasharray="4 4"
          class="text-muted-foreground/40"
        />
        <path
          :d="actualPathD"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          class="text-primary"
        />
      </svg>
      <div v-if="edges" class="flex justify-between text-[11px] text-muted-foreground">
        <span>{{ edges.from }}</span>
        <span>{{ edges.to }}</span>
      </div>
    </div>
    <p v-else-if="summary.totalPoints > 0" class="mt-2 text-xs text-muted-foreground"> {{ t('График сгорания появится, когда будет история за два дня.') }} </p>
  </section>
</template>
