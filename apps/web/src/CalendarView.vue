<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { api, type FilterGroup, type RecordRow, type StatusRow } from './api';
import { routeRelatedRecord } from './records/related-record';
import { currentUser } from './auth';
import { browserTimeZone } from './browser-timezone';
import { calendarCivilDate, calendarRange, recordCivilDate } from './calendar/calendar-layout';
import { calendarTimeZone, loadCalendarTimeZone } from './calendar/calendar-timezone';
import { type FilterConditions } from './filters';
import { dslContextOf, fetchAllRecords, recordQuery } from './records/server-query';
import { toast } from '@/components/ui/sonner';
import { partialLoad } from '@/lib/partial-load';
import { taskScopeKey } from './tasks/task-view-scope';
import RecordDetailSheet from './records/RecordDetailSheet.vue';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Toolbar } from '@/components/ui/toolbar';
import { Badge } from '@/components/ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ChevronLeft, ChevronRight, CalendarOff, GlassIcon } from '@/components/icons';
import { priorityDef, priorityOf } from './tasks/task-meta';
import { undatedBadge } from './records/undated';
import { t as tr, intlLocale } from '@/i18n';

// ---- props ----
const props = defineProps<{ objectTypeKey: string; teamId?: number | null; filter?: FilterConditions }>();
const emit = defineEmits<{ 'open-record': [id: number, typeKey: string] }>();

// статусы типа объекта — нужны панель-фильтру (open/done); грузятся вместе с записями
const statuses = ref<StatusRow[]>([]);

// ---- константы ----
const WEEKDAYS = [tr('Пн'), tr('Вт'), tr('Ср'), tr('Чт'), tr('Пт'), tr('Сб'), tr('Вс')] as const;
const MONTHS = [
  tr('Январь'), tr('Февраль'), tr('Март'), tr('Апрель'), tr('Май'), tr('Июнь'),
  tr('Июль'), tr('Август'), tr('Сентябрь'), tr('Октябрь'), tr('Ноябрь'), tr('Декабрь'),
] as const;
const CHIPS_PER_DAY = 3;

// ---- состояние ----
const records = ref<RecordRow[]>([]);
// Сколько записей подходит под условие ВСЕГО (цифра сервера). Отличается от
// records.length, когда набор упёрся в потолок догрузки.
const total = ref(0);
const truncated = ref(false);
const loading = ref(false);
const error = ref('');
let requestGeneration = 0;

// курсор месяца (год + индекс месяца 0..11); инициализация — текущий месяц
const now = new Date();
const cursor = ref<{ year: number; month: number }>({ year: now.getFullYear(), month: now.getMonth() });
let initializedCursor = false;
let cursorTouched = false;
const fallbackTimeZone = browserTimeZone() ?? 'UTC';
const timezoneFailed = ref(false);
const activeTimeZone = computed<string>(() => (timezoneFailed.value ? fallbackTimeZone : calendarTimeZone.value));

// карточка записи (детальная панель)
const detailOpen = ref(false);
const detailId = ref<number | null>(null);
/** Ключ дня, для которого раскрыт Popover со всеми записями («+N ещё»). */
const openPopoverKey = ref<string | null>(null);
/** Связанная запись из карточки: своего типа — здесь же, чужого — в её разделе (жучок №198). */
async function showRelated(id: number): Promise<void> {
  const route = await routeRelatedRecord(id, props.objectTypeKey, (rid) => api.record(rid));
  if (route.kind === 'own') { detailId.value = id; detailOpen.value = true; return; }
  detailOpen.value = false;
  emit('open-record', id, route.typeKey);
}

// ---- даты (в часовом поясе организации/пользователя, без мутаций Date) ----
// ключ дня вида «2026-6-25» — стабильный, без UTC-сдвигов
function dayKey(year: number, month: number, day: number): string {
  return `${year}-${month}-${day}`;
}
function dayKeyOf(d: Date): string {
  return dayKey(d.getFullYear(), d.getMonth(), d.getDate());
}
const todayKey = computed<string>(() => dayKeyOf(calendarCivilDate(new Date(), activeTimeZone.value)));

// dueAt записи → гражданский день в поясе организации/пользователя (GitLab #679)
function dueDayStart(r: RecordRow): Date | null {
  return recordCivilDate(r.dueAt, activeTimeZone.value);
}

// Панель-фильтр применяет СЕРВЕР (см. load): records уже отфильтрованы, поэтому
// раскладка по дням идёт прямо по ним. Второй, браузерный проход тем же фильтром
// был бы не только лишним — он снова считал бы по загруженной части набора.
const visibleRecords = computed<RecordRow[]>(() => records.value);

