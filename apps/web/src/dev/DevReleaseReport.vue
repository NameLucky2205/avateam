<script setup lang="ts">
// Отчёт по релизам разработки: «Что сломали» (Найдено в) и «Что починили»
// (Исправлено в) + сводка итогов закрытия (GitLab #332).

import { computed, onMounted, ref, watch } from 'vue';
import { api, type ReleaseReport } from '../api';
import { createLatestGuard } from '../lib/latest';
import DevExportMenu from './DevExportMenu.vue';
import DevSelect from './DevSelect.vue';
import { Loader2, CheckCircle2, AlertTriangle, Flag } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { resolutionLabel, TASK_RESOLUTION_OPTIONS } from './task-resolution';
import { t } from '@/i18n';

const props = defineProps<{
  projectId?: number | null;
  /** Срез отчёта: задачи релиза считаются по тем же задачам, что отчёт руководителя. */
  slice?: string;
  discipline?: string | null;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
}>();

const selectedRelease = ref<string>('');
const report = ref<ReleaseReport | null>(null);
const loading = ref(false);
const error = ref('');
const reportGuard = createLatestGuard();
const exportCards = computed(() => report.value ? [...report.value.broken, ...report.value.fixed] : []);
const exportWarning = computed(() => {
  const snapshot = report.value;
  if (!snapshot || loading.value || error.value) return '';
  const releases = snapshot.releases.filter(rel => !selectedRelease.value || rel.name === selectedRelease.value);
  const found = releases.reduce((count, rel) => count + rel.foundCount, 0);
  const fixed = releases.reduce((count, rel) => count + rel.fixedCount, 0);
  const partial = [];
  if (found > snapshot.broken.length) partial.push(t('найдено {v0} из {v1}', { v0: snapshot.broken.length, v1: found }));
  if (fixed > snapshot.fixed.length) partial.push(t('исправлено {v0} из {v1}', { v0: snapshot.fixed.length, v1: fixed }));
  return partial.length ? t('Выгрузка недоступна. В отчёте показана часть задач ({v0}).', { v0: partial.join(', ') }) : '';
});

async function load(): Promise<void> {
  if (!api.devReleases?.report) return;
  const ticket = reportGuard.begin();
  loading.value = true;
  error.value = '';
  try {
    const result = await api.devReleases.report({
      release: selectedRelease.value || null,
      projectId: props.projectId ?? null,
      slice: props.slice,
      discipline: props.discipline,
    });
    if (reportGuard.isCurrent(ticket)) report.value = result;
  } catch (e) {
    if (reportGuard.isCurrent(ticket)) error.value = e instanceof Error ? e.message : t('Не удалось загрузить отчёт по релизам');
  } finally {
    if (reportGuard.isCurrent(ticket)) loading.value = false;
  }
}

const resolutionChips = computed(() => {
  const r = report.value?.resolutions;
  if (!r) return [];
  return TASK_RESOLUTION_OPTIONS.map((opt) => ({
    key: opt.value,
    label: t(opt.label),
    count: r[opt.value],
  }));
});

const releaseSelectOptions = computed(() => [
  { value: '', label: t('Все релизы') },
  ...(report.value?.releases ?? []).map((rel) => ({
    value: rel.name,
    label: t('{v0} (сломали: {v1}, починили: {v2})', { v0: rel.name, v1: rel.foundCount, v2: rel.fixedCount }),
  })),
]);

watch([selectedRelease, () => props.projectId, () => props.slice, () => props.discipline], () => { void load(); });
onMounted(() => { void load(); });
</script>

