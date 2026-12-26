<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type PayrollReport, type PayrollType } from '../api';
import { t } from '@/i18n';

const AUTO_CHOICE = '__auto__';
import FinanceMonth from './FinanceMonth.vue';
import PayrollDetails from './PayrollDetails.vue';
import PayrollReconciliation from './PayrollReconciliation.vue';
import PayrollTrend from './PayrollTrend.vue';
import { currentPeriod, sum } from './payroll-view';

const emit = defineEmits<{ denied: []; editing: [value: boolean] }>();
const selected = ref<PayrollType | null>(null);
const choice = ref<PayrollType['classification']>(null);
const saving = ref(false);
const error = ref('');
const saved = ref('');
const sources = {
  automatic: t('Автоматически по 1С'), manual: t('Вручную в ERP'), unknown: t('Требует сверки'), contract: t('Договор'),
};
// До появления автоматического расчёта classification содержал саму ручную отметку.
function manualOf(item: PayrollType) {
  return item.origin === undefined ? item.classification : item.manual ?? null;
}
function typeTitle(item: PayrollType) {
  const name = item.title || (item.kind === 'contract' ? t('Начисления по договорам') : item.code);
  return item.archived ? name + t(' (архив)') : name;
}
function sourceOf(item: PayrollType) {
  if (item.kind === 'contract') return sources.contract;
  return sources[item.origin ?? (item.classification ? 'manual' : 'unknown')];
}
watch(selected, value => emit('editing', !!value), { flush: 'sync' });
function edit(item: PayrollType | null) {
  selected.value = item;
  choice.value = item ? manualOf(item) : null;
  error.value = '';
  saved.value = '';
}
async function classify(report: PayrollReport, reload: () => void, reject: (error: unknown) => boolean) {
  const item = selected.value;
  if (!report.canClassify || !item || item.kind !== 'payroll' || manualOf(item) === choice.value || saving.value) return;
  error.value = '';
  saving.value = true;
  const classification = choice.value;
  try {
    await api.finance.classifyPayroll({
      month: item.exampleMonth ?? report.month, code: item.code, previous: manualOf(item), classification,
    });
    edit(null);
    saved.value = classification === null
      ? t('Ручная отметка снята для всех месяцев этой базы.')
      : t('Отметка сохранена в ERP для всех месяцев этой базы.');
    await nextTick();
    reload();
  } catch (e) {
    if (reject(e)) return;
    error.value = (e as { status?: number }).status === 409
      ? t('Отметка уже изменилась. Отмените правку и обновите отчёт.')
      : (e instanceof Error ? e.message : t('Не удалось сохранить отметку. Повторите попытку.'));
  } finally { saving.value = false; }
}
const search = ref('');
const bonusOnly = ref(false);

function fallbackPayrollMonth(): string {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}
async function readPayroll(month?: string, from?: string): Promise<PayrollReport> {
  const data = from === undefined
    ? await api.finance.payroll(month)
    : await api.finance.payroll(month, from);
  if (data.configured === false) {
    const resolvedMonth = data.month || month || fallbackPayrollMonth();
    const msg = data.message ?? (Array.isArray(data.warnings) ? data.warnings.find(Boolean) : undefined);
    return {
      ...data,
      month: resolvedMonth,
      from: data.from ?? from ?? resolvedMonth,
      asOf: data.asOf ?? '',
      message: msg,
      warnings: [],
    };
  }
  return data;
}
</script>

