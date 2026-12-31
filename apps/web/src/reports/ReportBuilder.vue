<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { reportWindows, reportChange, type ReportPeriod } from '@avateam/shared';
import {
  api,
  type ObjectTypeLite,
  type FieldRow,
  type ReportConfig,
  type ReportResult,
  type ReportRow,
  type ReportPivot,
  type ReportDimension,
  type ReportDimensionKind,
  type ReportMetricKind,
  type ReportChartType,
  type ReportDateGranularity,
  type ReportFilter,
  type ReportFormulaColumn,
  type ReportMetricDef,
  type SavedReport,
} from '../api';
import { req } from '../http';
import { currentUser } from '../auth';
import { downloadFile } from '../records/page-export';
import { withBom } from '../csv-file';
import ReportChart from './ReportChart.vue';
import ReportGrid from './ReportGrid.vue';
import type { DrillRequest } from './ReportGrid.vue';
import ReportDrillDialog from './ReportDrillDialog.vue';
import {
  evalFormulaColumns, scopeLegend, validateFormula, MAX_FORMULA_COLUMNS,
} from './report-formulas';
import type { FormulaColumnResult } from './report-formulas';
import FilterEditor from './FilterEditor.vue';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
  BarChart3, PieChart, LineChart, Table, Hammer, Save, X, Sigma, Loader2, AlertTriangle, Printer,
  Grid2x2, Plus, Trash2, FunctionSquare, Bookmark, Download, Star, Copy, Pencil, Check,
} from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { formatNumber, intlLocale, t as tr } from '@/i18n';

const props = defineProps<{
  initialConfig?: ReportConfig;
  editingReportId?: number | null;
  initialName?: string;
}>();
const emit = defineEmits<{
  (e: 'saved'): void;
  (e: 'cancel'): void;
  (e: 'open-record', id: number): void;
}>();

// ---- провал в записи под ячейкой сводной ----
const drillOpen = ref(false);
const drillRequest = ref<DrillRequest | null>(null);

function onDrill(req: DrillRequest): void {
  drillRequest.value = req;
  drillOpen.value = true;
}

// числовые типы полей — для метрик sum/avg
// NB: composite 'currency' хранит объект {amount,code} — не агрегируется как скаляр, поэтому исключён
const NUMERIC_FIELD_TYPES = new Set(['number', 'money']);
const PREVIEW_DEBOUNCE_MS = 250;

// ---- справочники ----
const objectTypes = ref<ObjectTypeLite[]>([]);
const fields = ref<FieldRow[]>([]);
const typesLoading = ref(true);

// ---- конфигурация (иммутабельные обновления) ----
const config = ref<ReportConfig>(
  props.initialConfig
    ? cloneConfig(props.initialConfig)
    : {
        objectTypeKey: null,
        dimension: { kind: 'status' },
        metric: { kind: 'count' },
        chartType: 'bar',
      },
);

function cloneConfig(c: ReportConfig): ReportConfig {
  const next: ReportConfig = {
    ...(c.period ? { period: { ...c.period } } : {}),
    objectTypeKey: c.objectTypeKey,
    dimension: { ...c.dimension },
    metric: { ...c.metric },
    chartType: c.chartType,
  };
  // второе измерение опционально: пустое в запрос не уходит
  if (c.dimension2) next.dimension2 = { ...c.dimension2 };
  // вычисляемые колонки: копируем поэлементно, чтобы правки не текли в исходник
  if (c.formulas?.length) next.formulas = c.formulas.map((f) => ({ ...f }));
  // ссылка на сохранённую метрику
  if (c.metricId != null) next.metricId = c.metricId;
  // фильтр опционален: переносим только при наличии непустого списка условий
  if (c.filter && c.filter.items.length > 0) {
    next.filter = {
      logic: c.filter.logic,
      items: c.filter.items.map((it) => ({ ...it })),
    };
  }
  return next;
}

/** Конфиг для запросов run/drill/export/save: отбрасываем черновые формулы с пустым выражением. */
function apiConfig(c: ReportConfig): ReportConfig {
  const cloned = cloneConfig(c);
  if (cloned.formulas) {
    const ready = cloned.formulas.filter((f) => f.name.trim() !== '' && f.expr.trim() !== '');
    if (ready.length > 0) cloned.formulas = ready;
    else delete cloned.formulas;
  }
  return cloned;
}

// ---- состояние предпросмотра ----
const result = ref<ReportResult | null>(null);
const previousResult = ref<ReportResult | null>(null);
const previousError = ref('');
const organizationTimeZone = ref<string | null>(null);
const selectedPeriod = computed<string>({
  get: () => config.value.period?.preset ?? 'all',
  set: (preset) => {
    config.value = {
      ...config.value,
      period: { ...config.value.period, preset: preset as ReportPeriod['preset'] },
    };
  },
});
function setPeriodField(key: 'from' | 'to', value: string): void {
  const preset = selectedPeriod.value as ReportPeriod['preset'];
  config.value = { ...config.value, period: { preset, ...config.value.period, [key]: value } };
}
function toggleComparison(checked?: boolean | 'indeterminate'): void {
  const preset = selectedPeriod.value as ReportPeriod['preset'];
  const next = typeof checked === 'boolean' ? checked : !config.value.period?.compare;
  config.value = { ...config.value, period: { preset, ...config.value.period, compare: next } };
}
const comparison = computed(() => result.value && previousResult.value ? reportChange(result.value.total, previousResult.value.total) : null);
let previewGeneration = 0;
const running = ref(false);
const error = ref('');

// ---- сохранение ----
type SaveMode = 'create' | 'update' | 'copy';
const editingReportId = ref<number | null>(props.editingReportId ?? null);
const editingReportName = ref<string>(props.initialName?.trim() ?? '');
const isEditingExisting = computed<boolean>(() => editingReportId.value != null);
const saveMode = ref<SaveMode>('create');
const saveOpen = ref(false);
const saveName = ref('');
const saving = ref(false);
const saveError = ref('');

// ---- inline-переименование открытого сохранённого отчёта ----
const renamingTitle = ref(false);
const renameDraft = ref('');
const renameBusy = ref(false);
const renameError = ref('');
const renamedInSession = ref(false);
const renameFormRef = ref<HTMLFormElement | null>(null);

watch(() => props.editingReportId, (id) => {
  editingReportId.value = id ?? null;
  renamingTitle.value = false;
  renameError.value = '';
  renamedInSession.value = false;
});
watch(() => props.initialName, (name) => {
  editingReportName.value = name?.trim() ?? '';
});

function startTitleRename(): void {
  if (!isEditingExisting.value) return;
  renameDraft.value = editingReportName.value;
  renameError.value = '';
  renamingTitle.value = true;
  void nextTick(() => {
    const input = renameFormRef.value?.querySelector<HTMLInputElement>('input');
    input?.focus();
    input?.select();
  });
}

function cancelTitleRename(): void {
  renamingTitle.value = false;
  renameDraft.value = '';
  renameError.value = '';
}

async function confirmTitleRename(): Promise<void> {
  if (renameBusy.value) return;
  const next = renameDraft.value.trim();
  if (!next) {
    renameError.value = tr('Введите название отчёта.');
    return;
  }
  if (next === editingReportName.value) {
    cancelTitleRename();
    return;
  }
  const id = editingReportId.value;
  if (id == null) {
    editingReportName.value = next;
    cancelTitleRename();
    return;
  }
  renameBusy.value = true;
  renameError.value = '';
  try {
    const updated = await req<SavedReport>(`/api/reports/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: next }),
    });
    editingReportName.value = updated?.name ?? next;
    renamedInSession.value = true;
    cancelTitleRename();
    toast.success(tr('Отчёт переименован'));
  } catch (e) {
    renameError.value = e instanceof Error ? e.message : tr('Не удалось переименовать отчёт');
  } finally {
    renameBusy.value = false;
  }
}

function closeBuilder(): void {
  // Если отчёт переименовали прямо в шапке, уведомляем родителя как saved,
  // чтобы список отчётов перечитался и сразу показал новое название.
  if (renamedInSession.value) emit('saved');
  else emit('cancel');
}

function updateSavedReport(id: number, name: string, reportConfig: ReportConfig): Promise<SavedReport> {
  return req<SavedReport>(`/api/reports/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ name, config: reportConfig }),
  });
}

// ---- несохранённые изменения (предупреждение при уходе со страницы) ----
const savedSnapshot = ref('');
const isDirty = computed<boolean>(
  () => savedSnapshot.value !== '' && JSON.stringify(cloneConfig(config.value)) !== savedSnapshot.value,
);
function markClean(): void {
  savedSnapshot.value = JSON.stringify(cloneConfig(config.value));
}
function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (!isDirty.value) return;
  e.preventDefault();
  e.returnValue = '';
}

