<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  api,
  type OverviewData,
  type FunnelStage,
  type OverviewFilter,
  type OverviewList,
  type OverviewTopOwner,
  type OverviewPeriod,
  type OverviewScope,
  type ReportConfig,
} from './api';
import OverviewDrilldown from './overview/OverviewDrilldown.vue';
import KpiCard from './overview/KpiCard.vue';
import MyDayPanel from './overview/MyDayPanel.vue';
import CalendarWidget from './calendar/CalendarWidget.vue';
import DashboardChartCard from './overview/DashboardChartCard.vue';
import FunnelPanel from './overview/FunnelPanel.vue';
import TopsPanel from './overview/TopsPanel.vue';
import DeadlinesPanel from './overview/DeadlinesPanel.vue';
import ActivityPanel from './overview/ActivityPanel.vue';
import SegmentControl from './overview/SegmentControl.vue';
import TaskScopePicker from './tasks/TaskScopePicker.vue';
import { useOverview, PERIOD_OPTIONS, SCOPE_OPTIONS } from './overview/use-overview';
import { sectionOpen } from './auth';
import { taskScopeKey } from './tasks/task-view-scope';
import { rangeForPeriod, granularityForPeriod, type DateRange } from './overview/overview-range';
import { previousPeriodLabel } from './overview/overview-format';
import { Banner } from '@/components/ui/banner';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  RefreshCw, GlassIcon,
} from '@/components/icons';
import { t } from '@/i18n';

// ---- props / emits ----
const props = defineProps<{ teamId?: number | null; teamName?: string }>();
const dayScope = computed(() => props.teamId == null ? t('Все команды') : props.teamName ? t('Команда «{v0}»', { v0: props.teamName }) : t('Команда №{v0}', { v0: props.teamId }));
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'navigate', payload: { type: string; filter?: string }): void;
  (e: 'open-channels', range: DateRange): void;
  (e: 'open-calendar', mode: 'day' | 'week', date: string): void;
}>();

// ---- единый источник состояния: singleton-стор обзора ----
// Период/срез и видимость секций берём из стора, который делим с OverviewNav
// (левая панель). Дашборд работает и без смонтированной OverviewNav — дефолты
// заданы в сторе. SegmentControl требует записываемую модель, поэтому даём
// writable computed-прокси поверх методов стора.
const ov = useOverview();

const period = computed<OverviewPeriod>({
  get: () => ov.period.value,
  set: (v) => ov.setPeriod(v),
});
const scope = computed<OverviewScope>({
  get: () => ov.scope.value,
  set: (v) => ov.setScope(v),
});

// ---- данные обзора ----
const data = ref<OverviewData | null>(null);
// Параметры, которым соответствует текущий снимок `data`: обновляются атомарно
// с приходом ответа, чтобы графики и подписи не дёргались дважды и не смешивали
// новый период со старым окном во время keepPreviousData-перезагрузки.
const loadedPeriod = ref<OverviewPeriod>(period.value);
const loadedScope = ref<OverviewScope>(scope.value);
const loadedTeamId = ref<number | null>(props.teamId ?? null);
const loading = ref(false);
const error = ref('');
let requestGeneration = 0;

async function loadOverview(): Promise<void> {
  const generation = ++requestGeneration;
  const reqPeriod = period.value;
  const reqScope = scope.value;
  const reqTeamId = props.teamId ?? null;
  loading.value = true;
  error.value = '';
  try {
    const result = await api.overview(reqPeriod, reqScope, reqTeamId);
    if (generation === requestGeneration) {
      data.value = { ...result };
      loadedPeriod.value = reqPeriod;
      loadedScope.value = reqScope;
      loadedTeamId.value = reqTeamId;
    }
  } catch (e) {
    if (generation === requestGeneration) {
      error.value = e instanceof Error && e.message ? e.message : t('Не удалось загрузить обзор');
      data.value = null;
    }
  } finally {
    if (generation === requestGeneration) loading.value = false;
  }
}

// рефы для перезагрузки графиков/воронки/активности по кнопке «Обновить»
const funnelRef = ref<InstanceType<typeof FunnelPanel> | null>(null);
const activityRef = ref<InstanceType<typeof ActivityPanel> | null>(null);

function refreshAll(): void {
  void loadOverview();
  funnelRef.value?.reload();
  activityRef.value?.reload();
}

