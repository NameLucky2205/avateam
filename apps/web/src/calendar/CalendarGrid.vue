<script setup lang="ts">
// Полноэкранный календарь раздела «Календарь»: настоящие сетки.
//   • Месяц — 6×7 клеток, события чипами в клетке дня.
//   • Неделя — колонки-дни × часовая шкала, события блоками по времени.
//   • День   — одна колонка с часовой шкалой.
//   • Список — прежняя повестка по дням (иногда удобнее для планирования).
// Снимок сразу отдаёт задачи, встречи и сохранённые внешние события;
// готовность обновлений внешних календарей проверяем отдельно от их загрузки.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { monthYearLabel } from './month-label';
import { api, type CalendarEvent, type CalendarInvitationDraft, type CalendarSuggestion } from '../api';
import { readHash, writeHash } from '../records/view-hash';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { toast } from '@/components/ui/sonner';
import {
  ChevronLeft, ChevronRight, Link2, Loader2, Plus, RefreshCw, MapPin, PanelLeft, ChevronsLeftRight, GlassIcon,
} from '@/components/icons';
import {
  dayKey, eventColor, weekStart,
  capitalizeFirst, eventsCountLabel,
} from './calendar-utils';
import MeetingDialog from './MeetingDialog.vue';
import ExternalEventDialog from './ExternalEventDialog.vue';
import CalendarAccountsDialog from './CalendarAccountsDialog.vue';
import CalendarInbox from './CalendarInbox.vue';
import CalendarMiniMonth from './CalendarMiniMonth.vue';
import CalendarYear from './CalendarYear.vue';
import {
  addCalendarDays, calendarCivilDate, calendarEventDayKey, calendarEventDayKeys, calendarRange, eventMinutesOnDay,
  eventTimeOnDay, isCalendarToday, localDateParts, monthDays, moveEventToDay, shiftCalendarDate,
  type CalendarMode,
} from './calendar-layout';
import { calendarTimeZone, loadCalendarTimeZone } from './calendar-timezone';
import { taskScopeKey, taskViewScope } from '../tasks/task-view-scope';
import { useCalendarSnapshot } from './use-calendar-snapshot';
import CalendarSyncStatus from './CalendarSyncStatus.vue';
import TaskScopePicker from '../tasks/TaskScopePicker.vue';
import { t as tr, intlLocale } from '@/i18n';

const props = defineProps<{ teamId?: number | null }>();
const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

type Mode = CalendarMode;
const MODES: { key: Mode; label: string }[] = [
  { key: 'day', label: tr('День') },
  { key: 'week', label: tr('Неделя') },
  { key: 'month', label: tr('Месяц') },
  { key: 'year', label: tr('Год') },
];
/*
 * Вид и дата живут в адресе.
 *
 * Открыв задачу из события, человек уходил в карточку — календарь при этом
 * размонтируется, — а вернувшись, заставал «Месяц» и сегодняшний день, хотя
 * смотрел неделю в мае. Хэш переживает и уход в карточку, и перезагрузку, и
 * даёт ссылку «покажи мне этот день».
 */
function readMode(): Mode {
  const raw = readHash('cal');
  return raw === 'agenda' || MODES.some((m) => m.key === raw) ? (raw as Mode) : 'month';
}
function readAnchor(): Date {
  const raw = readHash('caldate');
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const d = new Date(`${raw}T12:00:00`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

const mode = ref<Mode>(readMode());
const anchor = ref<Date>(readAnchor());   // любая дата внутри текущего окна
const sidebarOpen = ref(false);
const workspaceBody = ref<HTMLElement | null>(null);
const SIDEBAR_MIN = 220;
const SIDEBAR_DEFAULT = 232;
const SIDEBAR_MAX = 520;
const SIDEBAR_STORAGE = 'avateam.calendar.sidebar-width';
const sidebarWidth = ref(SIDEBAR_DEFAULT);
const sidebarMax = ref(SIDEBAR_MAX);
const sidebarDrag = ref<{ pointerId: number; startX: number; startWidth: number } | null>(null);
let sidebarObserver: ResizeObserver | null = null;

function setSidebarWidth(width: number, persist = false): void {
  sidebarWidth.value = Math.round(Math.max(SIDEBAR_MIN, Math.min(sidebarMax.value, width)));
  if (!persist) return;
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE, String(sidebarWidth.value));
  } catch {
    // В приватном режиме настройка может не сохраняться; сама панель работает.
  }
}

function updateSidebarBounds(): void {
  const width = workspaceBody.value?.getBoundingClientRect().width ?? 0;
  sidebarMax.value = width ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width - 420)) : SIDEBAR_MAX;
  setSidebarWidth(sidebarWidth.value);
}

function startSidebarResize(event: PointerEvent): void {
  if (event.button !== 0) return;
  const target = event.currentTarget as HTMLElement;
  target.focus();
  sidebarDrag.value = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth.value };
  target.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function moveSidebarResize(event: PointerEvent): void {
  const drag = sidebarDrag.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  setSidebarWidth(drag.startWidth + event.clientX - drag.startX);
}

function finishSidebarResize(event: PointerEvent, cancel = false): void {
  const drag = sidebarDrag.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  if (cancel) setSidebarWidth(drag.startWidth);
  setSidebarWidth(sidebarWidth.value, true);
  sidebarDrag.value = null;
  const target = event.currentTarget as HTMLElement;
  if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
}

