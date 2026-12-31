// Singleton-стор модуля «Хроника».
//
// Вся оркестрация общей хроники аккаунта (загрузка ленты, период, фильтры,
// справочники users/objectTypes для панели) живёт здесь, а не внутри
// ChronicleView. Это нужно, чтобы одно и то же состояние делили две точки
// рендера:
//   - ChronicleFilters — рендерится в ЛЕВОМ САЙДБАРЕ приложения (App.vue);
//   - ChronicleView    — рендерится в рабочей области.
//
// Состояние объявлено на уровне модуля (module-scoped ref/reactive), поэтому
// useChronicle() всегда возвращает один и тот же реактивный стор для всех вызовов.
//
// Фильтры СЕРВЕРНЫЕ. Раньше лента грузилась одной страницей, а поиск, автор и
// чипы типов считались поверх неё — и всё, что не поместилось в лимит, «не
// находилось», хотя период был выбран шире. Теперь каждое изменение фильтра
// перезапрашивает ленту, а счётчики чипов приходят с сервера.
import { computed, reactive, ref, watch, type ComputedRef, type Ref } from 'vue';
import { api, type ChronicleItem, type ObjectTypeLite } from '../api';
import { currentUser, token } from '../auth';
import { groupCounts, objectTypeCounts as toCountsMap } from './chronicle-filter';
import { t as tr } from '@/i18n';

/** Пользователь для фильтра «Автор» (как отдаёт api.users()). */
export interface ChronicleUser {
  id: number;
  name: string;
  type: string;
  /** 'agent' — событие сделал агент; в фильтре «Автор» это стоит различать. */
  kind?: string;
}

/** Реактивные фильтры (Set-ы мутабельны через методы стора). */
export interface ChronicleFilters {
  eventTypes: Set<string>;
  objectTypes: Set<string>;
  authorId: number | null;
  onlyMine: boolean;
  q: string;
}

/**
 * Колбэк «открыть запись». Стор не может эмитить наверх в App напрямую, поэтому
 * ChronicleView регистрирует обработчик через setOpenRecordHandler, а стор
 * вызывает его при необходимости.
 */
type OpenRecordHandler = (id: number) => void;

/** Публичный интерфейс стора (refs + методы). Без any в сигнатурах. */
export interface ChronicleStore {
  // состояние (read-only refs наружу)
  readonly items: Ref<ChronicleItem[]>;
  readonly loading: Ref<boolean>;
  readonly error: Ref<string>;
  readonly periodDays: Ref<number | null>;
  readonly filters: ChronicleFilters;
  readonly users: Ref<ChronicleUser[]>;
  readonly objectTypes: Ref<ObjectTypeLite[]>;
  // производные
  readonly visibleItems: ComputedRef<ChronicleItem[]>;
  readonly total: ComputedRef<number>;
  /** Подходящих событий больше, чем поместилось на странице. */
  readonly truncated: ComputedRef<boolean>;
  readonly eventTypeCounts: ComputedRef<Map<string, number>>;
  readonly objectTypeCounts: ComputedRef<Map<string, number>>;
  readonly hasActiveFilters: ComputedRef<boolean>;
  // мост «открыть запись» наверх
  setOpenRecordHandler: (cb: OpenRecordHandler | null) => void;
  emitOpenRecord: (id: number) => void;
  // жизненный цикл / загрузка
  init: () => Promise<void>;
  load: () => Promise<void>;
  // период
  setPeriod: (days: number | null) => Promise<void>;
  // фильтры
  toggleEventType: (key: string) => void;
  toggleObjectType: (key: string) => void;
  setAuthor: (id: number | null) => void;
  toggleOnlyMine: () => void;
  setQuery: (q: string) => void;
  resetFilters: () => void;
}

/** Лимит выборки ленты с сервера. */
const FETCH_LIMIT = 500;
/** Период по умолчанию — последние 30 дней. */
const DEFAULT_PERIOD_DAYS = 30;
/** Пауза перед запросом при наборе в поиске: не дёргаем сервер на каждую букву. */
const SEARCH_DEBOUNCE_MS = 300;

// ---- module-scoped reactive state (общее для всех вызовов useChronicle) ----
const items = ref<ChronicleItem[]>([]);
const loading = ref(false);
const error = ref('');
const periodDays = ref<number | null>(DEFAULT_PERIOD_DAYS);
const totalCount = ref(0);
const truncatedFlag = ref(false);
const typeCounts = ref<Record<string, number>>({});
const objectTypeCountsRaw = ref<Record<string, number>>({});

const filters = reactive<ChronicleFilters>({
  eventTypes: new Set<string>(),
  objectTypes: new Set<string>(),
  authorId: null,
  onlyMine: false,
  q: '',
});

const users = ref<ChronicleUser[]>([]);
const objectTypes = ref<ObjectTypeLite[]>([]);

// Идемпотентность init: справочники грузим один раз на сессию, даже при ремаунте вью.
let refsLoaded = false;
let sessionEpoch = 0;

// ---- мост «открыть запись» наверх (App) ----
let openRecordHandler: OpenRecordHandler | null = null;

function setOpenRecordHandler(cb: OpenRecordHandler | null): void {
  openRecordHandler = cb;
}

function emitOpenRecord(id: number): void {
  openRecordHandler?.(id);
}

// ---- производные ----
const visibleItems = computed<ChronicleItem[]>(() => items.value);
const total = computed<number>(() => totalCount.value);
const truncated = computed<boolean>(() => truncatedFlag.value);

