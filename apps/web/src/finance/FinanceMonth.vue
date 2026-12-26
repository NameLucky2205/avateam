<script setup lang="ts" generic="T extends { month: string; from?: string; asOf: string; warnings: string[] }">
import { computed, onMounted, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw } from '@/components/icons';
import FinanceLoadError from './FinanceLoadError.vue';
import { isMonthKey, periodLength, shiftMonth } from './money-view';
import { useFinanceLoad } from './use-finance-load';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  title: string;
  read: (month?: string, from?: string) => Promise<T>;
  range?: boolean;
  locked?: boolean;
}>();
const emit = defineEmits<{ denied: [] }>();
const month = ref('');
const from = ref('');
const { report, loading, error, load, rejectIfDenied } = useFinanceLoad<T>(
  () => props.range && from.value && from.value !== month.value
    ? props.read(month.value, from.value)
    : props.read(month.value || undefined),
  t('Не удалось прочитать данные. Попробуйте ещё раз.'),
  () => emit('denied'),
);
// Начальный месяц определяется по часовому поясу организации в ERP.
watch(report, (data) => {
  if (!data) return;
  if (!month.value) month.value = data.month;
  if (props.range && !from.value) from.value = data.from ?? data.month;
});
const invalid = computed(() => {
  if ((!props.range || !report.value) && !month.value && !from.value) return '';
  if (!isMonthKey(month.value) || (props.range && !isMonthKey(from.value))) {
    return t('Выберите месяц с января 2000 по декабрь 2100 года.');
  }
  if (!props.range) return '';
  const length = periodLength({ from: from.value, to: month.value });
  if (!length) return t('Начало периода должно быть раньше конца или совпадать с ним.');
  return length > 120 ? t('Выберите период не длиннее 120 месяцев.') : '';
});
const changed = computed(() => report.value && (month.value !== report.value.month ||
  (props.range && from.value !== (report.value.from ?? report.value.month))));
onMounted(() => { void load(); });
function reload() { if (!invalid.value && !props.locked) void load(); }
const updated = computed(() => report.value?.asOf ? new Date(report.value.asOf)
  .toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }) : '');
</script>

<template>
  <section :aria-label="title" :aria-busy="loading">
    <div class="mb-3 flex flex-wrap items-center gap-3">
      <label v-if="range" class="inline-flex items-center gap-2 text-sm"> {{ t('С') }} <input v-model="from" type="month" min="2000-01" max="2100-12" :aria-invalid="!!invalid" :disabled="locked || loading"
          class="rounded-md border border-border bg-background px-2 py-1 disabled:opacity-50">
      </label>
      <label class="inline-flex items-center gap-2 text-sm">
        {{ range ? t('По') : t('Месяц') }}
        <input
          v-model.lazy="month" type="month" min="2000-01" max="2100-12" :aria-invalid="!!invalid" :disabled="locked || (range && loading)"
          class="rounded-md border border-border bg-background px-2 py-1 disabled:opacity-50" @change="!range && reload()"
        >
      </label>
      <div v-if="range" class="inline-flex gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5 text-xs" role="group" :aria-label="t('Период до выбранного месяца включительно')">
        <Button v-for="n in [1, 3, 12]" :key="n" type="button" variant="ghost" size="xs"
          :selected="!!from && from === shiftMonth(month, 1 - n)"
          :aria-pressed="!!from && from === shiftMonth(month, 1 - n)"
          :disabled="locked || loading || !isMonthKey(month) || !isMonthKey(shiftMonth(month, 1 - n))"
          @click="from = shiftMonth(month, 1 - n)">{{ n }} {{ t('мес.') }}</Button>
      </div>
      <span v-if="report && updated && !error && !loading && !invalid && !changed" class="text-xs text-muted-foreground">{{ t('Обновлено') }} {{ updated }}</span>
      <Button
        type="button" variant="default" size="sm" class="ml-auto"
        :disabled="loading || !!invalid || locked" @click="reload"
      >
        <Loader2 v-if="loading" class="size-4 animate-spin" />
        <RefreshCw v-else class="size-4" />
        {{ range && changed ? t('Показать') : t('Обновить из 1С') }}
      </Button>
    </div>
    <p v-if="locked" class="mb-3 text-xs text-muted-foreground">{{ t('Чтобы перейти к другому месяцу или разделу финансов, сохраните изменения или отмените правку.') }}</p>
    <p v-if="invalid" role="alert" class="text-sm text-destructive">{{ invalid }}</p>
    <div v-else-if="loading" role="status" class="flex items-center justify-center gap-2 py-16 text-muted-foreground">
      <Loader2 class="size-5 animate-spin" /> {{ t('Загружаем данные…') }} </div>
    <FinanceLoadError v-else-if="error" :error="error" />
    <p v-else-if="range && changed" class="text-sm text-muted-foreground">{{ t('Нажмите «Показать», чтобы загрузить выбранный период.') }}</p>
    <template v-else-if="report && !changed">
      <ul v-if="report.warnings.length" role="status" class="mb-3 space-y-1 rounded-md border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-3 text-sm text-[var(--tone-warning-fg)]">
        <li v-for="warning in report.warnings" :key="warning">{{ warning }}</li>
      </ul>
      <slot :report="report" :reject="rejectIfDenied" :reload="reload" />
    </template>
  </section>
</template>