function sidebarResizeKeydown(event: KeyboardEvent): void {
  const step = event.shiftKey ? 48 : 16;
  const width = event.key === 'ArrowRight' ? sidebarWidth.value + step
    : event.key === 'ArrowLeft' ? sidebarWidth.value - step
      : event.key === 'Home' ? SIDEBAR_MIN
        : event.key === 'End' ? sidebarMax.value
          : event.key === 'Enter' ? SIDEBAR_DEFAULT : null;
  if (width === null) return;
  event.preventDefault();
  setSidebarWidth(width, true);
}

onMounted(() => {
  updateSidebarBounds();
  try {
    const saved = Number(window.localStorage.getItem(SIDEBAR_STORAGE));
    if (Number.isFinite(saved) && saved >= SIDEBAR_MIN) setSidebarWidth(saved);
  } catch {
    // Недоступное хранилище не мешает выбрать ширину на время работы.
  }
  if (typeof ResizeObserver !== 'undefined') {
    sidebarObserver = new ResizeObserver(updateSidebarBounds);
    if (workspaceBody.value) sidebarObserver.observe(workspaceBody.value);
  }
});
onBeforeUnmount(() => { sidebarObserver?.disconnect(); });
const miniAnchor = ref<Date>(new Date(anchor.value));
watch(anchor, (date) => { miniAnchor.value = new Date(date); });

watch(mode, (m) => writeHash('cal', m === 'month' ? null : m));
watch(anchor, (d) => {
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  writeHash('caldate', isCalendarToday(d, calendarTimeZone.value) ? null : iso);
});

const HOUR_HEIGHT = 44;                  // высота часа в сетке недели/дня, px
const DAY_START_HOUR = 0;
const DAY_END_HOUR = 23;
const DEFAULT_SCROLL_HOUR = 8;
const HOURS = Array.from({ length: DAY_END_HOUR - DAY_START_HOUR + 1 }, (_, i) => DAY_START_HOUR + i);
const WEEKDAYS = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')];

const timeGridRef = ref<HTMLElement | null>(null);
function scrollToWorkdayStart(): void {
  const el = timeGridRef.value;
  if (!el) return;
  el.scrollTop = Math.max(0, (DEFAULT_SCROLL_HOUR - DAY_START_HOUR) * HOUR_HEIGHT - 4);
}
watch(
  () => [mode.value, timeGridRef.value] as const,
  ([nextMode, el], prev) => {
    const prevMode = prev?.[0];
    const prevEl = prev?.[1];
    if ((nextMode === 'week' || nextMode === 'day') && el && (el !== prevEl || (prevMode !== 'week' && prevMode !== 'day'))) {
      void nextTick(() => scrollToWorkdayStart());
    }
  },
  { immediate: true, flush: 'post' },
);

/**
 * Контрастная поверхность события: мягкий тонированный фон от цвета карточки +
 * 3px левая полоса в полный тон, текст всегда text-foreground (WCAG AA/AAA
 * даже для жёлтых/зелёных/голубых цветов #f59e0b, #10b981, #0ea5e9).
 */
function eventSurfaceStyle(color: string): Record<string, string> {
  return {
    backgroundColor: `color-mix(in srgb, ${color} 16%, var(--card))`,
    borderLeftColor: color,
  };
}

const range = computed(() => calendarRange(anchor.value, mode.value, calendarTimeZone.value));
const isToday = (day: Date): boolean => isCalendarToday(day, calendarTimeZone.value);
/** Время в клетке дня: начало, а в день продолжения — «до 00:30» (GitLab #109). */
const timeOnDay = (ev: CalendarEvent, day: Date): string => eventTimeOnDay(ev, day, calendarTimeZone.value);

