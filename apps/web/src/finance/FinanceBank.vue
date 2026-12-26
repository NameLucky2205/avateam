<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw } from '@/components/icons';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type AccountingBankReport } from '../api';
import FinanceLoadError from './FinanceLoadError.vue';
import { isMonthKey, monthTitle } from './money-view';
import { useFinanceLoad } from './use-finance-load';
import { formatNumber, intlLocale, t } from '@/i18n';

const month = ref('');
const search = ref('');
const direction = ref<'all' | 'income' | 'outcome'>('all');
const PAGE_SIZE = 50;
const limit = ref(PAGE_SIZE);

// При первом открытии месяц определяет сервер по часовому поясу организации.
const { report, loading, refreshing, error, load } = useFinanceLoad<AccountingBankReport>(
  () => api.finance.accountingBank(month.value || undefined), t('Не удалось прочитать выписку. Повторите запрос.'),
);
watch(report, (data) => { if (data && !month.value && data.month) month.value = data.month; });
onMounted(() => { void load(); });

const invalidMonth = computed(() => !!month.value && !isMonthKey(month.value));
function changeMonth() {
  if (!invalidMonth.value) void load();
}

const query = computed(() => search.value.trim().toLowerCase());
const unknownCurrency = computed(() => (report.value?.totals ?? []).some((sum) => sum.currency.startsWith('Валюта №')));
const filtered = computed(() => !!query.value || direction.value !== 'all');
const rows = computed(() => (report.value?.rows ?? []).filter((row) =>
  (direction.value === 'all' || row.direction === direction.value) &&
  (!query.value || [row.number, row.party, row.purpose, row.operation].some((s) => s.toLowerCase().includes(query.value))),
));
watch(rows, () => { limit.value = PAGE_SIZE; });

// Итог поиска охватывает все совпадения, в том числе за пределами открытой страницы.
const totals = computed(() => {
  if (!report.value || !filtered.value) return report.value?.totals ?? [];
  const sums = new Map<string, { income: number; outcome: number; count: number }>();
  for (const row of rows.value) {
    const sum = sums.get(row.currency) ?? { income: 0, outcome: 0, count: 0 };
    sum[row.direction] += Math.round(row.amount * 100);
    sum.count++;
    sums.set(row.currency, sum);
  }
  return Array.from(sums, ([currency, { income, outcome, count }]) => ({
    currency, income: income / 100, outcome: outcome / 100, net: (income - outcome) / 100, count,
  }));
});
const money = (amount: number, currency: string) => formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (currency === 'RUB' ? '₽' : currency);
const asOf = computed(() => (report.value?.asOf
  ? new Date(report.value.asOf).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' })
  : ''));
</script>

