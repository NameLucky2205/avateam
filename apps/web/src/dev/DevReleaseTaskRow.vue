<script setup lang="ts">
// Строка задачи релиза (GitLab #392): кто делает, что за задача и где она сейчас.
import { computed } from 'vue';
import type { ReleaseTask } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { points } from './backlog-rows';
import DevTag from './DevTag.vue';
import { severityTone, typeMark } from './dev-tones';
import { severityLabel } from './intake-rows';
import PersonAvatar from './PersonAvatar.vue';
import { NO_REASON, taskMeta, taskStatus } from './release-tasks';
import { t } from '@/i18n';

const props = defineProps<{
  task: ReleaseTask;
  productName: string;
  /** Задачу добавили после старта. */
  showReason: boolean;
  /** Переопределение счётчика переносов между релизами (из release-build, #416). */
  transferCount?: number;
}>();
const emit = defineEmits<{ (e: 'open'): void }>();

const type = computed(() => typeMark(props.task.labels));
const status = computed(() => taskStatus(props.task));
const transfers = computed(() => props.transferCount ?? props.task.releaseTransferCount ?? 0);
/** Этап, до которого дошёл код: у закрытой без выкладки молчим. */
const stage = computed(() => (props.task.code?.live ? props.task.code.stage : props.task.code?.reached ?? null));
</script>

<template>
  <article class="flex items-center gap-3 border-b border-border px-3 py-3 transition-colors last:border-b-0 hover:bg-accent/50 max-sm:flex-wrap sm:px-4" :data-test="`release-task-${task.id}`">
    <PersonAvatar v-if="task.assignee" :name="task.assignee.name" :kind="task.assignee.agent ? 'agent' : 'person'" class="size-8 shrink-0 text-xs" :title="task.assignee.name" />
    <span v-else class="grid size-8 shrink-0 place-items-center rounded-full border border-dashed border-control text-xs text-muted-foreground" :title="t('Исполнителя нет')" aria-hidden="true">?</span>

    <div class="flex min-w-0 flex-1 flex-col gap-1 max-sm:basis-40">
      <p class="truncate text-xs text-muted-foreground">{{ taskMeta(task, productName) }}</p>
      <p class="line-clamp-2 break-words text-sm font-medium" :class="task.closed && 'text-muted-foreground'">{{ task.title }}</p>
      <div v-if="type || task.severity || task.component" class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="task.severity" v-bind="severityTone(task.severity)">{{ severityLabel(task.severity) }}</DevTag>
        <DevTag v-if="task.component" :title="task.component">{{ task.component }}</DevTag>
      </div>
      <p v-if="showReason && !task.carriedFrom" class="break-words text-xs text-muted-foreground" data-test="release-task-reason">{{ t('Добавлена:') }} {{ task.reason ?? t(NO_REASON) }}</p>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 max-sm:w-full sm:shrink-0 sm:justify-end">
      <DevTag
        v-if="transfers >= 2"
        tone="warning"
        :title="t('Задача переносилась между релизами {v0} раз(а)', { v0: transfers })"
        :data-test="`release-transfers-${task.id}`"
      >{{ t('Перенесено') }} {{ transfers }}×</DevTag>
      <DevTag v-if="stage" :tone="task.code?.live ? 'success' : 'info'" :title="task.code?.live ? t('Весь код задачи здесь') : t('Код дошёл сюда, дальше ещё не выложен')">{{ stage }}</DevTag>
      <DevTag :tone="status.tone">{{ status.label }}</DevTag>
      <DevTag v-if="task.estimate !== null">{{ points(task.estimate) }} {{ t('оч.') }}</DevTag>
      <slot name="actions" />
      <Button size="sm" variant="outline" class="max-sm:ml-auto" :aria-label="t('Открыть задачу {v0}', { v0: task.key })" :data-test="`release-open-${task.id}`" @click="emit('open')">{{ t('Открыть') }}</Button>
    </div>
  </article>
</template>
