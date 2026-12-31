<script setup lang="ts">
// Счета недели или просрочки платёжного календаря: срок, счёт, контрагент,
// сколько осталось оплатить. Данные уже в отчёте — 1С заново не спрашиваем.
import { computed } from 'vue';
import type { CalendarItem } from '../api';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { X } from '@/components/icons';
import { dayLabel, dueHint } from './settlements-view';
import { formatNumber, t } from '@/i18n';

const props = defineProps<{ items: CalendarItem[]; title: string; subtitle: string }>();
const emit = defineEmits<{ close: []; 'open-record': [id: number] }>();

function openRecord(id: number): void {
  emit('open-record', id);
  emit('close');
}

const money = (v: number) => formatNumber(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const total = (kind: CalendarItem['kind']) => props.items.filter((i) => i.kind === kind).reduce((s, i) => s + i.amount, 0);
const income = computed(() => total('income'));
const outcome = computed(() => total('outcome'));
const invoiceCount = computed(() => new Set(props.items.map((i) => `${i.kind}:${i.ref}`)).size);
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
          <SheetTitle class="truncate text-base font-semibold leading-snug tracking-normal">{{ title }}</SheetTitle>
          <p class="text-xs text-muted-foreground">{{ subtitle }}</p>
        </div>
        <SheetClose as-child>
          <Button type="button" variant="ghost" size="icon-sm" :aria-label="t('Закрыть')"><X class="size-4" /></Button>
        </SheetClose>
      </header>
      <p class="px-4 py-2 text-sm"> {{ t('Счетов:') }} <b class="tabular-nums">{{ invoiceCount }}</b>
        <template v-if="invoiceCount !== items.length"> {{ t('· этапов оплаты') }} {{ items.length }}</template>
        <template v-if="income"> {{ t('· ждём') }} <b class="tabular-nums text-[var(--tone-success-fg)]">{{ money(income) }} ₽</b></template>
        <template v-if="outcome"> {{ t('· платим') }} <b class="tabular-nums text-[var(--tone-danger-fg)]">{{ money(outcome) }} ₽</b></template>
      </p>
      <div class="min-h-0 flex-1 overflow-auto">
        <p v-if="items.length === 0" class="px-4 py-8 text-center text-sm text-muted-foreground">{{ t('Счетов нет.') }}</p>
        <table v-else class="w-full border-collapse text-sm tabular-nums">
          <thead class="sticky top-0 z-[var(--z-sticky-head,20)] bg-surface-card">
            <tr class="border-b border-border text-xs text-muted-foreground">
              <th class="px-4 py-1.5 text-left font-medium">{{ t('Срок') }}</th>
              <th class="px-2 py-1.5 text-left font-medium">{{ t('Контрагент · счёт') }}</th>
              <th class="px-4 py-1.5 text-right font-medium">{{ t('Осталось') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(i, n) in items" :key="`${i.ref}:${i.due}:${n}`" class="border-b border-border/60 align-top">
              <td class="whitespace-nowrap px-4 py-1.5">
                {{ dayLabel(i.due) }}
                <div class="text-xs" :class="i.overdueDays > 0 ? 'text-[var(--tone-danger-fg)]' : 'text-muted-foreground'">{{ dueHint(i.overdueDays) }}</div>
                <div v-if="i.undated" class="text-xs text-muted-foreground">{{ t('срока в счёте нет') }}</div>
              </td>
              <td class="px-2 py-1.5">
                <Button
                  v-if="i.counterpartyId"
                  type="button"
                  variant="link"
                  size="xs"
                  class="h-auto min-h-6 justify-start p-0 text-left text-sm font-normal"
                  :title="t('Открыть карточку контрагента: {v0}', { v0: i.party })"
                  @click="openRecord(i.counterpartyId)"
                >{{ i.party }}</Button>
                <div v-else>{{ i.party }}</div>
                <div class="text-xs text-muted-foreground">
                  <Button
                    v-if="i.caseId"
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto min-h-6 justify-start p-0 text-left text-xs font-normal text-muted-foreground hover:text-foreground"
                    :title="t('Открыть сделку или договор #{v0}', { v0: i.caseId })"
                    @click="openRecord(i.caseId)"
                  >{{ i.kind === 'income' ? t('Счёт покупателю') : t('Счёт поставщика') }} № {{ i.number }} {{ t('от') }} {{ dayLabel(i.date) }}</Button>
                  <template v-else>{{ i.kind === 'income' ? t('Счёт покупателю') : t('Счёт поставщика') }} № {{ i.number }} {{ t('от') }} {{ dayLabel(i.date) }}</template>
                </div>
                <div v-if="i.prepaid" class="text-xs text-[var(--tone-warning-fg)]">{{ t('есть оплата без зачёта — возможно, счёт уже оплачен') }}</div>
              </td>
              <td class="whitespace-nowrap px-4 py-1.5 text-right font-medium" :class="i.kind === 'income' ? 'text-[var(--tone-success-fg)]' : 'text-[var(--tone-danger-fg)]'">
                {{ i.kind === 'income' ? '+' : '−' }}{{ money(i.amount) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </SheetContent>
  </Sheet>
</template>
