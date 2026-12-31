<script setup lang="ts">
// Столбики по спринтам или неделям. Столбик — кнопка: из числа открываются его задачи.
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import type { ReportBar } from './report-main-view';
import { points } from './backlog-rows';
import { t } from '@/i18n';

const props = defineProps<{ bars: ReportBar[]; /** «сделано», «возвратов» — для подсказки и чтения вслух. */ what: string; empty: string }>();
const emit = defineEmits<{ pick: [bar: ReportBar] }>();

const HEIGHT = 120;
const max = computed(() => Math.max(1, ...props.bars.map((b) => b.value)));
const nothing = computed(() => props.bars.every((b) => b.value === 0));
const TONE: Record<ReportBar['tone'], string> = { good: 'bg-status-success-icon', over: 'bg-status-warning-fg', current: 'bg-muted-foreground' };
</script>

<template>
  <p v-if="nothing" class="flex min-h-40 items-center justify-center px-4 text-center text-sm text-muted-foreground">{{ empty }}</p>
  <ol v-else class="flex items-end gap-1 px-3 pt-4">
    <li v-for="b in bars" :key="b.key" class="min-w-0 flex-1">
      <Button
        type="button"
        variant="ghost"
        size="default"
        :disabled="!b.ids.length"
        :title="`${b.title}: ${t(what)} ${points(b.value)}`"
        :aria-label="t('{v0}: {v1} {v2}. Показать задачи', { v0: b.title, v1: t(what), v2: points(b.value) })"
        class="group flex h-auto w-full flex-col items-center justify-end gap-1.5 rounded-md border-0 px-0 py-1 font-normal hover:bg-transparent active:bg-transparent disabled:pointer-events-auto disabled:cursor-default disabled:text-foreground enabled:hover:bg-muted/60 enabled:active:bg-surface-selected motion-safe:active:translate-y-0"
        :data-test="`report-bar-${b.key}`"
        @click="emit('pick', b)"
      >
        <span class="text-[13px] tabular-nums">{{ points(b.value) }}</span>
        <span
          class="w-11 max-w-[70%] rounded" :class="TONE[b.tone]" :data-tone="b.tone"
          :style="{ height: `${Math.max(b.value ? 4 : 2, Math.round((b.value / max) * HEIGHT))}px` }"
        />
        <span class="min-h-8 w-full truncate px-0.5 text-center text-xs text-muted-foreground sm:min-h-0 sm:text-[13px]">{{ b.label }}<span v-if="b.tone === 'current'" class="block sm:inline"> {{ t('идёт') }}</span></span>
      </Button>
    </li>
  </ol>
</template>
