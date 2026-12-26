<script setup lang="ts">
// Оценка задачи одной строкой: число и Enter. Сохраняется и при уходе из поля.
import { ref } from 'vue';
import { api } from '../api';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

const props = defineProps<{ recordId: number; label: string }>();
const emit = defineEmits<{ saved: [] }>();
const value = ref<string | number>('');
const saving = ref(false);
async function save(): Promise<void> {
  const text = String(value.value ?? '').trim();
  if (!text || saving.value) return;
  const n = Number(text.replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > 999) { toast.error(t('Оценка — число от 0 до 999')); return; }
  saving.value = true;
  try {
    await api.boards.setEstimate(props.recordId, n);
    emit('saved');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить оценку'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Input
    v-model="value" inputmode="decimal" class="h-8 w-20 shrink-0 text-sm" :placeholder="t('оценка')" :disabled="saving" :aria-label="t('Оценка задачи {v0}', { v0: label })"
    :data-test="`release-estimate-${recordId}`" @keydown.enter.prevent="save" @blur="save"
  />
</template>
