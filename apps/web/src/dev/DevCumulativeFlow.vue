<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { taskSettingsRequest } from '../tasks/task-settings-api';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';
const props = defineProps<{ boardId: number }>();
const DAY_OPTIONS = [
  { value: 30, label: t('30 дней') },
  { value: 90, label: t('90 дней') },
  { value: 180, label: t('180 дней') },
] as const;
const STAGES = [
  { key: 'done', label: t('Готово'), color: 'var(--color-success-icon)' }, { key: 'cancelled', label: t('Отменено'), color: 'var(--color-text-disabled)' },
  { key: 'review', label: t('Проверка'), color: 'var(--color-ai-solid)' }, { key: 'active', label: t('В работе'), color: 'var(--color-info-icon)' },
  { key: 'waiting', label: t('Ожидание'), color: 'var(--color-warning-icon)' }, { key: 'backlog', label: t('Бэклог'), color: 'var(--color-text-secondary)' },
  { key: 'unknown', label: t('Нет истории'), color: 'var(--color-border-subtle)' },
];
interface Point { date: string; counts: Record<string, number>; total: number }
const points = ref<Point[]>([]);
const days = ref(30);
const loading = ref(false);
const error = ref('');
let generation = 0;
async function load(): Promise<void> {
  const ticket = ++generation;
  loading.value = true; error.value = ''; points.value = [];
  try {
    const data = await taskSettingsRequest<{ points: Point[] }>(`boards/${props.boardId}/cumulative-flow?days=${days.value}`);
    if (ticket === generation) points.value = data.points;
  } catch (e) { if (ticket === generation) error.value = e instanceof Error ? e.message : t('Не удалось загрузить диаграмму'); }
  finally { if (ticket === generation) loading.value = false; }
}
watch([() => props.boardId, days], load, { immediate: true });
const max = computed(() => Math.max(1, ...points.value.map((point) => point.total)));
const areas = computed(() => {
  const bottoms = points.value.map(() => 0);
  return STAGES.map((stage) => {
    const lower = [...bottoms];
    points.value.forEach((point, i) => { bottoms[i] = (bottoms[i] ?? 0) + (point.counts[stage.key] ?? 0); });
    const xy = (i: number, count: number): string => `${20 + i * 600 / Math.max(1, points.value.length - 1)},${200 - count * 180 / max.value}`;
    const top = bottoms.map((count, i) => xy(i, count));
    const bottom = lower.map((count, i) => xy(i, count)).reverse();
    return { ...stage, path: top.length ? `M${[...top, ...bottom].join(' L')} Z` : '' };
  });
});
const unknown = computed(() => points.value.some((point) => (point.counts.unknown ?? 0) > 0));
const latest = computed(() => points.value.at(-1));
</script>

<template>
  <section class="rounded-lg border border-border p-3">
    <div class="flex items-center justify-between gap-2">
      <h3 class="text-sm font-semibold">{{ t('Накопительная диаграмма потока') }}</h3>
      <DevSelect
        v-model="days"
        :options="DAY_OPTIONS"
        class="h-7 w-auto border-control bg-background px-2 text-xs shadow-none"
        :aria-label="t('Период диаграммы потока')"
      />
    </div>
    <p v-if="loading" class="mt-3 text-sm text-muted-foreground" role="status">{{ t('Загрузка…') }}</p>
    <p v-else-if="error" class="mt-3 text-sm text-destructive" role="alert">{{ error }} <Button type="button" variant="link" size="xs" class="inline h-auto border-0 p-0 align-baseline text-sm font-normal text-destructive underline" @click="load">{{ t('Повторить') }}</Button></p>
    <template v-else>
      <svg viewBox="0 0 640 225" class="mt-2 w-full" role="img" :aria-label="t('Количество карточек по этапам на конец каждого дня')">
        <title>{{ t('Диаграмма потока:') }} {{ latest?.total ?? 0 }} {{ t('карточек сейчас') }}</title>
        <path v-for="area in areas" :key="area.key" :d="area.path" :fill="area.color" fill-opacity="0.8"><title>{{ area.label }}: {{ latest?.counts[area.key] ?? 0 }} {{ t('сейчас') }}</title></path>
        <line x1="20" y1="200" x2="620" y2="200" stroke="currentColor" opacity="0.3" />
        <text x="20" y="219" font-size="10" fill="currentColor">{{ points[0]?.date }}</text><text x="620" y="219" text-anchor="end" font-size="10" fill="currentColor">{{ latest?.date }}</text><text x="4" y="16" font-size="10" fill="currentColor">{{ max }}</text>
      </svg>
      <ul class="flex flex-wrap gap-x-3 gap-y-1 text-xs"><li v-for="stage in STAGES" :key="stage.key" class="flex items-center gap-1"><span class="size-2 rounded-sm" :style="{ background: stage.color }"></span>{{ stage.label }}: {{ latest?.counts[stage.key] ?? 0 }}</li></ul>
      <p class="mt-2 text-xs text-muted-foreground">{{ t('Количество карточек по колонкам на конец дня в поясе организации. Увеличение полосы показывает накопление работы на этапе.') }}</p>
      <p class="mt-1 text-xs text-muted-foreground">{{ t('Старая история может быть неполной: автоматические переносы начали записываться вместе с этой диаграммой. Текущий срез сверяется с доской.') }}</p>
      <p v-if="unknown" class="mt-1 text-xs text-muted-foreground">{{ t('Для части старых карточек нет истории переносов: их прежний этап отдельно отмечен как «Нет истории».') }}</p>
    </template>
  </section>
</template>