<template>
  <FinanceMonth :title="t('Зарплата и премии')" range :read="readPayroll" :locked="!!selected" @denied="edit(null); emit('denied')">
    <template #default="{ report, reject, reload }">
      <div
        v-if="report.configured === false"
        role="status"
        data-test="payroll-not-configured"
        class="rounded-card border border-border bg-card p-6 text-center text-sm text-muted-foreground shadow-card"
      >
        <p class="font-medium text-foreground">{{ t('Подключение к 1С не настроено') }}</p>
        <p class="mt-1">
          {{ report.message && report.message !== 'Подключение к 1С не настроено'
            ? report.message
            : t('Данные по зарплате и премиям из 1С:Бухгалтерии станут доступны после настройки подключения.') }}
        </p>
      </div>
      <template v-else>
      <h2 class="mb-3 text-base font-semibold">{{ t('Фонд оплаты труда ·') }} {{ currentPeriod(report) }}</h2>
      <dl class="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div
          v-for="[title, value] in [
            [t('Начислено'), sum(report.totals.accrued)],
            [t('В том числе премии'), sum(report.totals.bonus)],
            [t('После удержаний, расчётно'), sum(report.totals.net)],
            [t('Затраты работодателя'), sum(report.totals.cost)]
          ]" :key="title" class="rounded-card border border-border bg-card p-3 shadow-card"
        >
          <dt class="text-xs text-muted-foreground">{{ title }}</dt>
          <dd class="mt-1 whitespace-nowrap text-xl font-semibold tabular-nums">{{ value }}</dd>
        </div>
      </dl>
      <p class="mb-3 text-xs leading-relaxed text-muted-foreground"> {{ t('Данные 1С:Бухгалтерии по всем сотрудникам. Прочерк означает, что сумма не подтверждена. Затраты включают начисления и страховые взносы работодателя. Сумма после удержаний рассчитана за вычетом исчисленного НДФЛ и других удержаний, до вычета авансов.') }} </p>
      <PayrollTrend :report="report" />
      <PayrollReconciliation v-if="report.reconciliation && report.canClassify" :data="report.reconciliation" />
      <section v-else class="mb-3 rounded-card border border-border bg-card p-3" :aria-label="t('Зарплатные списания по банку')">
        <dl class="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div class="flex flex-wrap gap-x-2">
            <dt>{{ t('Все зарплатные списания') }}</dt>
            <dd class="font-semibold tabular-nums">{{ sum(report.bankPaid) }}</dd>
          </div>
          <div class="flex flex-wrap gap-x-2">
            <dt>{{ t('В том числе прямые выплаты') }}</dt>
            <dd class="font-semibold tabular-nums">{{ sum(report.totals.paid) }}</dd>
          </div>
        </dl>
        <p class="mt-1 text-xs leading-relaxed text-muted-foreground"> {{ t('Банк показывает списания по дате платежа, включая общие реестры. По сотрудникам видны только прямые выплаты, для которых удалось установить получателя. Платёж может относиться к другому месяцу. По разнице между расчётной суммой и прямыми выплатами нельзя определить долг.') }} </p>
      </section>
      <p v-if="saved" role="status" class="mb-2 text-sm text-[var(--tone-success-fg)]">{{ saved }}</p>
      <p v-if="report.documents.bonus" class="mb-2 text-sm">{{ t('По отдельным документам «Премия» ·') }} {{ sum(report.totals.documentBonus) }}</p>
      <details v-if="report.types.length" class="mb-4 rounded-md border border-border bg-card p-3 text-sm" :open="!!selected || undefined">
        <summary class="cursor-pointer font-medium">{{ t('Виды начислений ·') }} {{ report.types.length }}</summary>
        <p class="my-2 text-xs text-muted-foreground"> {{ t('Строки документов «Начисление зарплаты». Ручная отметка имеет приоритет при расчёте премий за все месяцы этой базы.') }} </p>
        <div class="max-h-[70vh] overflow-auto">
          <table class="w-full text-right tabular-nums">
            <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card text-xs text-muted-foreground">
              <tr class="border-b border-border">
                <th scope="col" class="px-2 py-1 text-left">{{ t('Вид начисления') }}</th>
                <th scope="col" class="px-2 py-1">{{ t('Строк') }}</th>
                <th scope="col" class="px-2 py-1">{{ t('Начислено') }}</th>
                <th scope="col" class="px-2 py-1 text-left">{{ t('Категория') }}</th>
                <th scope="col" class="px-2 py-1 text-left">{{ t('Как определено') }}</th>
                <th v-if="report.canClassify" class="px-2 py-1"><span class="sr-only">{{ t('Действия') }}</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in report.types" :key="item.code" class="border-t border-border">
                <th scope="row" class="min-w-40 px-2 py-2 text-left font-medium">
                  {{ typeTitle(item) }}
                  <span v-if="item.incomeCode" class="block text-xs font-normal text-muted-foreground">{{ t('Код дохода НДФЛ') }} {{ item.incomeCode }}</span>
                  <span v-if="item.title" class="block text-xs font-normal text-muted-foreground">{{ t('Код ERP') }} {{ item.code }}</span>
                </th>
                <td class="px-2 py-1">{{ item.lines }}</td>
                <td class="whitespace-nowrap px-2 py-1">{{ sum(item.amount) }}</td>
                <td class="px-2 py-1 text-left" :class="{ 'text-[var(--tone-warning-fg)]': item.classification === null }">
                  {{ item.kind === 'contract' ? t('По договорам') : item.classification === 'bonus' ? t('Премия') : item.classification === 'other' ? t('Другое') : t('Не определено') }}
                </td>
                <td class="min-w-44 px-2 py-2 text-left">
                  {{ sourceOf(item) }}
                  <span v-if="item.reason" class="block text-xs text-muted-foreground">{{ item.reason }}</span>
                </td>
                <td v-if="report.canClassify" class="px-2 py-1">
                  <Button v-if="item.kind === 'payroll'" type="button" variant="link" size="xs" class="h-auto px-0 py-0"
                    :aria-label="t('Изменить отметку для «') + typeTitle(item) + '»'" :disabled="!!selected" @click="edit(item)">{{ t('Изменить') }}</Button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="selected && report.canClassify" class="mt-2 space-y-3 rounded-md bg-muted p-3">
          <p>{{ t('Сверьте «') }}{{ typeTitle(selected) }}»<span v-if="selected.title"> {{ t('(код ERP') }} {{ selected.code }})</span> {{ t('с расчётной ведомостью. Выбор действует в ERP за') }} <strong>{{ t('все месяцы этой базы') }}</strong>{{ t('. Документы 1С останутся без изменений.') }}</p>
          <div class="flex flex-wrap items-center gap-3">
            <Select
              :model-value="choice ?? AUTO_CHOICE"
              :disabled="saving"
              @update:model-value="(v) => { choice = v === AUTO_CHOICE ? null : (String(v) as PayrollType['classification']); }"
            >
              <SelectTrigger :aria-label="t('Отметка вида начисления')" class="w-auto min-w-[13rem]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="AUTO_CHOICE">{{ selected.origin ? t('Автоматически по 1С') : t('Снять отметку') }}</SelectItem>
                <SelectItem value="bonus">{{ t('Премия') }}</SelectItem>
                <SelectItem value="other">{{ t('Другое начисление') }}</SelectItem>
              </SelectContent>
            </Select>
            <Button type="button" variant="default" size="sm"
              :disabled="saving || choice === manualOf(selected)" @click="classify(report, reload, reject)">{{ t('Сохранить отметку') }}</Button>
            <Button type="button" variant="ghost" size="sm" :disabled="saving" @click="edit(null)">{{ t('Отменить правку') }}</Button>
          </div>
          <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
        </div>
      </details>
      <PayrollDetails v-model:search="search" v-model:bonus-only="bonusOnly" :report="report" :locked="!!selected" :reject="reject" />
      </template>
    </template>
  </FinanceMonth>
</template>