// ===== загрузка типов объектов + дефолты =====
onMounted(async () => {
  window.addEventListener('beforeunload', onBeforeUnload);
  try {
    const types = await api.objectTypes();
    objectTypes.value = types;
    const preferences = await api.reportPreferences();
    organizationTimeZone.value = preferences.timeZone ?? preferences.organizationTimeZone;
    if (!props.initialConfig) {
      // дефолт: 'deal' если есть, иначе первый тип
      const preferred = types.find((t) => t.key === 'deal') ?? types[0];
      if (preferred) {
        config.value = { ...config.value, objectTypeKey: preferred.key };
      }
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : tr('Не удалось загрузить типы объектов');
  } finally {
    typesLoading.value = false;
    markClean();
  }
  void loadMetrics();
  // первичный автозапуск
  schedulePreview();
});

// ===== загрузка полей при смене типа объекта =====
const fieldsLoading = ref(false);
let fieldsGeneration = 0;

/**
 * При смене типа объекта очищаем ссылки на пользовательские поля прежнего типа
 * (dimension.fieldKey, dimension2.fieldKey, metric.fieldKey, data.* в фильтре)
 * и отвязываем сохранённую метрику другого типа (#725, #611).
 */
function reconcileConfigForObjectType(
  objectTypeKey: string | null,
  validFields: readonly FieldRow[],
): void {
  const cur = config.value;
  const validKeys = new Set(validFields.map((f) => f.key));
  let changed = false;
  let next: ReportConfig = { ...cur };

  if (next.metricId != null) {
    const linked = savedMetrics.value.find((m) => m.id === next.metricId);
    if (!linked || (linked.objectTypeKey != null && linked.objectTypeKey !== objectTypeKey)) {
      const { metricId: _drop, ...withoutMetricId } = next;
      next = { ...withoutMetricId, metric: { kind: 'count' } };
      changed = true;
    }
  }

  if (next.dimension.kind === 'field' && next.dimension.fieldKey && !validKeys.has(next.dimension.fieldKey)) {
    next = { ...next, dimension: { ...next.dimension, fieldKey: null } };
    changed = true;
  }

  if (next.dimension2?.kind === 'field' && next.dimension2.fieldKey && !validKeys.has(next.dimension2.fieldKey)) {
    next = { ...next, dimension2: { ...next.dimension2, fieldKey: null } };
    changed = true;
  }

  if (next.metricId == null && next.metric.kind !== 'count' && next.metric.fieldKey && !validKeys.has(next.metric.fieldKey)) {
    next = { ...next, metric: { ...next.metric, fieldKey: null } };
    changed = true;
  }

  if (next.filter?.items.length) {
    const kept = next.filter.items.filter((it) => {
      if (!it.field.startsWith('data.')) return true;
      return validKeys.has(it.field.slice(5));
    });
    if (kept.length !== next.filter.items.length) {
      if (kept.length > 0) {
        next = { ...next, filter: { ...next.filter, items: kept } };
      } else {
        const { filter: _dropFilter, ...withoutFilter } = next;
        next = withoutFilter;
      }
      changed = true;
    }
  }

  if (changed) config.value = next;
}

watch(
  () => config.value.objectTypeKey,
  async (key, prevKey) => {
    const switched = prevKey !== undefined && key !== prevKey;
    const gen = ++fieldsGeneration;
    if (!key) {
      fields.value = [];
      fieldsLoading.value = false;
      if (switched) reconcileConfigForObjectType(null, []);
      return;
    }
    if (switched && config.value.metricId != null) {
      const linked = savedMetrics.value.find((m) => m.id === config.value.metricId);
      if (!linked || (linked.objectTypeKey != null && linked.objectTypeKey !== key)) {
        const { metricId: _drop, ...rest } = config.value;
        config.value = { ...rest, metric: { kind: 'count' } };
      }
    }
    fieldsLoading.value = true;
    try {
      const ot = await api.objectType(key);
      if (gen !== fieldsGeneration) return;
      const nextFields = ot.fields ?? [];
      fields.value = nextFields;
      if (switched) reconcileConfigForObjectType(key, nextFields);
    } catch {
      if (gen !== fieldsGeneration) return;
      fields.value = [];
      if (switched) reconcileConfigForObjectType(key, []);
    } finally {
      if (gen === fieldsGeneration) {
        fieldsLoading.value = false;
        schedulePreview();
      }
    }
  },
  { immediate: true },
);

// поля, доступные как числовые для sum/avg (если тип неизвестен — показываем все)
const numericFields = computed<FieldRow[]>(() => {
  const fs = fields.value;
  const numeric = fs.filter((f) => NUMERIC_FIELD_TYPES.has(f.type));
  return numeric.length ? numeric : fs;
});

// ===== выбор «Все типы» допустим только при измерении object_type =====
const allowAllTypes = computed<boolean>(
  () => config.value.dimension.kind === 'object_type' || config.value.dimension2?.kind === 'object_type',
);

// строковое значение для Select типа объекта ('all' = null)
const objectTypeValue = computed<string>({
  get: () => config.value.objectTypeKey ?? 'all',
  set: (v: string) => {
    const key = v === 'all' ? null : v;
    config.value = { ...config.value, objectTypeKey: key };
  },
});

// ===== измерения (строки и колонки) =====

/** Свежее измерение выбранного вида с разумными значениями по умолчанию. */
function makeDimension(kind: ReportDimensionKind, excludeFieldKey?: string | null): ReportDimension {
  if (kind === 'field') {
    const first = fields.value.find((f) => f.key !== excludeFieldKey) ?? fields.value[0];
    return { kind, fieldKey: first?.key ?? null };
  }
  if (kind === 'date') return { kind, dateGranularity: 'month' as ReportDateGranularity };
  return { kind };
}

/** Те же правила совпадения осей, что и на бэкенде (иначе прилетит 400). */
function sameDimension(a: ReportDimension, b: ReportDimension): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'field') return (a.fieldKey ?? '') === (b.fieldKey ?? '');
  if (a.kind === 'date') return (a.dateGranularity ?? 'month') === (b.dateGranularity ?? 'month');
  return true;
}

/**
 * «Все типы» имеет смысл, только когда по типу объекта идёт одна из осей.
 * justPickedObjectType — ось только что переключили на «Тип объекта»,
 * тогда сразу разворачиваем выборку на все типы.
 */
function normalizeTypeScope(next: ReportConfig, justPickedObjectType: boolean): ReportConfig {
  const byType = next.dimension.kind === 'object_type' || next.dimension2?.kind === 'object_type';
  if (byType) return justPickedObjectType ? { ...next, objectTypeKey: null } : next;
  if (next.objectTypeKey !== null) return next;
  const fallback = objectTypes.value.find((t) => t.key === 'deal') ?? objectTypes.value[0];
  return { ...next, objectTypeKey: fallback?.key ?? null };
}

/** Сбрасывает вторую ось, если она совпала с первой. */
function dropConflictingColumns(next: ReportConfig): ReportConfig {
  if (next.dimension2 && sameDimension(next.dimension, next.dimension2)) {
    const { dimension2: _dropped, ...rest } = next;
    return rest;
  }
  return next;
}

const dimensionKind = computed<string>({
  get: () => config.value.dimension.kind,
  set: (v: string) => {
    const kind = v as ReportDimensionKind;
    const next: ReportConfig = { ...config.value, dimension: makeDimension(kind) };
    config.value = normalizeTypeScope(dropConflictingColumns(next), kind === 'object_type');
  },
});

// ===== второе измерение (колонки сводной) =====

const dimension2Kind = computed<string>({
  get: () => config.value.dimension2?.kind ?? 'none',
  set: (v: string) => {
    if (v === 'none') {
      const { dimension2: _off, ...rest } = config.value;
      config.value = normalizeTypeScope(rest as ReportConfig, false);
      return;
    }
    const kind = v as ReportDimensionKind;
    const rowFieldKey = config.value.dimension.kind === 'field' ? config.value.dimension.fieldKey : null;
    // включение сводной переводит показ на таблицу: график по двум осям не рисуем
    const next: ReportConfig = {
      ...config.value,
      dimension2: makeDimension(kind, rowFieldKey),
      chartType: 'table',
    };
    config.value = normalizeTypeScope(next, kind === 'object_type');
  },
});

const dimension2FieldKey = computed<string | undefined>({
  get: () => config.value.dimension2?.fieldKey ?? undefined,
  set: (v) => {
    if (!config.value.dimension2) return;
    config.value = {
      ...config.value,
      dimension2: { ...config.value.dimension2, fieldKey: v ?? null },
    };
  },
});

const dateGranularity2 = computed<string>({
  get: () => config.value.dimension2?.dateGranularity ?? 'month',
  set: (v) => {
    if (!config.value.dimension2) return;
    config.value = {
      ...config.value,
      dimension2: { ...config.value.dimension2, dateGranularity: v as ReportDateGranularity },
    };
  },
});