const title = computed<string>(() => {
  const d = anchor.value;
  if (mode.value === 'year') return String(d.getFullYear());
  if (mode.value === 'month') return monthYearLabel(d);
  if (mode.value === 'day') {
    return d.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long', year: 'numeric' });
  }
  const from = weekStart(anchor.value);
  const to = addCalendarDays(from, 6);
  const sameMonth = from.getMonth() === to.getMonth();
  const f = from.toLocaleDateString(intlLocale(), sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' });
  const t = to.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  return `${f} — ${t}`;
});

// ── перенос события мышью ──
/*
 * Перетаскивание переносит событие на другой день, сохраняя время.
 *
 * Раньше перенести встречу можно было только через её карточку — открыть,
 * поправить дату, сохранить; на планировании недели это три действия вместо
 * одного движения.
 *
 * Что можно двигать: встречи (меняем начало и конец) и задачи (меняем срок).
 * События внешних календарей — чужие: их владелец Google или Outlook, и
 * менять их у себя значило бы разойтись с источником при первой же синхронизации.
 */
const dragEvent = ref<CalendarEvent | null>(null);
const dragOverDay = ref<string | null>(null);

function canMove(ev: CalendarEvent): boolean {
  return ev.source === 'meeting' || (ev.source === 'task' && ev.recordId != null);
}

/** Та же дата, но с временем исходного события. */
function withDayOf(day: Date, iso: string): Date {
  return moveEventToDay(iso, day, calendarTimeZone.value);
}

async function dropOnDay(day: Date): Promise<void> {
  const ev = dragEvent.value;
  dragEvent.value = null;
  dragOverDay.value = null;
  if (!ev || !canMove(ev)) return;
  if (calendarEventDayKey(ev.startAt, calendarTimeZone.value) === dayKey(day)) return;

  let start: Date;
  try {
    start = withDayOf(day, ev.startAt);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось перенести событие на выбранное время'));
    return;
  }
  const before = events.value;
  const previousScope = taskScopeKey.value;
  const previousRequest = eventRequest.value;
  // Показываем перенос сразу: ожидание ответа сервера на перетаскивании
  // выглядит так, будто карточка не поймалась.
  events.value = events.value.map((x) => (x.id === ev.id
    ? { ...x, startAt: start.toISOString(), endAt: ev.endAt
        ? new Date(start.getTime() + (new Date(ev.endAt).getTime() - new Date(ev.startAt).getTime())).toISOString()
        : null }
    : x));

  try {
    if (ev.source === 'meeting') {
      const id = Number(ev.id.split(':')[1]);
      const endAt = ev.endAt
        ? new Date(start.getTime() + (new Date(ev.endAt).getTime() - new Date(ev.startAt).getTime())).toISOString()
        : null;
      await api.calendar.updateMeeting(id, {
        title: ev.title, startAt: start.toISOString(), endAt,
        allDay: ev.allDay, location: ev.location,
      });
    } else {
      await api.updateRecord(ev.recordId as number, { dueAt: start.toISOString() });
    }
    toast.success(tr('Перенесено на {v0}', { v0: start.toLocaleDateString(intlLocale(), { timeZone: calendarTimeZone.value, day: 'numeric', month: 'long' }) }));
    await load();
  } catch (e) {
    if (taskScopeKey.value === previousScope && eventRequest.value === previousRequest) events.value = before;
    toast.error(e instanceof Error ? e.message : tr('Не удалось перенести'));
  }
}

// ── данные ──
let initializedAnchor = false;
const timezoneReady = ref(false);
const { events, externalSync, externalReady, loading, error, generation: eventRequest, refresh: load } = useCalendarSnapshot(async signal => {
  await loadCalendarTimeZone();
  if (signal.aborted) throw new DOMException(tr('Запрос отменён'), 'AbortError');
  timezoneReady.value = true;
  if (!initializedAnchor) {
    initializedAnchor = true;
    if (!readHash('caldate')) anchor.value = calendarCivilDate(new Date(), calendarTimeZone.value);
    await nextTick();
  }
  if (signal.aborted) throw new DOMException(tr('Запрос отменён'), 'AbortError');
  const { from, to } = range.value;
  // Сотрудник, постановщик и наблюдатель передаются отдельно в taskScopeQuery.
  const scope = taskViewScope.value.mode === 'all' ? 'all' : 'mine';
  return api.calendar.snapshotEvents(from.toISOString(), to.toISOString(), scope, props.teamId ?? null, signal);
});
watch([() => props.teamId, mode, anchor], load, { immediate: true });
watch(taskScopeKey, () => {
  dragEvent.value = null;
  dragOverDay.value = null;
  events.value = [];
  void load();
}, { flush: 'sync' });
watch(calendarTimeZone, () => {
  if (!initializedAnchor) return;
  events.value = [];
  void load();
  void loadSuggestions();
});
watch(() => props.teamId, () => { events.value = []; });

const suggestions = ref<CalendarSuggestion[]>([]);
const suggestionsLoading = ref(false);
const suggestionsError = ref('');
const suggestionsTruncated = ref(false);
const suggestionBusyId = ref<string | null>(null);
let suggestionRequest = 0;

async function loadSuggestions(): Promise<void> {
  const request = ++suggestionRequest;
  suggestionsLoading.value = true;
  suggestionsError.value = '';
  try {
    await loadCalendarTimeZone();
    const result = await api.calendar.suggestions(props.teamId ?? null);
    if (request !== suggestionRequest) return;
    suggestions.value = result.items;
    suggestionsTruncated.value = result.truncated;
  } catch (e) {
    if (request === suggestionRequest) suggestionsError.value = e instanceof Error ? e.message : tr('Не удалось загрузить предложения встреч.');
  } finally {
    if (request === suggestionRequest) suggestionsLoading.value = false;
  }
}
watch(() => props.teamId, () => {
  suggestions.value = [];
  void loadSuggestions();
}, { immediate: true });

async function dismissSuggestion(item: CalendarSuggestion): Promise<void> {
  if (suggestionBusyId.value) return;
  suggestionBusyId.value = item.id;
  try {
    await api.calendar.dismissSuggestion(item.id);
    suggestions.value = suggestions.value.filter((suggestion) => suggestion.id !== item.id);
    await loadSuggestions();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось скрыть предложение'));
  } finally {
    suggestionBusyId.value = null;
  }
}

function refresh(): void {
  void load();
  void loadSuggestions();
}
function meetingSaved(): void {
  refresh();
}

// ── навигация ──
function shift(dir: 1 | -1): void {
  anchor.value = shiftCalendarDate(anchor.value, mode.value, dir);
}
function today(): void { anchor.value = calendarCivilDate(new Date(), calendarTimeZone.value); }
function selectDate(day: Date): void {
  anchor.value = day;
  if (mode.value === 'year') mode.value = 'month';
  sidebarOpen.value = false;
}
function openMonth(date: Date): void {
  anchor.value = date;
  mode.value = 'month';
  sidebarOpen.value = false;
}

// ── раскладка ──
interface Positioned {
  ev: CalendarEvent;
  top: number;
  height: number;
  color: string;
  /** Минуты от полуночи — по ним считается пересечение с соседями. */
  startMin: number;
  endMin: number;
  /** Место в ряду пересекающихся событий и размер этого ряда. */
  column: number;
  columns: number;
}

/**
 * События, разложенные по дням, — один проход по списку.
 *
 * Раньше для каждой клетки сетки перебирался весь массив событий и заново
 * разбирались даты: месяц — это 42 клетки, а шаблон обращается к списку дня
 * трижды, то есть до 126 полных проходов на одну отрисовку. Теперь разбор
 * выполняется один раз и пересчитывается только при смене событий.
 */
const eventsByDay = computed<Map<string, CalendarEvent[]>>(() => {
  const map = new Map<string, CalendarEvent[]>();
  // Событие через полночь — в каждом своём дне, а не только в первом (GitLab #109).
  for (const e of events.value) {
    for (const key of calendarEventDayKeys(e, calendarTimeZone.value, range.value)) {
      const list = map.get(key);
      if (list) list.push(e);
      else map.set(key, [e]);
    }
  }
  // Сортируем по времени начала один раз на день, а не на каждое обращение.
  for (const list of map.values()) {
    list.sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
  }
  return map;
});

const NO_EVENTS: CalendarEvent[] = [];
const eventDays = computed(() => new Set(eventsByDay.value.keys()));

/** События конкретного дня — начавшиеся в нём и продолжающиеся с прошлых суток. */
function eventsOf(day: Date): CalendarEvent[] {
  return eventsByDay.value.get(dayKey(day)) ?? NO_EVENTS;
}

const MONTH_MAX_CELL_ROWS = 4;
function monthVisibleEvents(day: Date): CalendarEvent[] {
  const list = eventsOf(day);
  return list.length > MONTH_MAX_CELL_ROWS ? list.slice(0, MONTH_MAX_CELL_ROWS - 1) : list;
}
function monthOverflowCount(day: Date): number {
  const list = eventsOf(day);
  return list.length > MONTH_MAX_CELL_ROWS ? list.length - (MONTH_MAX_CELL_ROWS - 1) : 0;
}

/**
 * Блоки со временем для сетки недели/дня: позиция, высота и колонка.
 *
 * Раньше все блоки занимали всю ширину дня, и события с одинаковым временем
 * ложились друг на друга: видно было верхнее, нижнее нельзя было ни прочитать,
 * ни нажать. Пересекающиеся события раскладываем по колонкам — как в любом
 * календаре: сколько наложилось, на столько долей и делится ширина.
 */
function timedOf(day: Date): Positioned[] {
  const blocks = eventsOf(day)
    .filter((e) => !e.allDay)
    .map((ev) => {
      // Отрезок внутри этих суток: продолжение с прошлых — с 00:00 (GitLab #109).
      const { startMin, endMin } = eventMinutesOnDay(ev, day, calendarTimeZone.value);
      const fromMin = DAY_START_HOUR * 60;
      const top = ((startMin - fromMin) / 60) * HOUR_HEIGHT;
      const height = Math.max(24, ((Math.max(endMin, startMin + 20) - startMin) / 60) * HOUR_HEIGHT);
      return {
        ev, top: Math.max(0, top), height, color: eventColor(ev),
        startMin, endMin: Math.max(endMin, startMin + 20), column: 0, columns: 1,
      };
    })
    .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);

  // Группа — цепочка событий, связанных пересечениями; ширина делится внутри неё.
  let group: typeof blocks = [];
  let groupEnd = -1;
  const closeGroup = (): void => {
    const columns = group.reduce((max, b) => Math.max(max, b.column + 1), 1);
    for (const b of group) b.columns = columns;
    group = [];
    groupEnd = -1;
  };
  for (const block of blocks) {
    if (group.length && block.startMin >= groupEnd) closeGroup();
    const taken = new Set(group.filter((b) => b.endMin > block.startMin).map((b) => b.column));
    let column = 0;
    while (taken.has(column)) column += 1;
    block.column = column;
    group.push(block);
    groupEnd = Math.max(groupEnd, block.endMin);
  }
  if (group.length) closeGroup();

  return blocks;
}

