<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  api,
  type SavedReport,
  type Dashboard,
  type ReportConfig,
  type ReportDimensionKind,
  type ReportMetricKind,
  type ReportChartType,
} from '../api';
import ReportBuilder from './ReportBuilder.vue';
import ReportSubscriptionsDialog from './ReportSubscriptionsDialog.vue';
import DashboardsView from './DashboardsView.vue';
import { fieldNameMap, fieldNameOf, type FieldNames } from './field-names';
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { currentUser } from '../auth';
import { t as tr } from '@/i18n';

// Провал в записи из сводной открывает карточку записи — панель живёт в App.
const emit = defineEmits<{ (e: 'open-record', id: number): void }>();
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
  BarChart3, Plus, FolderOpen, Trash2, RefreshCw, FileBarChart, Loader2, Mail,
  LayoutDashboard, Pencil,
} from '@/components/icons';
import { toast } from '@/components/ui/sonner';

type Mode =
  | { screen: 'list' }
  | { screen: 'builder'; initial?: ReportConfig; editingReportId?: number; editingReportName?: string };

const mode = ref<Mode>({ screen: 'list' });

// ---- список сохранённых отчётов ----
const reports = ref<SavedReport[]>([]);
/*
 * Типы объектов и их поля — чтобы подпись карточки была на языке человека.
 *
 * Карточка показывала системный ключ: «deal · по полю „amount“ · сумма». Ключи
 * человек не выбирал и нигде больше не видит — в интерфейсе всё названо
 * «Сделка» и «Сумма». Читаем справочник и подставляем названия.
 */
const typeNames = ref<Map<string, string>>(new Map());
/** Названия полей по типу записи (field-names.ts, жучок №141). */
const fieldNames = ref<FieldNames>(new Map());

