<script setup lang="ts">
// «Отчёты»: сначала узкое место и четыре главных числа, дальше — подробности по вкладкам (GitLab #396).
//
// Из каждого числа открывается список задач, по которым оно посчитано. Прежние отчёты никуда не
// делись: «Руководителю» — под «Путём задачи», «Руководству» — под «Скоростью», «Релизы» — под
// «Качеством», «Разработчику» и «Загрузка и прогноз» — под «По людям».
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import type { TaskDiscipline } from '@avateam/shared';
import { api, type Board, type BoardResult } from '../api';
import type { ReportSlice } from '../api/boards';
import { Card } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import DevSelect from './DevSelect.vue';
import DevExportMenu from './DevExportMenu.vue';
import DevReportSlice from './DevReportSlice.vue';
import ReportBars from './ReportBars.vue';
import ReportBlock from './ReportBlock.vue';
import ReportLoadState from './ReportLoadState.vue';
import ReportOverview from './ReportOverview.vue';
import ReportPathBlock from './ReportPathBlock.vue';
import ReportReturnsBlock from './ReportReturnsBlock.vue';
import ReportSpeedBlock from './ReportSpeedBlock.vue';
import ReportTaskList from './ReportTaskList.vue';
import { useReportLoad } from './report-load';
import { deliveryBars, periodWord, spanText, type ReportPick } from './report-main-view';
import { t as tr } from '@/i18n';
import type { ProductScope } from './product-scope';

const DevReportsBoard = defineAsyncComponent(() => import('./DevReportsBoard.vue'));
const DevReportsMine = defineAsyncComponent(() => import('./DevReportsMine.vue'));
const DevReportsNow = defineAsyncComponent(() => import('./DevReportsNow.vue'));
const DevReleaseReport = defineAsyncComponent(() => import('./DevReleaseReport.vue'));
const DevVelocity = defineAsyncComponent(() => import('./DevVelocity.vue'));
const DevWorkloadView = defineAsyncComponent(() => import('./DevWorkloadView.vue'));
const DevIncidentsSection = defineAsyncComponent(() => import('./DevIncidentsSection.vue'));
const DevAgentAnalyticsPanel = defineAsyncComponent(() => import('./DevAgentAnalyticsPanel.vue'));

const props = defineProps<{
  boards: Board[];
  results: BoardResult[];
  /** Отчёты одного проекта; null или нет — по всем. «На мне» и «Идёт сейчас» собраны по всем проектам и живут только там. */
  projectId?: number | null;
  /** Проекты выбранного продукта; null или нет — все проекты. */
  projectIds?: ReadonlySet<number> | null;
  /** Активный отбор продукта из верхней полосы. */
  productScope?: ProductScope;
  /** Читаемое название выбранного продукта/отбора для подзаголовка. */
  scopeLabel?: string | null;
  projectName?: string;
}>();
const emit = defineEmits<{ 'open-record': [id: number]; 'open-board': [boardId: number] }>();

type ReportTab = 'main' | 'speed' | 'path' | 'quality' | 'deploys' | 'people' | 'agents';
const TABS = computed<ReadonlyArray<{ key: ReportTab; label: string }>>(() => [
  { key: 'main', label: tr('Главное') },
  { key: 'speed', label: tr('Скорость') },
  { key: 'path', label: tr('Путь задачи') },
  { key: 'quality', label: tr('Качество') },
  { key: 'deploys', label: tr('Выкладки') },
  { key: 'people', label: tr('По людям') },
  { key: 'agents', label: tr('Агенты') },
]);
const tab = ref<ReportTab>('main');
const overall = computed(() => props.projectId == null);
const hasProductScope = computed(() => overall.value && props.productScope != null && props.productScope !== 'all');
const effectiveProjectId = computed<number | null>(() => {
  if (props.projectId != null) return props.projectId;
  if (hasProductScope.value && props.projectIds && props.projectIds.size === 1) return [...props.projectIds][0]!;
  return null;
});

/** Срез по коду и направлению — один на все вкладки, чтобы числа на соседних сходились (GitLab #361). */
const slice = ref<ReportSlice>('all');
const discipline = ref<TaskDiscipline | ''>('');
const PERIODS = [3, 6, 12] as const;
const periods = ref(6);
const releaseId = ref<number | null>(null);

