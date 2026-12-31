<script setup lang="ts">
/**
 * Вход в Документооборот по согласованному макету v4: вкладки сверху, цифры
 * под вкладкой, поиск с чипами, фильтры по кнопке, строка сохранённых видов,
 * таблица или карта, итоги внизу. Данные — живые: сделки и договоры ERP,
 * счета и оплаты из 1С, адреса клиентов из DaData.
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { invoiceDueNote, isValidTimezone, type DocumentWorkflowKind, type WorkflowHomeQuery } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { RefreshCw, Search, SlidersHorizontal, X } from '@/components/icons';
import { confirmAction } from '@/lib/action-help';
import { currentUser } from '../auth';
import { workflowApi } from './api';
import { dateLabel, errorText } from './format';
import { onecErrorText } from './freshness';
import { useOnecStatus } from './use-onec-status';
import {
  FILTER_KEYS, TAB_FILTERS, currencyOf, isOrphanInvoice, localToday, plural,
  type CaseRow, type FilterKey, type Filters, type HomeRow, type HomeTab, type InvoiceRow, type PayState, type TodayGroup, type TodayItem,
} from './home-model';
import OnecLinkDialog from './OnecLinkDialog.vue';
import OrphanClientsBar from './OrphanClientsBar.vue';
import OnecPartiesDialog from './OnecPartiesDialog.vue';
import InnDuplicatesDialog from './InnDuplicatesDialog.vue';
import { t, tp, intlLocale } from '@/i18n';
const ReceivablesReport = defineAsyncComponent(() => import('../crm/ReceivablesReport.vue'));
import OnecReconciliationDialog from './OnecReconciliationDialog.vue';
import {
  BUILT_IN_VIEWS, COLUMNS, DEFAULT_DIR, DEFAULT_SORT, FILTER_LABELS,
  CLOSED_HINT, MIXED_CASE_NOUNS, PAY_LABELS, PAY_TONE, TAB_LABELS, amount, clientDebtHint, debtLabel, legacyLabel, rowLabel, suggestion, totalLabel, filterValueLabel, groupValue, initials, loadViews,
  payDueNote, reconcileHint, footCountLabel, groupsFor, sameFilters, shortDate, storeViews, titleAddsInfo, type Column, type SavedView,
} from './home-view';
import { type Kpi, type KpiAct } from './home-kpis';
import { NO_CITY, hasMultipleCurrencies, layoutMap, type MapCity } from './home-map';
import { useWorkflowPages } from './use-workflow-pages';
import './home.css';

const props = defineProps<{ canSeeAll: boolean; timeZone: string; version: string }>();
const emit = defineEmits<{ 'open-case': [id: number, selection: WorkflowHomeQuery | null, context: string]; 'open-record': [id: number]; create: [kind: DocumentWorkflowKind]; 'open-registry': [] }>();

const paging = useWorkflowPages((request, signal) => workflowApi.query(request, signal));
const { page, loading, loadingMore, error: loadError, notice } = paging;
const rows = page;
const today = ref(localToday(new Date(), props.timeZone));
const me = computed(() => currentUser.value?.id ?? null);
const viewerIdentity = computed(() => `${currentUser.value?.id ?? ''}:${currentUser.value?.role ?? ''}`);
const onec = useOnecStatus(() => { void load(); });
/** Договор 1С счёта, который привязывают из списка «Счета»; окно «Завести клиентов из 1С». */
const linkRow = ref<InvoiceRow | null>(null);
const partiesOpen = ref(false);
const duplicatesOpen = ref(false);
const reconciliationOpen = ref(false);

type TableKind = 'case' | 'invoices' | 'clients';
const tab = ref<HomeTab>(readPref<HomeTab>('tab', 'deal', ['deal', 'invoices', 'clients', 'today']));
// Как в макете: список открывается видом «Все», без скрытых условий.
const filters = ref<Filters>({});
const query = ref('');
const view = ref<'table' | 'map'>('table');
const sort = ref<Record<TableKind, { key: string; dir: 1 | -1 }>>({ case: { ...DEFAULT_SORT }, invoices: { ...DEFAULT_SORT }, clients: { ...DEFAULT_SORT } });
const groupKey = ref('');
const dense = ref(readPref<string>('dense', '', ['', '1']) === '1');
const hiddenCols = ref<Set<string>>(new Set(readPref('cols', '', null).split(',').filter(Boolean)));
const filtersOpen = ref(false);
const viewOpen = ref(false);
const sourceOpen = ref(false);
const createOpen = ref(false);
const searchFocused = ref(false);
/** После Enter подсказка прячется, пока человек не начнёт печатать снова. */
const suggestOpen = ref(false);
const views = ref<SavedView[]>(loadViews());
const naming = ref(false);
const viewName = ref('');
const toast = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
const nameInput = ref<HTMLInputElement | null>(null);
const tableBody = ref<HTMLElement | null>(null);
const root = ref<HTMLElement | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
let exportController: AbortController | null = null;
const exportBusy = ref(false);

function readPref<T extends string>(key: string, fallback: T, allowed: readonly string[] | null): T {
  try {
    const value = localStorage.getItem(`avateam.docflow.${key}`);
    return value != null && (!allowed || allowed.includes(value)) ? value as T : fallback;
  } catch { return fallback; }
}
function writePref(key: string, value: string): void {
  try { localStorage.setItem(`avateam.docflow.${key}`, value); } catch { /* только удобство */ }
}

async function load(): Promise<void> {
  clearTimeout(reloadTimer);
  today.value = localToday(new Date(), props.timeZone);
  await paging.load(queryRequest.value);
}
defineExpose({ reload: load });

/* ---------------- строки и фильтры ---------------- */

const tableKind = computed<TableKind>(() => tab.value === 'invoices' ? 'invoices' : tab.value === 'clients' ? 'clients' : 'case');
const allStages = computed(() => page.value?.dict.stages ?? []);
const stageName = (key: string) => allStages.value.find(stage => stage.key === key)?.name ?? key;
const parsed = computed(() => page.value?.parsed ?? null);
const visibleRows = computed(() => page.value?.rows ?? []);
const totalFound = computed(() => page.value?.total ?? 0);
const tabCounts = computed(() => page.value?.tabCounts ?? { deal: 0, invoices: 0, clients: 0, today: 0 });

const activeChips = computed(() => FILTER_KEYS.filter(key => filters.value[key] && TAB_FILTERS[tab.value].includes(key))
  .map(key => ({ key, label: t(FILTER_LABELS[key]), value: filterValueLabel(key, filters.value[key]!, stageName) })));
const pendingChips = computed(() => (parsed.value?.understood ?? []).filter(item => TAB_FILTERS[parsed.value?.tab ?? tab.value].includes(item.key))
  .map(item => ({ key: item.key, label: t(FILTER_LABELS[item.key]), value: filterValueLabel(item.key, item.value, stageName) })));
const filterCount = computed(() => activeChips.value.length);

function setFilter(key: FilterKey, value: string | null): void {
  const next = { ...filters.value };
  if (!value || next[key] === value) delete next[key]; else next[key] = value;
  // «Этап: в работе» и конкретный этап не спорят друг с другом: конкретный главнее.
  if (key === 'stage' && next.stage) delete next.life;
  filters.value = next;
}
function removeChip(key: FilterKey): void {
  const next = { ...filters.value };
  delete next[key];
  filters.value = next;
}
function resetFilters(): void { filters.value = {}; query.value = ''; }

/** Enter: понятое становится чипами, номер сделки открывает её. */
async function commitSearch(): Promise<void> {
  const submitted = query.value;
  if (!submitted.trim()) return;
  // Enter can beat the debounce. Only commit the interpretation of this exact text.
  await load();
  if (loadError.value || query.value !== submitted) return;
  const result = parsed.value;
  if (!result) return;
  if (result.openId != null) {
    const id = result.openId;
    query.value = '';
    openCase(id);
    return;
  }
  if (result.tab) tab.value = result.tab;
  filters.value = { ...filters.value, ...result.filters };
  query.value = '';
  suggestOpen.value = false;
}
function onSearchKey(event: KeyboardEvent): void {
  if (event.key === 'Enter') { event.preventDefault(); void commitSearch(); }
  else if (event.key === 'Escape') { query.value = ''; suggestOpen.value = false; searchInput.value?.blur(); }
  else if (event.key === 'Backspace' && !query.value && activeChips.value.length) {
    removeChip(activeChips.value[activeChips.value.length - 1]!.key);
  } else if (event.key === 'ArrowDown' && view.value === 'table') {
    event.preventDefault();
    suggestOpen.value = false;
    focusRow(0);
  }
}
async function useExample(text: string): Promise<void> {
  query.value = text;
  await nextTick();
  await commitSearch();
}
const EXAMPLES = computed<Array<[string, string]>>(() => [
  [t('якутск просрочка'), t('город и оплата')], [t('поставки больше 500 тыс'), t('тип и сумма')],
  [t('мои срок на этой неделе'), t('менеджер и период')], [t('срок в ноябре'), t('месяц оплаты')],
  [t('счёт 451'), t('номер счёта')], ['1435123456', t('ИНН клиента')],
]);
const suggestRows = computed(() => parsed.value && tab.value !== 'today' ? visibleSorted.value.slice(0, 4) : []);

