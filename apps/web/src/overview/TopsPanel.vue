<script setup lang="ts">
// Топы: «Топ продавцов» (мини-бары по сумме) и «Крупнейшие сделки» (кликабельны).
import { computed } from 'vue';
import type { OverviewTopOwner, OverviewTopDeal } from '../api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { GlassIcon } from '@/components/icons';
import { formatMoney, formatNumber } from './overview-format';
import { t } from '@/i18n';

const props = defineProps<{
  topOwners: OverviewTopOwner[];
  topDeals: OverviewTopDeal[];
}>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'won', owner?: OverviewTopOwner): void;
  (e: 'all-deals'): void;
  (e: 'browse'): void;
}>();

const ownerMax = computed<number>(() => {
  const vals = props.topOwners.map((o) => o.wonSum);
  return vals.length ? Math.max(...vals, 1) : 1;
});
function ownerWidth(o: OverviewTopOwner): number {
  return Math.max(4, Math.round((o.wonSum / ownerMax.value) * 100));
}
function ownerLabel(o: OverviewTopOwner): string {
  return o.name && o.name.trim() ? o.name : t('Не назначен');
}
function ownerInitials(o: OverviewTopOwner): string {
  return (
    ownerLabel(o)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? '')
      .join('') || '?'
  );
}
</script>

<template>
  <div class="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))]">
    <!-- Топ продавцов -->
    <Card class="min-w-0 p-5">
      <div class="mb-4 flex items-center gap-2.5">
        <GlassIcon name="star" :size="22" />
        <!-- Считаем выигранные сделки, СОЗДАННЫЕ в выбранном периоде. Воронка
             рядом считает все сделки любого статуса — числа законно разные, но
             подписи выглядели сопоставимыми. -->
        <h3
          class="text-sm font-semibold text-foreground"
          :title="t('Выигранные сделки, созданные в выбранном периоде, по сумме.')"
        >{{ t('Топ продавцов · выигранные за период') }}</h3>
        <Button type="button" variant="link" size="xs" class="ml-auto h-auto min-h-6 shrink-0 px-1.5 py-0 text-xs" @click="emit('won')">{{ t('Все →') }}</Button>
      </div>

      <ul v-if="props.topOwners.length" class="space-y-3">
        <li v-for="(o, i) in props.topOwners" :key="o.userId ?? ('owner-' + i)">
          <Button
            type="button"
            variant="ghost"
            class="h-auto min-w-0 w-full justify-start gap-3 rounded-md p-1 text-left font-normal whitespace-normal hover:bg-row-hover"
            :aria-label="t('Выигранные сделки · {v0}', { v0: ownerLabel(o) })" @click="emit('won', o)"
          >
            <span class="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
              {{ ownerInitials(o) }}
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-baseline gap-2">
                <span class="truncate text-sm font-medium text-foreground">{{ ownerLabel(o) }}</span>
                <span class="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{{ formatNumber(o.count) }}</span>
              </div>
              <div class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div class="h-full rounded-full bg-[var(--success)] transition-[width] motion-expand" :style="{ width: ownerWidth(o) + '%' }"></div>
              </div>
              <div class="mt-1 text-xs font-semibold tabular-nums text-[var(--success)]">{{ formatMoney(o.wonSum) }}</div>
            </div>
          </Button>
        </li>
      </ul>
      <p v-else class="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground"> {{ t('Нет выигранных сделок. Выберите более длинный период или') }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-0.5 py-0 text-xs underline" @click="emit('browse')">{{ t('откройте сделки') }}</Button>.
      </p>
    </Card>

    <!-- Крупнейшие сделки -->
    <Card class="min-w-0 p-5">
      <div class="mb-4 flex items-center gap-2.5">
        <GlassIcon name="sales" :size="22" />
        <h3 class="text-sm font-semibold text-foreground">{{ t('Крупнейшие сделки · открытые, без периода') }}</h3>
        <Button type="button" variant="link" size="xs" class="ml-auto h-auto min-h-6 shrink-0 px-1.5 py-0 text-xs" @click="emit('all-deals')">{{ t('Все →') }}</Button>
      </div>

      <ul v-if="props.topDeals.length" class="space-y-1">
        <li v-for="(d, i) in props.topDeals" :key="d.id">
          <Button
            type="button"
            variant="ghost"
            class="h-auto min-w-0 w-full justify-start gap-2.5 rounded-md px-2 py-1.5 text-left font-normal whitespace-normal hover:bg-row-hover"
            @click="emit('open-record', d.id)"
          >
            <span class="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-xs font-bold tabular-nums text-muted-foreground">
              {{ i + 1 }}
            </span>
            <div class="min-w-0 flex-1">
              <div class="truncate text-xs font-medium text-foreground">{{ d.title || t('Без названия') }}</div>
              <div v-if="d.statusName" class="truncate text-xs text-muted-foreground">{{ d.statusName }}</div>
            </div>
            <span class="shrink-0 text-xs font-semibold tabular-nums text-foreground">{{ d.amount == null ? '—' : formatMoney(d.amount) }}</span>
          </Button>
        </li>
      </ul>
      <p v-else class="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground"> {{ t('Нет открытых сделок. Попробуйте другой срез или') }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-0.5 py-0 text-xs underline" @click="emit('browse')">{{ t('откройте сделки') }}</Button>.
      </p>
    </Card>
  </div>
</template>
