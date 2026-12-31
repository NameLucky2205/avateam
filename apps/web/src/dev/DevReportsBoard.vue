<script setup lang="ts">
// «По доске»: поток задач, накопительный поток, нагрузка и риски одной доски (прежний отчёт «Руководителю»).
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { disciplineLabel, type TaskDiscipline } from '@avateam/shared';
import { api, type Board } from '../api';
import type { ReportSlice } from '../api/boards';
import { AlertTriangle, Clock, HelpCircle, Layers } from '@/components/icons';
import { Button } from '@/components/ui/button';
import DevExportMenu from './DevExportMenu.vue';
import ReportBlock from './ReportBlock.vue';
import ReportLoadState from './ReportLoadState.vue';
import { boardFullName, boardLabels } from './board-labels';
import { effortLabel, flowDuration, flowSampleNote, loadProgress, nonEmptyBoards, reportBasisNote } from './report-labels';
import { useReportLoad } from './report-load';
import { t } from '@/i18n';

const DevCumulativeFlow = defineAsyncComponent(() => import('./DevCumulativeFlow.vue'));

const props = defineProps<{ boards: Board[]; slice: ReportSlice; discipline: TaskDiscipline | '' }>();
const emit = defineEmits<{ 'open-record': [id: number] }>();

const boardId = ref<number | null>(null);

/*
 * Доски для отчёта руководителя: открытые и не пустые. Пустые «Тестовая
 * доска» ×4, «Тест доска», «фыв» мешали найти рабочую (жучок №166); выбранная
 * остаётся в списке. Удалить их может только владелец.
 */
const reportBoards = computed(() => nonEmptyBoards(
  props.boards.filter((b) => !b.closedAt), (b) => b.totalCount ?? b.cardCount, boardId.value,
));
const openBoards = computed<Board[]>(() => reportBoards.value.shown);
/** Одноимённые доски — с проектом: «Разработка» ×4 не различались (жучок №166). */
const openBoardLabels = computed(() => boardLabels(openBoards.value));

const { data, loading, error, load } = useReportLoad(() => {
  const id = boardId.value;
  if (id === null) return null;
  const filter = { slice: props.slice, discipline: props.discipline || null };
  return Promise.all([api.boards.managerReport(id, filter), api.boards.flowMetrics(id, filter)]).then(([manager, flow]) => ({ manager, flow }));
});
const manager = computed(() => data.value?.manager ?? null);
const flow = computed(() => data.value?.flow ?? null);

/** Пояснение под метриками потока: по скольким задачам посчитано и почему не по всем. */
const flowNote = computed<string | null>(() => (flow.value ? flowSampleNote(flow.value) : null));
/** По каким задачам посчитан отчёт руководителя: срез, число задач, встречи. */
const basisNote = computed<string | null>(() => {
  const basis = manager.value?.basis ?? flow.value?.basis;
  return basis ? reportBasisNote(basis, basis.discipline ? disciplineLabel(basis.discipline) : null) : null;
});

const RISK_ICONS = {
  unestimated: HelpCircle,
  overdue: Clock,
  stale: Layers,
  wip: AlertTriangle,
} as const;

const RISK_TITLES = {
  unestimated: t('Без оценки'),
  overdue: t('Просрочено'),
  stale: t('Без движения'),
  wip: t('Взято больше предела'),
} as const;

/*
 * Риски: сначала по видам, потом порциями.
 *
 * Под заголовком «Риски — 194» шли 194 одинаковые строки: понять, чего именно
 * много, было нельзя. Чипы показывают состав, список — первую порцию.
 */
type RiskKind = keyof typeof RISK_TITLES;
const RISKS_PAGE = 20;
const riskKind = ref<RiskKind | null>(null);
const risksShown = ref(RISKS_PAGE);

