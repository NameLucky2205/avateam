<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api, type OverviewFilter, type OverviewPage } from '../api';
import { formatDeadline, formatMoney, formatPercent } from './overview-format';
import { SCOPE_OPTIONS } from './use-overview';
import { t } from '@/i18n';

const props = defineProps<{ filter: OverviewFilter; stageName?: string; dayScope: string }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'open-record', id: number): void }>();

const limit = 25;
const page = ref(1);
const result = ref<OverviewPage | null>(null);
const loading = ref(false);
const failure = ref('');
const pages = computed(() => Math.ceil((result.value?.total ?? 0) / limit));

const title = computed(() => ({
  pipeline: t('Пайплайн'),
  conversion: t('Конверсия сделок периода'),
  stage: props.stageName ?? t('Все стадии в работе'),
  wonDeals: props.stageName ? t('Сделки · {v0} · выиграны в периоде', { v0: props.stageName }) : t('Все выигранные сделки периода'),
  topDeals: t('Крупнейшие открытые сделки'),
  deadlines: t('Срок в ближайшие 7 дней'),
  todayTasks: t('Мои задачи на сегодня'),
  overdueTasks: t('Мои просроченные задачи'),
  myDeals: t('Мои открытые сделки'),
})[props.filter.kind]);

const description = computed(() => {
  const { kind, period, scope } = props.filter;
  const rawSlice = SCOPE_OPTIONS.find((option) => option.value === scope)?.label;
  const slice = rawSlice ? t(rawSlice) : undefined;
  const window = { today: t('сегодня'), week: t('за 7 дней'), month: t('за 30 дней'), quarter: t('за 90 дней') }[period];
  if (kind === 'conversion') return t('{v0} · Закрытые сделки, созданные {v1}', { v0: slice, v1: window });
  if (kind === 'wonDeals') return t('{v0} · Выигранные сделки, созданные {v1}', { v0: slice, v1: window });
  if (kind === 'topDeals') return t('{v0} · Открытые сделки без ограничения по периоду', { v0: slice });
  if (kind === 'deadlines') return t('Открытые записи по сроку, начиная с ближайшей');
  if (kind === 'stage') return t('{v0} · Сделки за всё время', { v0: slice });
  if (kind === 'pipeline') return t('{v0} · Открытые сделки на текущий момент', { v0: slice });
  if (kind === 'myDeals') return t('{v0} · Я автор или участник сделки', { v0: props.dayScope });
  return t('{v0} · Я исполнитель, задача открыта', { v0: props.dayScope });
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
    if (request === generation) failure.value = error instanceof Error ? error.message : t('Не удалось загрузить список');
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

      <p v-if="loading" role="status" class="py-6 text-center text-sm text-muted-foreground">{{ t('Загружаем записи…') }}</p>
      <div v-else-if="failure" role="alert" class="space-y-2 text-sm text-destructive">
        <p>{{ failure }}</p>
        <Button size="sm" variant="outline" @click="load(page)">{{ t('Повторить') }}</Button>
      </div>
      <template v-else-if="result">
        <div class="flex flex-wrap justify-between gap-2 text-sm font-medium tabular-nums" aria-live="polite">
          <span>{{ t('Всего записей ·') }} {{ result.total }}</span>
          <span v-if="result.sum !== undefined">{{ t('Итого ·') }} {{ result.sum === null ? '—' : formatMoney(result.sum) }}</span>
          <span v-if="result.conversion"> {{ t('Выиграно') }} {{ result.conversion.won }} {{ t('из') }} {{ result.total }} ·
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
                <span class="block font-medium">{{ row.title || t('Без названия') }}</span>
                <span class="text-xs text-muted-foreground">
                  {{ row.statusName || t('Без статуса') }}
                  <template v-if="filter.kind === 'conversion' || filter.kind === 'wonDeals'"> {{ t('· создана') }} {{ formatDeadline(row.createdAt) }}</template>
                  <template v-else-if="row.dueAt"> {{ t('· срок') }} {{ formatDeadline(row.dueAt) }}</template>
                </span>
              </span>
              <span v-if="row.outcome" class="shrink-0 text-xs">{{ row.outcome === 'won' ? t('Выиграна') : t('Проиграна') }}</span>
              <span v-else-if="result.sum !== undefined" class="tabular-nums">
                {{ row.data.amount == null ? '—' : formatMoney(row.data.amount) }}
              </span>
            </Button>
          </li>
        </ul>
        <p v-else class="py-6 text-center text-sm text-muted-foreground">{{ t('Нет записей в этом срезе') }}</p>

        <nav v-if="pages > 1" :aria-label="t('Страницы списка')" class="flex items-center justify-between gap-2">
          <Button size="sm" variant="outline" :disabled="page === 1" @click="load(page - 1)">{{ t('Назад') }}</Button>
          <span class="text-sm tabular-nums" aria-live="polite">{{ page }} {{ t('из') }} {{ pages }}</span>
          <Button size="sm" variant="outline" :disabled="page === pages" @click="load(page + 1)">{{ t('Далее') }}</Button>
        </nav>
      </template>
    </DialogContent>
  </Dialog>
</template>
