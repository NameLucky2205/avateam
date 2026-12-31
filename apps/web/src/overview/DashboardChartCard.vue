<script setup lang="ts">
// Тонкий враппер над ReportChart: сам зовёт api.runReport(config, range) и
// показывает loading/empty/error. Переиспользуется для всех графиков-виджетов «Обзора».
import { computed, ref, watch } from 'vue';
import { api, type ReportConfig, type ReportResult, type ReportChartType, type ReportRange } from '../api';
import { taskScopeKey } from '../tasks/task-view-scope';
import { sectionOpen } from '../auth';
import ReportChart from '../reports/ReportChart.vue';
import ReportDrillDialog from '../reports/ReportDrillDialog.vue';
import type { ChartDrillRequest } from '../reports/chart-drill';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Loader2, AlertTriangle, GlassIcon, type GlassIconName } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  title: string;
  config: ReportConfig;
  range?: ReportRange;
  drillable?: boolean;
  /** Контекст размещения карточки: «Обзор» (с шапкой периода) или пользовательский дашборд. */
  source?: 'overview' | 'dashboard';
  // если задан — переопределяет тип графика из config (на случай разных нужд виджета)
  chartTypeOverride?: ReportChartType;
  icon?: unknown;
  glassIcon?: GlassIconName;
}>();

const BROWSE_LABELS: Readonly<Record<string, string>> = {
  deal: t('Открыть сделки'),
  task: t('Открыть задачи'),
  contract: t('Открыть договоры'),
  ticket: t('Открыть обращения'),
  contact: t('Открыть контакты'),
  company: t('Открыть компании'),
  counterparty: t('Открыть контрагентов'),
  lead: t('Открыть лиды'),
  project: t('Открыть проекты'),
  invoice: t('Открыть счета'),
  payment: t('Открыть платежи'),
  document: t('Открыть документы'),
};

const browseLabel = computed<string>(() => {
  const key = props.config.objectTypeKey;
  if (!key) return t('Открыть записи');
  return BROWSE_LABELS[key] ?? t('Открыть записи');
});

const emptyHint = computed<string>(() => (
  props.source === 'dashboard'
    ? t('Нет записей по текущим параметрам отчёта.')
    : t('Выберите другой период или срез в шапке «Обзора».')
));

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'browse'): void;
}>();
const drill = ref<ChartDrillRequest | null>(null);
const result = ref<ReportResult | null>(null);
const loading = ref(false);
const error = ref('');
let requestGeneration = 0;

/**
 * Копия конфигурации для запроса.
 *
 * Переносим ВСЁ, а не только измерение с метрикой: у виджетов «Обзора» фильтра
 * и второго измерения нет, но этой же карточкой показываются пользовательские
 * отчёты на дашбордах. Потерянный filter или metricId дал бы там другие числа,
 * чем в самом отчёте, — и никакой ошибки при этом.
 */
function cloneConfig(c: ReportConfig): ReportConfig {
  const next: ReportConfig = {
    objectTypeKey: c.objectTypeKey,
    dimension: { ...c.dimension },
    metric: { ...c.metric },
    chartType: props.chartTypeOverride ?? c.chartType,
  };
  if (c.dimension2) next.dimension2 = { ...c.dimension2 };
  if (c.metricId != null) next.metricId = c.metricId;
  if (c.filter && c.filter.items.length > 0) next.filter = c.filter;
  if (c.formulas?.length) next.formulas = c.formulas.map((f) => ({ ...f }));
  if (c.period) next.period = { ...c.period };
  return next;
}

const PERIOD_PRESET_LABELS: Readonly<Record<NonNullable<ReportConfig['period']>['preset'], string>> = {
  all: t('Всё время'),
  today: t('Сегодня'),
  week: t('Неделя'),
  month: t('Месяц'),
  quarter: t('Квартал'),
  custom: t('Свой период'),
};

function formatIsoDay(iso: string | undefined): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

const periodBadge = computed<string>(() => {
  const p = props.config.period;
  if (!p) return '';
  if (p.preset === 'custom') {
    const from = formatIsoDay(p.from);
    const to = formatIsoDay(p.to);
    if (from && to) return `${from} — ${to}`;
    return from || to || PERIOD_PRESET_LABELS.custom;
  }
  return PERIOD_PRESET_LABELS[p.preset] ?? '';
});

