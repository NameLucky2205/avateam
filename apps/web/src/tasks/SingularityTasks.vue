<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { api, type RecordFull, type StatusRow } from '../api';
import { isOpen } from '../records/list-model';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { currentUser } from '../auth';
import { type FilterConditions } from '../filters';
import { dslContextOf, fetchAllRecords, recordQuery } from '../records/server-query';
import { folderBuckets, folderFilter, FOLDER_KEYS, type FolderCtx, type FolderKey } from './task-folders';
import { taskScopeKey, taskViewScope, setTaskViewScope } from './task-view-scope';
import { api as apiClient } from '../api';
import { CalendarDays, CornerDownLeft, Flag, Plus, Tag, Settings2, GlassIcon, type GlassIconName } from '@/components/icons';
import { parseQuickAdd } from './quick-parse';
import { useTaskTransition } from '../records/task-transition';
import DevBlockedMoveDialog from '../dev/DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from '../dev/DevReturnReasonDialog.vue';
import { withReturnReasonPrompt } from '../records/return-reason-prompt';
import { confirmBlockedClose, isCompletingStatus } from '../dev/board-cards';
import { priorityOf, isFavorite, isSomeday, type TaskRow, type TaskStatus } from './task-meta';
import TaskItem from './TaskItem.vue';
import TaskDetailSheet from './TaskDetailSheet.vue';
import TaskScopeNote from './TaskScopeNote.vue';
import TaskFilterPanel from './TaskFilterPanel.vue';
import { isValidTimezone, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { browserTimeZone } from '../browser-timezone';
import { calendarCivilDate, calendarDaysDiff, recordCivilDate } from '../calendar/calendar-layout';
import { calendarTimeZone, loadCalendarTimeZone } from '../calendar/calendar-timezone';
import { t as tr, intlLocale } from '@/i18n';
const TaskSettingsDialog = defineAsyncComponent(() => import('./TaskSettingsDialog.vue'));
const settingsOpen = ref(false);

const props = defineProps<{ teamId?: number | null; filter?: FilterConditions; mobile?: boolean }>();
const emit = defineEmits<{ (e: 'open-record', id: number, typeKey: string): void }>();
const filtersOpen = defineModel<boolean>('filtersOpen', { default: false });

// Фильтр левого меню И выбранную папку применяет СЕРВЕР (см. load): tasks уже
// содержит ровно то, что нужно показать. Счётчики папок приходят отдельным
// запросом, посчитанные по тем же условиям, — разойтись с содержимым они больше
// не могут.
const folderCtx = computed<FolderCtx>(() => ({ statuses: statuses.value, now: new Date() }));

/* ── состояние ── */
const statuses = ref<TaskStatus[]>([]);
const tasks = ref<TaskRow[]>([]);
// Сколько задач в открытой папке ВСЕГО (цифра сервера) и упёрлись ли в потолок.
const total = ref(0);
const truncated = ref(false);
const loading = ref(false);
const error = ref('');
let requestGeneration = 0;
const quickAdd = ref('');
const submitting = ref(false);
const quickInput = ref<HTMLInputElement | null>(null);
const detailOpen = ref(false);
const detailId = ref<number | null>(null);

interface Folder { key: FolderKey; name: string; glass: GlassIconName }
const FOLDERS: readonly Folder[] = [
  { key: 'today', name: tr('Сегодня'), glass: 'sun' },
  { key: 'plans', name: tr('Планы'), glass: 'calendar' },
  { key: 'inbox', name: tr('Входящие'), glass: 'inbox' },
  { key: 'favorites', name: tr('Избранное'), glass: 'star' },
  { key: 'someday', name: tr('Когда-нибудь'), glass: 'clock' },
  { key: 'all', name: tr('Все'), glass: 'tasks' },
  { key: 'done', name: tr('Выполненные'), glass: 'circle-check' },
];
const activeFolder = ref<FolderKey>('today');

/* ── даты (в часовом поясе профиля/организации, без зависимости от пояса браузера — #578) ── */
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const fallbackTimeZone = browserTimeZone() ?? 'UTC';
const timezoneFailed = ref(false);
const activeTimeZone = computed<string>(() => {
  const zone = timezoneFailed.value ? fallbackTimeZone : calendarTimeZone.value;
  return isValidTimezone(zone) ? zone : fallbackTimeZone;
});
const todayStart = () => calendarCivilDate(new Date(), activeTimeZone.value);
function dueDayStart(t: TaskRow): Date | null {
  return recordCivilDate(t.dueAt, activeTimeZone.value);
}
function formatCivilDate(d: Date): string {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12))
    .toLocaleDateString(intlLocale(), { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
}

/* ── статусы ── */
const initialStatusKey = computed(() =>
  statuses.value.find((s) => s.is_initial)?.key ?? statuses.value.find((s) => s.active)?.key ?? statuses.value[0]?.key ?? null);
const doneStatusKey = computed(() => statuses.value.find((s) => !s.active)?.key ?? null);
/**
 * Закрыта ли задача — то же правило, что у папок на сервере (lifeState) и у
 * списка: без системного статуса решает статус Planfix (жучок №150).
 */
function isDone(t: TaskRow): boolean {
  return !isOpen(t as unknown as RecordFull, statuses.value as unknown as StatusRow[]);
}

/* ── умные папки ── */
// Счётчики приходят с сервера одним запросом (POST /api/records/counts) по тем
// же условиям, по которым отбирается содержимое папки. Пока запрос не вернулся —
// нули, а не цифры от прошлого фильтра.
const counts = ref<Record<FolderKey, number>>(
  Object.fromEntries(FOLDER_KEYS.map((k) => [k, 0])) as Record<FolderKey, number>,
);

// сортировка: высокий приоритет вверх, затем по сроку (ближайший раньше)
function sortTasks(list: TaskRow[]): TaskRow[] {
  return [...list].sort((a, b) => {
    const pa = priorityOf(a) ?? 9, pb = priorityOf(b) ?? 9;
    if (pa !== pb) return pa - pb;
    const da = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
    const db = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
    return da - db;
  });
}
// Содержимое папки отбирает сервер; здесь остаётся только порядок показа
// (приоритет, затем срок) — правило показа, а не отбора.
const visibleTasks = computed(() =>
  activeFolder.value === 'done' ? tasks.value : sortTasks(tasks.value));

/* ── группировка ленты по срокам (как в SingularityApp: Просрочено / Сегодня / …) ──
   В папках без дат («Входящие», «Когда-нибудь») группировка не нужна. */
interface TaskGroup { key: string; title: string; tasks: TaskRow[]; overdue?: boolean }

const GROUPLESS: readonly FolderKey[] = ['inbox', 'someday', 'done'];

const groups = computed<TaskGroup[]>(() => {
  const list = visibleTasks.value;
  if (GROUPLESS.includes(activeFolder.value)) return [{ key: 'all', title: '', tasks: list }];

  const today = todayStart();
  const buckets: Record<string, TaskGroup> = {
    overdue: { key: 'overdue', title: tr('Просрочено'), tasks: [], overdue: true },
    today: { key: 'today', title: tr('Сегодня'), tasks: [] },
    tomorrow: { key: 'tomorrow', title: tr('Завтра'), tasks: [] },
    week: { key: 'week', title: tr('На этой неделе'), tasks: [] },
    later: { key: 'later', title: tr('Позже'), tasks: [] },
    nodate: { key: 'nodate', title: tr('Без срока'), tasks: [] },
  };
  for (const t of list) {
    const d = dueDayStart(t);
    if (!d) { buckets['nodate']!.tasks.push(t); continue; }
    const diff = calendarDaysDiff(today, d);
    if (diff < 0) buckets['overdue']!.tasks.push(t);
    else if (diff === 0) buckets['today']!.tasks.push(t);
    else if (diff === 1) buckets['tomorrow']!.tasks.push(t);
    else if (diff <= 7) buckets['week']!.tasks.push(t);
    else buckets['later']!.tasks.push(t);
  }
  return Object.values(buckets).filter((g) => g.tasks.length > 0);
});

/*
 * На экран выводим порцию строк, остальное — по кнопке.
 *
 * Папка «Все» — это тысячи задач, и все они рисовались разом: в DOM набегало
 * под 65 тысяч узлов, вкладка на секунды замирала, а следующий раздел
 * открывался только после того, как поток освободится. Порция закрывает экран
 * с запасом, а «показать ещё» доступно там же, внизу списка.
 */
const PAGE_ROWS = 200;
const shownRows = ref(PAGE_ROWS);

// Смена папки, фильтра или поиска начинает показ заново — иначе после
// «показать ещё» новая папка открывалась бы сразу тысячей строк.
watch([activeFolder, () => props.filter, () => props.teamId, taskScopeKey], () => { shownRows.value = PAGE_ROWS; });

const totalRows = computed(() => groups.value.reduce((n, g) => n + g.tasks.length, 0));

/** Те же секции, но обрезанные до shownRows строк суммарно. */
const visibleGroups = computed<TaskGroup[]>(() => {
  let left = shownRows.value;
  const out: TaskGroup[] = [];
  for (const g of groups.value) {
    if (left <= 0) break;
    out.push(g.tasks.length <= left ? g : { ...g, tasks: g.tasks.slice(0, left) });
    left -= g.tasks.length;
  }
  return out;
});

const hiddenRows = computed(() => Math.max(0, totalRows.value - shownRows.value));

// Плоский порядок строк — для навигации стрелками (совпадает с тем, что на экране).
const flatTasks = computed<TaskRow[]>(() => visibleGroups.value.flatMap((g) => g.tasks));
const activeFolderName = computed(() => {
  const name = FOLDERS.find((f) => f.key === activeFolder.value)?.name ?? '';
  const scope = taskViewScope.value.mode;
  const prefix = scope === 'created' ? tr('Я постановщик') : scope === 'watching' ? tr('Наблюдаю') : '';
  return prefix ? (activeFolder.value === 'all' ? prefix : `${prefix} · ${name}`) : name;
});
function openParticipation(mode: 'created' | 'watching'): void {
  filtersOpen.value = false;
  activeFolder.value = 'all';
  setTaskViewScope({ mode });
}
const emptyHint = computed<string>(() => ({
  today: tr('На сегодня всё чисто. Хорошего дня!'),
  plans: tr('Запланированных задач пока нет.'),
  inbox: tr('Входящие пусты — ничего не ждёт сортировки.'),
  favorites: tr('Нет избранных задач. Отметьте звёздочкой важное — соберётся здесь.'),
  someday: tr('Пусто. Сюда откладывают то, что не горит, но забывать нельзя.'),
  all: tr('Задач нет. Добавьте первую сверху.'),
  done: tr('Выполненных задач ещё нет.'),
}[activeFolder.value]));

/* ── чип срока ── */
/** 23:59 — срок «на весь день»: так сервер хранит дату без времени (жучок №137). */
const END_OF_DAY_MINUTES = 23 * 60 + 59;

function dueChip(t: TaskRow): { label: string; overdue: boolean } | null {
  const d = dueDayStart(t);
  if (!d || !t.dueAt) return null;
  const diff = calendarDaysDiff(todayStart(), d);
  const overdue = diff < 0 && !isDone(t);
  let label: string;
  if (diff === 0) label = tr('сегодня');
  else if (diff === 1) label = tr('завтра');
  else if (diff === -1) label = tr('вчера');
  else label = formatCivilDate(d);
  // добавим время, если оно выбрано, а не «весь день» (голая дата, полночь,
  // полдень по умолчанию или 23:59 в часовом поясе профиля — так сервер хранит
  // срок, заданный датой без времени; #578)
  const raw = t.dueAt.trim();
  if (!DATE_ONLY_RE.test(raw)) {
    const dt = new Date(raw);
    const parts = zonedParts(dt, activeTimeZone.value);
    const hm = parts.hour * 60 + parts.minute;
    if (hm !== 0 && hm !== END_OF_DAY_MINUTES && !(dt.getUTCHours() === 12 && dt.getUTCMinutes() === 0)) {
      label += ` ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
    }
  }
  return { label, overdue };
}

/* ── живое превью разбора ── */
const preview = computed(() => parseQuickAdd(quickAdd.value));
/*
 * Превью показываем, как только что-то введено, — и тогда, когда дата не
 * распознана. Срок у задачи обязателен (docs/agent/domain.md), и без даты быстрый
 * ввод ставит «сегодня»; раньше это происходило молча, и задача становилась
 * «сегодня 09:00» (жучок №184). Теперь срок по умолчанию назван до Enter, а
 * сервер хранит его как конец дня — до полуночи задача не просрочена.
 */
const hasPreview = computed(() => quickAdd.value.trim().length > 0);
const defaultDueHint = tr('Срок у задачи обязателен: без даты ставим конец сегодняшнего дня. ')
  + tr('Другой срок — словом («завтра», «в пятницу», «12.11 15:00») или потом в карточке.');
function previewDate(): string | null {
  const iso = preview.value.dueAt;
  if (!iso) return null;
  // Голая дата YYYY-MM-DD (GitLab #328): new Date('2026-12-12') — полночь UTC,
  // в Якутске показала бы «09:00». Разбираем как местный календарный день без времени.
  if (DATE_ONLY_RE.test(iso)) {
    const [y, m, day] = iso.split('-').map(Number);
    return new Date(Date.UTC(y!, (m ?? 1) - 1, day ?? 1, 12))
      .toLocaleDateString(intlLocale(), { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });
  }
  const d = new Date(iso);
  const day = d.toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
  const hm = d.getHours() * 60 + d.getMinutes();
  return hm !== 0 ? `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : day;
}
const PRIO_LABEL: Record<number, string> = { 1: tr('важно'), 2: tr('средний'), 3: tr('низкий') };

/* ── данные ── */

/** Общая часть условия: фильтр левого меню + команда. Папка добавляется поверх. */
function baseQuery() {
  return recordQuery({
    objectTypeKey: 'task', teamId: props.teamId, filter: props.filter,
    ctx: dslContextOf(currentUser.value?.id, statuses.value),
  });
}

/** Счётчики всех папок одним запросом. */
async function loadCounts(generation: number): Promise<void> {
  const res = await apiClient.recordCounts({
    ...baseQuery(),
    buckets: folderBuckets(folderCtx.value),
  });
  if (generation !== requestGeneration) return;
  counts.value = { ...counts.value, ...(res.counts as Record<FolderKey, number>) };
}

/**
 * Чей ответ сейчас на экране: папка + фильтр + команда.
 *
 * Папку меняли — а на экране до ответа сервера оставались строки прежней:
 * «Планы 3» с тремя просроченными задачами из «Сегодня», хотя в меню у
 * «Планов» стояло 1 (жучок №164). Строки другой папки за ответ на новую не
 * выдаём: пока он не пришёл — пусто и «…» у заголовка.
 */
let shownKey = '';
function requestKey(): string {
  return `${activeFolder.value}:${props.teamId ?? 'all'}:${JSON.stringify(props.filter ?? {})}`;
}

async function load() {
  const generation = ++requestGeneration;
  loading.value = true; error.value = '';
  const key = requestKey();
  if (key !== shownKey) {
    tasks.value = [];
    total.value = 0;
    truncated.value = false;
    shownKey = key;
  }
  try {
    await loadCalendarTimeZone()
      .then(() => { timezoneFailed.value = false; })
      .catch(() => { timezoneFailed.value = true; });
    if (generation !== requestGeneration) return;
    // Статусы нужны и папкам, и транслятору фильтра, поэтому грузим их первыми.
    const meta = await api.objectType('task');
    if (generation !== requestGeneration) return;
    statuses.value = meta.statuses as unknown as TaskStatus[];

    // Ленту наполняем по мере прихода страниц: папка «Все» — это несколько
    // заходов, и до правки всё это время экран был пуст. Страницы прежней
    // загрузки (сменили папку/фильтр) отбрасываются сверкой поколения.
    const list = await fetchAllRecords(recordQuery({
      objectTypeKey: 'task',
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, statuses.value),
      extra: folderFilter(activeFolder.value, folderCtx.value),
    }), undefined, (partial) => {
      if (generation !== requestGeneration) return;
      tasks.value = partial.rows as unknown as TaskRow[];
      total.value = partial.total;
      truncated.value = partial.truncated;
    });
    if (generation !== requestGeneration) return;
    tasks.value = list.rows as unknown as TaskRow[];
    total.value = list.total;
    truncated.value = list.truncated;

    // Счётчики — после статусов и параллельно не нужны: их запрос дешёвый
    // (один проход), а ошибка в нём не должна ронять сам список.
    await loadCounts(generation).catch(() => { /* счётчики best-effort */ });
  } catch (e) { if (generation === requestGeneration) error.value = (e as Error).message; }
  finally { if (generation === requestGeneration) loading.value = false; }
}
onMounted(load);
// Папка теперь часть запроса, а не браузерной раскладки, — её смена перезагружает список.
watch(() => [props.teamId, props.filter, activeFolder.value], load, { deep: true });
watch(calendarTimeZone, () => { timezoneFailed.value = false; });
watch(taskScopeKey, () => {
  tasks.value = [];
  total.value = 0;
  truncated.value = false;
  counts.value = Object.fromEntries(FOLDER_KEYS.map((key) => [key, 0])) as Record<FolderKey, number>;
  detailOpen.value = false;
  void load();
}, { flush: 'sync' });

async function submitQuickAdd() {
  // Enter дважды подряд — одна задача, а не две (GitLab #112).
  if (submitting.value) return;
  const parsed = parseQuickAdd(quickAdd.value);
  if (!parsed.title && !quickAdd.value.trim()) return;
  submitting.value = true; error.value = '';
  try {
    const data: Record<string, unknown> = {};
    if (parsed.priority) data['priority'] = parsed.priority;
    if (parsed.tags.length) data['tags'] = parsed.tags;
    // Правило: у задачи обязаны быть исполнитель и срок. При быстром вводе
    // постановщик берёт задачу на себя, а срок по умолчанию — сегодня (назван в
    // превью); и то, и другое потом меняется в карточке. Дата без времени —
    // сервер хранит её как 23:59 в поясе организации, а не полночь UTC, которая
    // в Якутске была «сегодня 09:00» и просрочкой с утра (жучок №184).
    const me = currentUser.value?.id;
    if (!me) { toast.error(tr('Нужен вход в систему')); return; }
    await api.createRecord({
      objectTypeKey: 'task',
      title: parsed.title || quickAdd.value.trim(),
      dueAt: parsed.dueAt ?? todayIso(),
      assigneeIds: [me],
      teamId: props.teamId ?? undefined,
      data,
    });
    quickAdd.value = '';
    await load();
  } catch (e) { toast.error((e as Error).message); }
  finally { submitting.value = false; }
}

/** Сегодняшняя дата в виде YYYY-MM-DD в часовом поясе профиля — срок по умолчанию при быстром вводе. */
function todayIso(): string {
  const p = zonedParts(new Date(), activeTimeZone.value);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const beginTransition = useTaskTransition();
async function toggleDone(t: TaskRow) {
  const target = isDone(t) ? initialStatusKey.value : doneStatusKey.value;
  if (!target) { toast.error(tr('Нет подходящего статуса')); return; }
  try {
    // Задача с открытым блокером — тем же вопросом, что на доске «Разработки».
    if (isCompletingStatus(statuses.value.find((s) => s.key === target))
      && !(await confirmBlockedClose(blockerDialog.value, t.id))) return;
    const transition = beginTransition(t.id);
    const changed = await withReturnReasonPrompt(
      (returnAnswer) => transition.run((closeChildren) =>
        api.setStatus(t.id, target, undefined, returnAnswer ? { closeChildren, ...returnAnswer } : { closeChildren })),
      () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
    );
    if (changed !== undefined && transition.current()) await load();
  }
  catch (e) { toast.error((e as Error).message); }
}

function openTask(t: TaskRow) { detailId.value = t.id; detailOpen.value = true; }

/* ── быстрые действия ── */
// Правим только свой флаг в data, остальные поля не трогаем (сервер мержит объект целиком).
//
// Возвращает, удалось ли. Было: ошибку гасили здесь же, и вызывающий следом
// показывал «В избранном» — красный и зелёный тосты подряд, а флаг не менялся
// (аудит QA 16.10.2026, M11).
async function patchData(t: TaskRow, patch: Record<string, unknown>): Promise<boolean> {
  try {
    await api.updateRecord(t.id, { data: { ...(t.data ?? {}), ...patch } });
    await load();
    return true;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить задачу'));
    return false;
  }
}

async function toggleStar(t: TaskRow): Promise<void> {
  const next = !isFavorite(t);
  if (!await patchData(t, { favorite: next })) return;
  toast.success(next ? tr('В избранном') : tr('Убрано из избранного'));
}

async function toggleSomeday(t: TaskRow): Promise<void> {
  const next = !isSomeday(t);
  if (!await patchData(t, { someday: next })) return;
  toast.success(next ? tr('Отложено в «Когда-нибудь»') : tr('Возвращено в работу'));
}

/** Перенести срок на завтра в часовом поясе профиля, сохранив время (если было). */
async function snooze(t: TaskRow): Promise<void> {
  const tz = activeTimeZone.value;
  const today = zonedParts(new Date(), tz);
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  const ty = tomorrow.getUTCFullYear();
  const tm = tomorrow.getUTCMonth() + 1;
  const td = tomorrow.getUTCDate();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const dateOnly = `${ty}-${pad(tm)}-${pad(td)}`;
  let dueAt: string;
  if (!t.dueAt || DATE_ONLY_RE.test(t.dueAt.trim())) {
    dueAt = dateOnly;
  } else {
    const orig = new Date(t.dueAt);
    if (Number.isNaN(orig.getTime())) {
      dueAt = dateOnly;
    } else {
      const p = zonedParts(orig, tz);
      const hm = p.hour * 60 + p.minute;
      dueAt = hm === END_OF_DAY_MINUTES
        ? dateOnly
        : zonedTimeToInstant(tz, ty, tm, td, p.hour, p.minute, p.second).toISOString();
    }
  }
  try {
    await api.updateRecord(t.id, { dueAt });
    await load();
    toast.success(tr('Перенесено на завтра'));
  } catch (e) { toast.error((e as Error).message); }
}

/* ── клавиатура: ↑/↓ ведут по списку, Enter открывает, Space выполняет ── */
const activeId = ref<number | null>(null);

// Курсор не должен «висеть» на исчезнувшей задаче при смене папки/после действия.
watch(flatTasks, (list) => {
  if (activeId.value != null && !list.some((t) => t.id === activeId.value)) {
    activeId.value = list[0]?.id ?? null;
  }
});
watch(activeFolder, () => { activeId.value = null; });

function moveCursor(delta: 1 | -1): void {
  const list = flatTasks.value;
  if (!list.length) return;
  const idx = list.findIndex((t) => t.id === activeId.value);
  const next = idx < 0 ? 0 : Math.min(list.length - 1, Math.max(0, idx + delta));
  const target = list[next];
  if (!target) return;
  activeId.value = target.id;
  requestAnimationFrame(() => {
    document.querySelector(`[data-task-id="${target.id}"]`)?.scrollIntoView({ block: 'nearest' });
  });
}

function currentTask(): TaskRow | null {
  return flatTasks.value.find((t) => t.id === activeId.value) ?? null;
}

function onKey(e: KeyboardEvent) {
  if (filtersOpen.value || e.defaultPrevented) return;
  const el = e.target as HTMLElement;
  if (el?.closest?.('button, select, [role="dialog"], [role="alertdialog"]')) return;
  const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  const altDigit = e.altKey && !e.ctrlKey && !e.metaKey
    ? (/^Digit([1-7])$/.exec(e.code)?.[1] ?? (e.key >= '1' && e.key <= '7' ? e.key : null))
    : null;
  if (altDigit) {
    const f = FOLDERS[Number(altDigit) - 1];
    if (f) { activeFolder.value = f.key; e.preventDefault(); }
    return;
  }
  if (typing || detailOpen.value) return;
  const plainKey = !e.ctrlKey && !e.metaKey && !e.altKey;
  if (plainKey && (e.code === 'KeyN' || e.key === 'n' || e.key === 'N' || e.key === 'т' || e.key === 'Т')) { quickInput.value?.focus(); e.preventDefault(); return; }
  if (e.key === 'ArrowDown') { moveCursor(1); e.preventDefault(); return; }
  if (e.key === 'ArrowUp') { moveCursor(-1); e.preventDefault(); return; }

  const t = currentTask();
  if (!t) return;
  if (e.key === 'Enter') { openTask(t); e.preventDefault(); }
  else if (e.key === ' ') { void toggleDone(t); e.preventDefault(); }
  else if (plainKey && (e.code === 'KeyS' || e.key === 's' || e.key === 'S' || e.key === 'ы' || e.key === 'Ы')) { void toggleStar(t); e.preventDefault(); }
  else if (plainKey && (e.code === 'KeyD' || e.key === 'd' || e.key === 'D' || e.key === 'в' || e.key === 'В')) { void snooze(t); e.preventDefault(); }
}
onMounted(() => window.addEventListener('keydown', onKey));
onUnmounted(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <!-- minmax(0,1fr), а не 1fr: дорожка «1fr» не уже своего содержимого, и
       название без пробелов в 300 символов растягивало всю страницу вбок
       (жучок №183). -->
  <div class="grid grid-cols-1 gap-6 md:grid-cols-[220px_minmax(0,1fr)]">
    <!-- умные папки -->
    <TaskFilterPanel v-model:open="filtersOpen" :mobile="!!mobile">
    <aside class="flex flex-col gap-1.5 md:border-r md:border-border/75 md:pr-4">
      <template v-if="currentUser?.isStaff !== false">
        <Button type="button" variant="ghost" size="sm" :selected="taskViewScope.mode === 'created'" :aria-pressed="taskViewScope.mode === 'created'" class="h-auto shrink-0 justify-start gap-2.5 px-3 py-2 text-left text-sm" :class="taskViewScope.mode === 'created' ? 'font-medium' : 'font-normal text-foreground/75'" @click="openParticipation('created')"><GlassIcon name="users" :size="19" />{{ tr('Я постановщик') }}</Button>
        <Button type="button" variant="ghost" size="sm" :selected="taskViewScope.mode === 'watching'" :aria-pressed="taskViewScope.mode === 'watching'" class="h-auto shrink-0 justify-start gap-2.5 px-3 py-2 text-left text-sm" :class="taskViewScope.mode === 'watching' ? 'font-medium' : 'font-normal text-foreground/75'" @click="openParticipation('watching')"><GlassIcon name="eye" :size="19" />{{ tr('Наблюдаю') }}</Button>
      </template>
      <div v-if="currentUser?.isStaff !== false" class="my-1 hidden border-t border-border/70 md:block" aria-hidden="true" />
      <Button
        v-for="f in FOLDERS" :key="f.key"
        type="button"
        variant="ghost"
        size="sm"
        :selected="activeFolder === f.key"
        :aria-pressed="activeFolder === f.key"
        class="h-auto shrink-0 justify-start gap-2.5 px-3 py-2 text-sm md:shrink"
        :class="activeFolder === f.key
          ? 'font-medium'
          : 'font-normal text-foreground/75'"
        @click="activeFolder = f.key; filtersOpen = false"
      >
        <GlassIcon :name="f.glass" :size="19" />
        <span class="flex-1 text-left">{{ f.name }}</span>
        <span
          v-if="counts[f.key]"
          class="text-xs tabular-nums"
          :class="activeFolder === f.key ? 'text-text-accent' : 'text-muted-foreground'"
        >{{ counts[f.key] }}</span>
      </Button>
    </aside>
    </TaskFilterPanel>

    <!-- лента -->
    <section class="min-w-0">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <h2 class="text-lg font-semibold">{{ activeFolderName }}</h2>
        <!-- Цифра у заголовка — это размер папки, как в левом меню. Раньше здесь
             стояло число загруженных: в меню «Все 4755», в заголовке «Все 2000». -->
        <!-- Размер папки — цифра сервера, та же, что у пункта меню; пока ответ
             не пришёл — многоточие, а не число прежней папки (жучок №164). -->
        <Badge variant="secondary">{{ loading && !tasks.length ? '…' : total }}</Badge>
        <!-- Набор упёрся в потолок догрузки: честно говорим, что показано не всё
             (та же подпись, что в календаре), иначе часть выдаётся за целое. -->
        <Badge
          v-if="truncated"
          variant="secondary"
          class="gap-1 font-normal text-status-warning-fg"
          :title="tr('Фильтры и группировка на экране работают только по загруженным записям — сузьте выборку панелью слева.')"
        > {{ tr('показаны первые') }} {{ tasks.length }} {{ tr('из') }} {{ total }}
        </Badge>
        <TaskScopeNote />
        <Button v-if="currentUser?.isStaff !== false" size="sm" variant="outline" class="ml-auto" @click="settingsOpen = true"><Settings2 class="size-4" />{{ tr('Шаблоны и правила') }}</Button>
      </div>

      <!-- быстрый ввод + превью -->
      <div v-if="activeFolder !== 'done'" class="mb-5">
        <div class="flex items-center gap-2.5 rounded-xl border border-control bg-surface-card px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-[border-color,box-shadow] duration-150 focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-ring/30">
          <Plus class="size-4 shrink-0 text-primary/80" />
          <input
            ref="quickInput"
            v-model="quickAdd"
            class="min-h-6 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            :placeholder="tr('Новая задача… «купить кофе завтра в 9:00 #дом !важно»')"
            :disabled="submitting"
            @keyup.enter="submitQuickAdd"
          />
          <kbd v-if="!quickAdd" class="hidden items-center gap-1 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-xs font-medium text-muted-foreground sm:flex">N</kbd>
          <Button v-else type="button" variant="default" size="xs" class="h-auto min-h-6 gap-1 px-2.5 py-1 [&_svg:not(.v5b-glass-icon)]:size-3.5" :aria-label="tr('Добавить задачу')" @click="submitQuickAdd">
            <CornerDownLeft class="size-3.5" />
          </Button>
        </div>
        <!-- превью распознанного -->
        <div v-if="hasPreview" class="mt-1.5 flex flex-wrap items-center gap-1.5 pl-1 text-xs">
          <span class="text-muted-foreground">{{ preview.tokens.length ? tr('Распознано:') : tr('Будет создано:') }}</span>
          <span v-if="previewDate()" class="inline-flex items-center gap-1 rounded-full bg-status-info-bg px-2 py-0.5 font-medium text-status-info-fg"><CalendarDays class="size-3" aria-hidden="true" />{{ previewDate() }}</span>
          <span
            v-else
            class="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground"
            :title="defaultDueHint"
          ><CalendarDays class="size-3" aria-hidden="true" />{{ tr('сегодня — срок по умолчанию') }}</span>
          <span v-if="preview.priority" class="inline-flex items-center gap-1 rounded-full bg-status-danger-bg px-2 py-0.5 font-medium text-status-danger-fg"><Flag class="size-3" aria-hidden="true" />{{ PRIO_LABEL[preview.priority] }}</span>
          <span v-for="t in preview.tags" :key="t" class="inline-flex items-center gap-1 rounded-full bg-[var(--color-ai-subtle)] px-2 py-0.5 font-medium text-[var(--color-ai-text)]"><Tag class="size-3" aria-hidden="true" />{{ t }}</span>
        </div>
      </div>

      <div v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{{ error }}</div>

      <!-- лента: секции по срокам (Просрочено / Сегодня / Завтра / …) -->
      <div v-else class="-mx-3">
        <template v-for="g in visibleGroups" :key="g.key">
          <div
            v-if="g.title"
            class="mt-4 flex items-center gap-2 px-3 pb-1.5 first:mt-0"
          >
            <span
              class="size-1.5 shrink-0 rounded-full"
              :class="g.overdue ? 'bg-destructive' : 'bg-primary'"
              aria-hidden="true"
            />
            <span
              class="text-xs font-semibold"
              :class="g.overdue ? 'text-status-danger-fg' : 'text-foreground/80'"
            >{{ g.title }}</span>
            <span class="rounded-full bg-muted px-1.5 py-0.5 text-xs leading-none tabular-nums text-muted-foreground">{{ g.tasks.length }}</span>
            <span class="h-px flex-1 bg-border/80"></span>
          </div>
          <div v-for="t in g.tasks" :key="t.id" :data-task-id="t.id">
            <TaskItem
              :task="t"
              :done="isDone(t)"
              :due-chip="dueChip(t)"
              :active="t.id === activeId"
              @toggle="toggleDone(t)"
              @open="openTask(t)"
              @star="toggleStar(t)"
              @snooze="snooze(t)"
              @someday="toggleSomeday(t)"
            />
          </div>
        </template>
        <div v-if="!visibleTasks.length && !loading" class="px-3 py-16 text-center text-sm text-muted-foreground">
          {{ emptyHint }}
        </div>
        <!-- Остаток списка: строки рисуются порциями, чтобы вкладка не замирала. -->
        <div v-if="hiddenRows > 0" class="mt-3 flex justify-center px-3">
          <Button variant="outline" size="sm" @click="shownRows += PAGE_ROWS"> {{ tr('Показать ещё') }} {{ Math.min(PAGE_ROWS, hiddenRows) }} {{ tr('из') }} {{ hiddenRows }}
          </Button>
        </div>
        <!-- подсказка по клавишам -->
        <div v-if="visibleTasks.length" class="mt-4 hidden flex-wrap items-center gap-x-3 gap-y-1 px-3 text-xs text-muted-foreground md:flex">
          <span><kbd class="rounded border px-1">↑</kbd><kbd class="ml-0.5 rounded border px-1">↓</kbd> {{ tr('выбор') }}</span>
          <span><kbd class="rounded border px-1">Enter</kbd> {{ tr('открыть') }}</span>
          <span><kbd class="rounded border px-1">{{ tr('Пробел') }}</kbd> {{ tr('выполнить') }}</span>
          <span><kbd class="rounded border px-1">S</kbd> {{ tr('в избранное') }}</span>
          <span><kbd class="rounded border px-1">D</kbd> {{ tr('на завтра') }}</span>
          <span><kbd class="rounded border px-1">N</kbd> {{ tr('новая') }}</span>
        </div>
      </div>
    </section>

    <TaskDetailSheet
      v-model:open="detailOpen"
      :task-id="detailId"
      :statuses="statuses"
      @updated="load"
      @open-full="(id) => emit('open-record', id, 'task')"
    />
  </div>
  <DevBlockedMoveDialog ref="blockerDialog" />
  <DevReturnReasonDialog ref="returnReasonDialog" />
  <TaskSettingsDialog v-if="settingsOpen" v-model:open="settingsOpen" @created="(id) => { detailId = id; detailOpen = true; load(); }" />
</template>