<template>
  <div class="space-y-3" data-test="dev-release-report">
    <!-- Фильтр по релизу -->
    <div class="flex flex-wrap items-center gap-2">
      <label for="dev-release-select" class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Flag class="size-3.5" /> {{ t('Релиз:') }} </label>
      <DevSelect
        id="dev-release-select"
        v-model="selectedRelease"
        :options="releaseSelectOptions"
        data-test="release-select"
        :aria-label="t('Релиз')"
        class="h-8 w-auto min-w-44 max-w-80 border-control bg-background px-2.5 text-xs shadow-none"
      />
      <span v-if="report" class="text-xs text-muted-foreground"> {{ t('Найдено:') }} <b>{{ report.broken.length }}</b> {{ t('· Исправлено:') }} <b>{{ report.fixed.length }}</b>
      </span>
      <DevExportMenu
        class="ml-auto"
        endpoint="/api/dev/export/tasks"
        :params="{ release: selectedRelease, projectId: props.projectId }"
        :cards="exportCards"
        :disabled="loading || !!error || !!exportWarning"
        fallback-name="Задачи релиза"
      />
      <p v-if="exportWarning" role="status" data-test="release-export-warning" class="w-full text-xs text-muted-foreground">
        {{ exportWarning }}
      </p>
    </div>

    <div v-if="loading && !report" class="flex items-center gap-2 p-4 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем отчёт по релизам…') }} </div>

    <div
      v-else-if="error"
      class="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" variant="outline" size="xs" class="h-auto shrink-0 rounded-md border-destructive/40 bg-transparent px-2 py-0.5 text-xs text-destructive shadow-none hover:border-destructive/60 hover:bg-destructive/10" @click="load"> {{ t('Повторить') }} </Button>
    </div>

    <template v-else-if="report">
      <!-- Сводка по итогам закрытия -->
      <section class="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs" data-test="release-resolutions-summary">
        <span class="font-medium text-muted-foreground">{{ t('Итоги:') }}</span>
        <span
          v-for="chip in resolutionChips"
          :key="chip.key"
          class="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5"
          :data-test="`resolution-count-${chip.key}`"
        >
          <span>{{ chip.label }}:</span>
          <b class="tabular-nums">{{ chip.count }}</b>
        </span>
      </section>

      <!-- Две колонки: «Что сломали» и «Что починили» -->
      <div class="grid gap-3 md:grid-cols-2">
        <section class="rounded-lg border border-border p-3" data-test="release-broken-section">
          <h3 class="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            <AlertTriangle class="size-4 text-destructive" /> {{ t('Что сломали') }} <span class="text-xs font-normal text-muted-foreground">({{ report.broken.length }})</span>
          </h3>
          <p v-if="report.broken.length === 0" class="text-xs text-muted-foreground"> {{ t('Для выбранного релиза не отмечено найденных дефектов.') }} </p>
          <ul v-else class="divide-y divide-border/70">
            <li v-for="item in report.broken" :key="item.id">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="flex h-auto w-full items-center justify-start gap-2 rounded-none border-0 px-0 py-1.5 text-left text-sm font-normal hover:bg-row-hover motion-safe:active:translate-y-0"
                @click="emit('open-record', item.id)"
              >
                <span class="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">{{ item.key }}</span>
                <span class="min-w-0 flex-1 truncate" :class="item.statusActive === false ? 'text-muted-foreground line-through' : ''">
                  {{ item.title }}
                </span>
                <span v-if="item.foundInRelease && !selectedRelease" class="shrink-0 rounded bg-destructive/10 px-1.5 py-px text-[10px] text-destructive">
                  {{ item.foundInRelease }}
                </span>
                <span v-if="item.resolution" class="shrink-0 rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                  {{ resolutionLabel(item.resolution) }}
                </span>
              </Button>
            </li>
          </ul>
        </section>

        <section class="rounded-lg border border-border p-3" data-test="release-fixed-section">
          <h3 class="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            <CheckCircle2 class="size-4 text-status-success-fg" /> {{ t('Что починили') }} <span class="text-xs font-normal text-muted-foreground">({{ report.fixed.length }})</span>
          </h3>
          <p v-if="report.fixed.length === 0" class="text-xs text-muted-foreground"> {{ t('Для выбранного релиза пока нет задач с полем «Исправлено в».') }} </p>
          <ul v-else class="divide-y divide-border/70">
            <li v-for="item in report.fixed" :key="item.id">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="flex h-auto w-full items-center justify-start gap-2 rounded-none border-0 px-0 py-1.5 text-left text-sm font-normal hover:bg-row-hover motion-safe:active:translate-y-0"
                @click="emit('open-record', item.id)"
              >
                <span class="shrink-0 text-[11px] font-medium tabular-nums text-muted-foreground">{{ item.key }}</span>
                <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
                <span v-if="item.fixedInRelease && !selectedRelease" class="shrink-0 rounded bg-status-success-bg px-1.5 py-px text-[10px] text-status-success-fg">
                  {{ item.fixedInRelease }}
                </span>
                <span v-if="item.resolution" class="shrink-0 rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">
                  {{ resolutionLabel(item.resolution) }}
                </span>
              </Button>
            </li>
          </ul>
        </section>
      </div>
    </template>
  </div>
</template>