const { data: main, loading, error, load } = useReportLoad(() => api.devReports.main({
  projectId: effectiveProjectId.value, periods: periods.value, releaseId: releaseId.value, slice: slice.value, discipline: discipline.value || null,
}));
watch([slice, discipline, periods, releaseId], load);
watch(effectiveProjectId, () => {
  if (releaseId.value !== null) releaseId.value = null;
  else void load();
});
onMounted(load);

const mode = computed(() => main.value?.mode ?? (effectiveProjectId.value == null ? 'weeks' : 'sprints'));
const scopeHeading = computed(() => {
  if (!overall.value) return props.projectName;
  if (!hasProductScope.value) return tr('Все проекты');
  if (effectiveProjectId.value != null) return props.scopeLabel || tr('Выбранный продукт');
  return props.scopeLabel
    ? tr('Все проекты (доски, спринты и загрузка — «{v0}»)', { v0: props.scopeLabel })
    : tr('Все проекты (доски, спринты и загрузка — по выбранному продукту)');
});
const subtitle = computed(() => [
  scopeHeading.value,
  main.value ? spanText(mode.value, main.value.periods.length) : '',
  effectiveProjectId.value != null && main.value?.mode === 'weeks' ? tr('спринтов в проекте нет, поэтому по неделям') : '',
  tr('считается от выкладок и статусов, руками не заполняют'),
].filter(Boolean).join(' · '));

const picked = ref<ReportPick | null>(null);
const pick = (next: ReportPick): void => { picked.value = next; };

