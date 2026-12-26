<script setup lang="ts">
// Массовая оценка выбранных задач бэклога (GitLab #442): один клик по пресету
// шкалы или своё число, либо снятие оценки со всех выбранных задач сразу.
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { MAX_ESTIMATE_POINTS, parseBacklogEstimate, quickEstimatePresets } from './backlog-estimate';
import type { EstimateScale } from './estimate-scale';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  /** «5 задач» или «ERP-42». */
  subject: string;
  scale: EstimateScale;
  /** Выбранные задачи лежат на досках с разными шкалами. */
  mixed: boolean;
  /** Хотя бы у одной выбранной задачи уже есть оценка. */
  hasAnyEstimate: boolean;
  submitting: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void;
  (e: 'submit', points: number | null): void;
}>();

const presets = computed(() => quickEstimatePresets(props.scale));
/** Выбранное значение: число очков, null (снять оценку), или undefined (не выбрано). */
const picked = ref<number | null | undefined>(undefined);
const custom = ref('');
const customInvalid = ref(false);

watch(() => props.open, (open) => {
  if (!open) return;
  picked.value = undefined;
  custom.value = '';
  customInvalid.value = false;
}, { immediate: true });

function choosePreset(points: number): void {
  picked.value = points;
  custom.value = props.scale === 'number' ? String(points) : '';
  customInvalid.value = false;
}

function chooseClear(): void {
  picked.value = null;
  custom.value = '';
  customInvalid.value = false;
}

function onCustomInput(val: string | number | null | undefined): void {
  const s = val == null ? '' : String(val);
  custom.value = s;
  const parsed = parseBacklogEstimate(s, 'number');
  if (parsed === 'invalid') {
    customInvalid.value = true;
    picked.value = undefined;
  } else {
    customInvalid.value = false;
    picked.value = parsed === null ? undefined : parsed;
  }
}

const ready = computed(() => picked.value !== undefined);

function submit(): void {
  if (picked.value === undefined || props.submitting) return;
  emit('submit', picked.value);
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader><DialogTitle>{{ t('Оценка ·') }} {{ subject }}</DialogTitle></DialogHeader>
      <form id="backlog-bulk-estimate-form" class="flex flex-col gap-3 text-sm" @submit.prevent="submit">
        <p v-if="mixed" class="text-xs text-muted-foreground" data-test="bulk-estimate-mixed"> {{ t('Выбраны задачи с досок с разными шкалами — оценка запишется в очках.') }} </p>

        <div class="flex flex-wrap gap-2" role="group" :aria-label="t('Быстрый выбор оценки')">
          <Button
            v-for="p in presets"
            :key="p.points"
            type="button"
            :variant="picked === p.points ? 'default' : 'outline'"
            size="default"
            :selected="picked === p.points"
            :data-test="`bulk-est-opt-${p.points}`"
            :aria-pressed="picked === p.points"
            class="min-w-11 px-3"
            @click="choosePreset(p.points)"
          >{{ p.label }}</Button>
          <Button
            v-if="hasAnyEstimate"
            type="button"
            variant="outline"
            size="default"
            :selected="picked === null"
            data-test="bulk-est-clear"
            :aria-pressed="picked === null"
            class="px-3"
            :class="picked === null ? '' : 'font-normal text-muted-foreground hover:text-foreground'"
            @click="chooseClear"
          >{{ t('Снять оценку') }}</Button>
        </div>

        <label v-if="scale === 'number'" class="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{{ t('Или введите число очков (0–') }}{{ MAX_ESTIMATE_POINTS }})</span>
          <Input
            :model-value="custom"
            type="text"
            inputmode="decimal"
            :aria-invalid="customInvalid || undefined"
            :placeholder="t('Например, 4 или 0.5')"
            :aria-label="t('Своё число очков')"
            data-test="bulk-est-input"
            @update:model-value="onCustomInput"
          />
          <span v-if="customInvalid" class="text-destructive" data-test="bulk-est-error">{{ t('Укажите число от 0 до') }} {{ MAX_ESTIMATE_POINTS }}</span>
        </label>
      </form>
      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button type="submit" variant="default" size="default" form="backlog-bulk-estimate-form" data-test="bulk-est-submit" :disabled="!ready || submitting">
          {{ submitting ? t('Сохраняем…') : picked === null ? t('Снять оценку') : t('Поставить оценку') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
