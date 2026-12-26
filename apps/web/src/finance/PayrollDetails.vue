<script setup lang="ts">
import { computed, onScopeDispose, ref, useId, watch } from 'vue';
import { ChevronRight, Download, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { api, type PayrollReport } from '../api';
import { currentPeriod, previousPeriod, sum } from './payroll-view';
import { t } from '@/i18n';

const props = defineProps<{ report: PayrollReport; locked: boolean; reject: (error: unknown) => boolean }>();
const search = defineModel<string>('search', { required: true });
const bonusOnly = defineModel<boolean>('bonusOnly', { required: true });
const query = computed(() => search.value.trim().toLocaleLowerCase('ru'));
const filtered = computed(() => props.report.rows.filter(row =>
  row.employee.toLocaleLowerCase('ru').includes(query.value) && (!bonusOnly.value || (row.bonus != null && row.bonus !== 0))));
const rows = computed(() => [
  { ...props.report.totals, id: 'total', employee: t('Все сотрудники') },
  ...filtered.value,
]);
const prefix = useId();
const expanded = ref<string | null>(null);
watch(filtered, () => { expanded.value = null; });
const groups = computed(() => [
  {
    label: t('Начисления'),
    fields: [
      ['salary', t('Оклад')], ['bonus', t('Премии')], ['allowances', t('Доплаты и надбавки')],
      ['compensation', t('Компенсации')], ['other', t('Прочие, в том числе по договорам')], ['accrued', t('Начислено')],
    ],
  },
  {
    label: t('Удержания и выплаты'),
    fields: [
      ['incomeTax', t('Исчисленный НДФЛ')], ['withheld', t('Прочие удержания')],
      ['net', t('После удержаний, расчётно')], ['paid', t('Прямые выплаты, привязанные к карточке')],
    ],
  },
  {
    label: t('Затраты работодателя'),
    fields: [['contributions', t('Страховые взносы')], ['cost', t('Начислено со взносами')]],
  },
  {
    label: t('Сравнение с периодом ') + previousPeriod(props.report),
    fields: [
      ['previous', t('Начислено ранее')], ['previousBonus', t('Премии ранее')],
      ['previousCost', t('Затраты ранее')], ['delta', t('Изменение начислений')],
    ],
  },
] as const);

const downloading = ref(false);
const downloadError = ref('');
const controller = new AbortController();
// Если отчёт закрыли или сменили период, файл с персональными данными уже не нужен.
onScopeDispose(() => controller.abort());
async function download() {
  const { month, from = month, canClassify } = props.report;
  if (downloading.value || props.locked || !canClassify) return;
  downloading.value = true;
  downloadError.value = '';
  try {
    const blob = await api.finance.payrollXlsx(month, from, controller.signal);
    if (controller.signal.aborted) return;
    const link = document.createElement('a');
    link.download = t('Зарплата_') + (from === month ? month : from + '_' + month) + '.xlsx';
    const url = URL.createObjectURL(blob);
    try {
      link.href = url;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  } catch (e) {
    if (!props.reject(e) && !controller.signal.aborted) {
      downloadError.value = t('Не удалось скачать отчёт. Повторите попытку.');
    }
  } finally { downloading.value = false; }
}
</script>

<template>
  <section :aria-label="t('Начисления по сотрудникам')">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
      <h3 class="text-sm font-semibold">{{ t('Начисления по карточкам сотрудников ·') }} {{ filtered.length }} {{ t('из') }} {{ report.rows.length }}</h3>
      <div v-if="report.canClassify" class="flex flex-wrap items-center gap-2">
        <span class="text-xs text-muted-foreground">{{ t('В файле будут ФИО и суммы всех сотрудников за период.') }}</span>
        <Button type="button" variant="outline" size="sm"
          :disabled="downloading || locked" @click="download">
          <Loader2 v-if="downloading" class="size-4 animate-spin" />
          <Download v-else class="size-4" />
          {{ downloading ? t('Готовим файл…') : t('Скачать XLSX') }}
        </Button>
      </div>
    </div>
    <p v-if="report.reconciliation && report.canClassify" class="mb-3 text-xs leading-relaxed text-muted-foreground"> {{ t('Здесь видны только прямые переводы с однозначной привязкой к карточке. Не прибавляйте их к выплатам в сверке выше.') }} </p>
    <p v-if="downloadError" role="alert" class="mb-3 text-sm text-destructive">{{ downloadError }}</p>
    <div v-if="report.rows.length" class="mb-3 flex flex-wrap items-center gap-3 text-sm">
      <input v-model="search" type="search" :aria-label="t('Найти сотрудника')" :placeholder="t('Найти сотрудника')"
        class="min-w-0 flex-auto rounded-md border border-border bg-background px-3 py-1.5">
      <label class="inline-flex items-center gap-2">
        <input v-model="bonusOnly" type="checkbox"> {{ t('Только с подтверждёнными премиями') }} </label>
      <Button v-if="query || bonusOnly" type="button" variant="link" size="sm" class="h-auto px-0 py-0" @click="search = ''; bonusOnly = false">{{ t('Сбросить фильтры') }}</Button>
    </div>
    <p v-if="!report.rows.length" role="status" class="mb-3 text-sm text-muted-foreground">{{ t('Нет данных по сотрудникам за выбранный период.') }}</p>
    <p v-else-if="!filtered.length" role="status" class="mb-3 text-sm text-muted-foreground">{{ t('По этим условиям сотрудников не найдено.') }}</p>
    <div class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card">
      <table class="w-full text-right text-sm tabular-nums">
        <caption class="sr-only">{{ t('Начисления по сотрудникам за') }} {{ currentPeriod(report) }}{{ t('. Выберите имя для расшифровки.') }}</caption>
        <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-xs text-muted-foreground">
          <tr class="border-b border-border">
            <th scope="col" class="px-3 py-2 text-left">{{ t('Сотрудник') }}</th>
            <th scope="col" class="px-3 py-2">{{ t('Начислено') }}</th>
            <th scope="col" class="hidden px-3 py-2 sm:table-cell">{{ t('Премии') }}</th>
            <th scope="col" class="hidden px-3 py-2 md:table-cell">{{ t('После удержаний, расчётно') }}</th>
            <th scope="col" class="hidden px-3 py-2 lg:table-cell">{{ t('Затраты работодателя') }}</th>
            <th scope="col" class="hidden px-3 py-2 lg:table-cell">{{ t('Начислено за') }} {{ previousPeriod(report) }}</th>
            <th scope="col" class="hidden px-3 py-2 sm:table-cell">{{ t('Изменение') }}</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="(row, i) in rows" :key="row.id">
            <tr class="border-t border-border hover:bg-muted/40" :class="{ 'bg-primary/5 font-semibold': i === 0 }">
              <th scope="row" class="px-3 text-left" :class="{ 'font-medium': i }">
                <Button type="button" variant="ghost" class="flex h-auto w-full justify-start gap-1 px-0 py-2.5 text-left [font-weight:inherit] whitespace-normal hover:bg-transparent hover:text-primary active:bg-transparent"
                  :aria-expanded="expanded === row.id" :aria-controls="expanded === row.id ? prefix + '-' + i : undefined"
                  @click="expanded = expanded === row.id ? null : row.id">
                  <ChevronRight class="size-4 shrink-0" :class="{ 'rotate-90': expanded === row.id }" aria-hidden="true" />
                  <span class="break-words">{{ row.employee }}</span>
                </Button>
              </th>
              <td class="whitespace-nowrap px-3 py-2">{{ sum(row.accrued) }}</td>
              <td class="hidden whitespace-nowrap px-3 py-2 sm:table-cell">{{ sum(row.bonus) }}</td>
              <td class="hidden whitespace-nowrap px-3 py-2 md:table-cell">{{ sum(row.net) }}</td>
              <td class="hidden whitespace-nowrap px-3 py-2 lg:table-cell">{{ sum(row.cost) }}</td>
              <td class="hidden whitespace-nowrap px-3 py-2 text-muted-foreground lg:table-cell">{{ sum(row.previous) }}</td>
              <td class="hidden whitespace-nowrap px-3 py-2 sm:table-cell">{{ sum(row.delta, true) }}</td>
            </tr>
            <tr v-if="expanded === row.id" :id="prefix + '-' + i">
              <td colspan="7" class="bg-muted/40 p-3 text-left">
                <div class="grid gap-4 sm:grid-cols-2">
                  <div v-for="group in groups" :key="group.label">
                    <h4 class="mb-1 font-medium">{{ group.label }}</h4>
                    <dl class="space-y-1">
                      <div v-for="[key, label] in group.fields" :key="key" class="flex flex-wrap justify-between gap-x-3 text-xs">
                        <dt class="text-muted-foreground">{{ label }}</dt>
                        <dd class="font-medium">{{ sum(row[key], key === 'delta') }}</dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>
