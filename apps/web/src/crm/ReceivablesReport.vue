<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { receivablePosition, type ReceivableInvoice } from '@avateam/shared';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t, intlLocale } from '@/i18n';

const ALL_MANAGERS = '__all__';

interface Report { today: string; invoices: ReceivableInvoice[]; truncated: boolean }
const emit = defineEmits<{ 'open-case': [id: number] }>();
const open = ref(false);
const loading = ref(false);
const error = ref('');
const data = shallowRef<Report | null>(null);
const selected = ref('');
const expanded = ref<{ currency: string; key: string } | null>(null);
const limit = ref(20);
const buckets = [
  { key: 'notDue', label: t('Срок не наступил') }, { key: '0–30', label: t('0–30 дней') },
  { key: '31–90', label: t('31–90 дней') }, { key: '91–180', label: t('91–180 дней') }, { key: '180+', label: t('Более 180 дней') },
  { key: 'reconcile', label: t('Сверить с 1С') }, { key: 'writtenOff', label: t('Списано в ERP') },
  { key: 'unknown', label: t('Без суммы или срока, шт.') },
] as const;
const money = (value: number | null) => value == null ? '—' : value.toLocaleString(intlLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (value: string | null) => value ? value.slice(0, 10).split('-').reverse().join('.') : '—';
const managerKey = (row: ReceivableInvoice) => row.responsible === 'multiple' ? 'multiple' : String(row.responsible?.id ?? 'unknown');
const managerName = (row: ReceivableInvoice) => row.responsible === 'multiple' ? t('Несколько ответственных') : row.responsible?.name || t('Не определён');
const managers = computed(() => {
  const names = new Map<string, string>();
  for (const invoice of data.value?.invoices ?? []) names.set(managerKey(invoice), managerName(invoice));
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...names].map(([key, name]) => ({ key, label: counts.get(name)! > 1 ? name + ' · №' + key : name }))
    .sort((a, b) => a.label.localeCompare(b.label, intlLocale()));
});
const invoices = computed(() => (data.value?.invoices ?? []).filter(row => !selected.value || managerKey(row) === selected.value));
type Line = { invoice: ReceivableInvoice; amount: number | null };
type Band = typeof buckets[number] & { value: number; lines: Line[] };

const groups = computed(() => {
  const currencies = new Map<string, Band[]>();
  if (!data.value) return [];
  for (const invoice of invoices.value) {
    const { currency, bucket, age, rest } = receivablePosition(invoice, data.value.today);
    let bands = currencies.get(currency);
    if (!bands) {
      bands = buckets.map(item => ({ ...item, value: 0, lines: [] }));
      currencies.set(currency, bands);
    }
    // Границы отчёта руководителя отличаются от прежних интервалов API.
    const interval = bucket === '31–60' || bucket === '61–90' ? '31–90'
      : bucket === '90+' ? (age! > 180 ? '180+' : '91–180') : bucket;
    for (const band of bands) {
      const writeOff = band.key === 'writtenOff';
      if (writeOff ? !invoice.writtenOffAmount : band.key !== interval) continue;
      const amount = writeOff ? invoice.writtenOffAmount ?? 0 : rest;
      band.lines.push({ invoice, amount });
      band.value = band.key === 'unknown' ? band.lines.length
        : (Math.round(band.value * 100) + Math.round((amount ?? 0) * 100)) / 100;
    }
  }
  return [...currencies].map(([currency, bands]) => ({ currency, bands }));
});
function active(currency: string, key: string) {
  return expanded.value?.currency === currency && expanded.value.key === key;
}
function toggle(currency: string, key: string) {
  expanded.value = active(currency, key) ? null : { currency, key };
  limit.value = 20;
}

function onSelectManager(value: unknown) {
  selected.value = value === ALL_MANAGERS || value == null ? '' : String(value);
  expanded.value = null;
}

let request: AbortController | undefined;
function cancel() {
  request?.abort();
  request = undefined;
}
onBeforeUnmount(cancel);
function close() {
  cancel();
  open.value = false;
  data.value = null;
}
function openCase(id: number) {
  close();
  emit('open-case', id);
}
async function load() {
  cancel();
  const controller = new AbortController();
  request = controller;
  open.value = true;
  loading.value = true;
  error.value = '';
  data.value = null;
  selected.value = '';
  expanded.value = null;
  try {
    const report = await req<Report>('/api/crm/receivables', { signal: controller.signal });
    if (request === controller) data.value = report;
  } catch (e) {
    if (request === controller) error.value = e instanceof Error ? e.message : t('Не удалось построить отчёт. Повторите попытку.');
  } finally {
    if (request === controller) loading.value = false;
  }
}
</script>

