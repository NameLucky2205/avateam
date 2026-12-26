<script setup lang="ts">
// «Ближайшие дедлайны» — что горит в ближайшие дни. Клик → emit('open-record', id).
import { computed } from 'vue';
import type { OverviewDeadline } from '../api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  GlassIcon, glassIconForKey,
} from '@/components/icons';
import { formatDeadline } from './overview-format';
import { t } from '@/i18n';

const props = defineProps<{ deadlines: OverviewDeadline[] }>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'all'): void;
  (e: 'browse'): void;
}>();

const DAY_MS = 24 * 60 * 60 * 1000;

// Срочность по числу дней до срока: <0 просрочено, 0 сегодня, <=2 скоро.
type Urgency = 'overdue' | 'today' | 'soon' | 'later';
function urgencyOf(iso: string): Urgency {
  const due = new Date(iso).getTime();
  if (Number.isNaN(due)) return 'later';
  const now = Date.now();
  const diffDays = Math.floor((startOfDayMs(due) - startOfDayMs(now)) / DAY_MS);
  if (diffDays < 0) return 'overdue';
  if (diffDays === 0) return 'today';
  if (diffDays <= 2) return 'soon';
  return 'later';
}
function startOfDayMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

const URGENCY_CLASS: Record<Urgency, string> = {
  overdue: 'text-[var(--tone-danger-fg)] font-semibold',
  today: 'text-[var(--tone-warning-fg)] font-semibold',
  soon: 'text-foreground font-medium',
  later: 'text-muted-foreground',
};

const items = computed(() =>
  props.deadlines.map((d) => ({ ...d, urgency: urgencyOf(d.dueAt) })),
);
</script>

<template>
  <Card class="p-5">
    <div class="mb-4 flex items-center gap-2.5">
      <GlassIcon name="calendar" :size="22" />
      <h3 class="text-sm font-semibold text-foreground">{{ t('Срок в ближайшие 7 дней') }}</h3>
      <Button type="button" variant="link" size="xs" class="ml-auto h-auto min-h-6 shrink-0 px-1.5 py-0 text-xs" @click="emit('all')">{{ t('Все →') }}</Button>
    </div>

    <ul v-if="items.length" class="space-y-1">
      <li v-for="d in items" :key="d.id">
        <Button
          type="button"
          variant="ghost"
          class="h-auto min-w-0 w-full justify-start gap-2.5 rounded-md px-2 py-1.5 text-left font-normal hover:bg-row-hover"
          @click="emit('open-record', d.id)"
        >
          <GlassIcon :name="glassIconForKey(d.objectTypeKey, 'tasks')" :size="22" />
          <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{{ d.title || t('Без названия') }}</span>
          <span :class="['shrink-0 text-xs tabular-nums', URGENCY_CLASS[d.urgency]]">
            {{ formatDeadline(d.dueAt) }}
          </span>
        </Button>
      </li>
    </ul>

    <p v-else class="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground"> {{ t('Ближайшая неделя свободна. Проверьте сроки у открытых задач.') }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-1 py-0 text-xs" @click="emit('browse')">{{ t('Открыть задачи →') }}</Button>
    </p>
  </Card>
</template>
