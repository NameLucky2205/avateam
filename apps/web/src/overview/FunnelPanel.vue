<script setup lang="ts">
// Компактная воронка продаж (api.funnel). Стадии кликабельны → emit('drill-deal').
import { computed, ref, watch } from 'vue';
import { api, type Funnel, type FunnelStage, type OverviewScope } from '../api';
import { SCOPE_OPTIONS } from './use-overview';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { GlassIcon } from '@/components/icons';
import { formatMoney, formatPercent } from './overview-format';
import { openStages, outcomeCounts, stageSumLabel } from '../reports/funnel-stages';
import { t } from '@/i18n';

const props = defineProps<{ teamId?: number | null; scope: OverviewScope }>();
const scopeLabel = computed(() => {
  const raw = SCOPE_OPTIONS.find((option) => option.value === props.scope)?.label;
  return raw ? t(raw) : undefined;
});
const emit = defineEmits<{ (e: 'drill-deal', stage?: FunnelStage): void }>();

const funnel = ref<Funnel | null>(null);
const loading = ref(false);

/*
 * Отказ — не «пустая воронка».
 *
 * Ошибку панель глотала и показывала «Пока нет активных стадий»: сделки в базе
 * есть, а человек читает, что их нет. Сбой и закрытый раздел называем словами —
 * так же, как это делает панель «Что происходит».
 */
const failure = ref('');

let generation = 0;
async function load(): Promise<void> {
  const request = ++generation;
  funnel.value = null;
  loading.value = true;
  failure.value = '';
  try {
    const result = await api.funnel('deal', props.teamId, props.scope);
    if (request === generation) funnel.value = result;
  } catch (e) {
    if (request !== generation) return;
    funnel.value = null;
    const message = e instanceof Error ? e.message : '';
    failure.value = /закрыт|403|Недостаточно прав/i.test(message)
      ? t('Раздел закрыт администратором')
      : (message || t('Воронка не загрузилась'));
  } finally {
    if (request === generation) loading.value = false;
  }
}

watch([() => props.teamId, () => props.scope], load, { immediate: true });
defineExpose({ reload: load });

const stages = computed<FunnelStage[]>(() => openStages(funnel.value?.byStatus ?? []));
/** Сколько закрыто и сколько из них выиграно — то, на чём стоит процент. */
const closedCounts = computed(() => outcomeCounts(funnel.value?.byStatus ?? []));
const funnelBasis = computed<'count' | 'sum'>(() =>
  stages.value.some((s) => s.count > 0) ? 'count' : 'sum',
);
function stageMetric(s: FunnelStage): number {
  return funnelBasis.value === 'count' ? s.count : s.sum;
}
const funnelMax = computed<number>(() => {
  const vals = stages.value.map(stageMetric);
  return vals.length ? Math.max(...vals, 1) : 1;
});
function stageWidth(s: FunnelStage): number {
  return Math.max(12, Math.round((stageMetric(s) / funnelMax.value) * 100));
}
function stageColor(s: FunnelStage): string {
  return s.color || 'var(--primary)';
}
/*
 * Конверсия воронки считается за всё время, а KPI «Конверсия» — по сделкам
 * периода. Числа законно разные, но подписи выглядели одинаково, и расхождение
 * читалось как ошибка. Подписываем, за что считаем.
 *
 * null — не закрылось ни одной сделки: «0%» тут читается как «всё провалено».
 */
const funnelConversion = computed<string>(() => {
  const c = funnel.value?.conversion;
  return typeof c === 'number' ? formatPercent(c * 100) : '—';
});
const hasFunnel = computed<boolean>(() => !!funnel.value && stages.value.length > 0);
</script>

<template>
  <Card class="overflow-hidden p-5">
    <div class="mb-4 flex items-center gap-2.5">
      <GlassIcon name="sales" :size="22" />
      <h3 class="text-sm font-semibold text-foreground">{{ t('Воронка продаж ·') }} {{ scopeLabel }}</h3>
      <Button
        type="button"
        variant="link"
        size="xs"
        class="ml-auto h-auto min-h-6 px-1.5 py-0 text-xs font-normal text-muted-foreground hover:text-primary"
        @click="emit('drill-deal')"
      > {{ t('все стадии в работе →') }} </Button>
    </div>

    <p class="mb-3 text-xs text-muted-foreground">{{ t('Сделки по стадиям за всё время, независимо от периода.') }}</p>
    <p v-if="loading" role="status" class="py-5 text-center text-sm text-muted-foreground">{{ t('Загружаем воронку…') }}</p>
    <div v-else-if="hasFunnel" class="space-y-1.5">
      <Button
        v-for="s in stages"
        :key="s.statusKey"
        type="button"
        variant="ghost"
        class="mx-auto block h-auto min-w-[min(100%,11rem)] rounded-md p-0 font-normal transition-transform hover:scale-[1.01] hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
        :style="{ width: stageWidth(s) + '%' }"
        :aria-label="t('{v0}, сделок {v1}', { v0: s.statusName, v1: s.count })"
        @click="emit('drill-deal', s)"
      >
        <div
          class="flex items-center gap-2 rounded-md px-3 py-1.5 text-white shadow-sm"
          :style="{ background: `linear-gradient(110deg, ${stageColor(s)}, color-mix(in oklch, ${stageColor(s)} 78%, #000 22%))` }"
        >
          <span class="truncate text-xs font-semibold">{{ s.statusName }}</span>
          <span class="ml-auto shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-xs font-bold tabular-nums">{{ s.count }}</span>
          <span class="hidden shrink-0 text-xs font-medium tabular-nums text-white/90 sm:inline">{{ stageSumLabel(s, formatMoney) }}</span>
        </div>
      </Button>

      <div class="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs">
        <!-- «Конверсия в продажу 100%» при 116 сделках в работе читалась как
             «продано всё» (жучок №115): считается доля выигранных среди
             закрытых — так и пишем, с числами. -->
        <span
          class="text-muted-foreground"
          :title="t('Доля выигранных среди закрытых сделок — по выбранному срезу за всё время. Открытые сделки в неё не входят. KPI «Конверсия» считает только сделки периода, поэтому числа могут отличаться.')"
        >{{ t('Выиграно из закрытых · за всё время') }}<template v-if="closedCounts.closed"> ({{ closedCounts.won }} {{ t('из') }} {{ closedCounts.closed }})</template></span>
        <span class="text-base font-bold tabular-nums text-[var(--success)]">{{ funnelConversion }}</span>
      </div>
    </div>

    <p
      v-else-if="failure"
      class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-sm text-muted-foreground"
    > {{ t('Воронка не показана:') }} {{ failure }}
    </p>

    <p v-else class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-sm text-muted-foreground"> {{ t('Пока нет активных стадий воронки') }} </p>
  </Card>
</template>
