<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, type OverviewFilter, type OverviewPage } from '../api';
import { formatDeadline, formatMoney, formatPercent } from './overview-format';
import { SCOPE_OPTIONS } from './use-overview';

const props = defineProps<{ filter: OverviewFilter; stageName?: string; dayScope: string }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'open-record', id: number): void }>();

const limit = 25;
const page = ref(1);
const result = ref<OverviewPage | null>(null);
const loading = ref(false);
const failure = ref('');
const pages = computed(() => Math.ceil((result.value?.total ?? 0) / limit));

const title = computed(() => ({
  pipeline: 'Пайплайн',
  conversion: 'Конверсия сделок периода',
  stage: props.stageName ?? 'Все стадии в работе',
  wonDeals: props.stageName ? `Сделки · ${props.stageName} · выиграны в периоде` : 'Все выигранные сделки периода',
  topDeals: 'Крупнейшие открытые сделки',
  deadlines: 'Срок в ближайшие 7 дней',
  todayTasks: 'Мои задачи на сегодня',
  overdueTasks: 'Мои просроченные задачи',
  myDeals: 'Мои открытые сделки',
})[props.filter.kind]);

const description = computed(() => {
  const { kind, period, scope } = props.filter;
  const slice = SCOPE_OPTIONS.find((option) => option.value === scope)?.label;
  const window = { today: 'сегодня', week: 'за 7 дней', month: 'за 30 дней', quarter: 'за 90 дней' }[period];
  if (kind === 'conversion') return `${slice} · Закрытые сделки, созданные ${window}`;
  if (kind === 'wonDeals') return `${slice} · Выигранные сделки, созданные ${window}`;
  if (kind === 'topDeals') return `${slice} · Открытые сделки без ограничения по периоду`;
  if (kind === 'deadlines') return 'Открытые записи по сроку, начиная с ближайшей';
  if (kind === 'stage') return `${slice} · Сделки за всё время`;
  if (kind === 'pipeline') return `${slice} · Открытые сделки на текущий момент`;
  if (kind === 'myDeals') return `${props.dayScope} · Я автор или участник сделки`;
  return `${props.dayScope} · Я исполнитель, задача открыта`;
});

let generation = 0;
async function load(target: number): Promise<void> {
  const request = ++generation;
  page.value = target;
  loading.value = true;
  failure.value = '';
  result.value = null;
  try {
    const data = await api.overviewRecords(props.filter, target, limit);
    if (request !== generation) return;
    // За время просмотра последнюю страницу могли удалить.
    const last = Math.max(1, Math.ceil(data.total / limit));
    if (target > last) return load(last);
    result.value = data;
  } catch (error) {
    if (request === generation) failure.value = error instanceof Error ? error.message : 'Не удалось загрузить список';
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(() => props.filter, () => { void load(1); }, { immediate: true });
</script>

<template>
  <Dialog :open="true" @update:open="(open) => { if (!open) emit('close') }">
    <DialogContent class="flex max-h-[85dvh] flex-col overflow-hidden p-4 sm:max-w-2xl sm:p-6" :description="description">
      <DialogHeader class="shrink-0 pr-6">
        <DialogTitle class="break-words">{{ title }}</DialogTitle>
        <p class="text-sm text-muted-foreground">{{ description }}</p>
      </DialogHeader>

      <p v-if="loading" role="status" class="py-6 text-center text-sm text-muted-foreground">Загружаем записи…</p>
      <div v-else-if="failure" role="alert" class="space-y-2 text-sm text-destructive">
        <p>{{ failure }}</p>
        <Button size="sm" variant="outline" @click="load(page)">Повторить</Button>
      </div>
      <template v-else-if="result">
        <div class="flex flex-wrap justify-between gap-2 text-sm font-medium tabular-nums" aria-live="polite">
          <span>Всего записей · {{ result.total }}</span>
          <span v-if="result.sum !== undefined">Итого · {{ result.sum === null ? '—' : formatMoney(result.sum) }}</span>
          <span v-if="result.conversion">
            Выиграно {{ result.conversion.won }} из {{ result.total }} ·
            {{ result.conversion.percent == null ? '—' : formatPercent(result.conversion.percent) }}
          </span>
        </div>

        <ul v-if="result.rows.length" class="min-h-0 divide-y overflow-y-auto overscroll-contain">
          <li v-for="row in result.rows" :key="row.id">
            <Button
              type="button"
              variant="ghost"
              class="h-auto min-w-0 w-full justify-start gap-3 rounded-md p-2 text-left text-sm font-normal whitespace-normal hover:bg-row-hover focus-visible:focus-ring-inset"
              @click="emit('open-record', row.id)"
            >
              <span class="min-w-0 flex-1 break-words">
                <span class="block font-medium">{{ row.title || 'Без названия' }}</span>
                <span class="text-xs text-muted-foreground">
                  {{ row.statusName || 'Без статуса' }}
                  <template v-if="filter.kind === 'conversion' || filter.kind === 'wonDeals'"> · создана {{ formatDeadline(row.createdAt) }}</template>
                  <template v-else-if="row.dueAt"> · срок {{ formatDeadline(row.dueAt) }}</template>
                </span>
              </span>
              <span v-if="row.outcome" class="shrink-0 text-xs">{{ row.outcome === 'won' ? 'Выиграна' : 'Проиграна' }}</span>
              <span v-else-if="result.sum !== undefined" class="tabular-nums">
                {{ row.data.amount == null ? '—' : formatMoney(row.data.amount) }}
              </span>
            </Button>
          </li>
        </ul>
        <p v-else class="py-6 text-center text-sm text-muted-foreground">Нет записей в этом срезе</p>

        <nav v-if="pages > 1" aria-label="Страницы списка" class="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" :disabled="page === 1" @click="load(page - 1)">Назад</Button>
          <span class="text-sm tabular-nums" aria-live="polite">{{ page }} из {{ pages }}</span>
          <Button size="sm" variant="outline" :disabled="page === pages" @click="load(page + 1)">Далее</Button>
        </nav>
      </template>
    </DialogContent>
  </Dialog>
</template>