// Виды, доступные для колонок: одинаковые оси бэкенд отвергает, поэтому вид
// строк убираем из списка (кроме «Поле» — там оси различают по ключу поля).
const dimension2Options = computed<{ value: ReportDimensionKind; label: string }[]> (() => {
  const all: { value: ReportDimensionKind; label: string }[] = [
    { value: 'status', label: tr('Статус') },
    { value: 'assignee', label: tr('Исполнитель') },
    { value: 'object_type', label: tr('Тип объекта') },
    { value: 'field', label: tr('Поле…') },
    { value: 'date', label: tr('По датам') },
  ];
  const rowKind = config.value.dimension.kind;
  return all.filter((o) => o.value === 'field' || o.value !== rowKind);
});

// Поля для колонок: без поля, уже занятого строками.
const columnFields = computed(() => {
  const taken = config.value.dimension.kind === 'field' ? config.value.dimension.fieldKey : null;
  return fields.value.filter((f) => f.key !== taken);
});

const isPivot = computed<boolean>(() => Boolean(config.value.dimension2));

// ===== вычисляемые колонки (считаются в браузере поверх агрегата) =====

const formulas = computed<ReportFormulaColumn[]>(() => config.value.formulas ?? []);

/** Результаты — пересчитываются при любом изменении отчёта или формул. */
const formulaResults = computed<FormulaColumnResult[]>(
  () => evalFormulaColumns(config.value.formulas, result.value?.pivot, {
    timeZone: organizationTimeZone.value ?? undefined,
  }),
);

/** Подсказка по доступным именам: без построенного отчёта колонок ещё нет. */
const formulaLegend = computed<string[]>(() => {
  const pivot = result.value?.pivot;
  if (!pivot) return [tr('Постройте сводную — тогда появятся имена колонок c1…cN')];
  return scopeLegend(pivot);
});

/** Ошибка конкретной формулы (для подписи под полем ввода). */
function formulaError(index: number): string | null {
  const pivot = result.value?.pivot;
  const f = config.value.formulas?.[index];
  if (!pivot || !f) return null;
  return validateFormula(f.expr, pivot);
}

function setFormulas(next: ReportFormulaColumn[]): void {
  if (next.length === 0) {
    const { formulas: _off, ...rest } = config.value;
    config.value = rest;
    return;
  }
  config.value = { ...config.value, formulas: next };
}

function addFormula(): void {
  if (formulas.value.length >= MAX_FORMULA_COLUMNS) return;
  setFormulas([...formulas.value, { name: tr('Колонка {v0}', { v0: formulas.value.length + 1 }), expr: '' }]);
}

function removeFormula(index: number): void {
  setFormulas(formulas.value.filter((_f, i) => i !== index));
}

function patchFormula(index: number, patch: Partial<ReportFormulaColumn>): void {
  setFormulas(formulas.value.map((f, i) => (i === index ? { ...f, ...patch } : f)));
}

const dimensionFieldKey = computed<string | undefined>({
  get: () => config.value.dimension.fieldKey ?? undefined,
  set: (v) => {
    const next: ReportConfig = {
      ...config.value,
      dimension: { ...config.value.dimension, fieldKey: v ?? null },
    };
    config.value = normalizeTypeScope(dropConflictingColumns(next), false);
  },
});

const dateGranularity = computed<string>({
  get: () => config.value.dimension.dateGranularity ?? 'month',
  set: (v) => {
    const next: ReportConfig = {
      ...config.value,
      dimension: { ...config.value.dimension, dateGranularity: v as ReportDateGranularity },
    };
    config.value = normalizeTypeScope(dropConflictingColumns(next), false);
  },
});

// ===== метрика =====
const SAVED_PREFIX = 'saved:';

const metricKind = computed<string>({
  get: () => (config.value.metricId != null
    ? `${SAVED_PREFIX}${config.value.metricId}`
    : config.value.metric.kind),
  set: (v: string) => {
    if (v.startsWith(SAVED_PREFIX)) {
      const id = Number(v.slice(SAVED_PREFIX.length));
      const def = savedMetrics.value.find((m) => m.id === id);
      // metric оставляем для показа: считать всё равно будет сервер по ссылке.
      config.value = { ...config.value, metricId: id, metric: def ? { ...def.metric } : config.value.metric };
      return;
    }
    const kind = v as ReportMetricKind;
    const metric =
      kind === 'count'
        ? { kind }
        : { kind, fieldKey: config.value.metric.fieldKey ?? numericFields.value[0]?.key ?? null };
    const { metricId: _unlink, ...rest } = config.value;
    config.value = { ...rest, metric };
  },
});

// ===== выгрузка в CSV =====

const exporting = ref(false);

async function exportCsv(): Promise<void> {
  exporting.value = true;
  try {
    const csv = await api.reportCsv(apiConfig(config.value), {
      rowsTitle: rowsTitle.value,
      ...(isPivot.value ? { columnsTitle: columnsTitle.value } : {}),
    });
    // BOM срезал Response.text() — без него Excel читал кириллицу как cp1251 (GitLab #96).
    const fileName = editingReportName.value.trim() || defaultReportName();
    downloadFile(`${fileName}.csv`, withBom(csv), 'text/csv');
  } catch (e) {
    error.value = e instanceof Error ? e.message : tr('Не удалось выгрузить отчёт');
  } finally {
    exporting.value = false;
  }
}

// ===== сохранение текущей метрики в справочник =====

const metricSaveOpen = ref(false);
const metricSaveName = ref('');
const metricSaving = ref(false);
const metricSaveError = ref('');

function openMetricSave(): void {
  metricSaveError.value = '';
  metricSaveName.value = metricLabel.value;
  metricSaveOpen.value = true;
}

async function confirmMetricSave(): Promise<void> {
  const name = metricSaveName.value.trim();
  if (!name) {
    metricSaveError.value = tr('Введите название метрики.');
    return;
  }
  metricSaving.value = true;
  metricSaveError.value = '';
  try {
    const def = await api.saveReportMetric({
      name,
      objectTypeKey: config.value.objectTypeKey,
      metric: { ...config.value.metric },
      ...(config.value.filter?.items.length ? { filter: config.value.filter } : {}),
    });
    await loadMetrics();
    // Сразу переключаемся на созданную метрику: её фильтр теперь в ней самой,
    // поэтому одноимённое условие из отчёта снимаем, чтобы не дублировать.
    const { filter: _moved, ...rest } = config.value;
    config.value = { ...rest, metricId: def.id, metric: { ...def.metric } };
    metricSaveOpen.value = false;
  } catch (e) {
    metricSaveError.value = e instanceof Error ? e.message : tr('Не удалось сохранить метрику');
  } finally {
    metricSaving.value = false;
  }
}

const metricFieldKey = computed<string | undefined>({
  get: () => config.value.metric.fieldKey ?? undefined,
  set: (v) => {
    config.value = { ...config.value, metric: { ...config.value.metric, fieldKey: v ?? null } };
  },
});

// ===== сохранённые метрики (справочник) =====

const savedMetrics = ref<ReportMetricDef[]>([]);
const metricsError = ref('');

/** Менять справочник могут только owner/admin — как и прочие конструкторы. */
const canEditMetrics = computed<boolean>(() => {
  const r = currentUser.value?.role;
  return r === 'owner' || r === 'admin';
});

async function loadMetrics(): Promise<void> {
  try {
    savedMetrics.value = await api.reportMetrics();
    metricsError.value = '';
  } catch (e) {
    // Справочник вспомогательный: его сбой не должен закрывать конструктор.
    metricsError.value = e instanceof Error ? e.message : tr('Не удалось загрузить метрики');
  }
}

/** Метрики, применимые к выбранному типу объекта (и общие — с objectTypeKey=null). */
const applicableMetrics = computed<ReportMetricDef[]>(() => {
  const key = config.value.objectTypeKey;
  return savedMetrics.value.filter((m) => m.objectTypeKey == null || m.objectTypeKey === key);
});

const linkedMetric = computed<ReportMetricDef | null>(
  () => savedMetrics.value.find((m) => m.id === config.value.metricId) ?? null,
);
const effectiveMetricKind = computed<ReportMetricKind>(
  () => linkedMetric.value?.metric.kind ?? config.value.metric.kind,
);

/**
 * Поле для агрегата нужно, только когда метрику задают руками: у сохранённой
 * определение живёт на сервере, и клиент его не подставляет.
 */
const needsMetricField = computed<boolean>(
  () => config.value.metricId == null && config.value.metric.kind !== 'count',
);

// ===== фильтр (Filter DSL) — иммутабельный v-model =====
const filterModel = computed<ReportFilter | undefined>({
  get: () => config.value.filter,
  set: (v) => {
    if (v && v.items.length > 0) {
      config.value = { ...config.value, filter: v };
    } else {
      // снимаем фильтр целиком, чтобы он не уходил в запрос пустым
      const { filter: _omit, ...rest } = config.value;
      config.value = rest;
    }
  },
});

// ===== тип графика =====
interface ChartOption {
  value: ReportChartType;
  label: string;
  icon: typeof BarChart3;
}
const CHART_OPTIONS: ChartOption[] = [
  { value: 'bar', label: tr('Столбцы'), icon: BarChart3 },
  { value: 'pie', label: tr('Круговая'), icon: PieChart },
  { value: 'line', label: tr('Линия'), icon: LineChart },
  { value: 'table', label: tr('Таблица'), icon: Table },
];
function setChartType(t: ReportChartType): void {
  config.value = { ...config.value, chartType: t };
}

