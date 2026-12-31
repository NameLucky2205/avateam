<script setup lang="ts">
/**
 * «Сверка с 1С»: долг клиента по счетам ERP (выставлено минус оплачено)
 * против сальдо 1С (акты минус оплаты, регистр «Расчёты с покупателями»).
 * Только показывает расхождения — ничего не меняет. Остатки 1С обновляются
 * вместе с документами раз в час (onec-balances.ts).
 */
import { computed, ref, watch } from 'vue';
import type { OnecReconciliation, OnecReconciliationRow } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { recordPath } from '@/records/record-link';
import { workflowApi } from './api';
import { dateLabel, errorText, invoiceAmount, invoiceMoney, money } from './format';
import { t } from '@/i18n';

interface OnecReconciliationCurrencyRow extends OnecReconciliationRow {
  currency?: string | null;
  comparableWithOnec?: boolean;
  hasOtherCurrencies?: boolean;
}
interface OnecReconciliationCurrencyTotal {
  currency: string | null;
  erpDebt: number;
  onecBalance: number | null;
  difference: number | null;
}
interface OnecReconciliationView extends OnecReconciliation {
  rows: OnecReconciliationCurrencyRow[];
  totalsByCurrency?: OnecReconciliationCurrencyTotal[];
}

const props = defineProps<{ open: boolean; timeZone: string }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const data = ref<OnecReconciliationView | null>(null);
const loading = ref(false);
const error = ref('');
const query = ref('');

function rowCurrency(row: OnecReconciliationCurrencyRow): string | null {
  return row.currency === undefined ? 'RUB' : row.currency;
}
function isComparable(row: OnecReconciliationCurrencyRow): boolean {
  return row.comparableWithOnec ?? rowCurrency(row) === 'RUB';
}
function formatRowMoney(value: number, row: OnecReconciliationCurrencyRow): string {
  const cur = rowCurrency(row);
  return cur ? money(value, cur) : invoiceMoney(value, null);
}
function formatRowAmount(value: number, row: OnecReconciliationCurrencyRow): string {
  return invoiceAmount(value, rowCurrency(row));
}
function rowKey(row: OnecReconciliationCurrencyRow): string {
  return `${row.inn}:${rowCurrency(row) ?? '__none__'}`;
}

const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = data.value?.rows ?? [];
  return q
    ? list.filter(row =>
      row.inn.includes(q)
      || (row.title ?? '').toLowerCase().includes(q)
      || (rowCurrency(row) ?? '').toLowerCase().includes(q),
    )
    : list;
});

const otherCurrencyTotals = computed(() =>
  (data.value?.totalsByCurrency ?? []).filter(item => item.currency !== 'RUB' && Math.abs(item.erpDebt) >= 0.01),
);

async function load(): Promise<void> {
  loading.value = true; error.value = '';
  try { data.value = await workflowApi.onecReconciliation(); }
  catch (caught) { error.value = errorText(caught); data.value = null; }
  finally { loading.value = false; }
}
/** Почему разошлось — подсказка по знаку разницы и валюте. */
function hint(row: OnecReconciliationCurrencyRow): string {
  if (!isComparable(row)) {
    const cur = rowCurrency(row);
    return cur
      ? t('документы в {v0} — сальдо 1С хранится в рублях, сверьте по курсу', { v0: cur })
      : t('у документов не указана валюта — сверьте с 1С вручную');
  }
  const base = row.difference > 0
    ? (row.onecBalance < 0 ? t('в 1С аванс — проверьте, к какому счёту оплата') : t('есть счета без актов в 1С'))
    : t('в 1С акты без счетов в ERP или оплата не по счёту');
  return row.hasOtherCurrencies
    ? t('{v0} (у клиента есть документы в другой валюте; сальдо 1С в рублях)', { v0: base })
    : base;
}
watch(() => props.open, open => { if (open) void load(); });
</script>