/** Переименовать отчёт. Имя уникально в аккаунте — сервер вернёт 409 на дубль. */
async function startRename(r: SavedReport): Promise<void> {
  const raw = await openPromptDialog({
    title: tr('Переименовать отчёт'),
    message: tr('Новое имя отчёта:'),
    defaultValue: r.name,
    required: true,
    confirmLabel: tr('Сохранить'),
  });
  const next = raw?.trim();
  if (!next || next === r.name) return;
  try {
    await api.renameReport(r.id, next);
    await loadReports();
    toast.success(tr('Отчёт переименован'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось переименовать'));
  }
}

/**
 * Подписи типов и полей. Гасим намеренно: это только человеческие имена —
 * без них typeLabel/fieldLabel показывают ключи (task, amount), а не пустоту,
 * и сами отчёты грузятся отдельно со своей ошибкой.
 */
async function loadNames(): Promise<void> {
  const types = await api.objectTypes().catch(() => []);
  typeNames.value = new Map(types.map((t) => [t.key, t.name]));
  const full = await Promise.all(types.map((t) => api.objectType(t.key).catch(() => null)));
  fieldNames.value = fieldNameMap(full);
}

const typeLabel = (key?: string | null): string => (key ? typeNames.value.get(key) ?? key : tr('Все типы'));
const fieldLabel = (typeKey: string | null | undefined, key: string): string => fieldNameOf(fieldNames.value, typeKey, key);
const loading = ref(true);
const error = ref('');

// ---- удаление ----
const deletingId = ref<number | null>(null);

async function loadReports(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    reports.value = await api.reports();
  } catch (e) {
    error.value = e instanceof Error && e.message ? e.message : tr('Не удалось загрузить отчёты');
    reports.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void loadReports(); void loadNames(); });

// ---- навигация список ↔ конструктор ----
const managementTemplates: Array<{ name: string; config: ReportConfig }> = [
  { name: tr('Продажи по стадиям'), config: { objectTypeKey: 'deal', dimension: { kind: 'status' }, metric: { kind: 'sum', fieldKey: 'amount' }, chartType: 'bar', period: { preset: 'month', compare: true } } },
  { name: tr('Продажи по ответственным'), config: { objectTypeKey: 'deal', dimension: { kind: 'assignee' }, metric: { kind: 'sum', fieldKey: 'amount' }, chartType: 'bar', period: { preset: 'month', compare: true } } },
  { name: tr('Нагрузка по задачам'), config: { objectTypeKey: 'task', dimension: { kind: 'assignee' }, metric: { kind: 'count' }, chartType: 'table', period: { preset: 'month', compare: true } } },
  { name: tr('Договоры по статусам'), config: { objectTypeKey: 'contract', dimension: { kind: 'status' }, metric: { kind: 'count' }, chartType: 'bar', period: { preset: 'quarter', compare: true } } },
];
function openNew(): void {
  mode.value = { screen: 'builder' };
}
function openReport(r: SavedReport): void {
  mode.value = { screen: 'builder', initial: r.config, editingReportId: r.id, editingReportName: r.name };
}
function backToList(): void {
  mode.value = { screen: 'list' };
}
async function onSaved(): Promise<void> {
  mode.value = { screen: 'list' };
  await loadReports();
}

// ---- удаление с подтверждением (единый структурный confirmAction, как в DashboardsView, C3A-7) ----
async function askDelete(r: SavedReport): Promise<void> {
  if (deletingId.value !== null) return;
  const ok = await confirmAction(
    tr('Удалить отчёт «{v0}»?', { v0: r.name }),
    {
      effect: tr('Сохранённый отчёт будет удалён вместе с его настройками и рассылками.'),
      scope: tr('Выбранный отчёт и карточки этого отчёта на дашбордах; сами записи не затронуты.'),
      undo: tr('Автоматической отмены нет. Отчёт придётся собрать заново в конструкторе.'),
    },
    { confirmLabel: tr('Удалить'), destructive: true },
  );
  if (!ok) return;
  deletingId.value = r.id;
  try {
    await api.deleteReport(r.id);
    toast.success(tr('Отчёт удалён'));
    await loadReports();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось удалить отчёт'));
  } finally {
    deletingId.value = null;
  }
}

// ---- человекочитаемое описание конфигурации ----
const DIM_LABELS: Record<ReportDimensionKind, string> = {
  status: tr('по статусу'),
  assignee: tr('по исполнителю'),
  object_type: tr('по типу объекта'),
  field: tr('по полю'),
  date: tr('по датам'),
};
const METRIC_LABELS: Record<ReportMetricKind, string> = {
  count: tr('количество'),
  sum: tr('сумма'),
  avg: tr('среднее'),
  min: tr('минимум'),
  max: tr('максимум'),
};
const CHART_LABELS: Record<ReportChartType, string> = {
  bar: tr('столбцы'),
  pie: tr('круговая'),
  line: tr('линия'),
  table: tr('таблица'),
};

/** Подпись измерения: для дат — с гранулярностью, для поля — с названием поля этого типа. */
function dimLabel(dim: ReportConfig['dimension'], typeKey: string | null | undefined): string {
  if (dim.kind === 'date' && dim.dateGranularity) {
    const g: Record<string, string> = { day: tr('по дням'), week: tr('по неделям'), month: tr('по месяцам') };
    return g[dim.dateGranularity] ?? DIM_LABELS.date;
  }
  if (dim.kind === 'field' && dim.fieldKey) return tr('по полю «{v0}»', { v0: fieldLabel(typeKey, dim.fieldKey) });
  return DIM_LABELS[dim.kind];
}

function describe(config: ReportConfig): string {
  const typePart = typeLabel(config.objectTypeKey);
  // сводная: показываем обе оси, иначе отчёты в списке неразличимы
  let dim = dimLabel(config.dimension, config.objectTypeKey);
  if (config.dimension2) dim = `${dim} × ${dimLabel(config.dimension2, config.objectTypeKey)}`;
  let metric = METRIC_LABELS[config.metric.kind];
  if (config.metric.kind !== 'count' && config.metric.fieldKey) {
    metric = `${metric} «${fieldLabel(config.objectTypeKey, config.metric.fieldKey)}»`;
  }
  const chart = CHART_LABELS[config.chartType];
  const parts = [typePart, dim, metric, chart];
  const filterCount = config.filter?.items.length ?? 0;
  if (filterCount > 0) {
    parts.push(tr('фильтр: {v0}', { v0: filterCount }));
  }
  return parts.join(' · ');
}

function chartIcon(config: ReportConfig): typeof BarChart3 {
  return config.chartType === 'bar' ? BarChart3 : FileBarChart;
}

// ---- рассылка отчёта ----
// Управляют owner/admin: письмо уходит наружу от имени аккаунта. Сервер это
// тоже проверяет (requireRole), здесь — чтобы не показывать заведомо
// недоступное действие.
const canManageSubscriptions = computed<boolean>(() => {
  const r = currentUser.value?.role;
  return r === 'owner' || r === 'admin';
});
// Вкладки списка: отчёты и дашборды живут на одном экране раздела.
const tab = ref<'reports' | 'dashboards'>('reports');
const dashboardsRef = ref<InstanceType<typeof DashboardsView> | null>(null);

// ---- добавление отчёта на дашборд ----
const addToBoardFor = ref<SavedReport | null>(null);
const boards = ref<Dashboard[]>([]);
const boardsLoading = ref(false);
const boardsError = ref('');
const addingBoard = ref(false);
const newBoardName = ref('');

const addToBoardOpen = computed<boolean>({
  get: () => addToBoardFor.value !== null,
  set: (v) => { if (!v) addToBoardFor.value = null; },
});

async function openAddToBoard(r: SavedReport): Promise<void> {
  addToBoardFor.value = r;
  boardsError.value = '';
  newBoardName.value = '';
  boards.value = [];
  boardsLoading.value = true;
  try {
    boards.value = await api.dashboards();
  } catch (e) {
    boardsError.value = e instanceof Error && e.message ? e.message : tr('Не удалось загрузить дашборды');
  } finally {
    boardsLoading.value = false;
  }
}

async function addToBoard(boardId: number): Promise<void> {
  const report = addToBoardFor.value;
  if (!report) return;
  addingBoard.value = true;
  boardsError.value = '';
  try {
    await api.addDashboardItem(boardId, report.id);
    addToBoardFor.value = null;
    // Если открыта вкладка дашбордов — перечитываем, чтобы карточка появилась.
    await dashboardsRef.value?.reload();
  } catch (e) {
    boardsError.value = e instanceof Error ? e.message : tr('Не удалось добавить на дашборд');
  } finally {
    addingBoard.value = false;
  }
}

async function createBoardAndAdd(): Promise<void> {
  const name = newBoardName.value.trim();
  if (!name) {
    boardsError.value = tr('Введите название дашборда.');
    return;
  }
  addingBoard.value = true;
  boardsError.value = '';
  try {
    const created = await api.createDashboard(name);
    await addToBoard(created.id);
  } catch (e) {
    boardsError.value = e instanceof Error ? e.message : tr('Не удалось создать дашборд');
    addingBoard.value = false;
  }
}

const subscriptionsFor = ref<SavedReport | null>(null);
const subscriptionsOpen = computed<boolean>({
  get: () => subscriptionsFor.value !== null,
  set: (v) => { if (!v) subscriptionsFor.value = null; },
});
</script>

<template>
  <!-- ===== Режим конструктора ===== -->
  <ReportBuilder
    v-if="mode.screen === 'builder'"
    :initial-config="mode.initial"
    :editing-report-id="mode.editingReportId"
    :initial-name="mode.editingReportName"
    @saved="onSaved"
    @cancel="backToList"
    @open-record="(id) => emit('open-record', id)"
  />

  <!-- ===== Режим списка ===== -->
  <div v-else class="mx-auto max-w-6xl">
    <header class="mb-5 flex flex-wrap items-center gap-3">
      <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
        <BarChart3 class="size-5" />
      </span>
      <div class="min-w-0 basis-[calc(100%-3rem)] sm:basis-auto">
        <h2 class="text-lg font-semibold leading-tight text-foreground">{{ tr('Отчёты') }}</h2>
        <p class="text-xs text-muted-foreground">{{ tr('Сохранённая аналитика и конструктор произвольных отчётов') }}</p>
      </div>
      <div class="flex-1"></div>
      <!-- Действия отчётов на вкладке дашбордов не нужны: там свои. -->
      <template v-if="tab === 'reports'">
        <Button
          type="button"
          variant="outline"
          size="default"
          :disabled="loading"
          @click="loadReports"
        >
          <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" /> {{ tr('Обновить') }}
        </Button>
        <Button type="button" size="default" @click="openNew">
          <Plus class="size-4" /> {{ tr('Новый отчёт') }}
        </Button>
      </template>
    </header>

    <!-- вкладки раздела -->
    <div class="mb-4 flex items-center gap-1.5 border-b border-border">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="-mb-px h-auto gap-1.5 rounded-none border-x-0 border-t-0 border-b-2 px-3 py-2 text-sm hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
        :class="tab === 'reports'
          ? 'border-primary font-medium text-primary'
          : 'border-transparent text-muted-foreground hover:text-foreground'"
        @click="tab = 'reports'"
      >
        <FileBarChart class="size-4" /> {{ tr('Отчёты') }} </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="-mb-px h-auto gap-1.5 rounded-none border-x-0 border-t-0 border-b-2 px-3 py-2 text-sm hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
        :class="tab === 'dashboards'
          ? 'border-primary font-medium text-primary'
          : 'border-transparent text-muted-foreground hover:text-foreground'"
        @click="tab = 'dashboards'"
      >
        <LayoutDashboard class="size-4" /> {{ tr('Дашборды') }} </Button>
    </div>

    <DashboardsView v-if="tab === 'dashboards'" ref="dashboardsRef" @open-record="(id) => emit('open-record', id)" />
    <template v-else>

    <section class="mb-4 rounded-card border border-border bg-card p-4">
      <h3 class="mb-2 text-sm font-medium">{{ tr('Управленческие шаблоны') }}</h3>
      <div class="flex flex-wrap gap-2">
        <Button v-for="template in managementTemplates" :key="template.name" size="sm" variant="outline" @click="mode = { screen: 'builder', initial: template.config }">{{ template.name }}</Button>
      </div>
    </section>
    <!-- ошибка -->
    <Banner v-if="error" tone="danger" class="mb-4">
      {{ error }}
      <template #actions>
        <Button type="button" variant="outline" size="sm" @click="loadReports">{{ tr('Повторить') }}</Button>
      </template>
    </Banner>

    <!-- скелет -->
    <div v-else-if="loading" class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <div v-for="i in 6" :key="i" class="h-28 animate-pulse rounded-xl bg-skeleton"></div>
    </div>

    <!-- пустое состояние -->
    <div
      v-else-if="reports.length === 0"
      class="grid place-items-center rounded-card border border-dashed border-border bg-card px-6 py-20 text-center"
    >
      <span class="mb-4 grid size-16 place-items-center rounded-2xl bg-primary/10 text-primary">
        <FileBarChart class="size-8" />
      </span>
      <p class="text-base font-semibold text-foreground">{{ tr('Пока нет сохранённых отчётов') }}</p>
      <p class="mt-1.5 max-w-md text-sm text-muted-foreground"> {{ tr('Соберите первый отчёт в конструкторе: выберите тип объекта, измерение и метрику — и сохраните результат, чтобы быстро возвращаться к нему.') }} </p>
      <Button class="mt-5" @click="openNew">
        <Plus class="size-4" /> {{ tr('Создать первый отчёт') }} </Button>
    </div>

    <!-- список карточек -->
    <div v-else class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <article
        v-for="r in reports"
        :key="r.id"
        class="group flex flex-col gap-3 rounded-card border border-border bg-card p-4 shadow-card transition-shadow hover:shadow-md"
      >
        <div class="flex items-start gap-3">
          <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <component :is="chartIcon(r.config)" class="size-5" />
          </span>
          <div class="min-w-0 flex-1">
            <h3 class="truncate text-sm font-semibold text-foreground" :title="r.name">{{ r.name }}</h3>
            <p class="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground" :title="describe(r.config)">
              {{ describe(r.config) }}
            </p>
          </div>
        </div>
        <div class="mt-auto flex items-center gap-2 border-t border-border pt-3">
          <Button variant="secondary" size="sm" class="flex-1" @click="openReport(r)">
            <FolderOpen class="size-4" /> {{ tr('Открыть') }} </Button>
          <!-- Переименование: имя — единственное, чем карточки различают на
               глаз, а исправить его было нечем. -->
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground hover:text-foreground"
            :aria-label="tr('Переименовать отчёт')"
            :title="tr('Переименовать')"
            @click="startRename(r)"
          >
            <Pencil class="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground hover:text-foreground"
            :aria-label="tr('Добавить на дашборд')"
            :title="tr('На дашборд')"
            @click="openAddToBoard(r)"
          >
            <LayoutDashboard class="size-4" />
          </Button>
          <Button
            v-if="canManageSubscriptions"
            variant="ghost"
            size="sm"
            class="text-muted-foreground hover:text-foreground"
            :aria-label="tr('Рассылка по расписанию')"
            :title="tr('Рассылка по расписанию')"
            @click="subscriptionsFor = r"
          >
            <Mail class="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground hover:text-destructive"
            :disabled="deletingId === r.id"
            :aria-label="tr('Удалить отчёт')"
            :title="tr('Удалить отчёт')"
            @click="askDelete(r)"
          >
            <Loader2 v-if="deletingId === r.id" class="size-4 animate-spin" />
            <Trash2 v-else class="size-4" />
          </Button>
        </div>
      </article>
    </div>

    </template>

    <!-- ===== Добавить отчёт на дашборд ===== -->
    <Dialog v-model:open="addToBoardOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ tr('На дашборд') }}</DialogTitle>
          <DialogDescription>
            «{{ addToBoardFor?.name }}{{ tr('» появится карточкой. Карточка ссылается на отчёт — правка отчёта дойдёт до дашборда сама.') }} </DialogDescription>
        </DialogHeader>

        <p v-if="boardsError" class="text-sm text-destructive">{{ boardsError }}</p>

        <ul v-if="boards.length" class="min-w-0 space-y-1">
          <li v-for="b in boards" :key="b.id">
            <Button
              type="button"
              variant="ghost"
              class="h-auto w-full justify-start gap-2 px-2.5 py-2 text-left font-normal"
              :disabled="addingBoard"
              @click="addToBoard(b.id)"
            >
              <LayoutDashboard class="size-4 shrink-0 text-muted-foreground" />
              <span class="min-w-0 flex-1 truncate text-sm text-foreground">{{ b.name }}</span>
              <span class="shrink-0 text-xs text-muted-foreground">{{ b.items.length }} {{ tr('карт.') }}</span>
            </Button>
          </li>
        </ul>
        <p v-else-if="!boardsError && !boardsLoading" class="text-sm text-muted-foreground">{{ tr('Дашбордов пока нет — создайте первый.') }}</p>

        <div class="space-y-2 border-t border-border pt-3">
          <Label for="new-board" class="text-xs font-medium text-muted-foreground">{{ tr('Или новый дашборд') }}</Label>
          <div class="flex min-w-0 gap-2">
            <Input
              id="new-board"
              v-model="newBoardName"
              class="min-w-0 flex-1"
              :placeholder="tr('Название')"
              @keydown.enter.prevent="createBoardAndAdd"
            />
            <Button :disabled="addingBoard" @click="createBoardAndAdd">
              <Loader2 v-if="addingBoard" class="size-4 animate-spin" />
              <Plus v-else class="size-4" /> {{ tr('Создать') }} </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <!-- ===== Рассылка отчёта ===== -->
    <ReportSubscriptionsDialog v-model:open="subscriptionsOpen" :report="subscriptionsFor" />
  </div>
</template>