/* ---------------- счётчики в панели фильтров ---------------- */

const facets = computed(() => filtersOpen.value ? page.value?.facets ?? [] : []);
const minInput = computed({
  get: () => filters.value.min ? String(Number(filters.value.min) / 1000) : '',
  set: (value: string) => setAmount('min', value),
});
const maxInput = computed({
  get: () => filters.value.max ? String(Number(filters.value.max) / 1000) : '',
  set: (value: string) => setAmount('max', value),
});
function setAmount(key: 'min' | 'max', value: string): void {
  const number = Number(value.replace(/\s/g, '').replace(',', '.'));
  const next = { ...filters.value };
  if (!value.trim() || !Number.isFinite(number) || number <= 0) delete next[key];
  else next[key] = String(Math.round(number * 1000));
  filters.value = next;
}

/* ---------------- сохранённые виды ---------------- */

const allViews = computed(() => [...BUILT_IN_VIEWS, ...views.value]);
const activeView = computed(() => allViews.value.find(item => sameFilters(item.filters, filters.value))?.id ?? null);
function applyView(item: SavedView): void {
  filters.value = { ...item.filters };
  query.value = '';
  if (item.sort) sort.value = { ...sort.value, case: { ...item.sort } };
}
function viewCount(item: SavedView): number | string { return page.value?.viewCounts[item.id] ?? '—'; }
function startNaming(): void {
  naming.value = true;
  void nextTick(() => nameInput.value?.focus());
}
function saveView(): void {
  const name = viewName.value.trim();
  if (!name) return;
  views.value = [...views.value, { id: `u${Date.now()}`, name, filters: { ...filters.value } }];
  storeViews(views.value);
  naming.value = false; viewName.value = '';
  flash(t('Вид «{v0}» сохранён и появился в строке «Виды»', { v0: name }));
}
async function deleteView(id: string): Promise<void> {
  const target = views.value.find(item => item.id === id);
  if (!target) return;
  const ok = await confirmAction(t('Удалить сохранённый вид «{v0}»?', { v0: target.name }), {
    effect: t('Вид «{v0}» исчезнет из строки видов и панели фильтров.', { v0: target.name }),
    scope: t('Только ваш сохранённый набор фильтров. Сделки, договоры и счета не затрагиваются.'),
    undo: t('Настройте фильтры заново и сохраните их как новый вид.'),
  }, { confirmLabel: t('Удалить'), destructive: true });
  if (!ok) return;
  views.value = views.value.filter(item => item.id !== id);
  storeViews(views.value);
}

/* ---------------- таблица ---------------- */

const columnSet = computed<Column[]>(() => COLUMNS[tableKind.value].filter(column => !hiddenCols.value.has(`${tableKind.value}:${column.key}`)));
const optionalColumns = computed(() => COLUMNS.case.filter(column => column.optional));
function toggleColumn(column: Column): void {
  const set = new Set(hiddenCols.value);
  const key = `case:${column.key}`;
  if (set.has(key)) set.delete(key); else set.add(key);
  hiddenCols.value = set;
  writePref('cols', [...set].join(','));
}
const currentSort = computed(() => sort.value[tableKind.value]);
function sortBy(key: string): void {
  const now = currentSort.value;
  sort.value = { ...sort.value, [tableKind.value]: now.key === key ? { key, dir: now.dir === 1 ? -1 : 1 } : { key, dir: DEFAULT_DIR[key] ?? 1 } };
}
function ariaSort(key: string): 'ascending' | 'descending' | 'none' {
  return currentSort.value.key === key ? (currentSort.value.dir === 1 ? 'ascending' : 'descending') : 'none';
}

function normalizeNouns(nouns: [string, string, string]): [string, string, string] {
  if (nouns[0] === MIXED_CASE_NOUNS[0] && nouns[1] === 'договоров и сделок') {
    return [nouns[0], t('договора и сделки'), nouns[2]];
  }
  return nouns;
}
const tabNouns = computed<[string, string, string]>(() => normalizeNouns(page.value?.tabNouns ?? MIXED_CASE_NOUNS));
const visibleSorted = computed<HomeRow[]>(() => (page.value?.rows ?? []).filter((row): row is HomeRow => 'type' in row));
const pageRows = visibleSorted;
function groupHeader(index: number): string | null {
  if (!groupKey.value) return null;
  const row = pageRows.value[index]!;
  const label = groupValue(row, groupKey.value);
  if (index > 0 && groupValue(pageRows.value[index - 1]!, groupKey.value) === label) return null;
  const group = page.value?.groups.find(item => item.key === label);
  return group ? t('{v0} · {v1} · сумма {v2}{v3}', { v0: label || '—', v1: plural(group.count, ...normalizeNouns(group.nouns)), v2: totalLabel(group, 'sum'), v3: debtLabel(group) }) : label;
}
function orphanHeader(index: number): string | null {
  if (groupKey.value || tab.value !== 'invoices') return null;
  const row = pageRows.value[index]!;
  if (!isOrphanInvoice(row) || (index > 0 && isOrphanInvoice(pageRows.value[index - 1]!))) return null;
  const group = page.value?.groups.find(item => item.key === 'Клиента нет в ERP');
  return group ? t('Клиента нет в ERP · {v0}{v1}', { v0: plural(group.count, ...normalizeNouns(group.nouns)), v1: debtLabel(group) }) : t('Клиента нет в ERP');
}
function orphanGroupStart(index: number): boolean {
  if (!groupKey.value) return orphanHeader(index) != null;
  return groupKey.value === 'erp' && groupHeader(index) != null && isOrphanInvoice(pageRows.value[index]!);
}
const orphans = computed(() => props.canSeeAll && (tab.value === 'invoices' || tab.value === 'clients') ? page.value?.orphanSummary ?? null : null);
async function showOrphans(): Promise<void> {
  tab.value = 'invoices';
  if (groupKey.value !== 'erp') groupKey.value = '';
  await nextTick();
  await load();
  if (loadError.value) return;
  let group = page.value?.groups.find(item => item.key === 'Клиента нет в ERP');
  if (!group) {
    resetFilters();
    await nextTick();
    await load();
    if (loadError.value) return;
    group = page.value?.groups.find(item => item.key === 'Клиента нет в ERP');
  }
  if (!group) { flash(t('Счетов клиентов, которых нет в ERP, в списке нет')); return; }
  if (group.startIndex >= pageRows.value.length) await paging.loadAt(group.startIndex);
  await nextTick();
  tableBody.value?.querySelector<HTMLElement>('[data-orphan-head]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
const footTotals = computed(() => page.value?.footTotals ?? { sum: 0, debt: 0 });
const noFilters = computed(() => !activeChips.value.length && !query.value.trim());
const tabTotal = computed(() => page.value?.unfilteredTotal ?? 0);
const footerCount = computed(() => {
  if (page.value && page.value.offset > 0) return t('показаны {v0}–{v1} из {v2} найденных', { v0: page.value.offset + 1, v1: page.value.offset + pageRows.value.length, v2: totalFound.value });
  return footCountLabel(pageRows.value.length, totalFound.value, tabTotal.value, tabNouns.value);
});
watch(tab, value => { writePref('tab', value); naming.value = false; });
watch(dense, value => writePref('dense', value ? '1' : ''));

const focusIndex = ref(-1);
function focusRow(index: number): void {
  const max = pageRows.value.length - 1;
  if (max < 0) return;
  focusIndex.value = Math.max(0, Math.min(max, index));
  void nextTick(() => tableBody.value?.querySelector<HTMLElement>(`[data-row="${focusIndex.value}"]`)?.focus());
}
function onRowKey(event: KeyboardEvent, index: number): void {
  if (event.key === 'ArrowDown') { event.preventDefault(); focusRow(index + 1); }
  else if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (index === 0) { focusIndex.value = -1; searchInput.value?.focus(); } else focusRow(index - 1);
  } else if (event.key === 'Home') { event.preventDefault(); focusRow(0); }
  else if (event.key === 'End') { event.preventDefault(); focusRow(pageRows.value.length - 1); }
  else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openRow(pageRows.value[index]); }
}