// ---- группировка записей по дню ----
const byDay = computed<Map<string, RecordRow[]>>(() => {
  const map = new Map<string, RecordRow[]>();
  for (const r of visibleRecords.value) {
    const d = dueDayStart(r);
    if (!d) continue;
    const key = dayKeyOf(d);
    const bucket = map.get(key);
    if (bucket) bucket.push(r);
    else map.set(key, [r]);
  }
  return map;
});

// Записи без даты — не на сетке, но считаем для подсказки в шапке: сколько
// всего и сколько активных. Список по умолчанию на «Активных», и «70 без
// даты» здесь против 69 в его выгрузке выглядело ошибкой (жучок №174, п. 2).
const undated = computed(() => undatedBadge(visibleRecords.value, statuses.value));

// ---- модель ячейки ----
interface DayCell {
  key: string;
  date: Date;
  day: number;
  inMonth: boolean;
  isToday: boolean;
  records: RecordRow[];
}

// сетка 6 недель × 7 дней, начинается с понедельника недели, в которую попадает 1-е число
const weeks = computed<DayCell[][]>(() => {
  const { year, month } = cursor.value;
  const first = new Date(year, month, 1);
  // getDay(): 0=Вс..6=Сб → нормализуем к Пн=0..Вс=6
  const offset = (first.getDay() + 6) % 7;

  const result: DayCell[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: DayCell[] = [];
    for (let d = 0; d < 7; d++) {
      const idx = w * 7 + d;
      // Календарный день без сдвигов на переходах DST
      const date = new Date(year, month, 1 - offset + idx, 12);
      const key = dayKeyOf(date);
      row.push({
        key,
        date,
        day: date.getDate(),
        inMonth: date.getMonth() === month,
        isToday: key === todayKey.value,
        records: byDay.value.get(key) ?? [],
      });
    }
    result.push(row);
  }
  return result;
});

const monthLabel = computed<string>(
  () => `${MONTHS[cursor.value.month] ?? ''} ${cursor.value.year}`,
);

// ---- навигация по месяцам (иммутабельно) ----
function shiftMonth(delta: number): void {
  openPopoverKey.value = null;
  cursorTouched = true;
  const total = cursor.value.year * 12 + cursor.value.month + delta;
  cursor.value = { year: Math.floor(total / 12), month: ((total % 12) + 12) % 12 };
}
function goToday(): void {
  openPopoverKey.value = null;
  cursorTouched = true;
  const t = calendarCivilDate(new Date(), activeTimeZone.value);
  cursor.value = { year: t.getFullYear(), month: t.getMonth() };
}
function dayTitle(d: Date): string {
  return d.toLocaleDateString(intlLocale(), { weekday: 'short', day: 'numeric', month: 'long' });
}

// ---- цвет/подпись чипа: статус приоритетнее, иначе приоритет задачи ----
function chipColor(r: RecordRow): string {
  if (r.statusColor) return r.statusColor;
  const pd = priorityDef(priorityOf(r));
  if (pd) {
    // приоритеты дают tailwind-классы; для inline-точки берём подходящий hex
    if (pd.level === 1) return '#ef4444';
    if (pd.level === 2) return '#f59e0b';
    return '#94a3b8';
  }
  return '#94a3b8';
}

// видимые чипы и «скрытый остаток» для ячейки
function visibleChips(cell: DayCell): RecordRow[] {
  return cell.records.slice(0, CHIPS_PER_DAY);
}
function hiddenCount(cell: DayCell): number {
  return Math.max(0, cell.records.length - CHIPS_PER_DAY);
}

// ---- данные ----

/**
 * Окно запроса — ровно то, что видно на сетке: 6 недель от понедельника недели
 * с 1-м числом. Плюс записи без срока: их на сетке нет, но шапка показывает
 * «N без срока», и без них эта цифра станет неверной.
 */
const windowFilter = computed<FilterGroup>(() => {
  const { year, month } = cursor.value;
  const { from, to } = calendarRange(new Date(year, month, 1, 12), 'month', activeTimeZone.value);
  return {
    logic: 'OR',
    items: [
      {
        logic: 'AND',
        items: [
          { field: 'dueAt', op: 'gte', value: from.toISOString() },
          { field: 'dueAt', op: 'lt', value: to.toISOString() },
        ],
      },
      { field: 'dueAt', op: 'is_null' },
    ],
  };
});