const riskGroups = computed(() => {
  const counts = new Map<RiskKind, number>();
  for (const r of manager.value?.risks ?? []) {
    const k = r.kind as RiskKind;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
});

const filteredRisks = computed(() => {
  const all = manager.value?.risks ?? [];
  return riskKind.value ? all.filter((r) => r.kind === riskKind.value) : all;
});
const visibleRisks = computed(() => filteredRisks.value.slice(0, risksShown.value));
const hiddenRisks = computed(() => Math.max(0, filteredRisks.value.length - risksShown.value));

watch([riskKind, () => manager.value], () => { risksShown.value = RISKS_PAGE; });

/** Срез для выгрузки: файл отдаёт те же задачи, что на экране; «все» параметров не добавляет. */
const sliceParams = computed<Record<string, string>>(() => ({
  ...(props.slice !== 'all' ? { slice: props.slice } : {}),
  ...(props.discipline ? { discipline: props.discipline } : {}),
}));

/*
 * Время цикла и выполнения — с размером выборки: «нет данных (n=0)», а не
 * ноль и не голый прочерк (GitLab #141). «< 1 ч» и часы для коротких —
 * раньше всё короче 2,4 ч печаталось «0 ч» (жучок №166).
 */
const cycle = computed(() => (flow.value ? flowDuration(flow.value.cycleMedianDays, flow.value.cycleSamples) : null));
const lead = computed(() => (flow.value ? flowDuration(flow.value.leadMedianDays, flow.value.leadSamples) : null));

/** «Иван 3 · Пётр 2» — кто сейчас держит WIP. */
const wipTitle = computed<string>(() =>
  (flow.value?.wipByUser ?? []).map((w) => `${w.name} ${w.count}`).join(' · ')
);

const exportFile = computed(() => {
  if (boardId.value === null) return null;
  return riskKind.value
    ? {
      endpoint: '/api/dev/export/risks', params: { boardId: boardId.value, riskKind: riskKind.value, ...sliceParams.value },
      disabled: !filteredRisks.value.length,
    }
    : { endpoint: `/api/dev/export/board/${boardId.value}`, params: sliceParams.value, disabled: false };
});

watch(boardId, () => { riskKind.value = null; });
// Первую доску берём, как только список досок пришёл или прежней больше нет; загрузку запускает один общий watch.
watch(openBoards, (list) => {
  if (boardId.value == null || !list.some((b) => b.id === boardId.value)) {
    boardId.value = list[0]?.id ?? null;
  }
}, { immediate: true });
watch([boardId, () => props.slice, () => props.discipline], load, { immediate: true });
</script>

<template>
  <ReportBlock :title="t('По доске')" data-test="report-board">
    <template #actions>
      <DevExportMenu v-if="exportFile" v-bind="exportFile" :disabled="loading || !!error || exportFile.disabled" :fallback-name="t('Отчёт разработки')" compact />
    </template>
    <div class="space-y-3 p-4">
      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          v-for="b in openBoards"
          :key="b.id"
          type="button"
          :variant="b.id === boardId ? 'default' : 'ghost'"
          size="xs"
          class="h-auto max-w-full rounded-md px-2.5 py-1 text-xs font-medium shadow-none motion-safe:active:translate-y-0"
          :class="b.id === boardId ? '' : 'text-muted-foreground hover:bg-muted'"
          :title="boardFullName(b)"
          @click="boardId = b.id"
        ><span class="truncate">{{ openBoardLabels.get(b.id) ?? b.name }}</span></Button>
        <span v-if="reportBoards.hidden" class="px-1 text-xs text-muted-foreground" :title="t('Доски без единой карточки в отчёт не предлагаются')"> {{ t('пустых досок скрыто:') }} {{ reportBoards.hidden }}
        </span>
      </div>
      <p v-if="!openBoards.length" class="text-sm text-muted-foreground">{{ t('Открытых досок с задачами нет — считать не по чему.') }}</p>
      <ReportLoadState :loading="loading" :error="error" @retry="load" />
      <template v-if="!loading && !error">
        <p v-if="basisNote" class="text-xs text-muted-foreground" data-test="report-basis">{{ basisNote }}</p>

        <!-- Поток задач: цикл/лид-тайм из истории статусов, WIP, факт против
             оценки. Фаза 1 scrum-метрик — без новых атрибутов задачи. -->
        <section v-if="flow" class="rounded-lg border border-border p-3">
          <h3 class="mb-2 text-sm font-semibold">{{ t('Поток задач') }}</h3>
          <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div class="rounded-md bg-muted/50 p-2.5">
              <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Время цикла') }}</div>
              <div class="text-lg font-bold tabular-nums">{{ cycle?.value }}</div>
              <div class="text-xs text-muted-foreground">{{ t('медиана «в работе → готово»') }}<template v-if="flow.cycleAvgDays != null"> {{ t('· среднее') }} {{ flowDuration(flow.cycleAvgDays, flow.cycleSamples).value }}</template><template v-if="cycle?.sample"> · {{ cycle.sample }}</template></div>
            </div>
            <div class="rounded-md bg-muted/50 p-2.5">
              <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Время выполнения') }}</div>
              <div class="text-lg font-bold tabular-nums">{{ lead?.value }}</div>
              <div class="text-xs text-muted-foreground">{{ t('медиана «создана → готово»') }}<template v-if="flow.leadAvgDays != null"> {{ t('· среднее') }} {{ flowDuration(flow.leadAvgDays, flow.leadSamples).value }}</template><template v-if="lead?.sample"> · {{ lead.sample }}</template></div>
            </div>
            <div class="rounded-md bg-muted/50 p-2.5">
              <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('В работе (WIP)') }}</div>
              <div class="text-lg font-bold tabular-nums">{{ flow.wip }}</div>
              <div class="truncate text-xs text-muted-foreground" :title="wipTitle">
                {{ wipTitle || t('сейчас в статусе «В работе»') }}
              </div>
            </div>
            <div class="rounded-md bg-muted/50 p-2.5">
              <!-- Факт меряется в часах, оценка — в очках. Прежде очки
                   печатались часами: «5 оч.» на доске превращались в «5 ч»
                   в отчёте. Единицы называем явно и не смешиваем. -->
              <div class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Факт и оценка') }}</div>
              <div class="text-lg font-bold tabular-nums">
                {{ effortLabel(flow.factMinutes, flow.estimatePoints) }}
              </div>
              <div
                class="text-xs text-muted-foreground"
                :title="t('Часы — измеренное время из учёта, очки — условная трудоёмкость карточек. Величины разные и напрямую не сравниваются.')"
              >{{ t('затрачено часов · оценка в очках') }}</div>
            </div>
          </div>
          <!-- По скольким задачам посчитано и почему не по всем: «0 ч» при
               117 выполненных было неправдой — истории переходов у них нет
               (жучок №166). -->
          <p v-if="flowNote" class="mt-2 text-xs text-muted-foreground">{{ flowNote }}</p>
        </section>

        <DevCumulativeFlow v-if="boardId" :board-id="boardId" />

        <template v-if="manager">
          <section class="rounded-lg border border-border p-3">
            <h3 class="mb-2 text-sm font-semibold">{{ t('Нагрузка') }}</h3>
            <div v-if="manager.load.length === 0" class="text-sm text-muted-foreground"> {{ t('Исполнители не назначены') }} </div>
            <ul v-else class="space-y-1.5">
              <li v-for="p in manager.load" :key="p.userId" class="flex items-center gap-3 text-sm">
                <span class="w-28 shrink-0 truncate sm:w-56" :title="p.name">{{ p.name }}</span>
                <!-- Очков никто не ставит — «0/0 оч.» у каждого ничего не
                     говорило; без оценок прогресс по задачам (жучок №166). -->
                <span class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                  <span
                    class="block h-full rounded-full bg-primary"
                    :style="{ width: `${loadProgress(p).percent}%` }"
                  ></span>
                </span>
                <span
                  class="w-24 shrink-0 text-right sm:w-32 text-xs tabular-nums text-muted-foreground"
                  :title="loadProgress(p).byPoints ? t('Сделано очков из оценённых · задач на исполнителе') : t('Оценок в очках нет — прогресс по задачам')"
                >
                  {{ loadProgress(p).text }}
                </span>
              </li>
            </ul>
            <p v-if="manager.unassigned > 0" class="mt-2 text-xs text-muted-foreground"> {{ t('Без исполнителя задач:') }} {{ manager.unassigned }} {{ t('— их никто не тянет') }} </p>
          </section>

          <section class="rounded-lg border border-border p-3">
            <h3 class="mb-2 text-sm font-semibold"> {{ t('Риски') }}<span v-if="manager.risks.length > 0" class="text-muted-foreground"> — {{ manager.risks.length }}</span>
            </h3>
            <p v-if="manager.risks.length === 0" class="text-sm text-muted-foreground"> {{ t('Ничего не горит: у всех задач есть оценка, сроки не прошли, движение идёт') }} </p>
            <!-- Риски сгруппированы по виду и показаны порциями: сплошные
                 194 строки под заголовком «Риски — 194» разобрать нельзя. -->
            <div v-else class="mb-2 flex flex-wrap gap-1.5">
              <Button
                v-for="g in riskGroups"
                :key="g.kind"
                type="button"
                variant="outline"
                size="xs"
                :selected="riskKind === g.kind"
                :aria-pressed="riskKind === g.kind"
                class="h-auto rounded-full px-2 py-0.5 text-xs font-normal shadow-none motion-safe:active:translate-y-0"
                :class="riskKind === g.kind ? '' : 'border-border bg-transparent text-muted-foreground hover:bg-muted'"
                @click="riskKind = riskKind === g.kind ? null : g.kind"
              >{{ RISK_TITLES[g.kind] }} · {{ g.count }}</Button>
            </div>
            <ul v-if="manager.risks.length" class="space-y-1">
              <li
                v-for="(r, i) in visibleRisks"
                :key="`${r.kind}-${r.recordId}-${i}`"
                class="flex flex-wrap items-center gap-x-2 rounded-md px-2 py-1.5 text-sm transition-colors sm:flex-nowrap"
                :class="r.recordId ? 'cursor-pointer hover:bg-row-hover' : ''"
                :role="r.recordId ? 'button' : undefined"
                :tabindex="r.recordId ? 0 : undefined"
                @keydown.enter.self.prevent="r.recordId ? emit('open-record', r.recordId) : undefined"
                @keydown.space.self.prevent="r.recordId ? emit('open-record', r.recordId) : undefined"
                @click="r.recordId ? emit('open-record', r.recordId) : undefined"
              >
                <component :is="RISK_ICONS[r.kind]" class="size-4 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate">{{ r.title }}</span>
                <span class="basis-full pl-6 text-xs text-muted-foreground sm:shrink-0 sm:basis-auto sm:pl-0">{{ RISK_TITLES[r.kind] }}: {{ r.detail }}</span>
              </li>
              <li v-if="hiddenRisks > 0" class="px-2 py-1">
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  class="h-auto min-h-6 border-0 p-0 text-xs font-normal underline-offset-2"
                  @click="risksShown += RISKS_PAGE"
                >{{ t('Показать ещё') }} {{ Math.min(RISKS_PAGE, hiddenRisks) }} {{ t('из') }} {{ hiddenRisks }}</Button>
              </li>
            </ul>
          </section>
        </template>
      </template>
    </div>
  </ReportBlock>
</template>