function viewDisplayName(item: SavedView): string {
  return item.builtIn ? t(item.name) : item.name;
}

/** Подпись для окна сделки: откуда пришли — имя вида или «Поиск». */
const listContext = computed(() => {
  const named = allViews.value.find(item => item.id === activeView.value);
  return named && !query.value ? viewDisplayName(named) : t('Выборка');
});
function openCase(id: number): void {
  emit('open-case', id, page.value ? { ...queryRequest.value, offset: 0, revision: page.value.revision } : null, listContext.value);
}
function openRow(row: HomeRow | undefined): void {
  if (!row) return;
  if (row.type === 'case') openCase(row.id);
  else if (row.type === 'invoice') {
    if (row.c) openCase(row.c.id);
    else if (row.party) emit('open-record', row.party.id);
    else flash(t('Счёт не связан ни со сделкой, ни с клиентом в ERP'));
  } else emit('open-record', row.party.id);
}
function openToday(item: TodayItem): void {
  if (item.caseId != null) openCase(item.caseId);
  else if (item.partyId != null) emit('open-record', item.partyId);
}

/* ---------------- цифры над таблицей ---------------- */

const kpis = computed<Kpi[]>(() => page.value?.kpis ?? []);
/** Чем «ждём» этой вкладки отличается от соседних (жучки №110, №144, №145). */
const debtBase = computed<string | null>(() => page.value?.debtBase ?? null);
function runKpi(act: KpiAct | undefined): void {
  if (!act) return;
  if (act.kind === 'filter') setFilter(act.key, act.value);
  else if (act.kind === 'tab') tab.value = act.tab;
  else if (act.kind === 'map') view.value = 'map';
  else if (act.kind === 'record') emit('open-record', act.id);
  else { sort.value = { ...sort.value, clients: { key: 'debt', dir: -1 } }; view.value = 'table'; }
}

/* ---------------- дела на сегодня ---------------- */

const TODAY_COLUMNS = computed<Array<[TodayGroup, string]>>(() => [
  ['overdue', t('Просрочена оплата')], ['soon', t('Срок оплаты в ближайшие 3 дня')], ['plan', t('Плановый срок прошёл')], ['call', t('Позвонить · просрочка больше 2 недель')],
]);
const todayColumns = computed(() => {
  const items = visibleRows.value.filter((row): row is TodayItem => 'group' in row);
  return TODAY_COLUMNS.value.map(([group, title]) => ({ group, title, count: page.value?.todayCounts[group] ?? 0, items: items.filter(item => item.group === group) }));
});

/* ---------------- карта ---------------- */

const mapCities = computed<MapCity[]>(() => view.value === 'map' && tab.value !== 'today' ? page.value?.cities ?? [] : []);
const mapLayout = computed(() => layoutMap(mapCities.value, 900, 560));
const mapNoun = tabNouns;
const mapByCount = computed(() => hasMultipleCurrencies(mapCities.value));
const PAY_COLOR: Record<PayState, string> = { written_off: 'off', overdue: 'bad', wait: 'pri', partial: 'pri', closed: 'off', unknown: 'off', none: 'off', paid: 'ok' };
function cityClick(city: MapCity): void {
  if (city.city === NO_CITY) return;
  setFilter('city', city.city);
}

/* ---------------- выгрузка ---------------- */

async function exportCsv(): Promise<void> {
  if (!page.value || exportBusy.value) return;
  exportBusy.value = true;
  exportController?.abort();
  const request = new AbortController(); exportController = request;
  const selection = { ...queryRequest.value, offset: 0, revision: page.value.revision, columns: columnSet.value.map(column => column.key) };
  try {
    const result = await workflowApi.export(selection, request.signal);
    if (request.signal.aborted) return;
    const blob = new Blob([result.csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = t('Документооборот, {v0}, {v1}.csv', { v0: t(TAB_LABELS.find(([key]) => key === selection.tab)?.[1] ?? ''), v1: selection.today });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    flash(t('Выгружено {v0}: с этими фильтрами и сортировкой', { v0: `${result.count} ${tp(result.count, ['строка', 'строки', 'строк'], ['row', 'rows'])}` }));
  } catch (caught) {
    if (request.signal.aborted || (caught as Error)?.name === 'AbortError') return;
    if (caught && typeof caught === 'object' && 'status' in caught && caught.status === 409) {
      await load();
      flash(loadError.value || t('Список изменился и обновлён. Повторите выгрузку.'));
    } else flash(errorText(caught));
  } finally { exportBusy.value = false; }
}

/* ---------------- 1С ---------------- */

const fresh = onec.freshness;
const srcLabel = computed(() => {
  const state = fresh.value;
  if (state.state === 'off') return onec.status.value ? t('1С не подключена') : t('1С');
  if (onec.busy.value || state.running) return t('1С · загружаем…');
  if (!state.successAt) return t('1С · ещё не загружалось');
  const day = (value: Date) => value.toLocaleDateString(intlLocale(), { timeZone: props.timeZone || undefined });
  const at = new Date(state.successAt);
  const when = day(at) === day(new Date()) ? timeOnly(state.successAt) : dateLabel(state.successAt, props.timeZone);
  return t('1С · {v0}{v1}', { v0: when, v1: state.state === 'late' ? t(' · опаздывает') : state.state === 'bad' && state.failed ? t(' · ошибка') : '' });
});
function timeOnly(value: string): string {
  return new Intl.DateTimeFormat(intlLocale(), { hour: '2-digit', minute: '2-digit', timeZone: props.timeZone || undefined }).format(new Date(value));
}
const srcTitle = computed(() => ({
  ok: t('Данные 1С свежие'), late: t('Загрузка из 1С опаздывает'), bad: fresh.value.failed ? t('Последняя загрузка из 1С не удалась') : t('Данных из 1С нет больше суток'), off: t('1С не подключена'),
})[fresh.value.state]);
const staleText = computed(() => {
  const state = fresh.value;
  if (state.state !== 'bad') return '';
  const status = onec.status.value;
  const reason = state.failed ? `${onecErrorText(status?.lastError)}${status?.lastErrorAt ? ` (${dateLabel(status.lastErrorAt, props.timeZone)})` : ''}` : t('Новых данных нет больше суток');
  return t('{v0}. Оплаты после {v1} не видны, долги на экране могут быть устаревшими.', { v0: reason, v1: state.successAt ? dateLabel(state.successAt, props.timeZone) : t('последней загрузки') });
});

/* ---------------- клавиши ---------------- */

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}
function onGlobalKey(event: KeyboardEvent): void {
  if (!root.value?.isConnected || root.value.offsetParent === null || event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
  if (((event.code === 'Slash' && !event.shiftKey) || event.key === '/') && !typing(event.target)) {
    event.preventDefault();
    searchInput.value?.focus();
  } else if ((event.code === 'KeyF' || event.key === 'f' || event.key === 'F' || event.key === 'а' || event.key === 'А') && !typing(event.target) && tab.value !== 'today') {
    event.preventDefault();
    filtersOpen.value = !filtersOpen.value;
  }
}
function moveTab(event: KeyboardEvent, index: number): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? TAB_LABELS.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + TAB_LABELS.length) % TAB_LABELS.length;
  tab.value = TAB_LABELS[next]![0];
  void nextTick(() => root.value?.querySelector<HTMLElement>(`#wh-tab-${tab.value}`)?.focus());
}
function onecDone(message: string): void { flash(message); void load(); }
function flash(text: string): void {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ''; }, 3600);
}
function create(kind: DocumentWorkflowKind): void { createOpen.value = false; emit('create', kind); }

const activeTimeZone = computed(() => (props.timeZone && isValidTimezone(props.timeZone) ? props.timeZone : undefined));
const queryRequest = computed<WorkflowHomeQuery>(() => ({
  scope: props.canSeeAll ? 'all' : 'mine', tab: tab.value,
  filters: { ...filters.value } as WorkflowHomeQuery['filters'], search: query.value,
  sort: { ...currentSort.value } as WorkflowHomeQuery['sort'], group: groupKey.value as WorkflowHomeQuery['group'],
  offset: 0, limit: 100, today: today.value,
  ...(activeTimeZone.value ? { timeZone: activeTimeZone.value } : {}),
  mode: view.value,
  viewFilters: allViews.value.slice(0, 50).map(item => ({ id: item.id, filters: item.filters as WorkflowHomeQuery['filters'] })),
}));
watch(activeTimeZone, zone => { today.value = localToday(new Date(), zone); });
watch([queryRequest, viewerIdentity], ([, nextViewer], [, prevViewer]) => {
  exportController?.abort();
  focusIndex.value = -1;
  paging.invalidate(nextViewer !== prevViewer);
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => { void load(); }, query.value ? 200 : 0);
});
onMounted(() => { void load(); document.addEventListener('keydown', onGlobalKey); });
onBeforeUnmount(() => { clearTimeout(reloadTimer); exportController?.abort(); clearTimeout(toastTimer); document.removeEventListener('keydown', onGlobalKey); });

