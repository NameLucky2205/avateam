<script setup lang="ts">
// «Мой день» — три компактных списка задач/сделок (сегодня / просрочено / мои сделки).
// Каждая строка кликабельна → emit('open-record', id).
import type { OverviewDayList, OverviewRow } from '../api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  CheckCircle2, GlassIcon, type GlassIconName,
} from '@/components/icons';
import { formatMoney } from './overview-format';
import { t } from '@/i18n';

const props = defineProps<{
  dayScope: string;
  todayTasks: OverviewRow[];
  overdueTasks: OverviewRow[];
  myDeals: OverviewRow[];
  totals?: Record<OverviewDayList, number>;
}>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'drill', kind: OverviewDayList): void;
}>();

const MAX_VISIBLE = 6;

type Accent = 'neutral' | 'destructive' | 'primary';

interface Column {
  key: OverviewDayList;
  title: string;
  glass: GlassIconName;
  accent: Accent;
}

const columns: Column[] = [
  { key: 'todayTasks', title: t('Сегодня — мои'), glass: 'calendar', accent: 'neutral' },
  { key: 'overdueTasks', title: t('Просрочено — мои'), glass: 'tasks', accent: 'destructive' },
  { key: 'myDeals', title: t('Мои сделки'), glass: 'sales', accent: 'primary' },
];

const ACCENT_COUNT_CLASS: Record<Accent, string> = {
  neutral: 'bg-muted text-muted-foreground',
  destructive: 'bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]',
  primary: 'bg-primary/10 text-primary',
};

function total(col: Column): number {
  return props.totals?.[col.key] ?? props[col.key].length;
}
function extraCount(col: Column): number {
  return Math.max(0, total(col) - Math.min(props[col.key].length, MAX_VISIBLE));
}

function dealAmount(r: OverviewRow): string {
  const raw: unknown = r.data.amount;
  if (typeof raw === 'number' && Number.isFinite(raw)) return formatMoney(raw);
  if (raw && typeof raw === 'object' && 'amount' in raw) {
    const amt = (raw as { amount?: unknown }).amount;
    if (typeof amt === 'number' && Number.isFinite(amt)) return formatMoney(amt);
  }
  return '';
}
</script>

<template>
  <Card class="p-5">
    <div class="mb-4 flex items-center gap-2.5">
      <GlassIcon name="star" :size="22" />
      <div class="min-w-0">
        <h3 class="text-sm font-semibold text-foreground">{{ t('Мой день') }}</h3>
        <p class="break-words text-xs text-muted-foreground">{{ dayScope }} {{ t('· Только мои задачи и сделки') }}</p>
      </div>
    </div>

    <div class="grid gap-5 md:grid-cols-3 md:gap-0 md:divide-x md:divide-border/60">
      <div v-for="(col, idx) in columns" :key="col.key" :class="['min-w-0', idx > 0 ? 'md:pl-5' : '', idx < columns.length - 1 ? 'md:pr-5' : '']">
        <Button
          type="button"
          variant="ghost"
          class="mb-2 h-auto min-h-6 w-full justify-start gap-2 rounded-md px-0 py-0.5 text-left hover:bg-transparent hover:underline active:bg-transparent"
          @click="emit('drill', col.key)"
        >
          <GlassIcon :name="col.glass" :size="20" />
          <span class="text-xs font-semibold text-foreground">{{ col.title }}</span>
          <span
            :class="['ml-auto shrink-0 rounded px-1.5 py-0.5 text-xs font-bold tabular-nums', ACCENT_COUNT_CLASS[col.accent]]"
          >{{ total(col) }}</span>
        </Button>

        <ul v-if="props[col.key].length" class="space-y-1">
          <li v-for="r in props[col.key].slice(0, MAX_VISIBLE)" :key="r.id">
            <Button
              type="button"
              variant="ghost"
              class="h-auto min-w-0 w-full justify-start gap-2 rounded-md px-2 py-1.5 text-left font-normal hover:bg-row-hover"
              @click="emit('open-record', r.id)"
            >
              <span
                class="size-1.5 shrink-0 rounded-full"
                :style="{ background: r.statusColor || 'var(--muted-foreground)' }"
              ></span>
              <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{{ r.title || t('Без названия') }}</span>
              <span v-if="col.key === 'myDeals' && dealAmount(r)" class="shrink-0 text-xs font-semibold tabular-nums text-muted-foreground">
                {{ dealAmount(r) }}
              </span>
            </Button>
          </li>
          <li v-if="extraCount(col) > 0" class="px-2 pt-0.5 text-xs text-muted-foreground">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto min-h-6 px-0 py-1 text-xs"
              :aria-label="t('{v0}, ещё {v1}', { v0: col.title, v1: extraCount(col) })"
              @click="emit('drill', col.key)"
            >{{ t('ещё') }} {{ extraCount(col) }}</Button>
          </li>
        </ul>

        <div v-else class="flex items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-3 text-xs text-muted-foreground">
          <CheckCircle2 class="size-3.5 text-[var(--success)]" /> {{ t('Свободно') }} </div>
      </div>
    </div>
  </Card>
</template>