async function load(): Promise<void> {
  const generation = ++requestGeneration;
  drill.value = null;
  result.value = null;
  /*
   * График строит движок отчётов. Если раздел «Отчёты» закрыт, сервер ответит
   * 403 — и раньше именно так и происходило: три запроса впустую и три ошибки
   * в консоли на каждом открытии «Обзора». Говорим прямо, не спрашивая.
   */
  if (!sectionOpen('reports')) {
    error.value = t('Раздел «Отчёты» закрыт — график недоступен');
    result.value = null;
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const response = await api.runReport(cloneConfig(props.config), props.range);
    if (generation === requestGeneration) result.value = response;
  } catch (e) {
    if (generation === requestGeneration) {
      error.value = e instanceof Error ? e.message : t('Не удалось построить график');
      result.value = null;
    }
  } finally {
    if (generation === requestGeneration) loading.value = false;
  }
}

// Перезагрузка при смене конфигурации/диапазона (глубоко — объекты пересоздаются родителем).
watch(
  () => [props.config, props.range] as const,
  () => {
    void load();
  },
  { immediate: true, deep: true },
);
watch(taskScopeKey, () => {
  if (props.config.objectTypeKey !== 'task') return;
  result.value = null;
  void load();
}, { flush: 'sync' });

defineExpose({ reload: load });
</script>

<template>
  <Card class="flex flex-col p-5">
    <div class="mb-4 flex items-center gap-2">
      <GlassIcon v-if="props.glassIcon" :name="props.glassIcon" :size="22" />
      <component :is="props.icon" v-else-if="props.icon" class="size-4 shrink-0 text-muted-foreground" />
      <h3 class="min-w-0 truncate text-sm font-semibold text-foreground" :title="props.title">{{ props.title }}</h3>
      <span
        v-if="periodBadge"
        class="shrink-0 rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
        :title="t('Период отчёта: {v0}', { v0: periodBadge })"
        data-chart-period
      >{{ periodBadge }}</span>
      <div class="ml-auto flex shrink-0 items-center gap-1">
        <slot name="actions" />
        <Button
          v-if="drillable && result"
          type="button"
          variant="ghost"
          size="xs"
          class="min-h-7 min-w-7 shrink-0 px-2 text-xs text-primary hover:underline"
          :aria-label="t('Все записи · {v0}', { v0: title })"
          @click="drill = { rowKey: null, colKey: null, title }"
        >{{ t('Все →') }}</Button>
      </div>
    </div>

    <!-- Ошибка -->
    <div
      v-if="error"
      class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>{{ error }}</span>
      <Button v-if="sectionOpen('reports')" type="button" variant="link" size="xs" class="ml-auto h-auto min-h-6 px-1.5 py-0 text-sm text-[var(--tone-danger-fg)] underline" @click="load">{{ t('Повторить') }}</Button>
    </div>

    <!-- Первичная загрузка -->
    <div
      v-else-if="loading && !result"
      class="grid flex-1 place-items-center py-12 text-sm text-muted-foreground"
    >
      <Loader2 class="mb-2 size-6 animate-spin text-primary" />
    </div>

    <!-- График (ReportChart сам рисует empty при пустых rows) -->
    <template v-else-if="result">
      <ReportChart
        :rows="result.rows"
        :type="props.chartTypeOverride ?? props.config.chartType"
        :metric-label="result.metricLabel"
        :total="result.total"
        :agg="result.metricKind ?? props.config.metric.kind"
        :pie-total="drillable && result.truncated && (result.metricKind ?? props.config.metric.kind) === 'count' && config.dimension.kind === 'field'
          ? result.total : undefined"
        :drillable="drillable"
        :rows-title="title"
        @drill="drill = $event"
      />
      <p v-if="drillable && !result.rows.length" class="mt-2 text-center text-xs text-muted-foreground">
        {{ emptyHint }}
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-h-6 px-1.5 py-0 text-xs"
          @click="emit('browse')"
        >
          {{ browseLabel }} →
        </Button>
      </p>
      <p v-if="result.truncated" class="mt-2 text-xs text-muted-foreground"> {{ t('Показано групп') }} {{ result.rows.length }} {{ t('из') }} {{ result.groupCount }}.
      </p>
      <!-- У сводного отчёта на карточке видно только одно измерение: rows —
           это итоги по строкам. Молчать об этом нельзя, иначе часть выдаётся
           за целое; полную матрицу показывает сам отчёт. -->
      <p v-if="result.pivot" class="mt-2 text-xs leading-snug text-muted-foreground"> {{ t('Сводный отчёт: на карточке итоги по строкам. Разбивку по колонкам видно в самом отчёте.') }} </p>
    </template>
    <ReportDrillDialog
      v-if="drillable && drill"
      :open="true"
      :request="drill"
      :config="cloneConfig(config)"
      :range="range"
      @update:open="(open) => { if (!open) drill = null }"
      @open-record="(id) => emit('open-record', id)"
    />
  </Card>
</template>
