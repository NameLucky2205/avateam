<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api, type GanttLink, type RecordLinkKind, type RecordRow, type StatusRow } from './api';
import { routeRelatedRecord } from './records/related-record';
import { currentUser } from './auth';
import { browserTimeZone } from './browser-timezone';
import { calendarCivilDate, recordCivilDate } from './calendar/calendar-layout';
import { calendarTimeZone, loadCalendarTimeZone } from './calendar/calendar-timezone';
import { type FilterConditions } from './filters';
import { dslContextOf, fetchAllRecords, recordQuery } from './records/server-query';
import { toast } from '@/components/ui/sonner';
import { partialLoad } from '@/lib/partial-load';
import { taskScopeKey } from './tasks/task-view-scope';
import RecordDetailSheet from './records/RecordDetailSheet.vue';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { RefreshCw, CalendarOff, GanttChartSquare } from '@/components/icons';
import { priorityDef, priorityOf } from './tasks/task-meta';
import { nestByParent, placeBar, type BarPlacement } from './gantt-model';
import { t, intlLocale } from '@/i18n';

// ---- props ----
const props = defineProps<{ objectTypeKey: string; teamId?: number | null; filter?: FilterConditions }>();
const emit = defineEmits<{ 'open-record': [id: number, typeKey: string] }>();

// статусы типа объекта — нужны панель-фильтру (open/done); грузятся вместе с записями
const statuses = ref<StatusRow[]>([]);

// ---- константы ----
const MS_PER_DAY = 86_400_000;
const DAY_WIDTH = 32; // px на день
const ROW_HEIGHT = 40; // px высота строки трека
const MAX_DAYS = 120; // верхняя граница окна; шире — кламп вокруг сегодня
const PAD_DAYS = 3; // запас по краям диапазона
const NAME_COL_WIDTH = 220; // px фиксированной левой колонки
const MONTHS = [
  t('янв'), t('фев'), t('мар'), t('апр'), t('май'), t('июн'),
  t('июл'), t('авг'), t('сен'), t('окт'), t('ноя'), t('дек'),
] as const;
const WEEKDAYS_SHORT = [t('вс'), t('пн'), t('вт'), t('ср'), t('чт'), t('пт'), t('сб')] as const;

// ---- состояние ----
const records = ref<RecordRow[]>([]);
// Сколько подходит под условие всего (цифра сервера) и упёрлись ли в потолок.
const total = ref(0);
const truncated = ref(false);
const links = ref<GanttLink[]>([]);
const loading = ref(false);
const error = ref('');
let requestGeneration = 0;

// карточка записи (детальная панель)
const detailOpen = ref(false);
const detailId = ref<number | null>(null);
/** Связанная запись из карточки: своего типа — здесь же, чужого — в её разделе (жучок №198). */
async function showRelated(id: number): Promise<void> {
  const route = await routeRelatedRecord(id, props.objectTypeKey, (rid) => api.record(rid));
  if (route.kind === 'own') { detailId.value = id; detailOpen.value = true; return; }
  detailOpen.value = false;
  emit('open-record', id, route.typeKey);
}

// ---- даты (в часовом поясе организации/пользователя, без мутаций Date) ----
const fallbackTimeZone = browserTimeZone() ?? 'UTC';
const timezoneFailed = ref(false);
const activeTimeZone = computed<string>(() => (timezoneFailed.value ? fallbackTimeZone : calendarTimeZone.value));

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);
}
// целое число дней между двумя началами суток (по UTC-полночи, чтобы DST не сбивал счёт)
function daysBetween(a: Date, b: Date): number {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ub - ua) / MS_PER_DAY);
}
const today = computed<Date>(() => calendarCivilDate(new Date(), activeTimeZone.value));

// старт записи (теперь типизирован в RecordRow)
function startAtOf(r: RecordRow): string | null {
  return r.startAt;
}


// Панель-фильтр применил сервер (см. load) — второй проход в браузере считал бы
// по загруженной части набора и снова расходился бы со счётчиками.
const visibleRecords = computed<RecordRow[]>(() => records.value);

// ---- модель полосы записи ----
interface GanttBar {
  record: RecordRow;
  start: Date; // начало дня старта
  end: Date; // начало дня окончания (включительно)
  hasDates: boolean; // есть ли хоть одна реальная дата (start/due)
  color: string;
  overdue: boolean;
  /** Уровень вложенности: подзадача стоит под родителем с отступом (жучок №156). */
  depth: number;
}