const eventTypeCounts = computed<Map<string, number>>(() => groupCounts(typeCounts.value));
const objectTypeCounts = computed<Map<string, number>>(() =>
  toCountsMap(objectTypeCountsRaw.value),
);

const hasActiveFilters = computed<boolean>(
  () =>
    filters.eventTypes.size > 0 ||
    filters.objectTypes.size > 0 ||
    filters.authorId != null ||
    filters.onlyMine ||
    filters.q.trim() !== '',
);

/** «Только мои» — тот же фильтр по автору, просто автор известен заранее. */
function effectiveAuthorId(): number | null {
  if (filters.onlyMine) return currentUser.value?.id ?? null;
  return filters.authorId;
}

// ---- загрузка ленты ----
// Ответы приходят не в порядке отправки: считаем поколения и принимаем только
// последнее, иначе быстрый ответ на старый фильтр затрёт свежий результат.
let generation = 0;

async function load(): Promise<void> {
  const mine = ++generation;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.chronicle({
      limit: FETCH_LIMIT,
      periodDays: periodDays.value,
      eventGroups: [...filters.eventTypes],
      objectTypes: [...filters.objectTypes],
      authorId: effectiveAuthorId(),
      q: filters.q,
    });
    if (mine !== generation) return;
    items.value = res.items;
    totalCount.value = res.total;
    truncatedFlag.value = res.truncated;
    typeCounts.value = res.typeCounts;
    objectTypeCountsRaw.value = res.objectTypeCounts;
  } catch (e) {
    if (mine !== generation) return;
    error.value = e instanceof Error ? e.message : tr('Не удалось загрузить хронику');
    items.value = [];
    totalCount.value = 0;
    truncatedFlag.value = false;
  } finally {
    if (mine === generation) loading.value = false;
  }
}

/** Перезапросить ленту после изменения фильтра (ошибку показывает сам стор). */
function reload(): void {
  void load();
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;

function reloadDebounced(): void {
  if (searchTimer != null) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    reload();
  }, SEARCH_DEBOUNCE_MS);
}

// ---- справочники для панели фильтров (идемпотентно) ----
async function loadRefs(): Promise<void> {
  if (refsLoaded) return;
  const epoch = sessionEpoch;
  try {
    const [u, t] = await Promise.all([api.users(), api.objectTypes()]);
    if (epoch !== sessionEpoch) return;
    users.value = u;
    objectTypes.value = t;
    refsLoaded = true;
  } catch {
    // Справочники не критичны для ленты — молча игнорируем сбой загрузки.
  }
}

// ---- инициализация (вызывается из onMounted ChronicleView; идемпотентна) ----
async function init(): Promise<void> {
  await Promise.all([loadRefs(), load()]);
}

// ---- период ----
async function setPeriod(days: number | null): Promise<void> {
  if (days === periodDays.value) return;
  periodDays.value = days;
  await load();
}

// ---- фильтры (иммутабельная замена Set для реактивности) ----
function toggleEventType(key: string): void {
  const next = new Set(filters.eventTypes);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  filters.eventTypes = next;
  reload();
}

function toggleObjectType(key: string): void {
  const next = new Set(filters.objectTypes);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  filters.objectTypes = next;
  reload();
}

function setAuthor(id: number | null): void {
  if (id === filters.authorId) return;
  filters.authorId = id;
  reload();
}

function toggleOnlyMine(): void {
  filters.onlyMine = !filters.onlyMine;
  reload();
}

function setQuery(q: string): void {
  if (q === filters.q) return;
  filters.q = q;
  reloadDebounced();
}

function resetFilters(): void {
  filters.eventTypes = new Set<string>();
  filters.objectTypes = new Set<string>();
  filters.authorId = null;
  filters.onlyMine = false;
  filters.q = '';
  reload();
}

// Singleton переживает выход из аккаунта и смену пользователя без F5 (#509).
// Сбрасываем ленту, счётчики, фильтры, справочники и отменяем in-flight ответы
// синхронно, чтобы данные прежней сессии не мелькали и не перетирали новую.
function resetOnSessionChange(): void {
  sessionEpoch++;
  generation++;
  if (searchTimer != null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  items.value = [];
  loading.value = false;
  error.value = '';
  periodDays.value = DEFAULT_PERIOD_DAYS;
  totalCount.value = 0;
  truncatedFlag.value = false;
  typeCounts.value = {};
  objectTypeCountsRaw.value = {};
  filters.eventTypes = new Set<string>();
  filters.objectTypes = new Set<string>();
  filters.authorId = null;
  filters.onlyMine = false;
  filters.q = '';
  users.value = [];
  objectTypes.value = [];
  refsLoaded = false;
}

watch([() => currentUser.value?.id, token], resetOnSessionChange, { flush: 'sync' });

// Единый объект стора — стабильная ссылка между вызовами useChronicle().
const store: ChronicleStore = {
  items,
  loading,
  error,
  periodDays,
  filters,
  users,
  objectTypes,
  visibleItems,
  total,
  truncated,
  eventTypeCounts,
  objectTypeCounts,
  hasActiveFilters,
  setOpenRecordHandler,
  emitOpenRecord,
  init,
  load,
  setPeriod,
  toggleEventType,
  toggleObjectType,
  setAuthor,
  toggleOnlyMine,
  setQuery,
  resetFilters,
};

/** Доступ к singleton-стору хроники. Всегда возвращает один и тот же стор. */
export function useChronicle(): ChronicleStore {
  return store;
}
