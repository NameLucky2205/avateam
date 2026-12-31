<script setup lang="ts">
// Шапка экрана «Спринт»: цель, даты, главные действия и ход (GitLab #391).
// Числа складываются из карточек на экране — с колонками они не расходятся.
import { computed } from 'vue';
import type { BacklogVelocity } from '../api';
import { Button } from '@/components/ui/button';
import { currentUser } from '../auth';
import DevTermHint from './DevTermHint.vue';
import DevTag from './DevTag.vue';
import { ofPoints, points, pointsText, tasksText } from './backlog-rows';
import { capacityText, missingText, sprintForecast, sprintMissing, sprintTerms, type SprintInfo, type SprintTotals } from './sprint-view';
import { t } from '@/i18n';

const props = defineProps<{
  /** null — открыты все карточки доски или карточки вне спринтов. */
  sprint: SprintInfo | null;
  title: string;
  team: string | null;
  totals: SprintTotals;
  velocity: BacklogVelocity | null;
  /** Скорость и возвраты: едут, приехали, не загрузились. */
  factsState: 'loading' | 'ready' | 'error';
  /** Карточки сужены выбором «Чьи задачи»: про весь спринт по ним судить нельзя. */
  partial: boolean;
  cardsReady: boolean;
  canManage: boolean;
}>();
const emit = defineEmits<{ (e: 'fill'): void; (e: 'retry'): void }>();

const missing = computed(() => (props.sprint && props.sprint.state !== 'closed' ? sprintMissing(props.sprint) : []));
const done = computed(() => props.sprint?.result ?? props.totals);
const inPoints = computed(() => done.value.points > 0);
const percent = computed(() => {
  const [part, whole] = inPoints.value ? [done.value.donePoints, done.value.points] : [done.value.doneTasks, done.value.tasks];
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
});
const forecast = computed(() => (props.sprint && !props.partial && props.factsState === 'ready' && inPoints.value
  ? sprintForecast(props.totals, props.sprint, props.velocity) : null));

const notes = computed<string[]>(() => {
  const s = props.sprint;
  if (!s) return [];
  if (props.partial) return [t('только выбранные задачи, не весь спринт')];
  const out: string[] = [];
  if (s.capacity) out.push(capacityText(s.capacity, done.value.points));
  if (s.state === 'closed') return s.result ? [...out, t('итог на день завершения')] : out;
  if (forecast.value) out.push(forecast.value.atRisk > 0 ? t('по скорости успеваем {v0}', { v0: points(forecast.value.points) }) : t('по скорости успеваем всё'));
  // Без проекта и внешним участникам скорость не приходит вовсе: обещать прогноз им нельзя.
  else if (props.factsState === 'ready' && !props.velocity) out.push(...(props.team && currentUser.value?.isStaff ? [t('прогноз появится после первого закрытого спринта с очками')] : []));
  else if (props.factsState === 'ready' && !s.endsOn) out.push(t('для прогноза нужны даты'));
  if (props.totals.unestimated > 0) out.push(t('{v0} без оценки', { v0: tasksText(props.totals.unestimated) }));
  return out;
});
const overCapacity = computed(() => !props.partial && props.sprint?.capacity != null && done.value.points > props.sprint.capacity);
</script>

<template>
  <div class="flex flex-col gap-3" data-test="sprint-header">
    <div class="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div class="min-w-0 flex-1 basis-64">
        <div class="flex items-center gap-1.5">
          <h1 class="truncate text-2xl font-semibold text-foreground" :title="title">{{ title }}</h1>
          <DevTermHint :term="sprint ? 'sprint' : 'flow'" />
        </div>
        <div v-if="sprint" class="mt-1 flex flex-wrap gap-x-1.5 text-sm text-muted-foreground" data-test="sprint-subtitle">
          <span v-if="sprint.goal.trim()" class="line-clamp-2 basis-full" :title="sprint.goal">{{ t('Цель:') }} {{ sprint.goal.trim() }}</span>
          <span>{{ sprintTerms(sprint, team) }}</span>
        </div>
        <p v-else-if="team" class="mt-1 text-sm text-muted-foreground" data-test="sprint-subtitle">{{ t('команда') }} {{ team }}</p>
      </div>
      <div class="flex min-w-0 max-w-full flex-wrap items-center gap-2"><slot /></div>
    </div>

    <div v-if="sprint && cardsReady" class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card px-4 py-3 text-sm" data-test="sprint-progress">
      <span class="font-medium">
        {{ inPoints
          ? t('Сделано {v0} из {v1}', { v0: points(done.donePoints), v1: ofPoints(done.points) })
          : t('Сделано задач: {v0} из {v1}', { v0: done.doneTasks, v1: done.tasks }) }}
      </span>
      <span
        class="h-2 min-w-24 flex-1 basis-40 overflow-hidden rounded-full bg-muted"
        role="progressbar" :aria-label="t('Ход спринта')" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100"
      ><span class="block h-full rounded-full bg-status-success-fg" :style="{ width: `${percent}%` }"></span></span>
      <span v-if="notes.length > 0" :class="overCapacity ? 'text-status-warning-fg' : 'text-muted-foreground'" data-test="sprint-notes">{{ notes.join(' · ') }}</span>
      <DevTag
        v-if="forecast && forecast.atRisk > 0" tone="warning" data-test="sprint-at-risk"
        :title="t('Открытые очки, которые не помещаются в прогноз по скорости команды')"
      >{{ pointsText(forecast.atRisk) }} {{ t('под угрозой') }}</DevTag>
      <span v-if="factsState === 'error'" class="text-muted-foreground"> {{ t('Скорость и возвраты не загрузились ·') }} <Button type="button" variant="link" size="xs" class="inline h-auto p-0 text-sm font-normal text-current underline hover:text-foreground" @click="emit('retry')">{{ t('Повторить') }}</Button>
      </span>
    </div>

    <div
      v-if="missing.length > 0" data-test="sprint-missing"
      class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-status-warning-border bg-status-warning-bg px-4 py-2 text-sm text-status-warning-fg"
    >
      <span class="min-w-0 flex-1 basis-56">
        {{ sprint?.state === 'planned' ? t('Чтобы запустить спринт, заполните') : t('У спринта не заполнено') }}: {{ missingText(missing) }}
      </span>
      <Button v-if="canManage" type="button" size="sm" variant="outline" data-test="sprint-fill" @click="emit('fill')">{{ t('Заполнить') }}</Button>
    </div>
  </div>
</template>