/** Больше строк выгрузка не отдаёт (MAX_EXPORT_ROWS на сервере). */
const EXPORT_ROWS = 5000;
/** Файл вкладки — задачи, по которым посчитаны её числа. У «По людям» своих общих чисел нет, там выгрузка у частей. */
const exportFile = computed(() => {
  const m = main.value;
  if (!m || tab.value === 'people' || tab.value === 'agents') return null;
  const all = (key: 'doneIds' | 'returnedIds' | 'deliveredIds'): number[] => m.periods.flatMap((p) => p[key]);
  const [name, ids] = tab.value === 'quality' ? [tr('Возвраты с проверки'), all('returnedIds')]
    : tab.value === 'deploys' ? [tr('Выложенные задачи'), all('deliveredIds')]
      : tab.value === 'path' ? [tr('Путь задач'), m.path.steps.flatMap((s) => [...s.passed, ...s.standingTasks].map((t) => t.id))]
        : [tr('Сделанные задачи'), all('doneIds')];
  return { name, cards: [...new Set(ids)].slice(0, EXPORT_ROWS).map((id) => ({ id })) };
});
const periodOptions = computed(() => PERIODS.map((n) => ({ value: n as number, label: `${n} ${periodWord(mode.value, n)}` })));
const pill = 'h-7 rounded-full border border-border bg-muted/60 px-3 py-0 text-[13px] font-normal text-foreground data-[state=active]:border-primary/50 data-[state=active]:bg-primary/10 data-[state=active]:font-medium data-[state=active]:text-primary data-[state=active]:shadow-none';
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto pb-6" data-test="dev-reports">
    <header class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div class="min-w-0 grow basis-full sm:basis-0">
        <h1 class="text-2xl font-semibold">{{ tr('Отчёты') }}</h1>
        <p class="mt-0.5 break-words text-[13px] text-muted-foreground" data-test="report-subtitle">{{ subtitle }}</p>
      </div>
      <DevSelect
        v-if="tab !== 'people' && tab !== 'agents'" v-model="periods" :options="periodOptions" :aria-label="tr('За сколько спринтов или недель')" data-test="report-periods"
        class="w-auto gap-1.5 border-transparent bg-transparent px-1.5 text-[13px] font-medium shadow-none hover:border-border"
      />
      <DevExportMenu
        v-if="exportFile" endpoint="/api/dev/export/tasks" :cards="exportFile.cards" :disabled="loading || !!error" :fallback-name="exportFile.name"
        :title="tr('В файле — {v0}: {v1}', { v0: exportFile.name.toLowerCase(), v1: exportFile.cards.length })"
      />
    </header>

    <Tabs v-model="tab" class="mt-3 w-full">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <TabsList class="h-auto max-w-full justify-start gap-2 overflow-x-auto rounded-none border-0 bg-transparent p-0.5" :aria-label="tr('Отчёты')">
          <TabsTrigger v-for="t in TABS" :key="t.key" :value="t.key" :class="pill" :data-test="`reports-tab-${t.key}`">{{ t.label }}</TabsTrigger>
        </TabsList>
        <DevReportSlice v-model:slice="slice" v-model:discipline="discipline" />
      </div>

      <!-- Старые числа остаются на месте, пока считаются новые: экран не мигает от смены среза. -->
      <ReportLoadState v-if="tab !== 'people' && tab !== 'agents' && (error || !main)" class="mt-4" :loading="loading" :error="error" @retry="load" />
      <div class="pt-4 transition-opacity" :class="loading && main && tab !== 'people' && tab !== 'agents' ? 'opacity-60' : ''" :aria-busy="loading">
        <TabsContent value="main">
          <ReportOverview
            v-if="main && !error" :main="main" @pick="pick" @open-record="(id) => emit('open-record', id)" @open-board="(id) => emit('open-board', id)"
            @release="(id) => releaseId = id"
          />
        </TabsContent>

        <TabsContent value="speed" class="grid gap-4">
          <template v-if="main && !error">
            <ReportSpeedBlock v-if="main.speed" :main="main" @pick="pick" />
            <Card v-else class="p-4 text-sm text-muted-foreground">{{ tr('Скорость команды видят только сотрудники.') }}</Card>
          </template>
          <template v-if="overall">
            <DevReportsNow />
            <DevVelocity :results="results" />
          </template>
        </TabsContent>

        <TabsContent value="path" class="grid gap-4">
          <ReportPathBlock v-if="main && !error" :main="main" @pick="pick" @open-record="(id) => emit('open-record', id)" />
          <DevReportsBoard :boards="boards" :slice="slice" :discipline="discipline" @open-record="(id) => emit('open-record', id)" />
        </TabsContent>

        <TabsContent value="quality" class="grid gap-4">
          <ReportReturnsBlock v-if="main && !error" :main="main" @pick="pick" />
          <DevReleaseReport :slice="slice" :discipline="discipline || null" :project-id="effectiveProjectId" @open-record="emit('open-record', $event)" />
        </TabsContent>

        <TabsContent value="deploys" class="grid gap-4">
          <ReportBlock v-if="main && !error" :title="tr('Что доехало до прода')" :hint="mode === 'sprints' ? tr('задач за спринт') : tr('задач за неделю')" data-test="report-deploys">
            <ReportBars
              :bars="deliveryBars(main)" :what="tr('выложено задач')"
              :empty="main.deliveries.tracked ? tr('За {v0} на прод ничего не доехало.', { v0: spanText(main.mode, main.periods.length) }) : tr('Выкладок на прод ERP пока не видит. Они появятся, когда у проекта настроят схему выкладки.')"
              @pick="(b) => pick({ title: tr('{v0}: доехало до прода', { v0: b.title }), ids: b.ids })"
            />
            <p class="px-4 pb-4 pt-3 text-[13px] text-muted-foreground">{{ tr('Задача считается один раз — по последней выкладке её кода на прод.') }}</p>
          </ReportBlock>
          <DevIncidentsSection v-if="main && !error && main.speed !== null" :project-id="effectiveProjectId" @open-record="(id) => emit('open-record', id)" />
        </TabsContent>

        <TabsContent value="people" class="grid gap-4">
          <DevReportsMine v-if="overall" @open-record="(id) => emit('open-record', id)" />
          <DevWorkloadView
            :boards="boards" :slice="slice" :discipline="discipline || null" :project-id="effectiveProjectId" :project-ids="projectIds ?? null"
            @open-record="emit('open-record', $event)"
          />
        </TabsContent>

        <TabsContent value="agents" class="grid gap-4">
          <DevAgentAnalyticsPanel
            :project-id="effectiveProjectId"
            :release-id="releaseId"
            @open-record="(id) => emit('open-record', id)"
          />
        </TabsContent>
      </div>
    </Tabs>

    <ReportTaskList :pick="picked" @close="picked = null" @open-record="(id) => emit('open-record', id)" />
  </div>
</template>
