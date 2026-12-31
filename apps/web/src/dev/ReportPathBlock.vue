<script setup lang="ts">
// «Где стоит задача»: среднее время на каждом шаге пути, причина словами и узкое место.
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import { AlertTriangle } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import DevTag from './DevTag.vue';
import { ddmm } from './backlog-rows';
import { bottleneckText, passedPick, shortDays, standingPick, stepMark, stepName, stepReason, type ReportPick } from './report-main-view';
import { t } from '@/i18n';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick]; 'open-record': [id: number] }>();

const max = computed(() => Math.max(0.1, ...props.main.path.steps.map((s) => s.avgDays ?? 0)));
const rows = computed(() => props.main.path.steps.map((step) => ({
  step, name: stepName(step.key, props.main.mode), mark: stepMark(step, props.main.path.bottleneck), reason: stepReason(step, props.main),
  width: step.avgDays == null ? 0 : Math.max(1, Math.round((step.avgDays / max.value) * 100)),
  color: step.key === props.main.path.bottleneck ? 'bg-status-warning-fg' : step.normDays == null ? 'bg-muted-foreground' : 'bg-status-info-fg',
})));
const GRID = 'md:grid md:grid-cols-[10.5rem_minmax(6rem,1.6fr)_4rem_minmax(0,1.5fr)_8rem] md:items-center md:gap-x-5';
const link = 'inline-flex h-auto min-h-6 items-center gap-0 whitespace-normal rounded border-0 p-0 align-baseline';
</script>

<template>
  <Card class="min-w-0 overflow-hidden" data-test="report-path">
    <p
      class="flex items-center gap-2 px-4 py-2.5 text-sm font-medium" data-test="report-bottleneck"
      :class="main.path.bottleneck ? 'bg-status-warning-bg text-status-warning-fg' : 'text-muted-foreground'"
    >
      <AlertTriangle v-if="main.path.bottleneck" class="size-4 shrink-0" aria-hidden="true" />
      <span>{{ bottleneckText(main) }}</span>
    </p>
    <div :class="GRID" class="hidden border-y border-border/60 bg-muted/50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground" aria-hidden="true">
      <span>{{ t('Где стоит задача') }}</span><span>{{ t('Среднее время') }}</span><span>{{ t('Дней') }}</span><span>{{ t('Почему') }}</span><span />
    </div>
    <ul class="divide-y divide-border/60 border-t border-border/60 md:border-t-0">
      <li v-for="r in rows" :key="r.step.key" :class="GRID" class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 px-4 py-3 text-sm" :data-test="`report-step-${r.step.key}`">
        <span class="font-medium md:font-normal">{{ r.name }}</span>
        <span class="order-3 col-span-2 block h-2.5 overflow-hidden rounded-[3px] bg-muted md:order-none md:col-span-1" aria-hidden="true">
          <span class="block h-full rounded-[3px]" :class="r.color" :style="{ width: `${r.width}%` }" />
        </span>
        <Button
          v-if="r.step.avgDays != null" type="button" variant="link" size="xs" :class="link" class="justify-self-end text-sm font-medium tabular-nums md:justify-self-start" :data-test="`report-days-${r.step.key}`"
          :aria-label="t('{v0}: в среднем {v1} дня. Показать задачи', { v0: r.name, v1: shortDays(r.step.avgDays) })" @click="emit('pick', passedPick(r.step, main))"
        >{{ shortDays(r.step.avgDays) }}<span class="md:hidden"> {{ t('дн.') }}</span></Button>
        <span v-else class="justify-self-end text-muted-foreground md:justify-self-start" :title="t('За это время шаг никто не прошёл')">—</span>
        <span class="order-4 min-w-0 text-[13px] text-muted-foreground md:order-none">
          {{ r.reason.text }}
          <template v-if="r.reason.longest"> · <Button type="button" variant="link" size="xs" :class="link" class="text-[13px] font-normal" :title="r.reason.longest.title" @click="emit('open-record', r.reason.longest.id)">{{ r.reason.longest.key }}</Button> {{ r.reason.longest.text }}</template>
          <template v-if="r.step.standing"> · <Button type="button" variant="link" size="xs" :class="link" class="text-[13px] font-normal" :data-test="`report-standing-${r.step.key}`" @click="emit('pick', standingPick(r.step, main))">{{ t('сейчас здесь') }} {{ r.step.standing }}</Button></template>
        </span>
        <span class="order-5 self-start md:order-none md:self-auto"><DevTag :tone="r.mark.tone">{{ r.mark.label }}</DevTag></span>
      </li>
    </ul>
    <p class="border-t border-border/60 px-4 py-2 text-xs text-muted-foreground"> {{ t('Среднее — по задачам, прошедшим шаг с') }} {{ ddmm(main.path.since) }}{{ t('. Повторный заход на шаг прибавляется.') }} </p>
  </Card>
</template>
