<script setup lang="ts">
// «Что если добавить задачи»: кому станет тесно и на сколько сдвинутся сроки.
// Блок общий для «Загрузки и прогноза» и для окна на «Людях и загрузке» (GitLab #395).
import { ref, watch } from 'vue';
import { api, type ReportSlice, type WhatIfResponse } from '../api';
import { Button } from '@/components/ui/button';
import { Sparkles, TrendingUp } from '@/components/icons';
import { createLatestGuard } from '../lib/latest';
import { dayWithYear } from './dev-dates';
import { weekLoadText } from './report-labels';
import { t } from '@/i18n';

const props = defineProps<{
  projectId?: number | null;
  /** Проекты выбранного продукта; null или нет — все проекты (когда не задан projectId). */
  projectIds?: ReadonlySet<number> | readonly number[] | null;
  slice?: ReportSlice;
  discipline?: string | null;
  /** Меняется, когда загрузку перечитали: расчёт повторяется с тем же числом задач. */
  version?: number;
}>();

const whatIfCount = ref<number>(1);
const whatIf = ref<WhatIfResponse | null>(null);
const error = ref('');
const guard = createLatestGuard();

async function runWhatIf(): Promise<void> {
  const ticket = guard.begin();
  error.value = '';
  const count = Math.max(1, Math.min(200, Math.trunc(Number(whatIfCount.value) || 1)));
  whatIfCount.value = count;
  try {
    const result = await api.devForecast.whatIf({
      additionalTasks: count,
      projectId: props.projectId ?? undefined,
      ...(props.projectId == null && props.projectIds != null ? { projectIds: props.projectIds } : {}),
      slice: props.slice,
      discipline: props.discipline,
    });
    if (guard.isCurrent(ticket)) whatIf.value = result;
  } catch (e) {
    if (guard.isCurrent(ticket)) error.value = e instanceof Error ? e.message : t('Не удалось рассчитать сценарий «Что если»');
  }
}

function formatDeltaDays(days: number | null): string {
  if (days == null) return '—';
  if (days === 0) return t('0 дн.');
  return days > 0 ? t('+{v0} дн.', { v0: days }) : t('{v0} дн.', { v0: days });
}

// Срез и проект отдельно не слушаем: их смена перечитывает загрузку и меняет version.
watch(() => props.version, () => { void runWhatIf(); }, { immediate: true });
</script>

<template>
  <section class="rounded-lg border border-border p-3.5" data-test="what-if-block">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="flex items-center gap-1.5 text-sm font-semibold text-foreground">
        <TrendingUp class="size-4 text-primary" /> {{ t('Что если добавить задачи') }} </h3>
      <form class="flex items-center gap-1.5" @submit.prevent="runWhatIf">
        <label for="what-if-count" class="text-xs text-muted-foreground">{{ t('+ задач:') }}</label>
        <input
          id="what-if-count"
          v-model.number="whatIfCount"
          data-test="what-if-input"
          type="number"
          min="1"
          max="200"
          class="h-8 w-16 rounded-md border border-border bg-background px-2 text-xs tabular-nums outline-none focus:border-primary"
        />
        <Button type="submit" size="sm" variant="outline" class="h-8 text-xs" data-test="what-if-run-btn"> {{ t('Рассчитать') }} </Button>
      </form>
    </div>

    <p v-if="error" role="alert" class="mb-3 text-xs text-destructive">{{ error }}</p>
    <template v-if="whatIf">
      <div
        v-if="whatIf.recommendedAssignee"
        data-test="what-if-recommended"
        class="mb-3 flex items-center gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
      >
        <Sparkles class="size-4 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <span class="font-semibold text-foreground"> {{ t('Свободнее всех:') }} {{ whatIf.recommendedAssignee.name }}
          </span>
          <span class="ml-1.5 text-muted-foreground"> {{ t('(нагрузка') }} {{ weekLoadText(whatIf.recommendedAssignee.currentLoadPct) }} → {{ weekLoadText(whatIf.recommendedAssignee.newLoadPct) }}<template v-if="whatIf.recommendedAssignee.newP85Date">, P85: {{ dayWithYear(whatIf.recommendedAssignee.newP85Date) }}</template>)
          </span>
        </div>
      </div>
      <p v-else class="mb-3 text-xs text-muted-foreground"> {{ t('Нет доступных сотрудников вне отпуска с ненулевой недельной ёмкостью.') }} </p>

      <div v-if="whatIf.impacts.length > 0" class="max-h-56 overflow-y-auto" data-test="what-if-impacts">
        <table class="w-full text-left text-xs">
          <thead class="border-b border-border text-xs text-muted-foreground">
            <tr>
              <th class="pb-1.5 font-medium">{{ t('Сотрудник') }}</th>
              <th class="pb-1.5 font-medium">{{ t('Нагрузка') }}</th>
              <th class="pb-1.5 font-medium">{{ t('Сдвиг P50') }}</th>
              <th class="pb-1.5 font-medium">{{ t('Сдвиг P85') }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border/60">
            <tr v-for="imp in whatIf.impacts" :key="imp.userId">
              <td class="py-1.5 pr-2">
                <span class="font-medium text-foreground">{{ imp.name }}</span>
                <span v-if="imp.onVacation" class="ml-1 text-xs text-muted-foreground">{{ t('(отпуск)') }}</span>
              </td>
              <td class="py-1.5 pr-2 tabular-nums">
                <span>{{ weekLoadText(imp.currentLoadPct) }} → </span>
                <span :class="imp.overloadedAfter ? 'font-semibold text-destructive' : 'font-medium'">
                  {{ weekLoadText(imp.newLoadPct) }}
                </span>
              </td>
              <td class="py-1.5 pr-2 tabular-nums text-muted-foreground">
                {{ imp.hasEnoughHistory ? formatDeltaDays(imp.deltaP50Days) : t('< 6 нед.') }}
              </td>
              <td class="py-1.5 tabular-nums text-muted-foreground">
                {{ imp.hasEnoughHistory ? formatDeltaDays(imp.deltaP85Days) : t('< 6 нед.') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
