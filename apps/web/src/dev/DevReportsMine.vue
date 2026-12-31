<script setup lang="ts">
// «На мне»: очки, работа и просрочка того, кто смотрит, и список задач с открытых досок.
import { computed, onMounted } from 'vue';
import { api } from '../api';
import DevExportMenu from './DevExportMenu.vue';
import ReportBlock from './ReportBlock.vue';
import ReportLoadState from './ReportLoadState.vue';
import { isDueOverdue, priorityFill } from './board-colors';
import { boardNumberTitle } from './board-cards';
import { dayWithYear } from './dev-dates';
import { useReportLoad } from './report-load';
import { t } from '@/i18n';

const emit = defineEmits<{ 'open-record': [id: number] }>();
const { data: developer, loading, error, load } = useReportLoad(() => api.boards.developerReport());
const cards = computed(() => developer.value?.cards ?? []);

const CLOSED_STAGES: ReadonlySet<string> = new Set(['done', 'cancelled']);

/**
 * Красным — когда день срока прошёл, как в счётчике «просрочено» (жучок №150),
 * и только у незакрытой задачи (GitLab #152). Сервер сюда отдаёт лишь рабочие
 * колонки, но правило одно для всей «Разработки» — не полагаемся на выборку.
 */
function overdueClass(due: string | null, stage: string): string {
  return isDueOverdue(due, CLOSED_STAGES.has(stage)) ? 'text-destructive' : 'text-muted-foreground';
}

onMounted(load);
</script>

<template>
  <ReportBlock :title="t('На мне')" data-test="report-mine">
    <template #actions>
      <DevExportMenu endpoint="/api/dev/export/tasks" :params="{ scope: 'mine' }" :cards="cards" :disabled="loading || !!error" :fallback-name="t('Мои задачи')" compact />
    </template>
    <div class="space-y-3 p-4">
      <ReportLoadState :loading="loading" :error="error" @retry="load" />
      <template v-if="!loading && !error">
        <div v-if="developer" class="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span><b>{{ developer.points }}</b> {{ t('очков на мне') }}</span>
          <span><b>{{ developer.inProgress }}</b> {{ t('в работе') }}</span>
          <span :class="developer.overdue > 0 ? 'text-destructive' : ''">
            <b>{{ developer.overdue }}</b> {{ t('просрочено') }} </span>
          <span class="text-muted-foreground">{{ t('закрыто за 30 дней:') }} {{ developer.closedLast30 }}</span>
        </div>

        <div v-if="cards.length === 0" class="rounded-md border border-dashed border-border p-6 text-center text-sm text-muted-foreground"> {{ t('На вас сейчас ничего не назначено на открытых досках') }} </div>

        <ul v-else class="divide-y divide-border rounded-lg border border-border">
          <li
            v-for="c in cards"
            :key="c.id"
            class="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm sm:flex-nowrap transition-colors hover:bg-row-hover"
            :style="priorityFill(c.priority)"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="emit('open-record', c.id)"
            @keydown.space.self.prevent="emit('open-record', c.id)"
            @click="emit('open-record', c.id)"
          >
            <span class="w-14 shrink-0 text-xs tabular-nums text-muted-foreground" :title="boardNumberTitle(c.seq, c.id)">
              #{{ c.seq ?? c.id }}
            </span>
            <span class="order-first min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-0">
              <span class="line-clamp-1">{{ c.title }}</span>
              <span class="text-xs text-muted-foreground">
                {{ c.boardName }} · {{ c.columnName }}
              </span>
            </span>
            <span v-if="c.estimate != null" class="shrink-0 text-xs tabular-nums">{{ c.estimate }} {{ t('оч.') }}</span>
            <span v-if="c.dueAt" class="shrink-0 text-xs" :class="overdueClass(c.dueAt, c.stage)">
              {{ dayWithYear(c.dueAt) }}
            </span>
          </li>
        </ul>
      </template>
    </div>
  </ReportBlock>
</template>
