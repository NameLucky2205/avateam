<script setup lang="ts">
// Срез отчёта: код — только часть работы над продуктом (GitLab #361).
// Один переключатель на вкладки «Руководителю» и «Загрузка и прогноз»:
// выбранный срез общий, чтобы числа на соседних вкладках сходились.
import { computed } from 'vue';
import { TASK_DISCIPLINE_OPTIONS } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import type { ReportSlice } from '../api';
import DevSelect from './DevSelect.vue';
import { REPORT_SLICE_OPTIONS } from './report-labels';
import { t } from '@/i18n';

const slice = defineModel<ReportSlice>('slice', { required: true });
const discipline = defineModel<string>('discipline', { required: true });
const disciplineOptions = computed(() => [
  { value: '', label: t('Направление: все') },
  ...TASK_DISCIPLINE_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.label) })),
]);
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5 text-xs" data-test="report-slice">
    <span class="text-muted-foreground">{{ t('Задачи:') }}</span>
    <Button
      v-for="o in REPORT_SLICE_OPTIONS"
      :key="o.value"
      type="button"
      :variant="o.value === slice ? 'default' : 'ghost'"
      size="xs"
      :data-test="`report-slice-${o.value}`"
      class="h-7 rounded-md px-2 py-0 text-xs font-medium shadow-none motion-safe:active:translate-y-0"
      :class="o.value === slice ? '' : 'text-muted-foreground hover:bg-muted'"
      :aria-pressed="o.value === slice"
      :title="t(o.hint)"
      @click="slice = o.value"
    >{{ t(o.label) }}</Button>
    <DevSelect
      v-model="discipline"
      :options="disciplineOptions"
      data-test="report-discipline"
      :aria-label="t('Срез отчёта по направлению работы')"
      class="ml-1 h-7 w-auto gap-1.5 border-control bg-background px-2 text-xs shadow-none"
      :class="discipline ? 'text-foreground' : 'text-muted-foreground'"
    />
  </div>
</template>
