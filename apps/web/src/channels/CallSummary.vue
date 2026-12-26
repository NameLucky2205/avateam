<script setup lang="ts">
/**
 * Итог звонка в ленте карточки: был ли разговор, сколько длился, кто говорил, запись.
 *
 * Было: в ленте обращения звонок — одна строка «Исходящий звонок … завершён»;
 * состоялся ли разговор, не видно, а запись можно было послушать только в
 * «Очереди ответов» и во вкладке «Общение».
 */
import { computed } from 'vue';
import CallRecordingPlayer from './CallRecordingPlayer.vue';
import { callFactsOf } from './call-tools';

// Права на файл проверяет сервер: кто не видит запись со звонком, получит отказ его словами.
const props = defineProps<{ actionId: number; payload: unknown }>();
const facts = computed(() => callFactsOf(props.payload));
const TONE = { yes: 'border-status-success-border bg-status-success-bg text-status-success-fg',
  no: 'border-status-danger-border bg-status-danger-bg text-status-danger-fg', unknown: 'border-border bg-muted/50 text-muted-foreground' } as const;
</script>

<template>
  <div v-if="facts" class="mt-1.5 flex flex-col gap-1.5" data-test="call-summary">
    <p class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span class="rounded-md border px-1.5 py-px font-medium" :class="TONE[facts.talked]" data-test="call-summary-result">{{ facts.label }}</span>
      <span v-if="facts.duration" data-test="call-summary-duration">{{ facts.duration }}</span>
      <span v-if="facts.who">· {{ facts.who }}</span>
    </p>
    <CallRecordingPlayer :action-id="actionId" :state="facts.recording" />
  </div>
</template>