<template>
  <section :aria-label="t('Банковская выписка')" :aria-busy="loading || refreshing">
    <div class="mb-2 flex flex-wrap items-center gap-3">
      <label class="inline-flex items-center gap-2 text-sm"> {{ t('Месяц') }} <input
          v-model.lazy="month" type="month" min="2000-01" max="2100-12" :aria-invalid="invalidMonth"
          class="rounded-md border border-border bg-background px-2 py-1" @change="changeMonth"
        >
      </label>
      <span v-if="report && asOf && report.configured !== false && !error && !loading && !invalidMonth" class="text-xs text-muted-foreground">{{ t('Обновлено') }} {{ asOf }}</span>
      <Button
        type="button" variant="default" size="sm" class="ml-auto"
        :disabled="loading || refreshing || invalidMonth" @click="load(!error && report?.month === month)"
      >
        <Loader2 v-if="refreshing" class="size-4 animate-spin" />
        <RefreshCw v-else class="size-4" /> {{ t('Обновить из 1С') }} </Button>
    </div>
    <p class="mb-4 text-sm text-muted-foreground"> {{ t('В выписке только проведённые поступления и списания из 1С:Бухгалтерии. Операции УНФ показаны отдельно во вкладке «Деньги · УНФ» и в эти суммы не входят.') }} </p>

    <p v-if="invalidMonth" role="alert" class="text-sm text-destructive">{{ t('Выберите месяц с января 2000 по декабрь 2100 года.') }}</p>
    <div v-else-if="loading" role="status" class="flex items-center justify-center gap-2 py-16 text-muted-foreground">
      <Loader2 class="size-5 animate-spin" /> {{ t('Загружаем выписку…') }} </div>
    <FinanceLoadError v-else-if="error" :error="error" />
    <div
      v-else-if="report && report.configured === false"
      role="status"
      data-test="bank-not-configured"
      class="rounded-card border border-border bg-card p-6 text-center text-sm text-muted-foreground shadow-card"
    >
      <p class="font-medium text-foreground">{{ t('Подключение к 1С не настроено') }}</p>
      <p class="mt-1">
        {{ report.message && report.message !== 'Подключение к 1С не настроено'
          ? report.message
          : t('Выписка из 1С:Бухгалтерии станет доступна после настройки подключения.') }}
      </p>
    </div>
    <template v-else-if="report && report.month === month">
      <p v-if="!report.rows.length" role="status" class="py-12 text-center text-sm text-muted-foreground"> {{ t('За') }} {{ monthTitle(report.month) }} {{ t('нет проведённых банковских операций.') }} </p>
      <template v-else>
        <p v-if="report.partyNamesIncomplete" role="status" class="mb-3 text-sm text-[var(--tone-warning-fg)]"> {{ t('Не все названия контрагентов получены. Суммы учтены полностью. Для поиска проверьте также назначение или номер платежа.') }} </p>
        <p v-if="unknownCurrency" class="mb-3 text-xs text-muted-foreground"> {{ t('Для части операций код валюты неизвестен. В этой выписке у каждой такой валюты свой номер и отдельный итог.') }} </p>
        <div class="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <input
            v-model="search" type="search" :aria-label="t('Поиск по выписке')" :placeholder="t('Контрагент, назначение или номер')"
            class="min-w-0 flex-auto rounded-md border border-border bg-background px-3 py-1.5"
          >
          <Select :model-value="direction" @update:model-value="(v) => { direction = String(v) as 'all' | 'income' | 'outcome'; }">
            <SelectTrigger :aria-label="t('Вид движения')" class="w-auto min-w-[10rem]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{{ t('Все операции') }}</SelectItem>
              <SelectItem value="income">{{ t('Поступления') }}</SelectItem>
              <SelectItem value="outcome">{{ t('Списания') }}</SelectItem>
            </SelectContent>
          </Select>
          <Button v-if="filtered" type="button" variant="link" size="sm" @click="search = ''; direction = 'all'">{{ t('Сбросить фильтры') }}</Button>
        </div>
        <p v-if="!rows.length" role="status" class="py-12 text-center text-sm text-muted-foreground">{{ t('По этим фильтрам операций нет.') }}</p>
        <template v-else>
          <div aria-live="polite">
            <dl
              v-for="total in totals" :key="total.currency"
              class="mb-3 grid grid-cols-2 gap-3 rounded-card border border-border bg-card p-3 text-xs text-muted-foreground shadow-card md:grid-cols-4"
            >
              <div>
                <dt>{{ filtered ? t('По фильтрам') : t('За месяц') }} · {{ total.currency }}</dt>
                <dd class="text-lg font-semibold tabular-nums text-foreground">{{ total.count }} <span class="text-sm font-normal">{{ t('опер.') }}</span></dd>
              </div>
              <div class="min-w-0">
                <dt>{{ t('Поступления') }}</dt>
                <dd class="whitespace-nowrap text-lg font-semibold tabular-nums text-[var(--tone-success-fg)]">{{ money(total.income, total.currency) }}</dd>
              </div>
              <div class="min-w-0">
                <dt>{{ t('Списания') }}</dt>
                <dd class="whitespace-nowrap text-lg font-semibold tabular-nums text-[var(--tone-danger-fg)]">{{ money(total.outcome, total.currency) }}</dd>
              </div>
              <div class="min-w-0">
                <dt>{{ t('Разница') }}</dt>
                <dd class="whitespace-nowrap text-lg font-semibold tabular-nums text-foreground">{{ money(total.net, total.currency) }}</dd>
              </div>
            </dl>
          </div>
          <div class="max-h-[70vh] overflow-auto rounded-card border border-border bg-card">
            <table class="w-full text-left text-sm">
              <caption class="sr-only">{{ t('Выписка за') }} {{ monthTitle(report.month) }}</caption>
              <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-xs text-muted-foreground">
                <tr class="border-b border-border">
                  <th scope="col" class="px-3 py-2">{{ t('Дата и номер') }}</th>
                  <th scope="col" class="px-3 py-2">{{ t('Контрагент и назначение') }}</th>
                  <th scope="col" class="px-3 py-2 text-right">{{ t('Сумма') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows.slice(0, limit)" :key="row.id" class="border-t border-border align-top">
                  <td class="whitespace-nowrap px-3 py-2 tabular-nums">
                    {{ row.date.split('-').reverse().join('.') }}
                    <div v-if="row.number" class="text-xs text-muted-foreground">№ {{ row.number }}</div>
                  </td>
                  <td class="min-w-44 px-3 py-2 [overflow-wrap:anywhere]">
                    <div class="font-medium">{{ row.party || row.operation || '—' }}</div>
                    <div v-if="row.purpose" class="text-xs text-muted-foreground">{{ row.purpose }}</div>
                  </td>
                  <td class="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    <span v-if="row.direction === 'income'" class="text-[var(--tone-success-fg)]">+{{ money(row.amount, row.currency) }}</span>
                    <span v-else class="text-[var(--tone-danger-fg)]">−{{ money(row.amount, row.currency) }}</span>
                    <div class="text-xs text-muted-foreground">{{ row.direction === 'income' ? t('Поступление') : t('Списание') }}</div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <Button v-if="rows.length > limit" type="button" variant="link" size="sm" class="mt-2 px-0" @click="limit += PAGE_SIZE"> {{ t('Показать ещё') }} {{ Math.min(PAGE_SIZE, rows.length - limit) }}
          </Button>
        </template>
      </template>
    </template>
  </section>
</template>
