<script setup lang="ts">
// Компактные поля «Итог» и «Найдено в / Исправлено в» в карточке задачи (GitLab #332).
// Вынесены в отдельный компонент, чтобы правки DevTaskPanel.vue оставались минимальными.

import { computed } from 'vue';
import { CheckCircle2, Flag } from '@/components/icons';
import { Button } from '@/components/ui/button';
import DevSelect from './DevSelect.vue';
import {
  isTaskResolution,
  resolutionLabel,
  TASK_RESOLUTION_OPTIONS,
  type TaskResolution,
} from './task-resolution';
import { t } from '@/i18n';

const props = defineProps<{
  recordId: number;
  isClosed: boolean;
  resolution: unknown;
  foundInRelease: unknown;
  fixedInRelease: unknown;
  releaseOptions: string[];
  mayChange: boolean;
  mayEdit: boolean;
}>();

const emit = defineEmits<{
  (e: 'set-resolution', value: TaskResolution): void;
  (e: 'close-with-resolution', value: TaskResolution): void;
  (e: 'set-release', field: 'foundInRelease' | 'fixedInRelease', value: string | null): void;
}>();

const currentResolution = computed<TaskResolution | null>(() =>
  isTaskResolution(props.resolution) ? props.resolution : null,
);
const foundText = computed<string>(() => (typeof props.foundInRelease === 'string' ? props.foundInRelease : ''));
const fixedText = computed<string>(() => (typeof props.fixedInRelease === 'string' ? props.fixedInRelease : ''));
const datalistId = computed<string>(() => `dev-releases-list-${props.recordId}`);

const resolutionChoices = TASK_RESOLUTION_OPTIONS.map((opt) => ({ value: opt.value as TaskResolution | null, label: t(opt.label) }));

function onCloseSelect(val: TaskResolution | null): void {
  if (isTaskResolution(val)) {
    emit('close-with-resolution', val);
  }
}

function commitRelease(field: 'foundInRelease' | 'fixedInRelease', raw: string): void {
  const next = raw.trim() || null;
  const prev = (field === 'foundInRelease' ? foundText.value : fixedText.value).trim() || null;
  if (next === prev) return;
  emit('set-release', field, next);
}
</script>

<template>
  <!-- Итог закрытия: выбор чипом на закрытой задаче или быстрое закрытие с итогом на открытой -->
  <div v-if="isClosed || mayChange" class="flex items-center gap-3" data-test="resolution-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Итог закрытия задачи: Сделано, Не будем, Дубль или Не воспроизводится')"
    >
      <CheckCircle2 class="size-3.5" /> {{ t('Итог') }} </span>

    <template v-if="isClosed">
      <span v-if="mayChange" class="flex flex-wrap items-center gap-1" data-test="resolution-picker">
        <Button
          v-for="opt in TASK_RESOLUTION_OPTIONS"
          :key="opt.value"
          type="button"
          :variant="currentResolution === opt.value ? 'default' : 'secondary'"
          size="xs"
          :aria-pressed="currentResolution === opt.value"
          data-test="resolution-option"
          :data-resolution="opt.value"
          class="h-auto min-h-6 rounded-full px-2.5 py-0.5 text-xs motion-safe:active:translate-y-0"
          :class="currentResolution === opt.value
            ? ''
            : 'border-transparent bg-muted text-muted-foreground hover:text-foreground'"
          @click="emit('set-resolution', opt.value)"
        >{{ t(opt.label) }}</Button>
      </span>
      <span v-else class="text-sm text-muted-foreground" data-test="resolution-readonly">
        {{ resolutionLabel(currentResolution) }}
      </span>
    </template>

    <template v-else>
      <DevSelect
        data-test="close-with-resolution"
        :aria-label="t('Закрыть задачу с итогом')"
        :placeholder="t('Закрыть с итогом…')"
        class="h-7 w-auto border-control bg-background px-2 text-xs text-muted-foreground"
        :options="resolutionChoices"
        :model-value="null"
        @update:model-value="onCloseSelect"
      />
    </template>
  </div>

  <!-- Релизы дефекта/задачи: «Найдено в» и «Исправлено в» -->
  <div class="flex items-center gap-3" data-test="found-in-release-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Версия или веха, в которой обнаружен дефект (отчёт «Что сломали»)')"
    >
      <Flag class="size-3.5" /> {{ t('Найдено в') }} </span>
    <input
      v-if="mayEdit"
      type="text"
      maxlength="120"
      :list="datalistId"
      :value="foundText"
      data-test="found-in-release-input"
      :aria-label="t('Найдено в релизе')"
      class="h-7 w-44 rounded border border-transparent bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-border focus:border-primary"
      :placeholder="t('Напр. v0.13.0')"
      @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
      @blur="commitRelease('foundInRelease', ($event.target as HTMLInputElement).value)"
    />
    <span v-else class="text-sm text-muted-foreground">{{ foundText || '—' }}</span>
  </div>

  <div class="flex items-center gap-3" data-test="fixed-in-release-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Версия или веха, в которой исправлен дефект (отчёт «Что починили»)')"
    >
      <Flag class="size-3.5" /> {{ t('Исправлено в') }} </span>
    <input
      v-if="mayEdit"
      type="text"
      maxlength="120"
      :list="datalistId"
      :value="fixedText"
      data-test="fixed-in-release-input"
      :aria-label="t('Исправлено в релизе')"
      class="h-7 w-44 rounded border border-transparent bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-border focus:border-primary"
      :placeholder="t('Напр. v0.13.1')"
      @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
      @blur="commitRelease('fixedInRelease', ($event.target as HTMLInputElement).value)"
    />
    <span v-else class="text-sm text-muted-foreground">{{ fixedText || '—' }}</span>
  </div>

  <datalist :id="datalistId">
    <option v-for="rel in releaseOptions" :key="rel" :value="rel" />
  </datalist>
</template>