/* ---------------- ячейки ---------------- */

function paidShare(row: CaseRow): number | null {
  if (row.currencies) return null;
  const base = row.c.amount ?? row.c.invoiced;
  if (!base || row.c.paid == null) return null;
  return Math.max(0, Math.min(1, row.c.paid / base));
}
function isMe(ids: number[]): boolean { return me.value != null && ids.includes(me.value); }
</script>

<template>
  <div ref="root" class="wh" :class="{ dense }">
    <div class="wh-top">
      <span class="wh-ttl">{{ t('Документооборот') }}</span>
      <div class="wh-tabs" role="tablist" :aria-label="t('Что показать')">
        <Button v-for="([key, label], index) in TAB_LABELS" :id="`wh-tab-${key}`" :key="key" role="tab" type="button" variant="ghost" size="sm"
          :aria-selected="tab === key" :tabindex="tab === key ? 0 : -1"
          class="-mb-px h-auto gap-1.5 rounded-none border-x-0 border-t-0 border-b-2 border-transparent px-2.5 py-2.5 text-[13px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          :class="tab === key ? 'border-primary font-semibold text-foreground' : ''"
          @click="tab = key" @keydown="moveTab($event, index)">
          {{ t(label) }}<span class="wh-count" :class="{ hot: key === 'today' && tabCounts.today }">{{ rows ? tabCounts[key] : '·' }}</span>
        </Button>
      </div>
      <div class="wh-right">
        <Button type="button" variant="outline" size="sm" @click="emit('open-registry')">{{ t('Реестр договоров') }}</Button>
        <ReceivablesReport @open-case="openCase" />
        <Popover v-model:open="sourceOpen">
          <PopoverTrigger as-child>
            <Button type="button" variant="outline" size="sm" class="rounded-full gap-2 px-3 tabular-nums"
              :class="fresh.state === 'late' ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-foreground' : fresh.state === 'bad' ? 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]' : ''"
              :aria-label="t('{v0}. Подробнее', { v0: srcTitle })">
              <span class="wh-dot" :class="[fresh.state, { pulse: onec.busy.value || fresh.running }]" aria-hidden="true" />{{ srcLabel }}<span class="font-normal text-muted-foreground" aria-hidden="true">▾</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" class="wh-pop w-[400px]">
            <h4 class="wh-pop-h">{{ t('Откуда данные и насколько они свежие') }}</h4>
            <div class="wh-src-list">
              <div class="wh-src-row">
                <span class="wh-dot" :class="fresh.state" aria-hidden="true" />
                <span><b>{{ t('1С: УНФ') }}</b><small>{{ t('договоры, счета, оплаты · раз в') }} {{ onec.status.value?.intervalMinutes ?? 60 }} {{ t('мин') }}</small></span>
                <span class="when" :class="fresh.state">{{ fresh.successAt ? dateLabel(fresh.successAt, timeZone) : onec.status.value?.configured ? t('ещё не было') : t('не подключена') }}</span>
              </div>
            </div>
            <dl v-if="onec.status.value?.configured" class="wh-src-rows">
              <div v-if="onec.status.value?.lastAttemptAt"><dt>{{ t('Последняя попытка') }}</dt><dd>{{ dateLabel(onec.status.value.lastAttemptAt, timeZone) }}</dd></div>
              <div v-if="fresh.nextAt"><dt>{{ t('Следующая') }}</dt><dd>{{ t('около') }} {{ timeOnly(fresh.nextAt) }}</dd></div>
              <div v-if="fresh.failed"><dt>{{ t('Ошибка') }}</dt><dd class="bad">{{ onecErrorText(onec.status.value?.lastError) }}<small>{{ onec.status.value?.lastError }}</small></dd></div>
              <div v-if="onec.status.value?.lastSync"><dt>{{ t('В ERP из 1С') }}</dt><dd>{{ plural(onec.status.value.lastSync.contracts, t('договор'), t('договора'), t('договоров')) }}, {{ plural(onec.status.value.lastSync.invoices, t('счёт'), t('счёта'), t('счетов')) }}{{ t(', по договорам ERP') }} {{ onec.status.value.lastSync.linkedInvoices }}</dd></div>
            </dl>
            <p v-else class="wh-muted">{{ t('Подключение к 1С задаётся на сервере. Без него счета и оплаты не подтягиваются.') }}</p>
            <p v-if="onec.loadError.value" class="bad wh-small">{{ onec.loadError.value }}</p>
            <p v-if="onec.importError.value" class="bad wh-small">{{ onec.importError.value }}</p>
            <div class="wh-legend"><span><i class="wh-dot ok" />{{ t('обновляется по расписанию') }}</span><span><i class="wh-dot late" />{{ t('опаздывает: пропущен запуск') }}</span><span><i class="wh-dot bad" />{{ t('ошибка или нет данных больше суток') }}</span><span><i class="wh-dot off" />{{ t('не подключено') }}</span></div>
            <div class="wh-src-foot">
              <span class="wh-muted">{{ canSeeAll ? t('Кнопки ниже видны только администраторам.') : '' }} {{ t('Документооборот') }} {{ version }}</span>
              <Button v-if="canSeeAll" type="button" variant="outline" size="sm" class="h-auto min-h-8 w-full min-w-0 whitespace-normal px-2.5 py-1.5 text-center" @click="sourceOpen = false; duplicatesOpen = true">{{ t('Дубли клиентов') }}</Button>
              <Button v-if="canSeeAll && onec.status.value?.configured" type="button" variant="outline" size="sm" class="h-auto min-h-8 w-full min-w-0 whitespace-normal px-2.5 py-1.5 text-center" @click="sourceOpen = false; reconciliationOpen = true">{{ t('Сверка с 1С') }}</Button>
              <Button v-if="canSeeAll && onec.status.value?.configured" type="button" variant="outline" size="sm" class="h-auto min-h-8 w-full min-w-0 whitespace-normal px-2.5 py-1.5 text-center" @click="sourceOpen = false; partiesOpen = true">{{ t('Завести клиентов из 1С') }}</Button>
              <Button v-if="canSeeAll && onec.status.value?.configured" type="button" variant="outline" size="sm" class="h-auto min-h-8 w-full min-w-0 whitespace-normal px-2.5 py-1.5 text-center" :disabled="onec.busy.value" @click="onec.runImport()">
                <RefreshCw class="size-4" :class="{ 'animate-spin': onec.busy.value }" />{{ onec.busy.value ? t('Загружаем…') : t('Обновить из 1С') }}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        <Popover v-model:open="createOpen">
          <PopoverTrigger as-child><Button type="button" variant="default" size="sm">{{ t('+ Создать ▾') }}</Button></PopoverTrigger>
          <PopoverContent align="end" class="wh-pop wh-menu w-[330px]">
            <Button type="button" variant="ghost" class="grid h-auto w-full justify-items-start gap-0.5 px-2.5 py-2 text-left text-[12.5px] leading-snug font-normal whitespace-normal" @click="create('deal')"><b>{{ t('Сделку') }}</b><span>{{ t('новый клиент или повторная продажа') }}</span></Button>
            <Button type="button" variant="ghost" class="grid h-auto w-full justify-items-start gap-0.5 px-2.5 py-2 text-left text-[12.5px] leading-snug font-normal whitespace-normal" @click="create('contract')"><b>{{ t('Договор') }}</b><span>{{ t('номер и ИНН свяжут его со счетами и оплатами из 1С') }}</span></Button>
          </PopoverContent>
        </Popover>
      </div>
    </div>

    <div v-if="staleText" class="wh-stale" role="status">
      <span class="wh-dot bad" aria-hidden="true" /><span><b>{{ srcTitle }}.</b> {{ staleText }}</span>
      <span class="btns">
        <Button v-if="canSeeAll" type="button" variant="outline" size="sm" :disabled="onec.busy.value" @click="onec.runImport()">{{ onec.busy.value ? t('Загружаем…') : t('Обновить из 1С') }}</Button>
        <Button type="button" variant="ghost" size="sm" @click="sourceOpen = true">{{ t('Подробнее') }}</Button>
      </span>
    </div>
    <div v-if="notice" class="wh-muted wh-pad" role="status">{{ notice }}</div>
    <div v-if="loadError" class="dw-error" role="alert">{{ loadError }} <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click="load()">{{ t('Повторить') }}</Button></div>

    <div v-if="kpis.length" class="wh-kpis">
      <template v-for="kpi in kpis" :key="kpi.label">
        <Button
          v-if="kpi.act"
          type="button"
          variant="ghost"
          size="default"
          class="wh-kpi act grid h-auto grid-cols-1 justify-stretch whitespace-normal font-normal motion-safe:active:translate-y-0"
          :class="kpi.tone"
          :title="kpi.title"
          :aria-pressed="!!kpi.pressed"
          @click="runKpi(kpi.act)"
        >
          <span class="wh-kpi-label">{{ kpi.label }}</span>
          <strong>{{ kpi.value }}</strong>
          <span v-if="kpi.stack" class="wh-stack" aria-hidden="true"><i v-for="(part, i) in kpi.stack" :key="i" :class="part.tone" :style="{ flex: part.part }" /></span>
          <span class="wh-kpi-sub tabular-nums">{{ kpi.sub }}</span>
        </Button>
        <div
          v-else
          class="wh-kpi"
          :class="kpi.tone"
          :title="kpi.title"
        >
          <span class="wh-kpi-label">{{ kpi.label }}</span>
          <strong>{{ kpi.value }}</strong>
          <span v-if="kpi.stack" class="wh-stack" aria-hidden="true"><i v-for="(part, i) in kpi.stack" :key="i" :class="part.tone" :style="{ flex: part.part }" /></span>
          <span class="wh-kpi-sub tabular-nums">{{ kpi.sub }}</span>
        </div>
      </template>
    </div>
    <p v-if="kpis.length && debtBase" class="wh-base">{{ debtBase }}</p>

    <template v-if="tab !== 'today'">
      <div class="wh-tools">
        <div class="wh-search" :class="{ focus: searchFocused }">
          <Search class="wh-mag size-4" aria-hidden="true" />
          <span v-for="chip in activeChips" :key="chip.key" class="wh-chip"><span class="k">{{ chip.label }}:</span>{{ chip.value }}<Button type="button" variant="ghost" size="icon-xs" class="size-[18px] rounded text-muted-foreground" :aria-label="t('Убрать: {v0}', { v0: chip.label })" @click.stop="removeChip(chip.key)"><X class="size-3" /></Button></span>
          <input ref="searchInput" v-model="query" type="text" autocomplete="off" spellcheck="false" :aria-label="t('Поиск и фильтры')" :aria-controls="suggestOpen ? 'wh-suggest' : undefined"
            :placeholder="activeChips.length ? t('Ещё слово или номер') : t('Клиент, ИНН, город, номер сделки или счёта')"
            @focus="searchFocused = true; suggestOpen = true" @blur="searchFocused = false; suggestOpen = false" @input="suggestOpen = true" @keydown="onSearchKey">
          <div v-if="suggestOpen" id="wh-suggest" class="wh-suggest" @mousedown.prevent>
            <template v-if="parsed">
              <template v-if="pendingChips.length || parsed.openId || parsed.tab">
                <div class="wh-suggest-h"><span>{{ t('Понял как фильтры') }}</span><span><kbd>Enter</kbd> {{ t('применить') }}</span></div>
                <div class="wh-suggest-chips">
                  <span v-for="chip in pendingChips" :key="chip.key" class="wh-chip pend"><span class="k">{{ chip.label }}:</span>{{ chip.value }}</span>
                  <span v-if="parsed.openId" class="wh-chip pend"><span class="k">{{ t('Сделка:') }}</span>#{{ parsed.openId }}{{ t(', Enter откроет') }}</span>
                  <span v-if="parsed.tab" class="wh-chip pend"><span class="k">{{ t('Вкладка:') }}</span>{{ t('счета') }}</span>
                </div>
              </template>
              <template v-if="suggestRows.length">
                <div class="wh-suggest-h"><span>{{ t(TAB_LABELS.find(([key]) => key === tab)?.[1] ?? '') }}</span><span>{{ t('найдено') }} {{ totalFound }}</span></div>
                <Button v-for="row in suggestRows" :key="`${row.type}-${row.id}`" type="button" variant="ghost" size="sm" class="h-auto min-w-0 w-full justify-between gap-2.5 px-2 py-1.5 text-left text-[12.5px] font-normal whitespace-normal" @click="openRow(row)">
                  <span class="min-w-0"><b>{{ row.party?.title ?? (row.type === 'case' ? row.c.title : t('Клиент не указан')) }}</b> <span class="wh-muted">{{ row.type === 'case' ? `#${row.id}` : row.type === 'invoice' ? t('счёт № {v0}', { v0: row.inv.number }) : row.party.inn ? t('ИНН {v0}', { v0: row.party.inn }) : '' }}{{ row.party?.city ? ` · ${row.party.city}` : '' }}</span></span>
                  <span class="wh-muted shrink-0">{{ suggestion(row) }}</span>
                </Button>
              </template>
              <p v-else class="wh-muted wh-suggest-empty">{{ t('Ничего не нашлось. Попробуйте часть названия или ИНН.') }}</p>
            </template>
            <template v-else>
              <div class="wh-suggest-h"><span>{{ t('Поиск понимает обычные слова') }}</span><span>{{ t('Enter превращает их в фильтры') }}</span></div>
              <Button v-for="[text, hint] in EXAMPLES" :key="text" type="button" variant="ghost" size="sm" class="h-auto min-w-0 w-full justify-between gap-2.5 px-2 py-1.5 text-left text-[12.5px] font-normal whitespace-normal" @click="useExample(text)"><span class="min-w-0">{{ text }}</span><span class="wh-muted shrink-0">{{ hint }}</span></Button>
              <div class="wh-suggest-h"><span>{{ t('Клавиши') }}</span></div>
              <div class="wh-keys"><span><kbd>/</kbd> {{ t('поиск') }}</span><span><kbd>F</kbd> {{ t('фильтры') }}</span><span><kbd>↑</kbd> <kbd>↓</kbd> {{ t('строки') }}</span><span><kbd>Enter</kbd> {{ t('открыть') }}</span><span><kbd>⌫</kbd> {{ t('убрать последний фильтр') }}</span></div>
            </template>
          </div>
        </div>
        <Popover v-model:open="filtersOpen">
          <PopoverTrigger as-child>
            <Button type="button" variant="outline" class="h-[38px] gap-1.5 px-3 text-[12.5px] data-[state=open]:border-[var(--v5b-selected-border)] data-[state=open]:bg-[var(--v5b-selected-bg)] data-[state=open]:text-text-accent"><SlidersHorizontal class="size-4" />{{ t('Фильтры') }}<span v-if="filterCount" class="wh-badge">{{ filterCount }}</span><kbd>F</kbd></Button>
          </PopoverTrigger>
          <PopoverContent align="end" class="wh-pop wh-flt">
            <div class="wh-views">
              <span class="wh-cap">{{ t('Сохранённые виды') }}</span>
              <div v-for="item in allViews" :key="item.id" class="wh-view-row">
                <Button type="button" variant="ghost" size="sm" :selected="activeView === item.id" :aria-pressed="activeView === item.id" class="min-w-0 flex-1 justify-between px-2.5 text-left" @click="applyView(item)"><span class="truncate">{{ viewDisplayName(item) }}</span><span class="text-xs opacity-75 tabular-nums">{{ viewCount(item) }}</span></Button>
                <Button v-if="!item.builtIn" type="button" variant="ghost" size="icon-xs" class="size-6 shrink-0 text-muted-foreground" :aria-label="t('Удалить вид «{v0}»', { v0: item.name })" @click="deleteView(item.id)"><X class="size-3" /></Button>
              </div>
              <Button type="button" variant="link" size="xs" class="mt-1.5 h-auto justify-start px-2.5 py-1.5 text-xs" @click="filtersOpen = false; startNaming()">{{ t('+ Сохранить текущий вид') }}</Button>
            </div>
            <div class="wh-flt-main">
              <div v-for="group in facets" :key="group.id" class="wh-frow">
                <span>{{ group.title }}</span>
                <div class="wh-opts">
                  <template v-for="option in group.options" :key="`${option.key}:${option.value}`">
                    <span v-if="option.sub" class="sub">{{ option.sub }}</span>
                    <Button type="button" variant="outline" size="xs" :selected="filters[option.key] === option.value" :aria-pressed="filters[option.key] === option.value" class="gap-1 rounded-full px-2.5 text-[12.5px]" @click="setFilter(option.key, option.value)">{{ option.label }} <span class="text-xs opacity-75 tabular-nums">{{ option.count }}</span></Button>
                  </template>
                </div>
              </div>
              <div class="wh-frow">
                <span>{{ tab === 'clients' ? t('Сумма сделок') : tab === 'invoices' ? t('Сумма счёта') : t('Сумма сделки') }}</span>
                <div class="wh-amount">{{ t('от') }} <input v-model.lazy="minInput" inputmode="decimal" placeholder="0" :aria-label="t('Сумма от, тысяч рублей')"> {{ t('до') }} <input v-model.lazy="maxInput" inputmode="decimal" :placeholder="t('без предела')" :aria-label="t('Сумма до, тысяч рублей')"> {{ t('тыс ₽') }}</div>
              </div>
              <div class="wh-flt-foot"><span>{{ t('Найдено') }} {{ plural(totalFound, ...tabNouns) }}{{ t('. Список обновляется сразу.') }}</span><span class="btns"><Button type="button" variant="ghost" size="sm" @click="resetFilters">{{ t('Сбросить') }}</Button><Button type="button" variant="default" size="sm" @click="filtersOpen = false">{{ t('Готово') }}</Button></span></div>
            </div>
          </PopoverContent>
        </Popover>
        <Popover v-model:open="viewOpen">
          <PopoverTrigger as-child><Button type="button" variant="outline" class="h-[38px] gap-1.5 px-3 text-[12.5px] data-[state=open]:border-[var(--v5b-selected-border)] data-[state=open]:bg-[var(--v5b-selected-bg)] data-[state=open]:text-text-accent">{{ t('Вид ▾') }}</Button></PopoverTrigger>
          <PopoverContent align="end" class="wh-pop wh-vw">
            <div class="wh-frow col"><span>{{ t('Группировать') }}</span><div class="wh-opts"><Button v-for="[key, label] in groupsFor(tableKind)" :key="key" type="button" variant="outline" size="xs" :selected="groupKey === key" :aria-pressed="groupKey === key" class="rounded-full px-2.5 text-[12.5px]" @click="groupKey = key">{{ t(label) }}</Button></div></div>
            <div class="wh-frow col"><span>{{ t('Столбцы в «Сделках»') }}</span><div class="wh-checks"><label v-for="column in optionalColumns" :key="column.key"><input type="checkbox" :checked="!hiddenCols.has(`case:${column.key}`)" @change="toggleColumn(column)">{{ t(column.label) }}</label></div></div>
            <div class="wh-frow col"><span>{{ t('Плотность') }}</span><div class="wh-opts"><Button type="button" variant="outline" size="xs" :selected="!dense" :aria-pressed="!dense" class="rounded-full px-2.5 text-[12.5px]" @click="dense = false">{{ t('Обычная') }}</Button><Button type="button" variant="outline" size="xs" :selected="dense" :aria-pressed="dense" class="rounded-full px-2.5 text-[12.5px]" @click="dense = true">{{ t('Компактная') }}</Button></div></div>
            <p class="wh-muted">{{ t('Сортировка в самой таблице: клик по заголовку столбца, повторный клик меняет направление. Выбранный вид запоминается для вас.') }}</p>
          </PopoverContent>
        </Popover>
        <div class="inline-flex h-[38px] items-center gap-0.5 rounded-lg border border-border bg-surface-subtle p-0.5" role="group" :aria-label="t('Представление')"><Button type="button" variant="ghost" size="sm" :selected="view === 'table'" :aria-pressed="view === 'table'" class="h-full px-3 text-[12.5px]" @click="view = 'table'">{{ t('Таблица') }}</Button><Button type="button" variant="ghost" size="sm" :selected="view === 'map'" :aria-pressed="view === 'map'" class="h-full px-3 text-[12.5px]" @click="view = 'map'">{{ t('Карта') }}</Button></div>
      </div>

      <div class="wh-viewbar">
        <span>{{ t('Виды') }}</span>
        <span v-for="item in allViews" :key="item.id" class="wh-vb-item">
          <Button type="button" variant="ghost" size="xs" :selected="activeView === item.id" :aria-pressed="activeView === item.id" class="h-7 px-2.5 text-xs" @click="applyView(item)">{{ viewDisplayName(item) }}</Button>
          <Button v-if="!item.builtIn" type="button" variant="ghost" size="icon-xs" class="-ml-0.5 size-6 text-muted-foreground" :aria-label="t('Удалить вид «{v0}»', { v0: item.name })" @click="deleteView(item.id)"><X class="size-3" /></Button>
        </span>
        <span v-if="!activeView" class="mod">{{ t('● изменён') }}</span>
        <form v-if="naming" class="wh-vb-name" @submit.prevent="saveView"><input ref="nameInput" v-model="viewName" maxlength="40" :placeholder="t('Название вида')" :aria-label="t('Название вида')" @keydown.esc="naming = false"><Button type="submit" variant="default" size="xs" :disabled="!viewName.trim()">{{ t('Сохранить') }}</Button></form>
        <Button v-else-if="!activeView" type="button" variant="link" size="xs" class="h-auto px-1.5 py-1 text-xs" @click="startNaming">{{ t('Сохранить как вид') }}</Button>
      </div>
    </template>

    <div class="wh-body">
      <div v-if="loading && !rows" class="dw-loading" role="status">{{ t('Загружаем сделки, договоры и счета…') }}</div>

      <template v-else-if="rows && tab === 'today'">
        <div class="wh-today">
          <section v-for="column in todayColumns" :key="column.group" class="wh-tcol" :class="column.group">
            <h4><span>{{ column.title }}</span><span>{{ column.count }}</span></h4>
            <Button v-for="item in column.items" :key="item.id" type="button" variant="outline" class="grid h-auto w-full justify-items-stretch gap-0.5 px-2.5 py-2 text-left font-normal whitespace-normal" @click="openToday(item)">
              <b class="truncate text-[12.5px] font-semibold">{{ item.title }}</b><span class="text-xs text-muted-foreground tabular-nums">{{ item.sub }}</span>
            </Button>
            <p v-if="column.count > column.items.length" class="wh-muted">{{ t('Ещё') }} {{ column.count - column.items.length }} {{ t('в следующих страницах') }}</p>
            <p v-if="!column.count" class="wh-muted">{{ t('Пусто') }}</p>
          </section>
        </div>
        <Button v-if="page?.nextOffset != null" type="button" variant="outline" size="sm" class="mt-2 self-start" :disabled="loadingMore" @click="paging.loadMore()">{{ loadingMore ? t('Загружаем…') : t('Показать ещё') }}</Button>
        <p class="wh-muted wh-pad">{{ t('Напоминания клиентам и реестр «Позвонить» с причиной появятся вместе с отправкой писем и WhatsApp из ERP. Пока здесь то, что видно по срокам и оплатам из 1С.') }}</p>
      </template>

      <div v-else-if="rows && view === 'map'" class="wh-panel wh-map">
        <svg :viewBox="`0 0 ${mapLayout.width} ${mapLayout.height}`" role="img" :aria-label="mapByCount ? t('Карта: размер кружка по числу записей, цвет по худшему состоянию оплаты') : t('Карта: размер кружка по сумме, цвет по худшему состоянию оплаты')">
          <g v-for="line in mapLayout.parallels" :key="`p${line.label}`"><line class="grat" x1="0" :x2="mapLayout.width" :y1="line.y" :y2="line.y" /><text class="gl" x="6" :y="line.y - 4">{{ line.label }}</text></g>
          <g v-for="line in mapLayout.meridians" :key="`m${line.label}`"><line class="grat" y1="0" :y2="mapLayout.height" :x1="line.x" :x2="line.x" /><text class="gl" :x="line.x + 4" y="14">{{ line.label }}</text></g>
          <polyline v-if="mapLayout.river" class="river" :points="mapLayout.river" />
          <text v-if="mapLayout.riverLabel" class="rl" :x="mapLayout.riverLabel.x" :y="mapLayout.riverLabel.y">{{ t('Маршрут доставки') }}</text>
          <text v-if="mapLayout.regionLabel" class="rg" :x="mapLayout.regionLabel.x" :y="mapLayout.regionLabel.y">{{ t('Регион') }}</text>
          <g v-for="city in mapLayout.bubbles" :key="city.city" class="mb" tabindex="0" role="button"
            :aria-label="t('{v0}: {v1}, ждём {v2}', { v0: city.city, v1: plural(city.n, ...mapNoun), v2: totalLabel(city, 'debt') })"
            @click="cityClick(city)" @keydown.enter.prevent="cityClick(city)" @keydown.space.prevent="cityClick(city)">
            <title>{{ city.city }} · {{ plural(city.n, ...mapNoun) }} {{ t('· сумма') }} {{ totalLabel(city, 'sum') }}{{ debtLabel(city) }}</title>
            <circle :cx="city.x" :cy="city.y" :r="city.r" :class="PAY_COLOR[city.worst]" />
            <text class="n" :x="city.x" :y="city.y">{{ city.n }}</text>
            <text v-if="city.label" class="lb" :x="city.x + city.r + 5" :y="city.y + 4">{{ city.city }}</text>
          </g>
        </svg>
        <div class="side">
          <b>{{ t('Где ждём денег') }}</b>
          <span v-if="mapByCount" class="wh-muted">{{ t('Валюты различаются или не указаны. Размер кружка отражает число записей.') }}</span>
          <span class="wh-muted">{{ t('Клик по городу оставит в списке только его.') }}</span>
          <Button v-for="city in mapCities.slice(0, 40)" :key="city.city" type="button" variant="outline" :selected="filters.city === city.city" :aria-pressed="filters.city === city.city" :disabled="city.city === NO_CITY" class="grid h-auto w-full grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-2 px-2.5 py-[7px] text-left text-xs font-normal whitespace-normal" @click="cityClick(city)">
            <i class="sev" :class="PAY_COLOR[city.worst]" /><span>{{ city.city }} <span class="wh-muted">· {{ plural(city.n, ...mapNoun) }}{{ city.offMap ? t(' · вне карты') : city.lat == null && city.city !== NO_CITY ? t(' · адрес не сверен') : '' }}</span></span><b class="num">{{ debtLabel(city) ? totalLabel(city, 'debt') : '—' }}</b>
          </Button>
          <p v-if="mapCities.length > 40" class="wh-muted">{{ t('и ещё') }} {{ plural(mapCities.length - 40, t('город'), t('города'), t('городов')) }}</p>
          <p v-if="!mapCities.length" class="wh-muted">{{ t('С такими фильтрами точек нет.') }}</p>
          <div class="legend"><span><i class="sev bad" />{{ t('просрочено') }}</span><span><i class="sev pri" />{{ t('ждём') }}</span><span><i class="sev off" />{{ t('счёта нет или сверить с 1С') }}</span><span><i class="sev ok" />{{ t('оплачено') }}</span></div>
          <span class="wh-muted">{{ t('Точки — по координатам адреса из DaData. Клиенты без сверки с DaData на карту не попадают, они в списке.') }}</span>
        </div>
      </div>

      <template v-else-if="rows">
        <OrphanClientsBar v-if="orphans" :summary="orphans" :on-clients-tab="tab === 'clients'" :onec-configured="!!onec.status.value?.configured"
          @show="showOrphans" @parties="partiesOpen = true" @duplicates="duplicatesOpen = true" />
        <div class="wh-panel wh-tpanel">
          <div class="wh-table-wrap"><table class="wh-table">
            <thead><tr>
              <th v-for="column in columnSet" :key="column.key" :aria-sort="ariaSort(column.key)" :class="{ num: column.numeric }">
                <Button type="button" variant="ghost" size="xs" class="h-auto w-full rounded-none px-2.5 py-[9px] text-xs font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring-inset motion-safe:active:translate-y-0" :class="[column.numeric ? 'justify-end' : 'justify-start', currentSort.key === column.key ? 'text-text-accent' : '']" @click="sortBy(column.key)">{{ t(column.label) }}<span class="arr" aria-hidden="true">{{ currentSort.key === column.key ? (currentSort.dir === 1 ? '↑' : '↓') : '↕' }}</span></Button>
              </th>
            </tr></thead>
            <tbody ref="tableBody">
              <template v-for="(row, index) in pageRows" :key="`${row.type}-${row.id}`">
                <tr v-if="groupHeader(index)" class="wh-group" :data-orphan-head="orphanGroupStart(index) || undefined"><td :colspan="columnSet.length">{{ groupHeader(index) }}
                  <template v-if="orphanGroupStart(index)">
                    <Button v-if="onec.status.value?.configured" type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click.stop="partiesOpen = true">{{ t('· Завести клиентов из 1С') }}</Button>
                    <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click.stop="duplicatesOpen = true">{{ t('· Дубли клиентов') }}</Button>
                  </template>
                </td></tr>
                <tr v-if="orphanHeader(index)" class="wh-group" data-orphan-head><td :colspan="columnSet.length">
                  {{ orphanHeader(index) }} · <span class="wh-muted">{{ t('ИНН из 1С не нашёлся среди клиентов ERP или у него несколько карточек — кроме администратора, эти счета никто не видит.') }}</span>
                  <Button v-if="onec.status.value?.configured" type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click.stop="partiesOpen = true">{{ t('Завести клиентов из 1С') }}</Button>
                  <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click.stop="duplicatesOpen = true">{{ t('Дубли клиентов') }}</Button>
                </td></tr>
                <tr :data-row="index" tabindex="0" :class="{ focused: focusIndex === index }" @click="openRow(row)" @keydown="onRowKey($event, index)" @focus="focusIndex = index">
                  <td
                    v-for="column in columnSet"
                    :key="column.key"
                    :class="{
                      num: column.numeric,
                      'tnum tabular-nums': column.numeric || column.key === 'due' || column.key === 'created' || column.key === 'amount' || column.key === 'debt' || column.key === 'rest' || column.key === 'sum' || column.key === 'cases',
                    }"
                  >
                    <template v-if="row.type === 'case'">
                      <span v-if="column.key === 'cl'" class="wh-cl"><b>{{ row.party?.title ?? t('Клиент не указан') }}</b><span>#{{ row.id }}{{ row.party?.city ? ` · ${row.party.city}` : '' }}</span></span>
                      <span v-else-if="column.key === 'type'" class="wh-cl"><span class="t1">{{ row.c.contractKind ?? (row.c.kind === 'deal' ? t('Сделка') : t('Договор')) }}</span><span v-if="titleAddsInfo(row.c.title, row.party?.title)" class="t2">{{ row.c.title }}</span></span>
                      <template v-else-if="column.key === 'stage'">{{ row.c.stageName ?? t('Без этапа') }}</template>
                      <span v-else-if="column.key === 'amount'" class="wh-amt" :title="paidShare(row) != null ? t('оплачено {v0}%', { v0: Math.round(paidShare(row)! * 100) }) : row.c.amountFromField ? t('Из поля «Сумма» карточки') : undefined">
                        <span>{{ amount(row.c.amount, currencyOf(row.c.currency)) }}</span><span class="bar"><i :style="{ width: `${(paidShare(row) ?? 0) * 100}%` }" /></span>
                      </span>
                      <span v-else-if="column.key === 'debt'" class="wh-split" :title="rowLabel(row, 'debtClosed') ? t(CLOSED_HINT) : undefined">
                        <span :class="{ 'wh-muted': !rowLabel(row, 'debt') }">{{ rowLabel(row, 'debt') || '—' }}</span>
                        <span v-if="rowLabel(row, 'debtClosed')">{{ t('по закрытым') }} {{ rowLabel(row, 'debtClosed') }} {{ t('— сверить') }}</span>
                      </span>
                      <span v-else-if="column.key === 'due'" class="wh-due"><template v-if="row.nextDue"><span>{{ shortDate(row.nextDue, today) }}</span><span :class="payDueNote(row.nextDue, today, row.pay).tone">{{ payDueNote(row.nextDue, today, row.pay).text }}</span></template><span v-else class="wh-muted">—</span></span>
                      <span v-else-if="column.key === 'pay'" class="wh-pill" :class="PAY_TONE[row.pay]" :title="row.pay === 'closed' ? t(CLOSED_HINT) : undefined">{{ t(PAY_LABELS[row.pay]) }}</span>
                      <template v-else-if="column.key === 'mgr'"><span v-if="row.managers[0]" class="wh-who"><span class="wh-av" :class="{ me: isMe(row.managerIds) }">{{ isMe(row.managerIds) ? t('ВЫ') : initials(row.managers[0]) }}</span>{{ isMe(row.managerIds) ? t('Вы') : row.managers[0] }}<span v-if="row.managers.length > 1" class="wh-muted">+{{ row.managers.length - 1 }}</span></span><span v-else class="wh-muted">—</span></template>
                      <template v-else-if="column.key === 'created'">{{ shortDate(row.c.createdAt, today, activeTimeZone) }}</template>
                    </template>
                    <template v-else-if="row.type === 'invoice'">
                      <span v-if="column.key === 'num'" class="wh-cl"><span class="t1">№ {{ row.inv.number || '—' }}</span><span>{{ t('от') }} {{ shortDate(row.inv.issuedAt, today) }}</span></span>
                      <span v-else-if="column.key === 'cl' && row.inv.onecParty" class="wh-cl"><b>{{ row.inv.onecParty.name ?? t('Клиент из 1С без названия') }}</b><span>{{ row.inv.onecParty.inn ? t('ИНН {v0} · ', { v0: row.inv.onecParty.inn }) : '' }}{{ t('клиента нет в ERP') }}</span></span>
                      <span v-else-if="column.key === 'cl'" class="wh-cl"><b>{{ row.party?.title ?? t('Клиент не указан') }}</b><span>{{ [row.c ? `#${row.c.id}` : t('договор не найден в ERP'), row.party?.city].filter(Boolean).join(' · ') }}<Button v-if="row.inv.onecContract" type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs" @click.stop="linkRow = row" @keydown.stop>{{ row.c ? (row.inv.onecContract.link === 'manual' ? t(' · привязано вручную') : t(' · договор 1С')) : t(' · привязать') }}</Button></span></span>
                      <template v-else-if="column.key === 'rest'"><span v-if="row.rest != null && row.rest >= 0.5" :class="{ 'wh-muted': row.pay === 'closed' }" :title="row.pay === 'closed' ? reconcileHint(row.legacy) : undefined">{{ amount(row.rest, currencyOf(row.inv.currency)) }}</span><span v-else class="wh-muted">—</span></template>
                      <span v-else-if="column.key === 'due'" class="wh-due" :title="invoiceDueNote(row.inv.dueSource, row.inv.dueDays) ?? undefined"><template v-if="row.inv.dueAt && row.pay !== 'paid' && row.pay !== 'written_off'"><span>{{ shortDate(row.inv.dueAt, today) }}</span><span :class="payDueNote(row.inv.dueAt, today, row.pay, row.legacy).tone">{{ payDueNote(row.inv.dueAt, today, row.pay, row.legacy).text }}</span><span v-if="invoiceDueNote(row.inv.dueSource, row.inv.dueDays)" class="src">{{ invoiceDueNote(row.inv.dueSource, row.inv.dueDays) }}</span></template><span v-else class="wh-muted">—</span></span>
                      <span v-else-if="column.key === 'pay'" class="wh-pill" :class="PAY_TONE[row.pay]" :title="row.pay === 'closed' ? reconcileHint(row.legacy) : undefined">{{ t(PAY_LABELS[row.pay]) }}</span>
                      <template v-else-if="column.key === 'mgr'"><span v-if="row.managers[0]" class="wh-who"><span class="wh-av" :class="{ me: isMe(row.managerIds) }">{{ isMe(row.managerIds) ? t('ВЫ') : initials(row.managers[0]) }}</span>{{ isMe(row.managerIds) ? t('Вы') : row.managers[0] }}</span><span v-else class="wh-muted">—</span></template>
                    </template>
                    <template v-else>
                      <span v-if="column.key === 'cl'" class="wh-cl"><b>{{ row.party.title }}</b><span>{{ row.party.inn ? t('ИНН {v0}', { v0: row.party.inn }) : t('ИНН не указан') }}</span></span>
                      <span v-else-if="column.key === 'city'" class="wh-cl"><span class="t1">{{ row.party.city ?? '—' }}</span><span>{{ row.party.region ?? '' }}</span></span>
                      <template v-else-if="column.key === 'cases'">{{ row.deals + row.contracts }}</template>
                      <span v-else-if="column.key === 'sum'" class="wh-split">{{ rowLabel(row, 'sum') || '—' }}</span>
                      <span v-else-if="column.key === 'debt'" class="wh-split" :title="clientDebtHint(row)">
                        <span :class="{ 'wh-muted': !rowLabel(row, 'debt') }">{{ rowLabel(row, 'debt') || '—' }}</span>
                        <span v-if="rowLabel(row, 'debtOutside')">{{ t('без договора ERP') }} {{ rowLabel(row, 'debtOutside') }}</span>
                        <span v-if="rowLabel(row, 'debtClosed')">{{ t('по закрытым') }} {{ rowLabel(row, 'debtClosed') }} {{ t('— сверить') }}</span>
                        <span v-if="rowLabel(row, 'debtLegacy')">{{ legacyLabel() }} {{ rowLabel(row, 'debtLegacy') }} {{ t('— сверить') }}</span>
                      </span>
                      <span v-else-if="column.key === 'pay'" class="wh-pill" :class="PAY_TONE[row.worst]" :title="row.worst === 'closed' ? reconcileHint(!rowLabel(row, 'debtClosed')) : undefined">{{ t(PAY_LABELS[row.worst]) }}</span>
                      <template v-else-if="column.key === 'mgr'"><span v-if="row.managers[0]" class="wh-who"><span class="wh-av" :class="{ me: isMe(row.managerIds) }">{{ isMe(row.managerIds) ? t('ВЫ') : initials(row.managers[0]) }}</span>{{ isMe(row.managerIds) ? t('Вы') : row.managers[0] }}<span v-if="row.managers.length > 1" class="wh-muted">+{{ row.managers.length - 1 }}</span></span><span v-else class="wh-muted">—</span></template>
                    </template>
                  </td>
                </tr>
              </template>
            </tbody>
          </table></div>
          <div v-if="!pageRows.length && noFilters && !canSeeAll && !rows.tabTotals.deal" class="wh-empty">
            <!-- H1, аудит 16.10.2026: участнику без своих карточек экран писал «с такими фильтрами нет» и звал сбросить фильтры, которых нет. -->
            <b>{{ t('У вас нет сделок и договоров, где вы исполнитель') }}</b>
            <p>{{ t('Исполнители перенесённых из внешней CRM карточек ещё не назначены — обратитесь к администратору.') }}</p>
          </div>
          <div v-else-if="!pageRows.length && noFilters" class="wh-empty">
            <b>{{ t('Пока пусто') }}</b>
            <p>{{ t('{v0}{v1} в Документообороте пока нет.', { v0: tabNouns[2][0]!.toUpperCase(), v1: tabNouns[2].slice(1) }) }}</p>
          </div>
          <div v-else-if="!pageRows.length" class="wh-empty">
            <b>{{ t('Ничего не нашлось') }}</b>
            <p>{{ query ? t('«{v0}» нет среди {v1} с такими фильтрами.', { v0: query.trim(), v1: tabNouns[2] }) : t('С такими фильтрами {v0} нет.', { v0: tabNouns[2] }) }}</p>
            <Button type="button" variant="outline" size="sm" @click="resetFilters">{{ t('Сбросить фильтры') }}</Button>
          </div>
          <div class="wh-foot">
            <span>{{ footerCount }} {{ t('· сумма') }} {{ totalLabel(footTotals, 'sum') }} {{ t('· ждём') }} {{ totalLabel(footTotals, 'debt') }}</span>
            <Button v-if="page?.offset" type="button" variant="outline" size="xs" :disabled="loading" @click="load()">{{ t('К началу списка') }}</Button>
            <Button v-if="page?.nextOffset != null" type="button" variant="outline" size="xs" :disabled="loadingMore" @click="paging.loadMore()">{{ loadingMore ? t('Загружаем…') : t('Показать ещё {v0}', { v0: Math.min(200, totalFound - page.nextOffset) }) }}</Button>
            <span class="wh-keys"><span>{{ t('сортировка: клик по заголовку') }}</span><span><kbd>↑</kbd> <kbd>↓</kbd> {{ t('строки') }}</span><span><kbd>Enter</kbd> {{ t('открыть') }}</span><Button type="button" variant="ghost" size="xs" :disabled="!totalFound || exportBusy" @click="exportCsv">{{ exportBusy ? t('Готовим выгрузку…') : t('Выгрузить CSV') }}</Button></span>
          </div>
        </div>
      </template>
    </div>
    <div v-if="toast" class="wh-toast" role="status" aria-live="polite">{{ toast }}</div>
    <OnecLinkDialog :open="linkRow != null" :invoice="linkRow?.inv ?? null" :scope="canSeeAll ? 'all' : 'mine'" :party-title="linkRow?.party?.title ?? null" @update:open="value => { if (!value) linkRow = null }" @done="onecDone" />
    <OnecPartiesDialog v-if="canSeeAll" v-model:open="partiesOpen" @done="onecDone" />
    <InnDuplicatesDialog v-if="canSeeAll" v-model:open="duplicatesOpen" @done="onecDone" />
    <OnecReconciliationDialog v-if="canSeeAll" v-model:open="reconciliationOpen" :time-zone="timeZone" />
  </div>
</template>