// ===== предпросмотр (debounce + ручной запуск) =====
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePreview(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    void runPreview();
  }, PREVIEW_DEBOUNCE_MS);
}

async function runPreview(): Promise<void> {
  if (fieldsLoading.value) return;
  if (config.value.dimension.kind === 'field' && !config.value.dimension.fieldKey) {
    error.value = tr('Выберите поле для измерения (группировки).');
    result.value = null;
    return;
  }
  if (config.value.dimension2?.kind === 'field' && !config.value.dimension2.fieldKey) {
    error.value = tr('Выберите поле для колонок сводной таблицы.');
    result.value = null;
    return;
  }
  // валидация на границе: для sum/avg/min/max обязательно числовое поле
  if (needsMetricField.value && !config.value.metric.fieldKey) {
    error.value = tr('Выберите числовое поле для агрегатной метрики (Сумма / Среднее / Минимум / Максимум).');
    result.value = null;
    return;
  }
  const generation = ++previewGeneration;
  running.value = true;
  error.value = '';
  previousError.value = '';
  previousResult.value = null;
  try {
    if (config.value.period?.preset !== 'all' && config.value.period && !organizationTimeZone.value) throw new Error(tr('Не удалось загрузить часовой пояс организации — откройте отчёт повторно'));
    const windows = reportWindows(config.value.period, organizationTimeZone.value ?? 'UTC');
    const payload = apiConfig(config.value);
    const current = await api.runReport(payload, windows.current);
    if (generation !== previewGeneration) return;
    result.value = current;
    if (windows.previous) {
      try {
        const previous = await api.runReport(payload, windows.previous);
        if (generation === previewGeneration) previousResult.value = previous;
      } catch (error) {
        if (generation === previewGeneration) previousError.value = error instanceof Error ? error.message : tr('Предыдущий период недоступен');
      }
    }
  } catch (e) {
    if (generation === previewGeneration) {
      error.value = e instanceof Error ? e.message : tr('Не удалось построить отчёт');
      result.value = null;
    }
  } finally {
    if (generation === previewGeneration) running.value = false;
  }
}

// автозапуск предпросмотра при любом изменении конфигурации
watch(config, schedulePreview, { deep: true });

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (debounceTimer) clearTimeout(debounceTimer);
  cleanupPrintFrame();
});

// ===== печать / выгрузка в PDF =====
// CSP-безопасная печать через скрытый <iframe> без window.open() и без inline <script>:
// заголовок, сводка, текущая диаграмма (клонируем SVG предпросмотра) и таблица значений;
// родительский JS вызывает iframe.contentWindow.print() и убирает фрейм после печати.
const chartWrap = ref<HTMLElement | null>(null);
let activePrintIframe: HTMLIFrameElement | null = null;
let printTimer: ReturnType<typeof setTimeout> | null = null;
let printCleanupTimer: ReturnType<typeof setTimeout> | null = null;

function cleanupPrintFrame(): void {
  if (printTimer) {
    clearTimeout(printTimer);
    printTimer = null;
  }
  if (printCleanupTimer) {
    clearTimeout(printCleanupTimer);
    printCleanupTimer = null;
  }
  if (activePrintIframe) {
    activePrintIframe.remove();
    activePrintIframe = null;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c
  ));
}