// статус «завершён» — для подсветки просрочки (done-статусы не считаем просроченными)
function isDoneStatus(r: RecordRow): boolean {
  const st = statuses.value.find((s) => s.key === r.statusKey);
  // в этой метамодели нет явного флага done; ориентируемся на неактивные статусы как «закрытые»
  return st ? st.active === false : false;
}

// цвет полосы: статус приоритетнее, иначе приоритет задачи, иначе бренд-primary
function barColor(r: RecordRow): string {
  if (r.statusColor) return r.statusColor;
  const pd = priorityDef(priorityOf(r));
  if (pd) {
    if (pd.level === 1) return 'var(--color-danger-icon)';
    if (pd.level === 2) return 'var(--color-warning-icon)';
    return 'var(--color-text-disabled)';
  }
  return 'var(--gantt-primary)';
}

// строим полосу записи: старт = startAt || createdAt, конец = dueAt || старт
function buildBar(r: RecordRow, depth = 0, timeZone = activeTimeZone.value): GanttBar {
  const start = recordCivilDate(startAtOf(r), timeZone);
  const due = recordCivilDate(r.dueAt, timeZone);
  const created = recordCivilDate(r.createdAt, timeZone);
  const hasDates = Boolean(start || due);
  const currentToday = today.value;

  // фактический старт полосы
  const s = start ?? created ?? due ?? currentToday;
  // фактический конец полосы: не раньше старта
  let e = due ?? start ?? created ?? currentToday;
  if (daysBetween(s, e) < 0) e = s; // защита от перевёрнутого диапазона

  const overdue = due !== null && daysBetween(currentToday, due) < 0 && !isDoneStatus(r);

  return { record: r, start: s, end: e, hasDates, color: barColor(r), overdue, depth };
}

// все полосы (включая «без срока» — для отдельной строки без бара); подзадачи —
// сразу под родителем (поиск отдаёт parentId, RecordRow его просто не описывает)
const bars = computed<GanttBar[]>(() => {
  const timeZone = activeTimeZone.value;
  return nestByParent(visibleRecords.value as Array<RecordRow & { parentId?: number | null }>)
    .map(({ row, depth }) => buildBar(row, depth, timeZone));
});

// записи с реальными датами — определяют диапазон шкалы
const datedBars = computed<GanttBar[]>(() => bars.value.filter((b) => b.hasDates));

const undatedCount = computed<number>(() => bars.value.reduce((n, b) => (b.hasDates ? n : n + 1), 0));

// ---- диапазон временной шкалы ----
interface Timeline {
  start: Date; // первый день шкалы (начало суток)
  days: number; // число дней в окне
}

const timeline = computed<Timeline>(() => {
  const dated = datedBars.value;
  const currentToday = today.value;
  if (!dated.length) {
    // пусто — текущий месяц
    const first = new Date(currentToday.getFullYear(), currentToday.getMonth(), 1, 12);
    const last = new Date(currentToday.getFullYear(), currentToday.getMonth() + 1, 0, 12);
    return { start: first, days: daysBetween(first, last) + 1 };
  }

  let min = dated[0]!.start;
  let max = dated[0]!.end;
  for (const b of dated) {
    if (daysBetween(b.start, min) > 0) min = b.start;
    if (daysBetween(max, b.end) > 0) max = b.end;
  }

  // запас по краям
  let start = addDays(min, -PAD_DAYS);
  let end = addDays(max, PAD_DAYS);
  let span = daysBetween(start, end) + 1;

  // окно слишком широкое — кламп вокруг сегодня
  if (span > MAX_DAYS) {
    start = addDays(currentToday, -Math.floor(MAX_DAYS / 3));
    span = MAX_DAYS;
  }
  return { start, days: Math.max(span, 1) };
});

const gridWidth = computed<number>(() => timeline.value.days * DAY_WIDTH);

// ---- модель колонок-дней ----
interface DayCol {
  date: Date;
  index: number;
  isWeekend: boolean;
  isToday: boolean;
  isFirstOfMonth: boolean;
}

