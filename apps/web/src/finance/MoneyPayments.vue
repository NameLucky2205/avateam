<script setup lang="ts">
// Расшифровка строки или ячейки «Денег · 1С» до платежа: дата, документ, с кем,
// счёт, статья, сумма. Читает /api/finance/money/details при каждом новом запросе.
import { onMounted, watch } from 'vue';
import { useFinanceLoad } from './use-finance-load';
import { api, type MoneyDetails, type MoneyDetailsQuery } from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { AlertTriangle, Loader2, X } from '@/components/icons';
import { formatNumber, intlLocale, t } from '@/i18n';

const props = defineProps<{ query: MoneyDetailsQuery; title: string; subtitle: string }>();
const emit = defineEmits<{ close: []; 'open-record': [id: number] }>();

function openRecord(id: number): void {
  emit('open-record', id);
  emit('close');
}

const { report: details, loading, error, load } = useFinanceLoad<MoneyDetails>(
  () => api.finance.moneyDetails(props.query),
  t('Не удалось загрузить платежи'),
  () => emit('close'),
);
watch(() => props.query, () => { void load(); }, { deep: true });
onMounted(() => { void load(); });

const money = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateLabel = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
};
</script>

<template>
  <Sheet :open="true" @update:open="(open) => { if (!open) emit('close'); }">
    <SheetContent
      side="right"
      :show-close="false"
      :description="subtitle || title"
      class="flex h-full w-full max-w-3xl flex-col gap-0 bg-surface-card p-0 sm:max-w-3xl"
    >
      <header class="flex items-start gap-3 border-b border-border px-4 py-3">
        <div class="min-w-0 flex-1">
          <SheetTitle class="truncate text-base font-semibold leading-snug tracking-normal" :title="title">{{ title }}</SheetTitle>
          <p class="text-xs text-muted-foreground">{{ subtitle }}</p>
        </div>
        <SheetClose as-child>
          <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('Закрыть')"><X class="size-4" /></Button>
        </SheetClose>
      </header>

      <div v-if="loading" class="grid flex-1 place-items-center text-muted-foreground"><Loader2 class="size-6 animate-spin" /></div>
      <Banner v-else-if="error" tone="danger" class="m-4">
        {{ typeof error === 'string' ? error : error.message }}
      </Banner>
      <template v-else-if="details">
        <div v-if="details.error" class="mx-4 mt-3 flex items-start gap-2 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-fg)]">
          <AlertTriangle class="mt-0.5 size-3.5 shrink-0" /> {{ details.error }}
        </div>
        <p class="px-4 py-2 text-sm"> {{ t('Платежей:') }} <b class="tabular-nums">{{ details.count }}</b> {{ t('на') }} <b class="tabular-nums">{{ money(details.total) }} ₽</b>
          <span v-if="details.truncated" class="text-muted-foreground"> {{ t('· показаны последние') }} {{ details.payments.length }}</span>
        </p>
        <div tabindex="0" role="region" :aria-label="t('Список платежей')" class="min-h-0 flex-1 overflow-auto">
          <p v-if="details.payments.length === 0" class="px-4 py-8 text-center text-sm text-muted-foreground">{{ t('Платежей не найдено.') }}</p>
          <table v-else class="w-full border-collapse text-sm tabular-nums">
            <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
              <tr class="border-b border-border text-xs text-muted-foreground">
                <th class="px-4 py-1.5 text-left font-medium">{{ t('Дата') }}</th>
                <th class="px-2 py-1.5 text-left font-medium">{{ t('С кем') }}</th>
                <th class="px-2 py-1.5 text-left font-medium">{{ t('Документ · счёт') }}</th>
                <th class="px-4 py-1.5 text-right font-medium">{{ t('Сумма') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(p, i) in details.payments" :key="i" class="border-b border-border/60 align-top">
                <td class="whitespace-nowrap px-4 py-1.5">{{ dateLabel(p.date) }}</td>
                <td class="px-2 py-1.5">
                  <div class="flex flex-wrap items-baseline gap-1">
                    <Button
                      v-if="p.counterpartyId"
                      type="button"
                      variant="link"
                      size="xs"
                      class="h-auto min-h-6 justify-start p-0 text-left text-sm font-normal"
                      :title="t('Открыть карточку контрагента: {v0}', { v0: p.party })"
                      @click="openRecord(p.counterpartyId)"
                    >{{ p.party }}</Button>
                    <span v-else>{{ p.party }}</span>
                    <span v-if="p.partyKind && p.partyKind !== 'Контрагент'" class="text-xs text-muted-foreground">· {{ p.partyKind }}</span>
                  </div>
                  <div class="text-xs text-muted-foreground">{{ p.item }}</div>
                </td>
                <td class="px-2 py-1.5 text-xs text-muted-foreground">
                  <Button
                    v-if="p.caseId"
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto min-h-6 justify-start p-0 text-left text-xs font-normal text-muted-foreground hover:text-foreground"
                    :title="t('Открыть сделку или договор #{v0}', { v0: p.caseId })"
                    @click="openRecord(p.caseId)"
                  >{{ p.document }}</Button>
                  <template v-else>{{ p.document }}</template>
                  <div class="max-w-[220px] truncate" :title="p.account">{{ p.account }}</div>
                </td>
                <td class="whitespace-nowrap px-4 py-1.5 text-right font-medium">{{ money(p.amount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </SheetContent>
  </Sheet>
</template>