const details = ref<{ filter: OverviewFilter; stageName?: string } | null>(null);
// keepPreviousData: не обнуляем data при смене фильтра/периода — виджеты остаются
// на месте без скачка макета (0 CLS) и плавно обновляются по приходу ответа.
watch([period, scope, () => props.teamId], () => {
  details.value = null;
  void loadOverview();
}, { immediate: true });
watch(taskScopeKey, () => {
  details.value = null;
  void loadOverview();
}, { flush: 'sync' });

// Диапазон из ответа «Обзора» совпадает с периодом плиток в часовом поясе пользователя.
const chartRange = computed<DateRange & { teamId: number | null }>(() => ({
  ...(data.value?.window
    ? { dateFrom: data.value.window.dateFrom, dateTo: data.value.window.dateTo }
    : rangeForPeriod(loadedPeriod.value)),
  teamId: loadedTeamId.value,
}));

const salesRange = computed(() => ({ ...chartRange.value, overviewScope: loadedScope.value }));

/** Подпись периода для заголовков виджетов: они считают окно, а не всю базу. */
const PERIOD_LABELS: Record<string, string> = {
  today: t('сегодня'),
  week: t('за неделю'),
  month: t('за месяц'),
  quarter: t('за квартал'),
};
const periodLabel = computed(() => PERIOD_LABELS[loadedPeriod.value] ?? t('за период'));

// ---- конфигурации графиков-виджетов ----
const salesByTimeConfig = computed<ReportConfig>(() => ({
  objectTypeKey: 'deal',
  dimension: { kind: 'date', dateGranularity: granularityForPeriod(loadedPeriod.value) },
  metric: { kind: 'sum', fieldKey: 'amount' },
  chartType: 'line',
}));
const dealsBySourceConfig: ReportConfig = {
  objectTypeKey: 'deal',
  dimension: { kind: 'field', fieldKey: 'source' },
  metric: { kind: 'count' },
  chartType: 'pie',
};
const tasksByAssigneeConfig: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'assignee' },
  metric: { kind: 'count' },
  chartType: 'bar',
};

function showList(kind: OverviewList, stage?: FunnelStage, owner?: OverviewTopOwner): void {
  const personal = kind === 'myDeals' || kind === 'todayTasks' || kind === 'overdueTasks';
  details.value = {
    filter: {
      kind, period: period.value, scope: personal ? 'mine' : scope.value, teamId: props.teamId,
      stage: stage?.statusKey, ownerId: owner?.userId ?? undefined,
      ownerName: owner?.userId == null ? owner?.name : undefined,
    },
    stageName: stage?.statusName ?? owner?.name,
  };
}

function openFromList(id: number): void {
  details.value = null;
  emit('open-record', id);
}

// ---- drill-down: маппинг ключа KPI → payload навигации ----
function onKpiSelect(key: string): void {
  switch (key) {
    case 'open':
    case 'openTasks':
      emit('navigate', { type: 'task', filter: 'open' });
      break;
    // Ключ плитки с сервера — 'todayDue'; по 'today' обработчик не срабатывал,
    // и клик по «Срок сегодня» не делал ничего.
    case 'today':
    case 'todayDue':
      emit('navigate', { type: 'task', filter: 'today' });
      break;
    case 'overdue':
      emit('navigate', { type: 'task', filter: 'overdue' });
      break;
    case 'pipeline':
    case 'conversion':
    case 'conv':
      showList(key === 'pipeline' ? 'pipeline' : 'conversion');
      break;
    default:
      // нейтральные KPI без специфичного drill-down не навигируют
      break;
  }
}

// подпись под дельтой KPI («к прошлой неделе» и т.п.)
const deltaSubtitle = computed<string>(() => previousPeriodLabel(loadedPeriod.value));

const hasData = computed<boolean>(() => data.value !== null);
const myDay = computed(() => data.value?.myDay ?? { todayTasks: [], overdueTasks: [], myDeals: [] });
</script>