/**
 * Фон сетки: вертикальная линия через каждый день.
 *
 * Выходные подсвечивать фоном не получится — они идут не через равный шаг после
 * начала периода, а по календарю; их рисуем отдельным лёгким слоем ниже.
 */
const gridBackground = computed(() => ({
  backgroundImage: `repeating-linear-gradient(to right,
    var(--border) 0 1px, transparent 1px ${DAY_WIDTH}px)`,
  opacity: '0.3',
}));

const dayCols = computed<DayCol[]>(() => {
  const { start, days } = timeline.value;
  const currentToday = today.value;
  const cols: DayCol[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(start, i);
    const wd = date.getDay();
    cols.push({
      date,
      index: i,
      isWeekend: wd === 0 || wd === 6,
      isToday: daysBetween(currentToday, date) === 0,
      isFirstOfMonth: date.getDate() === 1,
    });
  }
  return cols;
});

// группировка дней по месяцам для верхней строки шапки
interface MonthSpan {
  key: string;
  label: string;
  span: number; // число дней
}
const monthSpans = computed<MonthSpan[]>(() => {
  const spans: MonthSpan[] = [];
  for (const col of dayCols.value) {
    const label = `${MONTHS[col.date.getMonth()] ?? ''} ${col.date.getFullYear()}`;
    const last = spans[spans.length - 1];
    if (last && last.label === label) last.span += 1;
    else spans.push({ key: `${label}-${col.index}`, label, span: 1 });
  }
  return spans;
});

// позиция «сегодня» в пикселях (или null, если вне окна)
const todayOffset = computed<number | null>(() => {
  const idx = daysBetween(timeline.value.start, today.value);
  if (idx < 0 || idx >= timeline.value.days) return null;
  return idx * DAY_WIDTH + DAY_WIDTH / 2;
});

/**
 * Где полоса относительно шкалы. Шкала шире 120 дней прижимается к сегодня, и
 * задача со сроком 01.01.2020 оказывалась за её левым краем: строка пустая,
 * пометки нет (жучок №156). Теперь такие задачи помечены стрелкой с датой,
 * а задевающие край — обрезаны по нему.
 */
function placementOf(bar: GanttBar): BarPlacement {
  return placeBar(
    daysBetween(timeline.value.start, bar.start),
    daysBetween(timeline.value.start, bar.end),
    timeline.value.days,
  );
}

// геометрия полосы записи в пикселях (только для полос, задевающих шкалу)
function barStyle(bar: GanttBar): Record<string, string> {
  const p = placementOf(bar);
  if (p.kind !== 'inside') return { display: 'none' };
  const left = p.offsetDays * DAY_WIDTH;
  const width = Math.max(p.lengthDays * DAY_WIDTH - 4, DAY_WIDTH - 4);
  return { left: `${left + 2}px`, width: `${width}px` };
}

/**
 * Контрастный стиль полосы Ганта: мягкий тонированный фон + 3px левая акцентная
 * полоса + контрастный text-foreground (WCAG AA для любых цветов статусов).
 */
function barSurfaceStyle(bar: GanttBar): Record<string, string> {
  const geom = barStyle(bar);
  if (geom.display === 'none') return geom;
  return {
    ...geom,
    backgroundColor: `color-mix(in srgb, ${bar.color} 18%, var(--card))`,
    borderLeftColor: bar.color,
  };
}