<template>
  <Button type="button" size="sm" variant="outline" @click="load">{{ t('Старение дебиторки') }}</Button>
  <Dialog :open="open" @update:open="value => { if (!value) close(); }">
    <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{{ t('Старение дебиторской задолженности') }}</DialogTitle>
        <DialogDescription>{{ t('Остатки по счетам с учётом оплат 1С и списаний ERP. Выберите сумму, чтобы посмотреть счета.') }}</DialogDescription>
      </DialogHeader>
      <p v-if="loading" role="status">{{ t('Строим отчёт…') }}</p>
      <Banner v-else-if="error" tone="danger">
        {{ error }}
        <template #actions>
          <Button type="button" size="xs" variant="destructive-soft" @click="load">{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <template v-else-if="data">
        <p class="text-xs text-muted-foreground">{{ t('На') }} {{ day(data.today) }} {{ t('по времени организации. Валюты считаются раздельно.') }}</p>
        <Banner v-if="data.truncated" tone="warning">{{ t('Выборка ограничена. В итог вошли только показанные счета.') }}</Banner>
        <p v-if="!groups.length" class="text-sm text-muted-foreground">{{ t('Нет доступных счетов') }}</p>
        <div v-else class="grid min-w-0 gap-1">
          <label for="aging-manager" class="text-sm font-medium">{{ t('Ответственный') }}</label>
          <Select :model-value="selected || ALL_MANAGERS" @update:model-value="onSelectManager">
            <SelectTrigger id="aging-manager" class="h-9 w-full min-w-0 text-sm" :aria-label="t('Ответственный')" data-test="aging-manager">
              <SelectValue :placeholder="t('Все ответственные')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ALL_MANAGERS">{{ t('Все ответственные') }}</SelectItem>
              <SelectItem v-for="person in managers" :key="person.key" :value="person.key">{{ person.label }}</SelectItem>
            </SelectContent>
          </Select>
          <p class="text-xs text-muted-foreground">{{ t('Берём исполнителя карточки счёта. Если его нет, учитываем связанные сделки. Счёт нескольких исполнителей входит в отдельную группу один раз.') }}</p>
        </div>
        <section v-for="group in groups" :key="group.currency" class="min-w-0 rounded-lg border border-border p-3">
          <h3 class="mb-1 font-medium">{{ group.currency }}</h3>
          <div v-for="band in group.bands" :key="band.key" class="text-sm">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              :selected="active(group.currency, band.key)"
              class="flex h-auto min-h-9 w-full justify-between gap-2 whitespace-normal rounded-md px-2 py-1.5 text-left text-sm font-normal enabled:text-primary motion-safe:active:translate-y-0"
              :disabled="!band.lines.length"
              :aria-expanded="active(group.currency, band.key)"
              @click="toggle(group.currency, band.key)"
            >
              <span>{{ band.label }}</span>
              <span class="shrink-0 tabular-nums" :class="{ 'underline underline-offset-4': band.lines.length }">{{ band.key === 'unknown' ? band.value : money(band.value) }}</span>
            </Button>
            <div v-if="active(group.currency, band.key)" class="rounded-md bg-muted/50 p-2">
              <p v-if="band.key === 'unknown'" class="text-xs">{{ t('Остатки этих счетов в итог по срокам не входят.') }}</p>
              <ul class="divide-y divide-border">
                <li v-for="{ invoice, amount } in band.lines.slice(0, limit)" :key="invoice.id" class="py-2">
                  <div class="flex flex-wrap justify-between gap-1">
                    <Button
                      v-if="invoice.openCaseId"
                      type="button"
                      variant="link"
                      size="xs"
                      class="h-auto justify-start whitespace-normal break-all border-0 p-0 text-left text-sm font-normal underline"
                      @click="openCase(invoice.openCaseId)"
                    >{{ t('Счёт №') }} {{ invoice.number }}</Button>
                    <Button
                      v-else-if="invoice.partyId"
                      type="button"
                      variant="link"
                      size="xs"
                      class="h-auto justify-start whitespace-normal break-all border-0 p-0 text-left text-sm font-normal underline"
                      @click="openCase(invoice.partyId)"
                    >{{ t('Счёт №') }} {{ invoice.number }} <span class="text-xs text-muted-foreground">({{ t('контрагент') }})</span></Button>
                    <span v-else class="break-all">{{ t('Счёт №') }} {{ invoice.number }}</span>
                    <span class="tabular-nums">{{ money(amount) }} {{ group.currency }}</span>
                  </div>
                  <p class="text-xs text-muted-foreground">{{ t('Срок оплаты') }} {{ day(invoice.dueAt) }} · {{ managerName(invoice) }}</p>
                </li>
              </ul>
              <Button v-if="band.lines.length > limit" type="button" size="sm" variant="outline" @click="limit += 20">{{ t('Показать ещё') }}</Button>
            </div>
          </div>
        </section>
      </template>
    </DialogContent>
  </Dialog>
</template>