<template>
  <div class="mx-auto max-w-6xl">
    <!-- ===== Шапка-контролы ===== -->
    <header class="sticky -top-4 z-[var(--z-sticky-head,20)] -mx-5 -mt-4 mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/80 bg-background px-5 py-3 xl:flex-nowrap">
      <div class="min-w-0 shrink-0">
        <h1 class="text-lg font-semibold leading-tight tracking-[-0.02em] text-foreground">{{ t('Обзор') }}</h1>
      </div>

      <div class="flex min-w-0 flex-wrap items-center gap-2 xl:flex-nowrap">
        <!-- «Чьи задачи» — здесь, а не в шапке приложения (22.11.2026). -->
        <TaskScopePicker class="shrink-0 self-center" />
        <SegmentControl v-model="period" :options="PERIOD_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))" :aria-label="t('Период')" class="shrink-0" />
        <div class="flex shrink-0 items-center gap-1.5">
          <span class="text-[12px] font-medium text-muted-foreground">{{ t('Продажи:') }}</span>
          <SegmentControl v-model="scope" :options="SCOPE_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))" :aria-label="t('Срез продаж')" />
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="shrink-0 gap-1.5 px-2.5 text-[13px]"
          :disabled="loading"
          :title="t('Обновить данные обзора')"
          :aria-label="t('Обновить данные обзора')"
          @click="refreshAll"
        >
          <RefreshCw class="size-3.5" :class="{ 'animate-spin': loading }" />
          <span class="hidden xl:inline">{{ t('Обновить') }}</span>
        </Button>
      </div>
    </header>

    <!-- Ошибка -->
    <Banner v-if="error" tone="danger" class="mb-4">
      {{ error }}
      <template #actions>
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="loadOverview">
          {{ t('Повторить') }}
        </Button>
      </template>
    </Banner>

    <!--
      Скелет первичной загрузки — только для секций, которые ЗАВИСЯТ от
      /api/overview (показатели и «мой день»). Календарь под него не попадает:
      он тянет свои события сам и показан ниже независимо.
    -->
    <div v-if="loading && !hasData" class="mb-6 space-y-5">
      <div class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <div v-for="i in 5" :key="i" class="h-[112px] animate-pulse rounded-xl bg-skeleton"></div>
      </div>
      <div class="h-40 animate-pulse rounded-xl bg-skeleton"></div>
    </div>

    <template v-else-if="data">
      <!-- ===== KPI-ряд с динамикой ===== -->
      <!--
        Каждая секция обёрнута контейнером с id="ov-${key}" (якорь для
        scrollToSection из стора) и v-if по ov.isVisible(key) (видимость виджета,
        управляется из левой панели OverviewNav). scroll-mt-20 компенсирует
        липкую шапку при прокрутке к якорю.
      -->
      <section
        v-if="ov.isVisible('kpi')"
        id="ov-kpi"
        class="mb-6 scroll-mt-20 grid grid-cols-2 gap-3 transition-opacity duration-150 md:grid-cols-3 xl:grid-cols-5"
        :class="loading ? 'opacity-65' : ''"
      >
        <KpiCard
          v-for="k in data.kpis"
          :key="k.key"
          :kpi="k"
          :subtitle="deltaSubtitle"
          @select="onKpiSelect"
        />
      </section>

      <!-- ===== Мой день ===== -->
      <section
        v-if="ov.isVisible('myday')"
        id="ov-myday"
        class="mb-6 scroll-mt-20 transition-opacity duration-150"
        :class="loading ? 'opacity-65' : ''"
      >
        <MyDayPanel
          :day-scope="dayScope"
          :today-tasks="myDay.todayTasks"
          :overdue-tasks="myDay.overdueTasks"
          :my-deals="myDay.myDeals"
          :totals="data.myDay.totals"
          @drill="showList"
          @open-record="(id) => emit('open-record', id)"
        />
      </section>

    </template>

    <!-- Полностью пустое состояние (нет данных, нет ошибки и не грузим) -->
    <Card
      v-else-if="!loading && !error"
      class="mb-6 grid place-items-center px-6 py-16 text-center"
    >
      <GlassIcon name="overview" :size="56" class="mb-3" />
      <p class="text-base font-medium text-foreground">{{ t('Нет данных для обзора') }}</p>
      <p class="mt-1 max-w-sm text-sm text-muted-foreground"> {{ t('Добавьте задачи и сделки — здесь появятся KPI, графики и аналитика.') }} </p>
    </Card>

    <!-- ===== Календарь ===== -->
    <!--
      Намеренно ВНЕ блоков `data`: виджет тянет события сам (/api/calendar/events)
      и от ответа /api/overview не зависит. Внутри он стартовал последним — после
      обзора, в пачке одновременных вызовов, — а упавший обзор прятал календарь
      вовсе (перенос 3811f538 из origin/main). Порядок секций прежний.
    -->
    <section v-if="ov.isVisible('calendar')" id="ov-calendar" class="mb-6 scroll-mt-20">
      <CalendarWidget
        v-if="sectionOpen('calendar')"
        :team-id="props.teamId"
        @open-all="(mode, date) => emit('open-calendar', mode, date)"
        @open-record="(id) => emit('open-record', id)"
      />
      <p v-else class="text-sm text-muted-foreground">{{ t('Раздел «Календарь» закрыт администратором.') }}</p>
    </section>

    <template v-if="data">
      <!-- ===== Графики ===== -->
      <section v-if="ov.isVisible('sales')" id="ov-sales" class="mb-6 scroll-mt-20">
        <DashboardChartCard
          :title="t('Продажи по времени · {v0}', { v0: periodLabel })"
          :config="salesByTimeConfig"
          :range="salesRange"
          glass-icon="sales"
          @browse="emit('navigate', { type: 'deal' })"
          drillable
          @open-record="(id) => emit('open-record', id)"
        />
      </section>

      <section
        v-if="ov.isVisible('sources') || ov.isVisible('workload')"
        class="mb-6 grid gap-5 lg:grid-cols-2"
      >
        <div v-if="ov.isVisible('sources')" id="ov-sources" class="scroll-mt-20">
          <!-- Подпись называет период: рядом стоит «Воронка продаж» по всем
               сделкам, и одинаковые с виду виджеты давали 3 против 117. -->
          <DashboardChartCard
            :title="t('Сделки по источникам · {v0}', { v0: periodLabel })"
            :config="dealsBySourceConfig"
            :range="salesRange"
            glass-icon="users"
            @browse="emit('navigate', { type: 'deal' })"
            drillable
            @open-record="(id) => emit('open-record', id)"
          />
        </div>
        <div v-if="ov.isVisible('workload')" id="ov-workload" class="scroll-mt-20">
          <DashboardChartCard
            :key="taskScopeKey"
            :title="t('Поставлено за период')"
            :config="tasksByAssigneeConfig"
            :range="chartRange"
            glass-icon="tasks"
            @browse="onKpiSelect('openTasks')"
            drillable
            @open-record="(id) => emit('open-record', id)"
          />
        </div>
      </section>

      <!-- ===== Воронка / топы / дедлайны / активность ===== -->
      <section
        v-if="
          ov.isVisible('funnel') ||
          ov.isVisible('tops') ||
          ov.isVisible('deadlines') ||
          ov.isVisible('activity')
        "
        class="mb-6 grid items-start gap-5 lg:grid-cols-2"
      >
        <div v-if="ov.isVisible('funnel')" id="ov-funnel" class="scroll-mt-20">
          <FunnelPanel
            ref="funnelRef"
            :team-id="props.teamId"
            :scope="scope"
            @drill-deal="(stage) => showList('stage', stage)"
          />
        </div>
        <div v-if="ov.isVisible('tops') && data.kpis.some((item) => item.key === 'pipeline')" id="ov-tops" class="scroll-mt-20">
          <TopsPanel
            :top-owners="data.topOwners"
            @won="(owner) => showList('wonDeals', undefined, owner)"
            @all-deals="showList('topDeals')"
            @browse="emit('navigate', { type: 'deal' })"
            :top-deals="data.topDeals"
            @open-record="(id) => emit('open-record', id)"
          />
        </div>
        <div v-if="ov.isVisible('deadlines')" id="ov-deadlines" class="scroll-mt-20">
          <DeadlinesPanel
            :deadlines="data.upcomingDeadlines"
            @all="showList('deadlines')"
            @browse="onKpiSelect('openTasks')"
            @open-record="(id) => emit('open-record', id)"
          />
        </div>
        <div v-if="ov.isVisible('activity')" id="ov-activity" class="scroll-mt-20">
          <ActivityPanel
            ref="activityRef"
            :team-id="props.teamId"
            :range="data.window ?? chartRange"
            @all="emit('open-channels', data?.window ?? chartRange)"
            @open-record="(id) => emit('open-record', id)"
          />
        </div>
      </section>
    </template>
    <OverviewDrilldown
      v-if="details"
      :filter="details.filter"
      :day-scope="dayScope"
      :stage-name="details.stageName"
      @close="details = null"
      @open-record="openFromList"
    />
  </div>
</template>