/** «01.01.2020» — дата у стрелки «срок за краем шкалы». */
function shortDay(d: Date): string {
  return d.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// ---- оверлей стрелок-зависимостей ----
// Координаты считаем в той же системе, что бары: x=0 — левый край блока названий,
// поэтому к смещению внутри трека добавляем NAME_COL_WIDTH. Рисуем только связи
// kind ∈ {depends, blocks} между видимыми барами, у которых есть даты (есть бар).

// геометрия бара в пикселях оверлея (или null, если бара нет/он не на экране)
interface BarGeom { left: number; right: number; cy: number }

// индекс строки записи по её id (порядок = порядок bars)
const rowIndexById = computed<Map<number, number>>(() => {
  const m = new Map<number, number>();
  bars.value.forEach((b, i) => m.set(b.record.id, i));
  return m;
});

function geomForRecord(id: number): BarGeom | null {
  const idx = rowIndexById.value.get(id);
  if (idx == null) return null;
  const bar = bars.value[idx];
  if (!bar || !bar.hasDates) return null; // нет бара — нечего соединять
  const cy = idx * ROW_HEIGHT + ROW_HEIGHT / 2;
  const p = placementOf(bar);
  // Полоса за краем шкалы — стрелка связи упирается в край, где стоит пометка.
  if (p.kind === 'before') return { left: NAME_COL_WIDTH + 2, right: NAME_COL_WIDTH + 2, cy };
  if (p.kind === 'after') {
    const edge = NAME_COL_WIDTH + gridWidth.value - 2;
    return { left: edge, right: edge, cy };
  }
  const left = NAME_COL_WIDTH + p.offsetDays * DAY_WIDTH + 2;
  const width = Math.max(p.lengthDays * DAY_WIDTH - 4, DAY_WIDTH - 4);
  return { left, right: left + width, cy };
}

// цвет стрелки по виду связи
const LINK_COLORS: Record<RecordLinkKind, string> = {
  depends: 'var(--color-info-icon)', // синий
  blocks: 'var(--color-danger-icon)', // красный
  rel: 'var(--color-border-strong)', // серый (пунктир)
  duplicate: 'var(--color-border-strong)', // дубль — не зависимость, рисуется как «связана»
};

// одна нарисованная связь: кривая Безье от правого края from к левому краю to
interface LinkArrow { id: number; d: string; color: string; dashed: boolean; markerId: string }

const linkArrows = computed<LinkArrow[]>(() => {
  const out: LinkArrow[] = [];
  for (const link of links.value) {
    const from = geomForRecord(link.fromId);
    const to = geomForRecord(link.toId);
    if (!from || !to) continue; // одна из записей не на экране — пропускаем

    // старт у правого края from-бара, финиш — у левого края to-бара
    const sx = from.right;
    const sy = from.cy;
    const ex = to.left;
    const ey = to.cy;
    // горизонтальный «вылет» управляющих точек: тем больше, чем дальше по X
    const dx = Math.max(24, Math.min(80, Math.abs(ex - sx) / 2));
    const d = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${ex - dx} ${ey}, ${ex} ${ey}`;
    out.push({
      id: link.id,
      d,
      color: LINK_COLORS[link.kind],
      dashed: link.kind === 'rel',
      markerId: `gantt-arrow-${link.kind}`,
    });
  }
  return out;
});

// размеры SVG-слоя (полная ширина блока + высота всех строк)
const overlayWidth = computed<number>(() => NAME_COL_WIDTH + gridWidth.value);
const overlayHeight = computed<number>(() => bars.value.length * ROW_HEIGHT);

// есть ли вообще зависимости (depends/blocks) для показа легенды
const hasDependencyLinks = computed<boolean>(() =>
  links.value.some((l) => l.kind === 'depends' || l.kind === 'blocks'),
);

// исполнитель + статус мелкой строкой под названием
function subtitle(r: RecordRow): string {
  const who = r.assignees[0]?.name ?? '';
  const st = r.statusName ?? '';
  if (who && st) return `${who} · ${st}`;
  return who || st || t('без исполнителя');
}

// подсказка по полосе: диапазон дат
function barTitle(bar: GanttBar): string {
  const fmt = (d: Date): string =>
    `${WEEKDAYS_SHORT[d.getDay()] ?? ''} ${d.getDate()} ${MONTHS[d.getMonth()] ?? ''}`;
  const title = bar.record.title || t('(без названия)');
  if (!bar.hasDates) return t('{v0} · без срока', { v0: title });
  return `${title} · ${fmt(bar.start)} → ${fmt(bar.end)}`;
}

// ---- данные ----
async function load(): Promise<void> {
  const generation = ++requestGeneration;
  loading.value = true;
  error.value = '';
  try {
    // Статусы нужны транслятору панель-фильтра (open/done), поэтому грузим их
    // ДО выборки, а не параллельно с ней.
    // Без статусов фильтр «открытые/закрытые» уходит неполным, без связей не
    // видно стрелок зависимостей — экран рисуем, но говорим, чего на нём нет.
    const parts = partialLoad();
    const [, meta] = await Promise.all([
      loadCalendarTimeZone()
        .then(() => { timezoneFailed.value = false; })
        .catch(() => { timezoneFailed.value = true; }),
      parts.part(api.objectType(props.objectTypeKey), null, t('статусы для фильтра')),
    ]);
    if (generation !== requestGeneration) return;
    statuses.value = meta?.statuses ?? [];
    const [recs, lns] = await Promise.all([
      fetchAllRecords(recordQuery({
        objectTypeKey: props.objectTypeKey,
        teamId: props.teamId,
        filter: props.filter,
        ctx: dslContextOf(currentUser.value?.id, statuses.value),
      })),
      parts.part(api.ganttLinks(props.objectTypeKey), [] as GanttLink[], t('связи между задачами')),
    ]);
    if (generation !== requestGeneration) return;
    const partsMessage = parts.message();
    if (partsMessage) toast.error(partsMessage, { id: 'gantt-parts' });
    records.value = recs.rows;
    total.value = recs.total;
    truncated.value = recs.truncated;
    links.value = lns;
  } catch (e) {
    if (generation === requestGeneration) error.value = e instanceof Error ? e.message : t('Не удалось загрузить диаграмму');
  } finally {
    if (generation === requestGeneration) loading.value = false;
  }
}

function openRecord(r: RecordRow): void {
  detailId.value = r.id;
  detailOpen.value = true;
}

// перезагрузка при смене типа/команды/фильтра
watch(() => [props.objectTypeKey, props.teamId, props.filter], load, { immediate: true, deep: true });
watch(taskScopeKey, () => {
  if (props.objectTypeKey !== 'task') return;
  records.value = [];
  links.value = [];
  total.value = 0;
  truncated.value = false;
  detailOpen.value = false;
  void load();
}, { flush: 'sync' });
watch(calendarTimeZone, () => { timezoneFailed.value = false; });
</script>

<template>
  <div class="gantt flex flex-col gap-4">
    <!-- шапка: заголовок + действия -->
    <header class="flex flex-wrap items-center gap-3">
      <div class="flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-lg bg-primary/10 text-primary">
          <GanttChartSquare class="size-4" />
        </span>
        <h2 class="text-xl font-bold tracking-tight text-foreground">{{ t('Диаграмма Ганта') }}</h2>
      </div>

      <span v-if="loading" class="text-sm text-muted-foreground">{{ t('загрузка…') }}</span>
      <Badge v-if="undatedCount" variant="secondary" class="gap-1 font-normal text-muted-foreground">
        <CalendarOff class="size-3" /> {{ undatedCount }} {{ t('без срока') }} </Badge>
      <!-- Набор упёрся в потолок догрузки: честно говорим, что показано не всё
           (та же подпись, что в календаре), иначе часть выдаётся за целое. -->
      <Badge
        v-if="truncated"
        variant="secondary"
        class="gap-1 font-normal text-status-warning-fg"
        :title="t('Фильтры и группировка на экране работают только по загруженным записям — сузьте выборку панелью слева.')"
      > {{ t('показаны первые') }} {{ records.length }} {{ t('из') }} {{ total }}
      </Badge>

      <!-- легенда видов зависимостей -->
      <div v-if="hasDependencyLinks" class="flex items-center gap-3 text-[11px] text-muted-foreground">
        <span class="flex items-center gap-1.5">
          <span class="h-0.5 w-4 rounded-full" :style="{ background: LINK_COLORS.depends }"></span> {{ t('зависит от') }} </span>
        <span class="flex items-center gap-1.5">
          <span class="h-0.5 w-4 rounded-full" :style="{ background: LINK_COLORS.blocks }"></span> {{ t('блокирует') }} </span>
      </div>

      <div class="flex-1"></div>
      <Button variant="outline" size="sm" class="h-8" :disabled="loading" @click="load">
        <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" /> {{ t('Обновить') }} </Button>
    </header>

    <div
      v-if="error"
      class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {{ error }}
    </div>

    <!-- пусто -->
    <div
      v-else-if="!bars.length && !loading"
      class="grid place-items-center rounded-card border border-dashed border-border bg-card/50 py-16 text-center"
    >
      <div class="flex flex-col items-center gap-2 text-muted-foreground">
        <GanttChartSquare class="size-8 opacity-40" />
        <p class="text-sm">{{ t('Нет записей для отображения') }}</p>
      </div>
    </div>

    <!-- диаграмма: единый скролл-контейнер overflow-auto обеспечивает sticky top-0 шкалы дат и sticky left-0 названий -->
    <div
      v-else
      class="gantt-scroll max-h-[calc(100vh-13rem)] overflow-auto rounded-card border border-border bg-card shadow-card"
    >
      <div class="min-w-max">
          <!-- ШАПКА ШКАЛЫ (sticky сверху) -->
          <div class="sticky top-0 z-20 flex border-b border-border bg-card shadow-[0_1px_0_0_var(--border)]">
            <!-- угол над колонкой названий -->
            <div
              class="sticky left-0 z-30 shrink-0 border-r border-border bg-sidebar px-3 py-2"
              :style="{ width: NAME_COL_WIDTH + 'px' }"
            >
              <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"> {{ t('Запись') }} </div>
            </div>

            <!-- даты -->
            <div class="relative bg-muted/40" :style="{ width: gridWidth + 'px' }">
              <!-- строка месяцев -->
              <div class="flex border-b border-border/70">
                <div
                  v-for="m in monthSpans"
                  :key="m.key"
                  class="shrink-0 border-r border-border/60 px-2 py-1 text-[11px] font-semibold capitalize text-foreground/80"
                  :style="{ width: m.span * DAY_WIDTH + 'px' }"
                >
                  {{ m.label }}
                </div>
              </div>
              <!-- строка дней -->
              <div class="flex">
                <div
                  v-for="col in dayCols"
                  :key="col.index"
                  class="grid shrink-0 place-items-center border-r border-border/40 py-1 text-center"
                  :class="[
                    col.isWeekend ? 'bg-muted/50' : '',
                    col.isToday ? 'bg-primary/10' : '',
                  ]"
                  :style="{ width: DAY_WIDTH + 'px' }"
                >
                  <span
                    class="grid size-5 place-items-center rounded-full text-[11px] tabular-nums"
                    :class="
                      col.isToday
                        ? 'bg-primary font-semibold text-primary-foreground shadow-sm'
                        : col.isWeekend
                          ? 'text-muted-foreground'
                          : 'text-foreground/80'
                    "
                  >{{ col.date.getDate() }}</span>
                </div>
              </div>
            </div>
          </div>

          <!-- ТЕЛО: строки записей -->
          <div class="relative">
            <!-- линия «сегодня» поверх всех треков -->
            <div
              v-if="todayOffset !== null"
              class="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-primary/70"
              :style="{ left: NAME_COL_WIDTH + todayOffset + 'px' }"
            >
              <span class="absolute -top-px left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-primary"></span>
            </div>

            <!-- оверлей стрелок-зависимостей (поверх баров, не перехватывает клики) -->
            <svg
              v-if="linkArrows.length"
              class="pointer-events-none absolute left-0 top-0 z-[15] overflow-visible"
              :width="overlayWidth"
              :height="overlayHeight"
              :viewBox="`0 0 ${overlayWidth} ${overlayHeight}`"
              aria-hidden="true"
            >
              <defs>
                <marker
                  v-for="(color, kind) in LINK_COLORS" :key="kind"
                  :id="`gantt-arrow-${kind}`"
                  markerWidth="7" markerHeight="7" refX="6" refY="3"
                  orient="auto" markerUnits="userSpaceOnUse"
                >
                  <path d="M0,0 L6,3 L0,6 Z" :fill="color" />
                </marker>
              </defs>
              <path
                v-for="a in linkArrows" :key="a.id"
                :d="a.d"
                fill="none"
                :stroke="a.color"
                stroke-width="1.75"
                :stroke-dasharray="a.dashed ? '4 3' : undefined"
                :marker-end="`url(#${a.markerId})`"
                stroke-linecap="round"
                opacity="0.85"
              />
            </svg>

            <div
              v-for="bar in bars"
              :key="bar.record.id"
              class="group flex border-b border-border/60 transition-colors hover:bg-row-hover"
              :style="{ height: ROW_HEIGHT + 'px' }"
            >
              <!-- левая колонка: название + исполнитель/статус (sticky left) -->
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="sticky left-0 z-10 flex h-full shrink-0 flex-col items-stretch justify-center gap-0.5 rounded-none border-0 border-r border-border bg-card px-3 py-0 text-left font-normal transition-colors hover:bg-muted/40 group-hover:bg-muted/40 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                :style="{ width: NAME_COL_WIDTH + 'px', paddingLeft: `${12 + bar.depth * 14}px` }"
                :title="bar.record.title || t('(без названия)')"
                @click="openRecord(bar.record)"
              >
                <span class="flex items-center gap-1.5">
                  <span v-if="bar.depth" class="shrink-0 text-[11px] text-muted-foreground" :aria-label="t('Подзадача')">↳</span>
                  <span
                    class="size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
                    :style="{ background: bar.color }"
                  ></span>
                  <span class="min-w-0 flex-1 truncate text-sm font-medium leading-tight text-foreground">
                    {{ bar.record.title || t('(без названия)') }}
                  </span>
                </span>
                <span class="truncate pl-3.5 text-[11px] leading-tight text-muted-foreground">
                  {{ subtitle(bar.record) }}
                </span>
              </Button>

              <!-- трек -->
              <div
                role="button"
                tabindex="0"
                :aria-label="barTitle(bar)"
                class="relative shrink-0 cursor-pointer outline-none focus-visible:focus-ring-field"
                :style="{ width: gridWidth + 'px' }"
                @click="openRecord(bar.record)"
                @keydown.enter.prevent="openRecord(bar.record)"
                @keydown.space.prevent="openRecord(bar.record)"
              >
                <!-- Сетка дней рисуется фоном строки, а не отдельными элементами.
                     Раньше на каждую запись создавалось столько блоков, сколько
                     дней в периоде: сто записей на квартал — девять тысяч лишних
                     элементов разметки, которые браузер считает при каждой
                     прокрутке. -->
                <div class="absolute inset-0" :style="gridBackground"></div>

                <!-- срок за краем шкалы: стрелка с датой вместо пустой строки -->
                <div
                  v-if="bar.hasDates && placementOf(bar).kind === 'before'"
                  class="absolute top-1/2 left-1 z-[1] -translate-y-1/2 select-none rounded bg-card/90 px-1 text-[11px] font-medium"
                  :class="bar.overdue ? 'text-destructive' : 'text-muted-foreground'"
                  :title="t('{v0} — раньше начала шкалы', { v0: barTitle(bar) })"
                >{{ t('← срок') }} {{ shortDay(bar.end) }}</div>
                <div
                  v-else-if="bar.hasDates && placementOf(bar).kind === 'after'"
                  class="absolute top-1/2 right-1 z-[1] -translate-y-1/2 select-none rounded bg-card/90 px-1 text-[11px] font-medium text-muted-foreground"
                  :title="t('{v0} — позже конца шкалы', { v0: barTitle(bar) })"
                >{{ shortDay(bar.start) }} →</div>

                <!-- полоса записи -->
                <div
                  v-else-if="bar.hasDates"
                  class="absolute top-1/2 flex h-[22px] -translate-y-1/2 items-center overflow-hidden rounded-r-md rounded-l-[2px] border-l-[3px] px-1.5 shadow-sm ring-1 ring-inset transition-colors group-hover:brightness-95 dark:group-hover:brightness-110"
                  :class="
                    bar.overdue
                      ? 'ring-destructive/70 outline outline-1 outline-destructive/50'
                      : 'ring-border/50'
                  "
                  :style="barSurfaceStyle(bar)"
                  :title="barTitle(bar)"
                >
                  <span class="truncate text-[11px] font-medium leading-none text-foreground">
                    {{ bar.record.title || t('(без названия)') }}
                  </span>
                </div>

                <!-- метка «без срока» (нет ни старта, ни дедлайна) -->
                <div
                  v-else
                  class="absolute top-1/2 left-2 -translate-y-1/2 select-none text-[11px] italic text-muted-foreground"
                  :title="barTitle(bar)"
                > {{ t('без срока') }} </div>
              </div>
            </div>
          </div>
      </div>
    </div>

    <!-- детальная карточка записи; перезагружаем диаграмму после изменений -->
    <RecordDetailSheet v-model:open="detailOpen" :record-id="detailId" @updated="load" @open-record="showRelated" />
  </div>
</template>

<style scoped>
.gantt {
  --gantt-primary: var(--primary);
}
/* плотный, аккуратный скролл сетки */
.gantt-scroll {
  scrollbar-width: thin;
}
</style>