<template>
  <Dialog :open="open" @update:open="value => emit('update:open', value)">
    <DialogContent class="max-w-4xl">
      <DialogHeader>
        <DialogTitle>{{ t('Сверка с 1С') }}</DialogTitle>
        <DialogDescription> {{ t('ERP — долг по счетам 1С: выставлено минус оплачено. 1С — сальдо «Расчётов с покупателями»: акты минус оплаты, аванс с минусом. Плюс в разнице — по счетам клиент должен больше, чем по актам.') }} </DialogDescription>
      </DialogHeader>
      <div class="dw-form">
        <p v-if="loading" class="dw-muted" role="status">{{ t('Сверяем…') }}</p>
        <template v-else-if="data">
          <p class="dw-muted">
            <template v-if="data.syncedAt">{{ t('Остатки 1С на') }} {{ dateLabel(data.syncedAt, timeZone) }}.</template>
            <template v-else>{{ t('Остатков 1С ещё нет — обновите данные из 1С.') }}</template> {{ t('Совпало:') }} <b>{{ data.matched }}</b> {{ t('· расходится:') }} <b>{{ data.rows.length }}</b> {{ t('· итого ERP') }} {{ money(data.totals.erpDebt) }}{{ t(', 1С') }} {{ money(data.totals.onecBalance) }}{{ t(', разница') }} {{ money(data.totals.difference) }}<template v-if="otherCurrencyTotals.length"> {{ t('· отдельно ERP по другим валютам:') }} {{ otherCurrencyTotals.map(item => invoiceMoney(item.erpDebt, item.currency)).join(', ') }}</template>
          </p>
          <input v-if="data.rows.length" v-model="query" class="dw-input" type="search" :placeholder="t('Клиент или ИНН')" :aria-label="t('Найти клиента в сверке')">
          <div v-if="rows.length" class="dw-table-scroll" style="max-height:460px;overflow-y:auto">
            <table class="dw-table">
              <thead><tr><th>{{ t('Клиент') }}</th><th class="dw-numeric">{{ t('ERP: счета − оплаты') }}</th><th class="dw-numeric">{{ t('1С: сальдо') }}</th><th class="dw-numeric">{{ t('Разница') }}</th></tr></thead>
              <tbody>
                <tr v-for="row in rows" :key="rowKey(row)">
                  <td>
                    <a v-if="row.partyId" :href="recordPath(row.partyId)" target="_blank" rel="noopener">{{ row.title }}</a>
                    <span v-else>{{ t('нет карточки в ERP') }}</span>
                    <div class="dw-muted">{{ t('ИНН') }} {{ row.inn }}<template v-if="rowCurrency(row) !== 'RUB'"> · {{ rowCurrency(row) ?? t('валюта не указана') }}</template> · {{ hint(row) }}</div>
                  </td>
                  <td class="dw-numeric">{{ formatRowMoney(row.erpDebt, row) }}<div class="dw-muted">{{ formatRowAmount(row.erpInvoiced, row) }} − {{ formatRowAmount(row.erpPaid, row) }}</div></td>
                  <td v-if="isComparable(row)" class="dw-numeric">{{ money(row.onecBalance) }}<div class="dw-muted">{{ t('долг') }} {{ money(row.onecDebt) }}{{ t(', аванс') }} {{ money(row.onecAdvance) }}</div></td>
                  <td v-else class="dw-numeric"><span class="dw-muted">—</span><div class="dw-muted">{{ t('сальдо 1С в RUB') }}</div></td>
                  <td v-if="isComparable(row)" class="dw-numeric" :class="row.difference > 0 ? 'dw-error' : ''">{{ money(row.difference) }}</td>
                  <td v-else class="dw-numeric" :class="row.erpDebt > 0 ? 'dw-error' : ''">{{ formatRowMoney(row.erpDebt, row) }}<div class="dw-muted">{{ t('не сверяется с RUB') }}</div></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else-if="!data.rows.length && data.syncedAt" class="dw-muted">{{ t('Расхождений нет: долги ERP и 1С совпадают у всех клиентов.') }}</p>
        </template>
        <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
        <div class="dw-dialog-footer">
          <Button type="button" variant="outline" :disabled="loading" @click="load">{{ t('Обновить') }}</Button>
          <Button type="button" @click="emit('update:open', false)">{{ t('Закрыть') }}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