async function load(): Promise<void> {
  const generation = ++requestGeneration;
  loading.value = true;
  error.value = '';
  try {
    await loadCalendarTimeZone()
      .then(() => { timezoneFailed.value = false; })
      .catch(() => { timezoneFailed.value = true; });
    if (generation !== requestGeneration) return;
    if (!initializedCursor) {
      initializedCursor = true;
      if (!cursorTouched) {
        const zonedToday = calendarCivilDate(new Date(), activeTimeZone.value);
        if (cursor.value.year !== zonedToday.getFullYear() || cursor.value.month !== zonedToday.getMonth()) {
          cursor.value = { year: zonedToday.getFullYear(), month: zonedToday.getMonth() };
          await nextTick();
          if (generation !== requestGeneration) return;
        }
      }
    }

    // статусы нужны транслятору панель-фильтра (open/done) — грузим их ДО выборки,
    // иначе условие по статусу уедет на сервер неполным.
    // Не пришли — календарь всё равно рисуем, но говорим, что фильтр по
    // статусу сейчас неточен.
    const parts = partialLoad();
    const meta = await parts.part(api.objectType(props.objectTypeKey), null, tr('статусы для фильтра'));
    if (generation !== requestGeneration) return;
    statuses.value = meta?.statuses ?? [];
    const partsMessage = parts.message();
    if (partsMessage) toast.error(partsMessage, { id: 'calendar-parts' });

    // Сетку наполняем по мере прихода страниц: 6×7 клеток стоят на месте, в
    // них лишь добавляются записи. «загрузка…» висит до последней страницы.
    // Страницы прежнего окна (сменили месяц/фильтр) отбрасываются сверкой поколения.
    const res = await fetchAllRecords(recordQuery({
      objectTypeKey: props.objectTypeKey,
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, statuses.value),
      extra: windowFilter.value,
    }), undefined, (partial) => {
      if (generation !== requestGeneration) return;
      records.value = partial.rows;
      total.value = partial.total;
      truncated.value = partial.truncated;
    });
    if (generation !== requestGeneration) return;
    records.value = res.rows;
    total.value = res.total;
    truncated.value = res.truncated;
  } catch (e) {
    if (generation === requestGeneration) error.value = e instanceof Error ? e.message : tr('Не удалось загрузить календарь');
  } finally {
    if (generation === requestGeneration) loading.value = false;
  }
}

// открыть запись по клику на чип
function openRecord(r: RecordRow): void {
  detailId.value = r.id;
  detailOpen.value = true;
}