function allDayOf(day: Date): CalendarEvent[] {
  return eventsOf(day).filter((e) => e.allDay);
}

const monthWeeks = computed<Date[][]>(() => {
  const days = monthDays(anchor.value);
  return Array.from({ length: 6 }, (_, week) => days.slice(week * 7, week * 7 + 7));
});

const weekDays = computed<Date[]>(() => {
  const start = weekStart(anchor.value);
  return Array.from({ length: 7 }, (_, i) => addCalendarDays(start, i));
});

const agendaDays = computed<{ day: Date; list: CalendarEvent[] }[]>(() =>
  weekDays.value.map((day) => ({ day, list: eventsOf(day) })).filter((g) => g.list.length > 0));

const inCurrentMonth = (d: Date): boolean => d.getMonth() === anchor.value.getMonth();

// ── действия ──
const meetingOpen = ref(false);
const accountsOpen = ref(false);
const editing = ref<CalendarEvent | null>(null);

/** Событие внешнего календаря, открытое для чтения. */
const externalEvent = ref<CalendarEvent | null>(null);
const externalOpen = ref(false);
/** Названия подключённых календарей: подписываем, откуда пришло событие. */
const calendarNames = ref<Map<number, string>>(new Map());
const externalCalendarName = computed<string | null>(() => {
  const id = externalEvent.value?.calendarAccountId;
  return id != null ? calendarNames.value.get(id) ?? null : null;
});

