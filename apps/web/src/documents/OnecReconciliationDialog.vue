<script setup lang="ts">
/**
 * «Сверка с 1С»: долг клиента по счетам ERP (выставлено минус оплачено)
 * против сальдо 1С (акты минус оплаты, регистр «Расчёты с покупателями»).
 * Только показывает расхождения — ничего не меняет. Остатки 1С обновляются
 * вместе с документами раз в час (onec-balances.ts).
 */
import { computed, ref, watch } from 'vue';
import type { OnecReconciliation } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { recordPath } from '@/records/record-link';
import { workflowApi } from './api';
import { dateLabel, errorText, money } from './format';

const props = defineProps<{ open: boolean; timeZone: string }>();
const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const data = ref<OnecReconciliation | null>(null);
const loading = ref(false);
const error = ref('');
const query = ref('');

const rows = computed(() => {
  const q = query.value.trim().toLowerCase();
  const list = data.value?.rows ?? [];
  return q ? list.filter(row => row.inn.includes(q) || (row.title ?? '').toLowerCase().includes(q)) : list;
});

async function load(): Promise<void> {
  loading.value = true; error.value = '';
  try { data.value = await workflowApi.onecReconciliation(); }
  catch (caught) { error.value = errorText(caught); data.value = null; }
  finally { loading.value = false; }
}
/** Почему разошлось — подсказка по знаку разницы. */
function hint(difference: number, onecBalance: number): string {
  if (difference > 0) return onecBalance < 0 ? 'в 1С аванс — проверьте, к какому счёту оплата' : 'есть счета без актов в 1С';
  return 'в 1С акты без счетов в ERP или оплата не по счёту';
}
watch(() => props.open, open => { if (open) void load(); });
</script>

<template>
  <Dialog :open="open" @update:open="value => emit('update:open', value)">
    <DialogContent class="max-w-4xl">
      <DialogHeader>
        <DialogTitle>Сверка с 1С</DialogTitle>
        <DialogDescription>
          ERP — долг по счетам 1С: выставлено минус оплачено. 1С — сальдо «Расчётов с покупателями»: акты минус оплаты, аванс с минусом.
          Плюс в разнице — по счетам клиент должен больше, чем по актам.
        </DialogDescription>
      </DialogHeader>
      <div class="dw-form">
        <p v-if="loading" class="dw-muted" role="status">Сверяем…</p>
        <template v-else-if="data">
          <p class="dw-muted">
            <template v-if="data.syncedAt">Остатки 1С на {{ dateLabel(data.syncedAt, timeZone) }}.</template>
            <template v-else>Остатков 1С ещё нет — обновите данные из 1С.</template>
            Совпало: <b>{{ data.matched }}</b> · расходится: <b>{{ data.rows.length }}</b>
            · итого ERP {{ money(data.totals.erpDebt) }}, 1С {{ money(data.totals.onecBalance) }}, разница {{ money(data.totals.difference) }}
          </p>
          <input v-if="data.rows.length" v-model="query" class="dw-input" type="search" placeholder="Клиент или ИНН" aria-label="Найти клиента в сверке">
          <div v-if="rows.length" class="dw-table-scroll" style="max-height:460px;overflow-y:auto">
            <table class="dw-table">
              <thead><tr><th>Клиент</th><th class="dw-numeric">ERP: счета − оплаты</th><th class="dw-numeric">1С: сальдо</th><th class="dw-numeric">Разница</th></tr></thead>
              <tbody>
                <tr v-for="row in rows" :key="row.inn">
                  <td>
                    <a v-if="row.partyId" :href="recordPath(row.partyId)" target="_blank" rel="noopener">{{ row.title }}</a>
                    <span v-else>нет карточки в ERP</span>
                    <div class="dw-muted">ИНН {{ row.inn }} · {{ hint(row.difference, row.onecBalance) }}</div>
                  </td>
                  <td class="dw-numeric">{{ money(row.erpDebt) }}<div class="dw-muted">{{ money(row.erpInvoiced) }} − {{ money(row.erpPaid) }}</div></td>
                  <td class="dw-numeric">{{ money(row.onecBalance) }}<div class="dw-muted">долг {{ money(row.onecDebt) }}, аванс {{ money(row.onecAdvance) }}</div></td>
                  <td class="dw-numeric" :class="row.difference > 0 ? 'dw-error' : ''">{{ money(row.difference) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else-if="!data.rows.length && data.syncedAt" class="dw-muted">Расхождений нет: долги ERP и 1С совпадают у всех клиентов.</p>
        </template>
        <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
        <div class="dw-dialog-footer">
          <Button type="button" variant="outline" :disabled="loading" @click="load">Обновить</Button>
          <Button type="button" @click="emit('update:open', false)">Закрыть</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