// Перезагружаем и при смене месяца: окно запроса теперь часть условия, а не
// браузерная фильтрация уже загруженного.
watch(
  () => [props.objectTypeKey, props.teamId, props.filter, cursor.value] as const,
  load,
  { immediate: true, deep: true },
);
watch(taskScopeKey, () => {
  if (props.objectTypeKey !== 'task') return;
  records.value = [];
  total.value = 0;
  truncated.value = false;
  detailOpen.value = false;
  void load();
}, { flush: 'sync' });
watch(calendarTimeZone, () => {
  timezoneFailed.value = false;
  if (!initializedCursor) return;
  void load();
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- шапка: навигация по месяцам -->
    <header>
      <Toolbar variant="plain" :aria-label="tr('Навигация по календарю')" class="gap-3">
        <div class="flex items-center gap-1.5">
          <ButtonGroup :aria-label="tr('Переключение месяца')">
            <Button type="button" variant="outline" size="icon-sm" :disabled="loading" :title="tr('Предыдущий месяц')" :aria-label="tr('Предыдущий месяц')" @click="shiftMonth(-1)">
              <ChevronLeft class="size-4" />
            </Button>
            <Button type="button" variant="outline" size="icon-sm" :disabled="loading" :title="tr('Следующий месяц')" :aria-label="tr('Следующий месяц')" @click="shiftMonth(1)">
              <ChevronRight class="size-4" />
            </Button>
          </ButtonGroup>
          <Button type="button" variant="outline" size="sm" :disabled="loading" @click="goToday">{{ tr('Сегодня') }}</Button>
        </div>

        <h2 class="text-xl font-bold capitalize tracking-tight text-foreground">{{ monthLabel }}</h2>

        <span v-if="loading" class="text-sm text-muted-foreground">{{ tr('загрузка…') }}</span>
        <Badge v-if="undated" variant="secondary" class="gap-1 font-normal text-muted-foreground" :title="undated.title">
          <CalendarOff class="size-3" /> {{ undated.text }}
        </Badge>
        <!-- Набор упёрся в потолок: честно говорим, что показано не всё, вместо
             молчаливого показа части как целого. -->
        <Badge v-if="truncated" variant="secondary" class="gap-1 font-normal text-status-warning-fg"> {{ tr('показаны первые') }} {{ records.length }} {{ tr('из') }} {{ total }}
        </Badge>

        <div class="flex-1"></div>
        <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load">
          <GlassIcon name="refresh" :size="17" :class="{ 'animate-spin': loading }" /> {{ tr('Обновить') }} </Button>
      </Toolbar>
    </header>

    <div v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {{ error }}
    </div>

    <!-- календарная сетка -->
    <div v-else class="overflow-hidden rounded-card border border-border bg-card shadow-card">
      <!-- дни недели -->
      <div class="grid grid-cols-7 border-b border-border bg-muted/40">
        <div
          v-for="wd in WEEKDAYS"
          :key="wd"
          class="px-2 py-2 text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground"
        >{{ wd }}</div>
      </div>

      <!-- недели -->
      <div class="grid grid-cols-7">
        <template v-for="week in weeks" :key="week[0]?.key">
          <div
            v-for="cell in week"
            :key="cell.key"
            :data-calendar-date="`${cell.date.getFullYear()}-${String(cell.date.getMonth() + 1).padStart(2, '0')}-${String(cell.date.getDate()).padStart(2, '0')}`"
            class="flex min-h-[112px] flex-col gap-1 border-b border-r border-border p-1.5 transition-colors last:border-r-0 [&:nth-child(7n)]:border-r-0"
            :class="cell.inMonth ? 'bg-card hover:bg-row-hover' : 'bg-muted/30'"
          >
            <!-- число дня -->
            <div class="flex items-center justify-between">
              <span
                class="grid size-6 place-items-center rounded-full text-xs font-medium tabular-nums"
                :class="[
                  cell.isToday ? 'bg-primary text-primary-foreground font-semibold shadow-sm' : '',
                  !cell.isToday && cell.inMonth ? 'text-foreground' : '',
                  !cell.inMonth ? 'text-muted-foreground/40' : '',
                ]"
              >{{ cell.day }}</span>
              <span
                v-if="cell.records.length"
                class="text-xs font-medium tabular-nums text-muted-foreground/70"
              >{{ cell.records.length }}</span>
            </div>

            <!-- чипы записей -->
            <div class="flex flex-1 flex-col gap-1 overflow-hidden">
              <Button
                v-for="r in visibleChips(cell)"
                :key="r.id"
                type="button"
                variant="secondary"
                size="xs"
                class="h-auto w-full justify-start gap-1.5 rounded-md border-transparent bg-muted/60 px-1.5 py-1 text-left text-xs font-normal hover:border-primary/40 hover:bg-muted"
                :title="r.title || tr('(без названия)')"
                @click="openRecord(r)"
              >
                <span
                  class="size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
                  :style="{ background: chipColor(r) }"
                ></span>
                <span class="min-w-0 flex-1 truncate leading-tight">{{ r.title || tr('(без названия)') }}</span>
              </Button>

              <Popover
                v-if="hiddenCount(cell)"
                :open="openPopoverKey === cell.key"
                @update:open="(v) => { openPopoverKey = v ? cell.key : null }"
              >
                <PopoverTrigger as-child>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    class="h-auto justify-start rounded px-1.5 py-0.5 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
                    :aria-label="tr('Показать все записи ({v0}) за {v1}', { v0: cell.records.length, v1: dayTitle(cell.date) })"
                  >+{{ hiddenCount(cell) }} {{ tr('ещё') }}</Button>
                </PopoverTrigger>
                <PopoverContent align="start" class="w-72 p-2.5">
                  <div class="mb-2 flex items-center justify-between gap-2 border-b border-border/80 pb-1.5">
                    <span class="text-xs font-semibold capitalize text-foreground">{{ dayTitle(cell.date) }}</span>
                    <span class="text-xs tabular-nums text-muted-foreground">{{ cell.records.length }}</span>
                  </div>
                  <div class="flex max-h-64 flex-col gap-1 overflow-y-auto pr-0.5">
                    <Button
                      v-for="r in cell.records"
                      :key="r.id"
                      type="button"
                      variant="ghost"
                      size="xs"
                      class="h-auto w-full justify-start gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-normal"
                      :title="r.title || tr('(без названия)')"
                      @click="openPopoverKey = null; openRecord(r)"
                    >
                      <span
                        class="size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
                        :style="{ background: chipColor(r) }"
                      ></span>
                      <span class="min-w-0 flex-1 truncate leading-tight">{{ r.title || tr('(без названия)') }}</span>
                      <span v-if="r.statusName" class="shrink-0 text-xs text-muted-foreground">{{ r.statusName }}</span>
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- детальная карточка записи; перезагружаем календарь после изменений -->
    <RecordDetailSheet v-model:open="detailOpen" :record-id="detailId" @updated="load" @open-record="showRelated" />
  </div>
</template>
