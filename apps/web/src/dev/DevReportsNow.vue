<script setup lang="ts">
// «Идёт сейчас»: открытые доски всех проектов и сколько на них сделано (прежний отчёт «Руководству»).
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import type { ProjectKind } from '../api/boards';
import DevExportMenu from './DevExportMenu.vue';
import DevSelect from './DevSelect.vue';
import ReportBlock from './ReportBlock.vue';
import ReportLoadState from './ReportLoadState.vue';
import { boardFullName, boardLabels } from './board-labels';
import { dayWithYear } from './dev-dates';
import { executiveProgress, nonEmptyBoards } from './report-labels';
import { useReportLoad } from './report-load';
import { t } from '@/i18n';

const { data, loading, error, load } = useReportLoad(() => api.boards.executiveReport());
const executive = computed(() => data.value ?? []);
const KIND_OPTIONS = computed<ReadonlyArray<{ value: ProjectKind | ''; label: string }>>(() => [
  { value: '', label: t('Проекты: все') },
  { value: 'internal', label: t('Внутренние') },
  { value: 'external', label: t('Внешние') },
]);
/** Тип проекта в сводке руководства: '' — все. */
const executiveKind = ref<'' | ProjectKind>('');
/** «Идёт сейчас» — без досок, где нет ни одной карточки. */
const executiveShown = computed(() => nonEmptyBoards(
  executiveKind.value ? executive.value.filter((b) => boardKind(b) === executiveKind.value) : executive.value,
  (b) => b.totalCards, null,
));
/** Тип проекта доски; старый сервер шлёт только признак «Продукт» — он значил «внутренний». */
function boardKind(b: { projectKind?: ProjectKind | null; isProduct?: boolean }): ProjectKind | null {
  return b.projectKind ?? (b.isProduct ? 'internal' : null);
}
/** Есть ли среди открытых досок хоть одна с указанным типом проекта: иначе выбор ничего бы не показал. */
const hasKindBoards = computed(() => executive.value.some((b) => boardKind(b) !== null));

const executiveLabels = computed(() => boardLabels(executiveShown.value.shown));

onMounted(load);
</script>

<template>
  <ReportBlock :title="t('Идёт сейчас')" data-test="report-now">
    <template #actions>
      <DevExportMenu
        endpoint="/api/dev/export/executive" :params="executiveKind ? { kind: executiveKind } : undefined"
        :disabled="loading || !!error || !executiveShown.shown.length" :fallback-name="t('Идёт сейчас')" compact
      />
    </template>
    <div class="p-4">
      <ReportLoadState :loading="loading" :error="error" @retry="load" />
      <template v-if="!loading && !error">
        <div class="mb-2 flex flex-wrap items-center gap-3">
          <DevSelect
            v-if="hasKindBoards"
            v-model="executiveKind"
            :options="KIND_OPTIONS"
            data-test="executive-kind"
            :aria-label="t('Тип проекта в сводке')"
            class="h-7 w-auto gap-1.5 border-control bg-background px-2 text-xs shadow-none"
            :class="executiveKind ? 'text-foreground' : 'text-muted-foreground'"
          />
          <span class="text-xs text-muted-foreground" data-test="executive-basis">
            {{ executiveKind === 'internal' ? t('Посчитано по всем задачам досок внутренних проектов')
              : executiveKind === 'external' ? t('Посчитано по всем задачам досок внешних проектов')
                : t('Посчитано по всем задачам открытых досок') }}
          </span>
        </div>
        <div v-if="executiveShown.shown.length === 0" class="text-sm text-muted-foreground"> {{ t('Открытых досок с задачами нет') }} </div>
        <ul v-else class="space-y-2">
          <li v-for="b in executiveShown.shown" :key="b.id" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:flex-nowrap">
            <!-- Название доски читается целиком: строки «Продукт · Релиз
                 версии …» были неразличимы, а подсказки не было.
                 Одноимённые — с проектом (жучок №166). -->
            <span class="w-full truncate sm:w-72 sm:shrink-0" :title="boardFullName(b)">{{ executiveLabels.get(b.id) ?? b.name }}</span>
            <!-- Очков никто не ставит — «0/0 оч.» у всех досок ничего не
                 говорило; без оценок прогресс считается по задачам. -->
            <span class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
              <span
                class="block h-full rounded-full bg-primary"
                :style="{ width: `${executiveProgress(b).percent}%` }"
              ></span>
            </span>
            <span
              class="shrink-0 text-right sm:w-36 text-xs tabular-nums text-muted-foreground"
              :title="executiveProgress(b).byPoints ? t('Сделано очков из оценённых · задач закрыто из всех') : t('Оценок в очках на доске нет — прогресс по задачам')"
            >
              {{ executiveProgress(b).text }}
            </span>
            <span class="shrink-0 text-right empty:hidden sm:w-24 text-xs text-muted-foreground">
              {{ dayWithYear(b.endsOn) }}
            </span>
          </li>
        </ul>
        <p v-if="executiveShown.hidden" class="mt-2 text-xs text-muted-foreground"> {{ t('Пустых досок скрыто:') }} {{ executiveShown.hidden }} {{ t('— в них нет ни одной карточки.') }} </p>
      </template>
    </div>
  </ReportBlock>
</template>