// Светлая палитра графиков для печати (совпадает с --ds-raw-light-data-1..8 в index.css).
const PRINT_DATA_PALETTE = [
  '#2f8adc', '#2e9e52', '#b37900', '#b761b1',
  '#009a9a', '#d15c56', '#8673d9', '#8c8c00',
] as const;
const SAFE_CSS_COLOR_RE = /^(#[0-9a-f]{3,8}|rgb\([0-9.,%\s/]+\)|hsl\([0-9.,%\s/a-z]+\)|var\(--[a-z0-9-]+\))$/i;

function printColorFor(raw: string | null | undefined, index: number): string {
  const trimmed = raw?.trim() ?? '';
  if (trimmed && SAFE_CSS_COLOR_RE.test(trimmed)) return trimmed;
  return PRINT_DATA_PALETTE[index % PRINT_DATA_PALETTE.length] ?? '#2f8adc';
}

function printSwatchSvg(color: string): string {
  return `<svg class="swatch" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" fill="${color}"/></svg>`;
}

function buildPrintBarChartHtml(rows: ReportRow[], showShare: boolean): string {
  if (rows.length === 0) return '';
  const maxVal = Math.max(...rows.map((r) => r.value || 0), 0);
  const sumVal = rows.reduce((acc, r) => acc + (r.value || 0), 0);
  const items = rows.map((row, i) => {
    const val = row.value;
    const ratio = maxVal > 0 && val != null && val > 0 ? val / maxVal : 0;
    const widthPct = ratio > 0 ? Math.max(2, Math.round(ratio * 100)) : 0;
    const color = printColorFor(row.color, i);
    const pctText = showShare && sumVal > 0 && val != null
      ? ` <span class="bar-pct">(${Math.round((val / sumVal) * 1000) / 10}%)</span>`
      : '';
    return `<div class="bar-row">
      <div class="bar-label">${escapeHtml(row.label || '—')}</div>
      <div class="bar-track">
        <svg width="100%" height="14" preserveAspectRatio="none" aria-hidden="true">
          <rect x="0" y="0" width="100%" height="14" rx="3" fill="#f1f2f4"/>
          ${widthPct > 0 ? `<rect x="0" y="0" width="${widthPct}%" height="14" rx="3" fill="${color}"/>` : ''}
        </svg>
      </div>
      <div class="bar-val">${val == null ? '—' : NF.format(val)}${pctText}</div>
    </div>`;
  }).join('');
  return `<div class="chart chart-bar">${items}</div>`;
}

function buildPrintChartHtml(res: ReportResult, chartType: ReportChartType, showShare: boolean): string {
  if (chartType === 'table' || res.rows.length === 0) return '';
  if (chartType === 'bar') return buildPrintBarChartHtml(res.rows, showShare);
  const rawSvg = chartWrap.value?.querySelector('svg');
  if (!rawSvg) return '';
  const cloned = rawSvg.cloneNode(true) as SVGSVGElement;
  if (chartType === 'pie') {
    cloned.setAttribute('width', '220');
    cloned.setAttribute('height', '220');
    cloned.setAttribute('style', 'width:220px;height:220px;display:block;margin:0 auto;');
    cloned.querySelectorAll<SVGElement>('path').forEach((path) => {
      path.style.opacity = '1';
      path.style.transform = '';
    });
    return `<div class="chart chart-pie">${cloned.outerHTML}</div>`;
  }
  cloned.setAttribute('width', '680');
  cloned.setAttribute('height', '240');
  cloned.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  cloned.setAttribute('style', 'width:680px;max-width:100%;height:240px;display:block;margin:0 auto;');
  return `<div class="chart chart-line">${cloned.outerHTML}</div>`;
}

function buildPrintPivotHtml(pivot: ReportPivot): string {
  const formulasList = formulaResults.value;
  const truncParts: string[] = [];
  if (pivot.truncatedRows > 0) {
    truncParts.push(tr('строк: показаны {v0} из {v1}', { v0: pivot.rows.length, v1: pivot.rows.length + pivot.truncatedRows }));
  }
  if (pivot.truncatedColumns > 0) {
    truncParts.push(tr('колонок: показаны {v0} из {v1}', { v0: pivot.columns.length, v1: pivot.columns.length + pivot.truncatedColumns }));
  }
  const truncHtml = truncParts.length > 0
    ? `<div class="meta">${escapeHtml(tr('{v0}. Итог посчитан по всем данным, а не только по показанным.', { v0: truncParts.join(', ') }))}</div>`
    : '';
  const colHeaders = pivot.columns.map((col, ci) => {
    const dot = col.color ? printSwatchSvg(printColorFor(col.color, ci)) : '';
    return `<th class="num"><span class="th-label">${dot}<span>${escapeHtml(col.label || '—')}</span></span></th>`;
  }).join('');
  const formulaHeaders = formulasList
    .map((f) => `<th class="num formula">${escapeHtml(f.name)}</th>`)
    .join('');
  const bodyRows = pivot.rows.map((row, ri) => {
    const dot = row.color ? printSwatchSvg(printColorFor(row.color, ri)) : '';
    const cells = row.values
      .map((v) => `<td class="num">${v == null ? '—' : NF.format(v)}</td>`)
      .join('');
    const fCells = formulasList
      .map((f) => {
        const v = f.values[ri] ?? null;
        return `<td class="num formula">${v == null ? '—' : NF.format(v)}</td>`;
      })
      .join('');
    return `<tr>
      <td><span class="row-label">${dot}<span>${escapeHtml(row.label || '—')}</span></span></td>
      ${cells}
      ${fCells}
      <td class="num total-col">${NF.format(row.total)}</td>
    </tr>`;
  }).join('');
  const footCols = pivot.columns
    .map((col) => `<td class="num">${NF.format(col.total)}</td>`)
    .join('');
  const footFormulas = formulasList.map(() => '<td class="num muted">—</td>').join('');
  return tr('{v0}<table class="pivot">\n    <thead><tr><th>{v1}</th>{v2}{v3}<th class="num total-col">Итого</th></tr></thead>\n    <tbody>{v4}</tbody>\n    <tfoot><tr><td>Итого</td>{v5}{v6}<td class="num total-col">{v7}</td></tr></tfoot>\n  </table>', { v0: truncHtml, v1: escapeHtml(rowsTitle.value), v2: colHeaders, v3: formulaHeaders, v4: bodyRows, v5: footCols, v6: footFormulas, v7: NF.format(pivot.grandTotal) });
}

function buildPrintFlatTableHtml(res: ReportResult, showShare: boolean): string {
  const sumVal = res.rows.reduce((acc, r) => acc + (r.value || 0), 0);
  const rowsHtml = res.rows
    // null — в группе нет значений: в печати это прочерк, а не ноль.
    .map((r, i) => {
      const color = printColorFor(r.color, i);
      const pctCell = showShare
        ? `<td class="num muted">${sumVal > 0 && r.value != null ? `${Math.round((r.value / sumVal) * 1000) / 10}%` : '—'}</td>`
        : '';
      return `<tr>
        <td><span class="row-label">${printSwatchSvg(color)}<span>${escapeHtml(r.label || '—')}</span></span></td>
        <td class="num">${r.value == null ? '—' : NF.format(r.value)}</td>
        ${pctCell}
      </tr>`;
    })
    .join('');
  const shareHead = showShare ? tr('<th class="num">Доля</th>') : '';
  const shareFoot = showShare ? `<td class="num muted">${sumVal > 0 ? '100%' : '—'}</td>` : '';
  return tr('<table>\n    <thead><tr><th>{v0}</th><th class="num">{v1}</th>{v2}</tr></thead>\n    <tbody>{v3}</tbody>\n    <tfoot><tr><td>Итого</td><td class="num">{v4}</td>{v5}</tr></tfoot>\n  </table>', { v0: escapeHtml(rowsTitle.value), v1: escapeHtml(res.metricLabel), v2: shareHead, v3: rowsHtml, v4: escapeHtml(totalFmt.value), v5: shareFoot });
}

function printReport(): void {
  const res = result.value;
  if (!res) return;
  cleanupPrintFrame();
  const title = editingReportName.value.trim() || defaultReportName();
  // Диаграмма опирается на CSS-переменные приложения — в печатном фрейме их нет.
  // Всегда задаём высококонтрастную светлую палитру («на бумаге»), даже если
  // в приложении включена тёмная тема.
  const isDark = document.documentElement.classList.contains('dark');
  const rawPrimary = isDark
    ? getComputedStyle(document.documentElement).getPropertyValue('--ds-color-blue-light-9').trim()
    : getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
  const primary = rawPrimary.replace(/[^#a-zA-Z0-9(),.%\s-]/g, '') || '#0077cd';
  const showShare = effectiveMetricKind.value === 'count' || effectiveMetricKind.value === 'sum';
  const chartHtml = buildPrintChartHtml(res, config.value.chartType, showShare);
  const hasPivot = Boolean(res.pivot && res.pivot.columns.length > 0);
  const tableHtml = hasPivot && res.pivot
    ? buildPrintPivotHtml(res.pivot)
    : buildPrintFlatTableHtml(res, showShare);
  const metaParts = [
    res.metricLabel,
    ...(hasPivot ? [`${rowsTitle.value} × ${columnsTitle.value}`] : []),
    tr('итого {v0}', { v0: totalFmt.value }),
    tr('сформировано {v0}', { v0: new Date().toLocaleString(intlLocale()) }),
    'Team ERP',
  ];
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  :root {
    --primary: ${primary};
    --card: #ffffff;
    --border: #d7d9de;
    --foreground: #232427;
    --muted-foreground: #585b61;
    --muted: #f8f9fa;
    --accent: #f1f2f4;
    --chart-grid: #d7d9de;
    --color-data-1: #2f8adc;
    --color-data-2: #2e9e52;
    --color-data-3: #b37900;
    --color-data-4: #b761b1;
    --color-data-5: #009a9a;
    --color-data-6: #d15c56;
    --color-data-7: #8673d9;
    --color-data-8: #8c8c00;
  }
  * { box-sizing: border-box; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  body { font: 13px/1.5 -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--foreground); background: var(--card); margin: 28px; }
  h1 { font-size: 18px; margin: 0 0 4px; color: #111111; }
  .meta { color: var(--muted-foreground); font-size: 12px; margin-bottom: 16px; }
  .chart { margin: 0 0 22px; }
  .chart-pie svg { width: 220px; height: 220px; display: block; margin: 0 auto; }
  .chart-pie text[data-pie-label] { fill: var(--muted-foreground); font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.04em; }
  .chart-pie text[data-pie-total] { fill: #111111; font-weight: 700; font-variant-numeric: tabular-nums; }
  .chart-line svg { width: 680px; max-width: 100%; height: 240px; display: block; margin: 0 auto; }
  .chart-bar { max-width: 680px; display: flex; flex-direction: column; gap: 6px; }
  .bar-row { display: grid; grid-template-columns: 170px 1fr 120px; align-items: center; gap: 10px; }
  .bar-label { font-size: 12px; color: var(--foreground); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-track { width: 100%; height: 14px; line-height: 0; }
  .bar-val { font-size: 12px; font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .bar-pct { font-weight: 400; color: var(--muted-foreground); }
  table { border-collapse: collapse; width: 100%; max-width: 640px; }
  table.pivot { max-width: 100%; }
  th, td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; }
  th { background: var(--muted); color: var(--foreground); font-weight: 600; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .muted { color: var(--muted-foreground); }
  .total-col { font-weight: 600; background: var(--muted); }
  .formula { color: var(--primary); }
  .row-label { display: inline-flex; align-items: center; gap: 6px; }
  .th-label { display: inline-flex; align-items: center; justify-content: flex-end; gap: 5px; }
  .swatch { flex: 0 0 10px; display: inline-block; }
  tfoot td { font-weight: 600; background: var(--muted); }
  @media print { body { margin: 10mm; } }
</style></head><body>
<h1>${escapeHtml(title)}</h1>
<div class="meta">${escapeHtml(metaParts.join(' · '))}</div>
${flatTruncation.value ? `<div class="meta">${escapeHtml(flatTruncation.value)}</div>` : ''}
${chartHtml}
${tableHtml}
</body></html>`;

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('tabindex', '-1');
  iframe.dataset.printFrame = 'report';
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);
  activePrintIframe = iframe;

  const doc = iframe.contentDocument;
  const frameWin = iframe.contentWindow;
  if (!doc || !frameWin) {
    cleanupPrintFrame();
    error.value = tr('Не удалось подготовить печатную версию отчёта.');
    return;
  }

  let printed = false;
  const triggerPrint = (): void => {
    if (printed || activePrintIframe !== iframe) return;
    printed = true;
    if (printTimer) {
      clearTimeout(printTimer);
      printTimer = null;
    }
    frameWin.addEventListener('afterprint', () => {
      if (activePrintIframe === iframe) cleanupPrintFrame();
    }, { once: true });
    try {
      frameWin.focus();
      frameWin.print();
    } catch {
      error.value = tr('Не удалось открыть диалог печати.');
      cleanupPrintFrame();
      return;
    }
    // Запасная очистка, если браузер не прислал afterprint.
    printCleanupTimer = setTimeout(() => {
      if (activePrintIframe === iframe) cleanupPrintFrame();
    }, 60_000);
  };

  iframe.addEventListener('load', () => {
    if (printed || activePrintIframe !== iframe) return;
    if (printTimer) clearTimeout(printTimer);
    printTimer = setTimeout(triggerPrint, 100);
  }, { once: true });

  doc.open();
  doc.write(html);
  doc.close();

  if (!printed && !printTimer) {
    printTimer = setTimeout(triggerPrint, 150);
  }
}

// ===== сохранение =====
function openSave(mode: SaveMode = isEditingExisting.value ? 'update' : 'create'): void {
  saveError.value = '';
  saveMode.value = mode;
  if (mode === 'update') {
    saveName.value = editingReportName.value || defaultReportName();
  } else if (mode === 'copy') {
    const base = editingReportName.value || defaultReportName();
    saveName.value = tr('{v0} (копия)', { v0: base });
  } else {
    saveName.value = defaultReportName();
  }
  saveOpen.value = true;
}

async function saveExistingDirectly(): Promise<void> {
  if (saving.value) return;
  if (renamingTitle.value && renameDraft.value.trim()) {
    editingReportName.value = renameDraft.value.trim();
    cancelTitleRename();
  }
  const id = editingReportId.value;
  const name = editingReportName.value.trim();
  if (id == null || !name) {
    openSave(id != null ? 'update' : 'create');
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const updated = await updateSavedReport(id, name, apiConfig(config.value));
    editingReportName.value = updated.name ?? name;
    markClean();
    toast.success(tr('Отчёт обновлён'));
    emit('saved');
  } catch (e) {
    const message = e instanceof Error ? e.message : tr('Не удалось сохранить отчёт');
    error.value = message;
    toast.error(message);
  } finally {
    saving.value = false;
  }
}

function defaultReportName(): string {
  const breakdown = isPivot.value
    ? `${dimensionLabel.value} × ${columnsTitle.value.toLowerCase()}`
    : dimensionLabel.value;
  const parts = [objectTypeLabel.value, breakdown, metricLabel.value];
  return parts.filter(Boolean).join(' · ');
}

async function confirmSave(): Promise<void> {
  // Enter в поле имени вызывал сохранение мимо заблокированной кнопки: два
  // быстрых нажатия проходили проверку имени на сервере одновременно и
  // заводили два одинаковых отчёта (жучок №141).
  if (saving.value) return;
  const name = saveName.value.trim();
  if (!name) {
    saveError.value = tr('Введите название отчёта.');
    return;
  }
  saving.value = true;
  saveError.value = '';
  try {
    if (saveMode.value === 'update' && editingReportId.value != null) {
      const updated = await updateSavedReport(editingReportId.value, name, apiConfig(config.value));
      editingReportName.value = updated.name ?? name;
      toast.success(tr('Отчёт обновлён'));
    } else {
      await api.saveReport(name, apiConfig(config.value));
      toast.success(saveMode.value === 'copy' ? tr('Копия отчёта сохранена') : tr('Отчёт сохранён'));
    }
    markClean();
    saveOpen.value = false;
    emit('saved');
  } catch (e) {
    saveError.value = e instanceof Error ? e.message : tr('Не удалось сохранить отчёт');
  } finally {
    saving.value = false;
  }
}

// ===== подписи для сводки/имени =====
const objectTypeLabel = computed<string>(() => {
  if (config.value.objectTypeKey === null) return tr('Все типы');
  return objectTypes.value.find((t) => t.key === config.value.objectTypeKey)?.name ?? '—';
});

const DIMENSION_LABELS: Record<ReportDimensionKind, string> = {
  status: tr('по статусу'),
  assignee: tr('по исполнителю'),
  object_type: tr('по типу объекта'),
  field: tr('по полю'),
  date: tr('по датам'),
};
const dimensionLabel = computed<string>(() => {
  const kind = config.value.dimension.kind;
  if (kind === 'field') {
    const fk = config.value.dimension.fieldKey;
    const name = fields.value.find((f) => f.key === fk)?.name;
    return name ? tr('по полю «{v0}»', { v0: name }) : tr('по полю');
  }
  if (kind === 'date') {
    const g = config.value.dimension.dateGranularity ?? 'month';
    const map: Record<ReportDateGranularity, string> = { day: tr('по дням'), week: tr('по неделям'), month: tr('по месяцам') };
    return map[g];
  }
  return DIMENSION_LABELS[kind];
});
// Короткие подписи для шапки сводной («по статусу» в заголовке колонки не годится).
const DIMENSION_SHORT: Record<ReportDimensionKind, string> = {
  status: tr('Статус'),
  assignee: tr('Исполнитель'),
  object_type: tr('Тип объекта'),
  field: tr('Поле'),
  date: tr('Период'),
};
const GRANULARITY_SHORT: Record<ReportDateGranularity, string> = {
  day: tr('День'),
  week: tr('Неделя'),
  month: tr('Месяц'),
};
function shortDimensionLabel(dim: ReportDimension | null | undefined): string {
  if (!dim) return '—';
  if (dim.kind === 'field') {
    const name = fields.value.find((f) => f.key === dim.fieldKey)?.name;
    return name ? tr('Поле «{v0}»', { v0: name }) : tr('Поле');
  }
  if (dim.kind === 'date') return GRANULARITY_SHORT[dim.dateGranularity ?? 'month'];
  return DIMENSION_SHORT[dim.kind];
}
const rowsTitle = computed<string>(() => shortDimensionLabel(config.value.dimension));
const columnsTitle = computed<string>(() => shortDimensionLabel(config.value.dimension2));

const METRIC_PREFIX: Record<ReportMetricKind, string> = {
  count: tr('количество'),
  sum: tr('сумма'),
  avg: tr('среднее'),
  min: tr('минимум'),
  max: tr('максимум'),
};
const metricLabel = computed<string>(() => {
  if (linkedMetric.value) return linkedMetric.value.name;
  const kind = config.value.metric.kind;
  if (kind === 'count') return METRIC_PREFIX.count;
  const fk = config.value.metric.fieldKey;
  const name = numericFields.value.find((f) => f.key === fk)?.name ?? '';
  return `${METRIC_PREFIX[kind]} ${name}`.trim();
});

const NF = { format: (v: number) => formatNumber(v, { maximumFractionDigits: 2 }) };
const totalFmt = computed<string>(() => (result.value ? NF.format(result.value.total) : '—'));

// Плоский отчёт показывает не больше полусотни строк. Молчать об обрезке нельзя:
// на графике будет часть разреза, и человек решит, что это весь разрез.
const flatTruncation = computed<string>(() => {
  const res = result.value;
  if (!res || res.pivot || !res.truncated || res.groupCount == null) return '';
  return tr('Показаны {v0} из {v1} — сузьте выборку, чтобы увидеть остальные. ', { v0: res.rows.length, v1: res.groupCount })
    + tr('Итог посчитан по всем данным, а не только по показанным.');
});
</script>

<template>
  <div class="mx-auto max-w-6xl">
    <!-- Заголовок -->
    <header class="mb-3 flex items-center gap-3">
      <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
        <Hammer class="size-5" />
      </span>
      <div class="min-w-0 flex-1">
        <form
          v-if="isEditingExisting && renamingTitle"
          ref="renameFormRef"
          class="flex flex-wrap items-center gap-1.5"
          @submit.prevent="confirmTitleRename"
        >
          <Input
            v-model="renameDraft"
            data-test="rename-report-input"
            class="h-8 w-64 max-w-full text-sm font-medium"
            maxlength="120"
            :aria-label="tr('Название отчёта')"
            :placeholder="tr('Название отчёта')"
            :disabled="renameBusy"
            @keydown.esc.prevent="cancelTitleRename"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            data-test="rename-report-confirm"
            :disabled="renameBusy"
          >
            <Loader2 v-if="renameBusy" class="size-3.5 animate-spin" />
            <Check v-else class="size-3.5" /> {{ tr('Применить') }} </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-test="rename-report-cancel"
            :disabled="renameBusy"
            @click="cancelTitleRename"
          > {{ tr('Отмена') }} </Button>
          <p v-if="renameError" class="w-full text-xs text-destructive">{{ renameError }}</p>
        </form>
        <div v-else class="flex items-center gap-1.5">
          <h2 class="truncate text-lg font-semibold leading-tight text-foreground">
            {{ isEditingExisting && editingReportName ? editingReportName : tr('Конструктор отчёта') }}
          </h2>
          <Button
            v-if="isEditingExisting"
            type="button"
            variant="ghost"
            size="icon-xs"
            data-test="rename-report-btn"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :title="tr('Переименовать отчёт')"
            :aria-label="tr('Переименовать отчёт')"
            @click="startTitleRename"
          >
            <Pencil class="size-3.5" />
          </Button>
        </div>
        <p class="text-xs text-muted-foreground">
          {{ isEditingExisting ? tr('Редактирование сохранённого отчёта') : tr('Соберите аналитику по любому типу, измерению и метрике') }}
        </p>
      </div>
      <Button variant="ghost" size="sm" class="shrink-0" @click="closeBuilder">
        <X class="size-4" /> {{ tr('Закрыть') }} </Button>
    </header>

    <div class="grid gap-4 lg:grid-cols-[21rem_1fr]">
      <!-- ===== Левая панель: конфигуратор ===== -->
      <aside class="space-y-3 rounded-card border border-border bg-card p-4 shadow-card">
        <div class="space-y-1.5">
          <Label for="report-period" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Период создания записей') }} </Label>
          <Select v-model="selectedPeriod">
            <SelectTrigger id="report-period" class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{{ tr('Всё время') }}</SelectItem>
              <SelectItem value="today">{{ tr('Сегодня') }}</SelectItem>
              <SelectItem value="week">{{ tr('Эта неделя') }}</SelectItem>
              <SelectItem value="month">{{ tr('Этот месяц') }}</SelectItem>
              <SelectItem value="quarter">{{ tr('Этот квартал') }}</SelectItem>
              <SelectItem value="custom">{{ tr('Выбрать даты') }}</SelectItem>
            </SelectContent>
          </Select>
          <div v-if="selectedPeriod === 'custom'" class="grid grid-cols-2 gap-2">
            <label class="text-xs">{{ tr('С') }} <Input type="date" :model-value="config.period?.from ?? ''" @update:model-value="setPeriodField('from', String($event))" /></label>
            <label class="text-xs">{{ tr('По') }} <Input type="date" :model-value="config.period?.to ?? ''" @update:model-value="setPeriodField('to', String($event))" /></label>
          </div>
          <div v-if="selectedPeriod !== 'all'" class="flex items-center gap-1.5 text-xs">
            <Checkbox
              id="report-period-compare"
              data-test="report-period-compare"
              :model-value="Boolean(config.period?.compare)"
              @update:model-value="toggleComparison"
            />
            <Label for="report-period-compare" class="cursor-pointer text-xs font-normal text-foreground"> {{ tr('Сравнить с предыдущим периодом') }} </Label>
          </div>
          <p class="text-xs leading-snug text-muted-foreground">{{ tr('По дате создания, в часовом поясе организации. Период сохраняется вместе с отчётом.') }}</p>
        </div>
        <!-- Тип объекта -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Тип объекта') }}</Label>
          <Select v-model="objectTypeValue" :disabled="typesLoading">
            <SelectTrigger class="w-full"><SelectValue :placeholder="tr('Выберите тип…')" /></SelectTrigger>
            <SelectContent>
              <SelectItem v-if="allowAllTypes" value="all">{{ tr('Все типы') }}</SelectItem>
              <SelectItem v-for="t in objectTypes" :key="t.key" :value="t.key">{{ t.name }}</SelectItem>
            </SelectContent>
          </Select>
          <p v-if="!allowAllTypes" class="text-xs leading-snug text-muted-foreground"> {{ tr('«Все типы» доступно только при измерении «Тип объекта».') }} </p>
        </div>

        <!-- Измерение -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Измерение (группировка)') }}</Label>
          <Select v-model="dimensionKind">
            <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="status">{{ tr('Статус') }}</SelectItem>
              <SelectItem value="assignee">{{ tr('Исполнитель') }}</SelectItem>
              <SelectItem value="object_type">{{ tr('Тип объекта') }}</SelectItem>
              <SelectItem value="field">{{ tr('Поле…') }}</SelectItem>
              <SelectItem value="date">{{ tr('По датам') }}</SelectItem>
            </SelectContent>
          </Select>

          <!-- доп. select для «Поле» -->
          <Select v-if="config.dimension.kind === 'field'" v-model="dimensionFieldKey">
            <SelectTrigger class="w-full">
              <SelectValue :placeholder="fields.length ? tr('Выберите поле…') : tr('Нет полей')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="f in fields" :key="f.key" :value="f.key">{{ f.name }}</SelectItem>
            </SelectContent>
          </Select>

          <!-- доп. select для «По датам» -->
          <Select v-if="config.dimension.kind === 'date'" v-model="dateGranularity">
            <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="day">{{ tr('По дням') }}</SelectItem>
              <SelectItem value="week">{{ tr('По неделям') }}</SelectItem>
              <SelectItem value="month">{{ tr('По месяцам') }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <!-- Колонки (второе измерение) -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Колонки (сводная)') }} </Label>
          <Select v-model="dimension2Kind">
            <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{{ tr('Без разбивки') }}</SelectItem>
              <SelectItem v-for="o in dimension2Options" :key="o.value" :value="o.value">
                {{ o.label }}
              </SelectItem>
            </SelectContent>
          </Select>

          <Select v-if="config.dimension2?.kind === 'field'" v-model="dimension2FieldKey">
            <SelectTrigger class="w-full">
              <SelectValue :placeholder="columnFields.length ? tr('Выберите поле…') : tr('Нет полей')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="f in columnFields" :key="f.key" :value="f.key">{{ f.name }}</SelectItem>
            </SelectContent>
          </Select>

          <Select v-if="config.dimension2?.kind === 'date'" v-model="dateGranularity2">
            <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="day">{{ tr('По дням') }}</SelectItem>
              <SelectItem value="week">{{ tr('По неделям') }}</SelectItem>
              <SelectItem value="month">{{ tr('По месяцам') }}</SelectItem>
            </SelectContent>
          </Select>

          <p v-if="!isPivot" class="text-xs leading-snug text-muted-foreground"> {{ tr('Добавьте вторую ось — получится сводная таблица с итогами по строкам и колонкам.') }} </p>
        </div>

        <!-- Метрика -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Метрика') }}</Label>
          <Select v-model="metricKind">
            <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem
                v-for="m in applicableMetrics"
                :key="m.id"
                :value="`saved:${m.id}`"
              >
                <span class="inline-flex items-center gap-1.5">
                  <Star class="size-3.5 shrink-0 text-[var(--tone-warning-fg)]" aria-hidden="true" />
                  <span>{{ m.name }}</span>
                </span>
              </SelectItem>
              <SelectItem value="count">{{ tr('Количество') }}</SelectItem>
              <SelectItem value="sum">{{ tr('Сумма поля…') }}</SelectItem>
              <SelectItem value="avg">{{ tr('Среднее поля…') }}</SelectItem>
              <SelectItem value="min">{{ tr('Минимум поля…') }}</SelectItem>
              <SelectItem value="max">{{ tr('Максимум поля…') }}</SelectItem>
            </SelectContent>
          </Select>

          <Select v-if="needsMetricField" v-model="metricFieldKey">
            <SelectTrigger class="w-full">
              <SelectValue :placeholder="numericFields.length ? tr('Числовое поле…') : tr('Нет полей')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="f in numericFields" :key="f.key" :value="f.key">{{ f.name }}</SelectItem>
            </SelectContent>
          </Select>

          <p v-if="linkedMetric" class="text-xs leading-snug text-muted-foreground"> {{ tr('Определение берётся из справочника метрик. Собственный фильтр метрики применяется дополнительно к фильтру отчёта — правка метрики дойдёт до всех отчётов, которые на неё ссылаются.') }} </p>

          <Button
            v-else-if="canEditMetrics"
            type="button"
            variant="outline"
            size="sm"
            class="w-full border-dashed text-xs text-muted-foreground hover:text-foreground"
            :title="tr('Сохранить текущий агрегат и фильтр как переиспользуемую метрику')"
            @click="openMetricSave"
          >
            <Bookmark class="size-3.5" /> {{ tr('Сохранить как метрику') }} </Button>

          <p v-if="metricsError" class="text-xs leading-snug text-destructive">{{ metricsError }}</p>
        </div>

        <!-- Вычисляемые колонки (только для сводной: формулы ссылаются на c1…cN) -->
        <div v-if="isPivot" class="space-y-2 border-t border-border pt-3">
          <div class="flex items-center gap-2">
            <FunctionSquare class="size-4 shrink-0 text-muted-foreground" />
            <Label class="flex-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Вычисляемые колонки') }} </Label>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              :disabled="formulas.length >= MAX_FORMULA_COLUMNS"
              :title="tr('Добавить колонку')"
              :aria-label="tr('Добавить колонку')"
              @click="addFormula"
            >
              <Plus class="size-4" />
            </Button>
          </div>

          <div v-for="(f, i) in formulas" :key="i" class="space-y-1 rounded-lg border border-border p-2">
            <div class="flex items-center gap-1.5">
              <Input
                :model-value="f.name"
                class="h-8 flex-1 text-sm"
                :placeholder="tr('Название')"
                @update:model-value="(v) => patchFormula(i, { name: String(v) })"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="shrink-0 text-muted-foreground hover:text-destructive"
                :title="tr('Удалить колонку')"
                :aria-label="tr('Удалить колонку')"
                @click="removeFormula(i)"
              >
                <Trash2 class="size-3.5" />
              </Button>
            </div>
            <Input
              :model-value="f.expr"
              class="h-8 font-mono text-xs"
              :placeholder="tr('например: total / grand * 100')"
              @update:model-value="(v) => patchFormula(i, { expr: String(v) })"
            />
            <p v-if="formulaError(i)" class="text-xs leading-snug text-destructive">
              {{ formulaError(i) }}
            </p>
          </div>

          <details class="text-xs text-muted-foreground">
            <summary class="cursor-pointer select-none">{{ tr('Какие имена доступны') }}</summary>
            <ul class="mt-1 space-y-0.5 pl-3">
              <li v-for="(l, i) in formulaLegend" :key="i" class="font-mono">{{ l }}</li>
            </ul>
            <p class="mt-1 leading-snug"> {{ tr('Функции: IF, ROUND, MIN, MAX, ABS, COALESCE и другие — те же, что в вычисляемых полях записи.') }} </p>
          </details>
        </div>

        <!-- Фильтр (применяется до агрегации) -->
        <div class="border-t border-border pt-3">
          <FilterEditor v-model="filterModel" :fields="fields" />
        </div>

        <!-- Тип графика -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ tr('Тип графика') }}</Label>
          <div class="grid grid-cols-4 gap-1.5">
            <Button
              v-for="opt in CHART_OPTIONS"
              :key="opt.value"
              type="button"
              variant="outline"
              :selected="config.chartType === opt.value"
              :aria-pressed="config.chartType === opt.value"
              :title="opt.label"
              class="h-auto flex-col gap-1 px-1 py-2 text-xs"
              @click="setChartType(opt.value)"
            >
              <component :is="opt.icon" class="size-4" />
              {{ opt.label }}
            </Button>
          </div>
          <p v-if="isPivot && config.chartType !== 'table'" class="text-xs leading-snug text-muted-foreground"> {{ tr('График по двум осям не строится — здесь показаны итоги по строкам. Полную сводную видно на «Таблице».') }} </p>
        </div>

        <!-- Действия -->
        <div class="grid grid-cols-2 gap-2 border-t border-border pt-3">
          <Button size="sm" class="px-2.5" :disabled="running" @click="runPreview">
            <Loader2 v-if="running" class="size-4 animate-spin" />
            <Hammer v-else class="size-4" /> {{ tr('Построить') }} </Button>
          <Button
            v-if="isEditingExisting"
            variant="outline"
            size="sm"
            class="px-2.5"
            data-test="save-report-btn"
            :disabled="!result || running || saving"
            @click="saveExistingDirectly"
          >
            <Loader2 v-if="saving" class="size-4 animate-spin" />
            <Save v-else class="size-4" /> {{ tr('Сохранить') }} </Button>
          <Button
            v-else
            variant="outline"
            size="sm"
            class="px-2.5"
            data-test="save-report-btn"
            :disabled="!result || running || saving"
            @click="openSave('create')"
          >
            <Save class="size-4" /> {{ tr('Сохранить отчёт') }} </Button>
          <Button variant="outline" size="sm" class="px-2.5" :disabled="!result || running || exporting" @click="exportCsv">
            <Loader2 v-if="exporting" class="size-4 animate-spin" />
            <Download v-else class="size-4" /> {{ tr('Скачать CSV') }} </Button>
          <Button variant="outline" size="sm" class="px-2.5" :disabled="!result || running" @click="printReport">
            <Printer class="size-4" /> {{ tr('Печать / PDF') }} </Button>
          <Button
            v-if="isEditingExisting"
            variant="outline"
            size="sm"
            class="col-span-2"
            data-test="save-report-copy-btn"
            :disabled="!result || running || saving"
            @click="openSave('copy')"
          >
            <Copy class="size-4" /> {{ tr('Сохранить как копию') }} </Button>
        </div>
      </aside>

      <!-- ===== Правая панель: предпросмотр ===== -->
      <section class="min-w-0 space-y-4">
        <!-- сводка -->
        <div class="flex flex-wrap items-center gap-3 rounded-card border border-border bg-card p-4 shadow-card">
          <span class="grid size-11 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Sigma class="size-5" />
          </span>
          <div class="min-w-0">
            <div class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <!-- у сохранённой метрики показываем её имя: серверная подпись
                   говорит про агрегат («Количество»), а человек выбирал метрику -->
              {{ linkedMetric ? metricLabel : (result?.metricLabel || metricLabel) }}
            </div>
            <div class="text-2xl font-bold leading-none tabular-nums text-foreground">{{ totalFmt }}</div>
          </div>
          <div class="ml-auto flex items-center gap-2 text-right text-xs text-muted-foreground">
            <span class="rounded-md bg-muted px-2 py-1 font-medium text-foreground">{{ objectTypeLabel }}</span>
            <span class="hidden sm:inline">·</span>
            <span class="hidden sm:inline">{{ dimensionLabel }}</span>
            <span v-if="isPivot" class="hidden items-center gap-1 sm:inline-flex">
              <Grid2x2 class="size-3.5" />
              × {{ columnsTitle.toLowerCase() }}
            </span>
            <Loader2 v-if="running" class="size-4 animate-spin text-primary" />
          </div>
        </div>

        <div v-if="comparison && previousResult" class="rounded-card border border-border bg-card p-3 text-sm tabular-nums" data-test="report-comparison"> {{ tr('Предыдущий период:') }} <strong class="tabular-nums">{{ NF.format(previousResult.total) }}</strong> {{ tr('· Изменение:') }} <strong class="tabular-nums">{{ comparison.delta > 0 ? '+' : '' }}{{ NF.format(comparison.delta) }}</strong>
          <span v-if="comparison.percent != null" class="tabular-nums"> ({{ comparison.percent > 0 ? '+' : '' }}{{ comparison.percent.toFixed(1) }}%)</span>
          <span v-else> {{ tr('· процент не рассчитывается при нулевой базе') }}</span>
        </div>
        <p v-if="previousError" role="alert" class="text-sm text-destructive">{{ tr('Сравнение недоступно:') }} {{ previousError }}</p>
        <!-- ошибка -->
        <div
          v-if="error"
          class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          <AlertTriangle class="mt-0.5 size-4 shrink-0" />
          <span>{{ error }}</span>
        </div>

        <!-- обрезка строк плоского отчёта (у сводной — своя подпись в ReportGrid) -->
        <p
          v-if="flatTruncation"
          class="flex items-start gap-1.5 text-xs text-muted-foreground"
        >
          <AlertTriangle class="mt-0.5 size-3.5 shrink-0" />
          <span>{{ flatTruncation }}</span>
        </p>

        <!-- график -->
        <div ref="chartWrap" class="rounded-card border border-border bg-card p-5 shadow-card">
          <div
            v-if="running && !result"
            class="grid place-items-center py-16 text-sm text-muted-foreground"
          >
            <Loader2 class="mb-2 size-6 animate-spin text-primary" /> {{ tr('Строим отчёт…') }} </div>
          <ReportGrid
            v-else-if="result?.pivot && config.chartType === 'table'"
            :pivot="result.pivot"
            :metric-label="result.metricLabel"
            :rows-title="rowsTitle"
            :columns-title="columnsTitle"
            :formulas="formulaResults"
            @drill="onDrill"
          />
          <ReportChart
            v-else-if="result"
            :rows="result.rows"
            :type="config.chartType"
            :metric-label="result.metricLabel"
            :total="result.total"
            :agg="effectiveMetricKind"
            :rows-title="rowsTitle"
            drillable
            @drill="onDrill"
          />
          <div v-else class="py-16 text-center text-sm text-muted-foreground"> {{ tr('Нажмите «Построить», чтобы увидеть предпросмотр.') }} </div>
        </div>
      </section>
    </div>

    <!-- ===== Сохранение метрики в справочник ===== -->
    <Dialog v-model:open="metricSaveOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ tr('Сохранить метрику') }}</DialogTitle>
          <DialogDescription> {{ tr('Агрегат и текущий фильтр станут переиспользуемой метрикой: другие отчёты смогут сослаться на неё вместо повторения условий вручную.') }} </DialogDescription>
        </DialogHeader>
        <div class="space-y-2 py-1">
          <Label for="metric-name" class="text-xs font-medium text-muted-foreground">{{ tr('Название') }}</Label>
          <Input
            id="metric-name"
            v-model="metricSaveName"
            :placeholder="tr('Например: Сумма выигранных сделок')"
            @keydown.enter.prevent="confirmMetricSave"
          />
          <p class="text-xs leading-snug text-muted-foreground"> {{ tr('Применимость:') }} {{ objectTypeLabel }}{{ tr('. Условие отчёта переедет в метрику.') }} </p>
          <p v-if="metricSaveError" class="text-xs text-destructive">{{ metricSaveError }}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" :disabled="metricSaving" @click="metricSaveOpen = false">{{ tr('Отмена') }}</Button>
          <Button :disabled="metricSaving" @click="confirmMetricSave">
            <Loader2 v-if="metricSaving" class="size-4 animate-spin" />
            <Bookmark v-else class="size-4" /> {{ tr('Сохранить') }} </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- ===== Записи под ячейкой сводной ===== -->
    <ReportDrillDialog
      v-model:open="drillOpen"
      :config="apiConfig(config)"
      :request="drillRequest"
      @open-record="(id) => emit('open-record', id)"
    />

    <!-- ===== Диалог сохранения ===== -->
    <Dialog v-model:open="saveOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {{ saveMode === 'copy' ? tr('Сохранить как копию') : saveMode === 'update' ? tr('Обновить отчёт') : tr('Сохранить отчёт') }}
          </DialogTitle>
          <DialogDescription>
            {{ saveMode === 'copy'
              ? tr('Создастся новый сохранённый отчёт, исходный останется без изменений.')
              : tr('Дайте отчёту понятное название — оно появится в списке.') }}
          </DialogDescription>
        </DialogHeader>
        <div class="space-y-2 py-1">
          <Label for="report-name" class="text-xs font-medium text-muted-foreground">{{ tr('Название') }}</Label>
          <Input
            id="report-name"
            v-model="saveName"
            :placeholder="tr('Например: Сделки по статусу')"
            @keydown.enter.prevent="confirmSave"
          />
          <p v-if="saveError" class="text-xs text-destructive">{{ saveError }}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" :disabled="saving" @click="saveOpen = false">{{ tr('Отмена') }}</Button>
          <Button :disabled="saving" @click="confirmSave">
            <Loader2 v-if="saving" class="size-4 animate-spin" />
            <Save v-else class="size-4" /> {{ tr('Сохранить') }} </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