function openEvent(ev: CalendarEvent): void {
  if (ev.source === 'task' && ev.recordId != null) { emit('open-record', ev.recordId); return; }
  if (ev.source === 'meeting') {
    editing.value = ev;
    selectedSuggestion.value = null;
    meetingPrefill.value = null;
    pasteOnOpen.value = false;
    meetingOpen.value = true;
    return;
  }
  // Внешнее событие править нельзя, но посмотреть время, место и ссылку — можно.
  // Раньше клик по нему не делал ничего, и адрес созвона оставался недоступен.
  externalEvent.value = ev;
  externalOpen.value = true;
  if (!calendarNames.value.size) void loadCalendarNames();
}

/** Список подключённых календарей — только ради подписи в карточке события. */
async function loadCalendarNames(): Promise<void> {
  try {
    const list = await api.calendar.accounts();
    calendarNames.value = new Map(list.map((a) => [a.id, a.name || a.provider]));
  } catch {
    // Подпись необязательна: без неё карточка просто не назовёт календарь.
  }
}
/*
 * День клика уходит в диалог, а не в якорь окна.
 *
 * Раньше двойной клик по 15-му числу открывал «Новую встречу» с сегодняшней
 * датой (диалог брал `new Date()`), а заодно сдвигал якорь календаря — и режим
 * «День» показывал уже не сегодня. Дата теперь передаётся явно.
 */
const meetingDay = ref<Date | null>(null);
const selectedSuggestion = ref<CalendarSuggestion | null>(null);
const meetingPrefill = ref<CalendarInvitationDraft | null>(null);
const pasteOnOpen = ref(false);

function newMeeting(day?: Date): void {
  editing.value = null;
  meetingDay.value = day ?? null;
  selectedSuggestion.value = null;
  meetingPrefill.value = null;
  pasteOnOpen.value = false;
  meetingOpen.value = true;
}

function acceptSuggestion(item: CalendarSuggestion): void {
  editing.value = null;
  meetingDay.value = null;
  selectedSuggestion.value = item;
  meetingPrefill.value = item;
  pasteOnOpen.value = false;
  meetingOpen.value = true;
}

function pasteMeeting(): void {
  newMeeting();
  pasteOnOpen.value = true;
}

/** Показать все события дня: переключаемся в режим «День» по клику на «+N ещё». */
function openDay(day: Date): void {
  anchor.value = day;
  mode.value = 'day';
}
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-border bg-card" data-calendar-workspace>
    <header class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <div class="mr-auto flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-foreground lg:hidden"
          :aria-label="tr('Предложения и мини-календарь')"
          :aria-expanded="sidebarOpen"
          aria-controls="calendar-sidebar"
          @click="sidebarOpen = !sidebarOpen"
        ><PanelLeft class="size-4" /></Button>
        <GlassIcon name="calendar" :size="20" class="hidden sm:inline-block" />
        <span class="text-sm font-semibold">{{ tr('Календарь') }}</span>
        <Button type="button" variant="ghost" size="icon-sm" :aria-label="tr('Новая встреча')" :title="tr('Новая встреча')" @click="newMeeting()"><Plus class="size-4" /></Button>
      </div>

      <ButtonGroup :aria-label="tr('Вид календаря')" class="order-3 w-full sm:order-none sm:w-auto">
        <Button
          v-for="m in MODES"
          :key="m.key"
          type="button"
          variant="outline"
          size="xs"
          class="flex-1 px-1.5 sm:flex-none sm:px-3"
          :selected="mode === m.key"
          :aria-pressed="mode === m.key"
          :data-calendar-mode="m.key"
          @click="mode = m.key"
        >{{ m.label }}</Button>
      </ButtonGroup>

      <!-- Фильтр и кнопки периода переносятся отдельно, в том числе при выборе сотрудника. -->
      <TaskScopePicker class="ml-auto max-w-full flex-wrap" />
      <div class="ml-auto flex shrink-0 items-center gap-1 sm:ml-0">
        <ButtonGroup :aria-label="tr('Период календаря')">
          <Button type="button" variant="outline" size="icon-xs" :aria-label="tr('Предыдущий период')" @click="shift(-1)"><ChevronLeft class="size-4" /></Button>
          <Button type="button" variant="outline" size="xs" @click="today">{{ tr('Сегодня') }}</Button>
          <Button type="button" variant="outline" size="icon-xs" :aria-label="tr('Следующий период')" @click="shift(1)"><ChevronRight class="size-4" /></Button>
        </ButtonGroup>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="loading || suggestionsLoading"
          :title="tr('Обновить календарь')"
          :aria-label="tr('Обновить календарь')"
          @click="refresh"
        ><RefreshCw class="size-3.5" :class="{ 'animate-spin': loading || suggestionsLoading }" /></Button>
      </div>
    </header>

    <div ref="workspaceBody" class="relative flex min-h-0 flex-1" :style="{ '--calendar-sidebar-width': `${sidebarWidth}px` }">
      <Button
        v-if="sidebarOpen"
        type="button"
        variant="ghost"
        size="xs"
        class="absolute inset-0 z-20 h-auto w-auto rounded-none border-0 bg-foreground/10 p-0 hover:bg-foreground/10 motion-safe:active:translate-y-0 active:bg-foreground/10 lg:hidden"
        :aria-label="tr('Закрыть панель предложений')"
        @click="sidebarOpen = false"
      />
      <aside id="calendar-sidebar" class="w-[232px] shrink-0 flex-col border-r border-border bg-card lg:static lg:z-auto lg:flex lg:w-[var(--calendar-sidebar-width)] lg:bg-muted/15" :class="sidebarOpen ? 'absolute inset-y-0 left-0 z-30 flex shadow-xl' : 'hidden'" :data-sidebar-width="sidebarWidth">
        <div class="hidden justify-end px-3 pt-2 lg:flex">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-6 gap-1 rounded px-1.5 text-xs text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :aria-label="sidebarWidth > SIDEBAR_DEFAULT ? tr('Сузить панель предложений') : tr('Расширить панель предложений')"
            :disabled="sidebarWidth <= SIDEBAR_DEFAULT && sidebarWidth >= sidebarMax"
            @click="setSidebarWidth(sidebarWidth > SIDEBAR_DEFAULT ? SIDEBAR_DEFAULT : Math.min(380, sidebarMax), true)"
          ><ChevronsLeftRight class="size-3.5" /> {{ sidebarWidth > SIDEBAR_DEFAULT ? tr('Сузить') : tr('Расширить') }}</Button>
        </div>
        <CalendarInbox :items="suggestions" :loading="suggestionsLoading" :error="suggestionsError" :truncated="suggestionsTruncated" :busy-id="suggestionBusyId" :time-zone="calendarTimeZone" @accept="acceptSuggestion" @dismiss="dismissSuggestion" @record="emit('open-record', $event)" @paste="pasteMeeting" @retry="loadSuggestions" />
        <div class="shrink-0 border-t border-border px-3 py-3">
          <CalendarMiniMonth :date="miniAnchor" :selected="anchor" :event-days="eventDays" :time-zone="calendarTimeZone" navigation @select="selectDate" @month="openMonth" @shift="miniAnchor = shiftCalendarDate(miniAnchor, 'month', $event)" />
          <p v-if="timezoneReady" class="mt-2 truncate px-1 text-xs text-muted-foreground" :title="calendarTimeZone" data-calendar-timezone>{{ calendarTimeZone }}</p>
        </div>
        <Button type="button" variant="ghost" size="default" class="h-10 shrink-0 justify-start gap-2 rounded-none border-0 border-t border-border px-4 text-xs text-muted-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5" @click="accountsOpen = true"><Link2 class="size-3.5" /> {{ tr('Подключить календарь') }}</Button>
      </aside>

      <div
        role="separator" tabindex="0" aria-orientation="vertical" :aria-label="tr('Ширина панели предложений')"
        aria-controls="calendar-sidebar" aria-describedby="calendar-sidebar-resize-help"
        :aria-valuemin="SIDEBAR_MIN" :aria-valuemax="sidebarMax" :aria-valuenow="sidebarWidth" :aria-valuetext="tr('{v0} пикселей', { v0: sidebarWidth })"
        class="panel-resize-handle absolute inset-y-0 z-10 hidden w-6 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:flex"
        :data-dragging="sidebarDrag" :style="{ left: `${sidebarWidth}px` }"
        @pointerdown="startSidebarResize" @pointermove="moveSidebarResize" @pointerup="finishSidebarResize" @pointercancel="finishSidebarResize($event, true)"
        @keydown="sidebarResizeKeydown" @dblclick="setSidebarWidth(SIDEBAR_DEFAULT, true)"
      ></div>
      <p id="calendar-sidebar-resize-help" class="sr-only">{{ tr('Перетащите границу или измените ширину стрелками влево и вправо. Home — минимальная ширина, End — максимальная, Enter — исходная.') }}</p>

      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <div class="flex shrink-0 items-center gap-2 px-4 pb-3 pt-4">
          <h2 class="text-xl font-semibold tracking-tight sm:text-2xl" aria-live="polite" data-calendar-title>{{ capitalizeFirst(title) }}</h2>
          <Loader2 v-if="loading" class="size-4 animate-spin text-muted-foreground" :aria-label="tr('Загружаем события')" />
          <span v-if="timezoneReady && !error && !loading" class="ml-auto hidden text-xs text-muted-foreground sm:block">{{ eventsCountLabel(events.length) }}</span>
        </div>
        <Banner v-if="error" tone="danger" class="mx-4 mb-3 px-3 py-2">
          {{ error }}
          <template #actions>
            <Button type="button" variant="outline" size="xs" class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10" @click="load">{{ tr('Повторить') }}</Button>
          </template>
        </Banner>
        <CalendarSyncStatus class="mx-4 mb-3" :accounts="externalSync.accounts" :loading="loading" @retry="load" @configure="accountsOpen = true" />

        <CalendarYear v-if="mode === 'year'" :date="anchor" :event-days="eventDays" :time-zone="calendarTimeZone" @day="openDay" @month="openMonth" />

    <!-- ── МЕСЯЦ ── -->
    <div v-else-if="mode === 'month'" class="flex min-h-0 flex-1 flex-col overflow-auto" data-calendar-month>
      <div class="grid shrink-0 grid-cols-7 border-b border-t border-border">
        <div v-for="(w, index) in WEEKDAYS" :key="w" class="px-2 py-2 text-right text-xs font-medium text-muted-foreground" :class="index > 4 ? 'bg-muted/25' : ''">{{ w }}</div>
      </div>
      <div class="grid min-h-[840px] min-w-[560px] flex-1 grid-cols-7 grid-rows-[repeat(6,minmax(140px,1fr))]">
        <template v-for="(week, wi) in monthWeeks" :key="wi">
          <div
            v-for="day in week" :key="dayKey(day)"
            :data-calendar-date="localDateParts(day).date"
            class="flex min-h-0 min-w-0 flex-col overflow-hidden border-b border-r border-border p-1 transition-colors hover:bg-muted/20 [&:nth-child(7n)]:border-r-0"
            :class="[
              inCurrentMonth(day) ? ((day.getDay() === 0 || day.getDay() === 6) ? 'bg-muted/20' : '') : 'bg-muted/30',
              dragOverDay === dayKey(day) ? 'ring-2 ring-inset ring-primary/60' : '',
            ]"
            @dblclick="newMeeting(day)"
            @dragover.prevent="dragEvent ? (dragOverDay = dayKey(day)) : undefined"
            @dragleave="dragOverDay === dayKey(day) ? (dragOverDay = null) : undefined"
            @drop.prevent="dropOnDay(day)"
          >
            <div class="mb-1 flex shrink-0 items-center justify-end">
              <Button
                type="button"
                :variant="isToday(day) ? 'default' : 'ghost'"
                size="icon-xs"
                class="size-6 rounded-full p-0 text-xs tabular-nums"
                :class="isToday(day) ? 'font-semibold' : inCurrentMonth(day) ? 'font-normal text-foreground' : 'font-normal text-muted-foreground'"
                :aria-label="tr('События на {v0}', { v0: day.toLocaleDateString(intlLocale(), { day: 'numeric', month: 'long' }) })"
                :aria-current="isToday(day) ? 'date' : undefined"
                @click="openDay(day)"
              >{{ day.getDate() }}</Button>
            </div>
            <div class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-hidden">
              <Button
                v-for="ev in monthVisibleEvents(day)" :key="ev.id"
                type="button"
                variant="ghost"
                size="xs"
                :draggable="canMove(ev)"
                class="flex h-auto min-h-6 w-full shrink-0 items-center justify-start gap-1 truncate rounded-sm border-0 px-1 py-0.5 text-left text-xs font-normal leading-tight"
                :style="ev.allDay ? { background: `color-mix(in srgb, ${eventColor(ev)} 15%, transparent)` } : undefined"
                :class="[
                  canMove(ev) ? 'cursor-grab active:cursor-grabbing' : '',
                  dragEvent?.id === ev.id ? 'opacity-50' : '',
                ]"
                :title="canMove(ev) ? tr('{v0} — можно перетащить на другой день', { v0: ev.title }) : ev.title"
                @click="openEvent(ev)"
                @dragstart="dragEvent = ev"
                @dragend="dragEvent = null; dragOverDay = null"
              >
                <span class="size-1.5 shrink-0 rounded-full" :style="{ background: eventColor(ev) }"></span>
                <span v-if="!ev.allDay" class="shrink-0 tabular-nums text-muted-foreground">{{ timeOnDay(ev, day) }}</span>
                <span class="truncate">{{ ev.title }}</span>
              </Button>
              <Button
                v-if="monthOverflowCount(day) > 0"
                type="button"
                variant="ghost"
                size="xs"
                class="mt-auto h-6 w-full shrink-0 justify-start truncate rounded px-1 text-left text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                :title="tr('Показать все события {v0}-го', { v0: day.getDate() })"
                @click.stop="openDay(day)"
              >
                +{{ monthOverflowCount(day) }} {{ tr('ещё') }} </Button>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- ── НЕДЕЛЯ / ДЕНЬ: часовая сетка ── -->
    <div v-else-if="mode === 'week' || mode === 'day'" ref="timeGridRef" class="min-h-0 flex-1 overflow-auto rounded-card border border-border bg-card">
      <!-- заголовки дней -->
      <div class="sticky top-0 z-10 flex border-b border-border bg-card/95 backdrop-blur-sm">
        <div class="w-14 shrink-0 border-r border-border"></div>
        <div
          v-for="day in (mode === 'day' ? [anchor] : weekDays)" :key="dayKey(day)"
          class="flex-1 border-r border-border px-2 py-1.5 text-center last:border-r-0"
        >
          <div class="text-xs uppercase tracking-wide text-muted-foreground">{{ WEEKDAYS[(day.getDay() + 6) % 7] }}</div>
          <div
            class="mx-auto mt-0.5 grid size-6 place-items-center rounded-full text-xs"
            :class="isToday(day) ? 'bg-primary font-semibold text-primary-foreground' : 'text-foreground'"
          >{{ day.getDate() }}</div>
          <!-- события на весь день -->
          <div v-if="allDayOf(day).length" class="mt-1 space-y-0.5">
            <Button
              v-for="ev in allDayOf(day)" :key="ev.id"
              type="button"
              variant="ghost"
              size="xs"
              class="flex h-auto min-h-6 w-full items-center justify-start truncate rounded-r-sm rounded-l-[2px] border-0 border-l-[3px] px-1.5 py-0.5 text-left text-xs font-medium text-foreground ring-1 ring-inset ring-border/40 hover:brightness-95 dark:hover:brightness-110"
              :style="eventSurfaceStyle(eventColor(ev))"
              :title="ev.title"
              @click="openEvent(ev)"
            >{{ ev.title }}</Button>
          </div>
        </div>
      </div>

      <!-- часовая шкала + колонки -->
      <div class="flex pt-2.5">
        <div class="w-14 shrink-0 border-r border-border">
          <div
            v-for="h in HOURS" :key="h"
            class="relative border-b border-border/60 pr-1.5 text-right text-xs leading-none tabular-nums text-muted-foreground"
            :style="{ height: `${HOUR_HEIGHT}px` }"
          ><span class="absolute right-1.5 -top-1.5">{{ String(h).padStart(2, '0') }}:00</span></div>
        </div>
        <div
          v-for="day in (mode === 'day' ? [anchor] : weekDays)" :key="dayKey(day)"
          class="relative flex-1 border-r border-border last:border-r-0"
          :class="dragOverDay === dayKey(day) ? 'bg-primary/5' : ''"
          @dblclick="newMeeting(day)"
          @dragover.prevent="dragEvent ? (dragOverDay = dayKey(day)) : undefined"
          @dragleave="dragOverDay === dayKey(day) ? (dragOverDay = null) : undefined"
          @drop.prevent="dropOnDay(day)"
        >
          <!-- фон часов -->
          <div
            v-for="h in HOURS" :key="h"
            class="border-b border-border/60"
            :class="isToday(day) ? 'bg-primary/[0.03]' : ''"
            :style="{ height: `${HOUR_HEIGHT}px` }"
          ></div>
          <!-- события -->
          <Button
            v-for="p in timedOf(day)" :key="p.ev.id"
            type="button"
            variant="ghost"
            size="xs"
            :draggable="canMove(p.ev)"
            class="absolute block h-auto overflow-hidden whitespace-normal rounded-r-md rounded-l-[2px] border-0 border-l-[3px] px-1.5 py-0.5 text-left text-xs font-normal text-foreground shadow-sm ring-1 ring-inset ring-border/40 hover:brightness-95 dark:hover:brightness-110"
            :class="[
              canMove(p.ev) ? 'cursor-grab active:cursor-grabbing' : '',
              dragEvent?.id === p.ev.id ? 'opacity-50' : '',
            ]"
            @dragstart="dragEvent = p.ev"
            @dragend="dragEvent = null; dragOverDay = null"
            :style="{
              top: `${p.top}px`, height: `${p.height}px`,
              ...eventSurfaceStyle(p.color),
              left: `calc(${(p.column / p.columns) * 100}% + 2px)`,
              width: `calc(${100 / p.columns}% - 4px)`,
            }"
            :title="`${timeOnDay(p.ev, day)} ${p.ev.title}`"
            @click.stop="openEvent(p.ev)"
          >
            <div class="truncate font-medium">{{ p.ev.title }}</div>
            <div v-if="p.height > 32" class="truncate text-muted-foreground">{{ timeOnDay(p.ev, day) }}</div>
          </Button>
        </div>
      </div>
    </div>

    <!-- ── СПИСОК (повестка) ── -->
    <div v-else class="min-h-0 flex-1 overflow-auto rounded-card border border-border bg-card">
      <div v-if="!agendaDays.length && !loading && !error && externalReady" class="px-4 py-16 text-center text-sm text-muted-foreground"> {{ tr('На эту неделю событий нет.') }} </div>
      <div v-for="g in agendaDays" :key="dayKey(g.day)">
        <div class="flex items-center justify-between border-b border-border bg-muted/30 px-3 py-1.5">
          <span class="text-xs font-semibold" :class="isToday(g.day) ? 'text-primary' : 'text-muted-foreground'">
            {{ g.day.toLocaleDateString(intlLocale(), { weekday: 'short', day: 'numeric', month: 'long' }) }}
          </span>
          <span class="text-xs text-muted-foreground">{{ g.list.length }}</span>
        </div>
        <Button
          v-for="ev in g.list" :key="ev.id"
          type="button"
          variant="ghost"
          size="sm"
          class="flex h-auto w-full items-center justify-start gap-3 rounded-none border-0 border-b border-border/60 px-3 py-2 text-left font-normal hover:bg-row-hover [&_svg:not(.v5b-glass-icon)]:size-3"
          @click="openEvent(ev)"
        >
          <span class="w-24 shrink-0 text-xs tabular-nums text-muted-foreground">
            {{ ev.allDay ? tr('весь день') : timeOnDay(ev, g.day) }}
          </span>
          <span class="size-2 shrink-0 rounded-full" :style="{ background: eventColor(ev) }"></span>
          <span class="min-w-0 flex-1 truncate text-sm">{{ ev.title }}</span>
          <span v-if="ev.location" class="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground sm:flex">
            <MapPin class="size-3" /> {{ ev.location }}
          </span>
        </Button>
      </div>
    </div>

      </div>
    </div>

    <MeetingDialog v-model:open="meetingOpen" :meeting="editing" :day="meetingDay" :suggestion="selectedSuggestion" :prefill="meetingPrefill" :paste-on-open="pasteOnOpen" @saved="meetingSaved" @open-record="emit('open-record', $event)" />
    <ExternalEventDialog
      v-model:open="externalOpen"
      :event="externalEvent"
      :calendar-name="externalCalendarName"
    />
    <CalendarAccountsDialog v-model:open="accountsOpen" @changed="load" />
  </div>
</template>
