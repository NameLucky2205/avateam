<script setup lang="ts">
// Виджет календаря на дашборде «Обзор»: agenda-формат (как Google Calendar /
// Outlook) — события сгруппированы по дням внутри окна (неделя/день).
//   • вид «Неделя» / «День» (дефолт — Неделя), навигация ◀ ▶ + «Сегодня»;
//   • снимок сразу показывает местные и сохранённые внешние события;
//   • задача → emit('open-record'); встреча → MeetingDialog (редактирование);
//     внешнее событие → read-only;
//   • «+ Встреча» (MeetingDialog создание), «Подключить календарь»
//     (CalendarAccountsDialog), легенда подключённых календарей.
// Перезагрузка при смене окна/teamId/после сохранения. Чистый TS без any.
import { computed, nextTick, ref, watch } from 'vue';
import { api, type CalendarAccount, type CalendarEvent } from '../api';
import { taskScopeKey, taskViewScope } from '../tasks/task-view-scope';
import { Card } from '@/components/ui/card';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import {
  ChevronLeft, ChevronRight, Plus, Link2, RefreshCw, MapPin,
  ListTodo, CalendarClock, Globe, CalendarOff, GlassIcon, type LucideIcon,
} from '@/components/icons';
import {
  formatRange, eventColor, type DayGroup,
  capitalizeFirst,
} from './calendar-utils';
import {
  calendarCivilDate, calendarRange, eventStartsOnDay, eventTimeOnDay, formatEventTime, groupCalendarEventsByDay, shiftCalendarDate,
} from './calendar-layout';
import { calendarTimeZone, loadCalendarTimeZone } from './calendar-timezone';
import MeetingDialog from './MeetingDialog.vue';
import CalendarAccountsDialog from './CalendarAccountsDialog.vue';
import { useCalendarSnapshot } from './use-calendar-snapshot';
import CalendarSyncStatus from './CalendarSyncStatus.vue';
import { t } from '@/i18n';

const props = defineProps<{ teamId?: number | null }>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-all', mode: 'day' | 'week', date: string): void;
}>();

// ── вид и якорь окна ──
type ViewMode = 'week' | 'day';
const view = ref<ViewMode>('week');
// anchor — любая дата внутри текущего окна (нормализуем при расчёте границ).
const anchor = ref<Date>(calendarCivilDate(new Date(), calendarTimeZone.value));

const VIEW_OPTIONS: readonly SegmentedOption<ViewMode>[] = [
  { value: 'week', label: t('Неделя') },
  { value: 'day', label: t('День') },
] as const;

// Границы окна по виду (неделя Пн–Вс или одни сутки).
const windowRange = computed<{ from: Date; to: Date }>(() => {
  return calendarRange(anchor.value, view.value, calendarTimeZone.value);
});

const rangeLabel = computed<string>(() => formatRange(calendarCivilDate(windowRange.value.from, calendarTimeZone.value), calendarCivilDate(new Date(windowRange.value.to.getTime() - 1), calendarTimeZone.value)));
const formatTime = (instant: string): string => formatEventTime(instant, calendarTimeZone.value);

// ── данные ──
const accounts = ref<CalendarAccount[]>([]);
const timezoneReady = ref(false);
let initializedAnchor = false;
const { events, externalSync, externalReady, loading, error, refresh: loadEvents } = useCalendarSnapshot(async signal => {
  await loadCalendarTimeZone();
  if (signal.aborted) throw new DOMException(t('Запрос отменён'), 'AbortError');
  timezoneReady.value = true;
  if (!initializedAnchor) {
    initializedAnchor = true;
    anchor.value = calendarCivilDate(new Date(), calendarTimeZone.value);
    await nextTick();
  }
  if (signal.aborted) throw new DOMException(t('Запрос отменён'), 'AbortError');
  const { from, to } = windowRange.value;
  // Сотрудник, постановщик и наблюдатель передаются отдельно в taskScopeQuery.
  const scope = taskViewScope.value.mode === 'all' ? 'all' : 'mine';
  return api.calendar.snapshotEvents(from.toISOString(), to.toISOString(), scope, props.teamId ?? null, signal);
});

// Событие через полночь — в каждом своём дне окна (GitLab #109).
const groups = computed<DayGroup[]>(() => groupCalendarEventsByDay(events.value, calendarTimeZone.value, windowRange.value));
const isEmpty = computed<boolean>(() => !loading.value && !error.value && externalReady.value && groups.value.length === 0);

// Активные внешние календари для легенды.
const activeAccounts = computed<CalendarAccount[]>(() => accounts.value.filter((a) => a.active));

async function loadAccounts(): Promise<void> {
  try {
    accounts.value = await api.calendar.accounts();
  } catch {
    // Легенда некритична — при сбое просто не показываем календари.
    accounts.value = [];
  }
}

// Перезагрузка событий при смене окна (вид/якорь) или команды.
watch([windowRange, () => props.teamId], loadEvents, { immediate: true });
watch(taskScopeKey, () => {
  events.value = [];
  void loadEvents();
}, { flush: 'sync' });
// Аккаунты — независимо (для легенды), один раз и при смене команды.
watch(() => props.teamId, loadAccounts, { immediate: true });

// ── навигация ──
function shift(delta: number): void {
  anchor.value = shiftCalendarDate(anchor.value, view.value, delta);
}
function goToday(): void {
  anchor.value = calendarCivilDate(new Date(), calendarTimeZone.value);
}
function setView(mode: ViewMode): void {
  view.value = mode;
}

// ── источники событий (иконка/подпись) ──
const SOURCE_ICON: Readonly<Record<CalendarEvent['source'], LucideIcon>> = {
  task: ListTodo,
  meeting: CalendarClock,
  external: Globe,
};
const SOURCE_LABEL: Readonly<Record<CalendarEvent['source'], string>> = {
  task: t('Задача'),
  meeting: t('Встреча'),
  external: t('Внешний календарь'),
};

/** Текст времени строки: «весь день» / «10:00» / «10:00 – 11:00»; в день продолжения — «до 00:30». */
function timeText(event: CalendarEvent, day: Date): string {
  if (event.allDay) return t('весь день');
  if (!eventStartsOnDay(event, day, calendarTimeZone.value)) return eventTimeOnDay(event, day, calendarTimeZone.value);
  const start = formatTime(event.startAt);
  if (!event.endAt) return start;
  const end = formatTime(event.endAt);
  return end ? `${start} – ${end}` : start;
}

// ── диалоги ──
const meetingOpen = ref(false);
const editingMeeting = ref<CalendarEvent | null>(null);
const accountsOpen = ref(false);

function openCreateMeeting(): void {
  editingMeeting.value = null;
  meetingOpen.value = true;
}
function openAccounts(): void {
  accountsOpen.value = true;
}

// Клик по событию: задача → открыть запись, встреча → редактировать, внешнее → ничего.
function onEventClick(event: CalendarEvent): void {
  if (event.source === 'task') {
    if (event.recordId !== null) emit('open-record', event.recordId);
    return;
  }
  if (event.source === 'meeting') {
    editingMeeting.value = event;
    meetingOpen.value = true;
  }
}

function isClickable(event: CalendarEvent): boolean {
  if (event.source === 'task') return event.recordId !== null;
  return event.source === 'meeting';
}

// После сохранения/удаления встречи или изменения аккаунтов — перечитать окно.
function onMeetingSaved(): void {
  void loadEvents();
}
function onAccountsChanged(): void {
  void loadAccounts();
  void loadEvents();
}
</script>

<template>
  <Card class="p-5">
    <!-- ── шапка ── -->
    <div class="mb-4 flex flex-wrap items-center gap-2.5">
      <GlassIcon name="calendar" :size="24" />
      <h3 class="text-sm font-semibold text-foreground">{{ t('Календарь') }}</h3>
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-6 shrink-0 px-1.5 text-xs"
        :aria-label="t('Все события календаря')"
        @click="emit('open-all', view, anchor.toLocaleDateString('sv-SE'))"
      >{{ t('Все →') }}</Button>

      <!-- переключатель вида -->
      <SegmentedControl
        :model-value="view"
        :options="VIEW_OPTIONS"
        mode="radio"
        size="xs"
        :aria-label="t('Вид календаря')"
        class="ml-1"
        @update:model-value="setView"
      />

      <div class="ml-auto flex items-center gap-1.5">
        <Button type="button" variant="default" size="sm" @click="openCreateMeeting">
          <Plus class="size-4" /> {{ t('Встреча') }} </Button>
        <Button type="button" variant="outline" size="sm" @click="openAccounts">
          <Link2 class="size-4" /> <span class="hidden sm:inline">{{ t('Подключить календарь') }}</span>
        </Button>
      </div>
    </div>

    <!-- ── навигация по окну ── -->
    <Toolbar variant="plain" :aria-label="t('Навигация календаря')" class="mb-3 gap-2">
      <ToolbarGroup class="gap-2">
        <ButtonGroup :aria-label="t('Переключение периода')">
          <Button type="button" variant="outline" size="icon-sm" :disabled="loading" :title="t('Назад')" :aria-label="t('Назад')" @click="shift(-1)">
            <ChevronLeft class="size-4" />
          </Button>
          <Button type="button" variant="outline" size="sm" :disabled="loading" @click="goToday">{{ t('Сегодня') }}</Button>
          <Button type="button" variant="outline" size="icon-sm" :disabled="loading" :title="t('Вперёд')" :aria-label="t('Вперёд')" @click="shift(1)">
            <ChevronRight class="size-4" />
          </Button>
        </ButtonGroup>
        <span class="text-sm font-medium text-foreground">{{ capitalizeFirst(rangeLabel) }}</span>
        <span v-if="timezoneReady" class="text-xs text-muted-foreground">{{ calendarTimeZone }}</span>
      </ToolbarGroup>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        class="ml-auto text-muted-foreground hover:text-foreground"
        :disabled="loading"
        :title="t('Обновить')"
        :aria-label="t('Обновить')"
        @click="loadEvents"
      >
        <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" />
      </Button>
    </Toolbar>

    <!-- ── ошибка ── -->
    <Banner v-if="error" tone="danger" class="mb-3">
      {{ error }}
      <template #actions>
        <Button
          type="button"
          variant="outline"
          size="xs"
          class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10"
          :disabled="loading"
          @click="loadEvents"
        >{{ t('Повторить') }}</Button>
      </template>
    </Banner>
    <CalendarSyncStatus class="mb-3" :accounts="externalSync.accounts" :loading="loading" @retry="loadEvents" @configure="accountsOpen = true" />

    <!-- ── скелет ── -->
    <div v-if="loading && groups.length === 0" class="space-y-3">
      <div v-for="i in 2" :key="i" class="space-y-2">
        <div class="h-4 w-32 animate-pulse rounded bg-skeleton"></div>
        <div class="h-10 animate-pulse rounded-lg bg-skeleton"></div>
        <div class="h-10 animate-pulse rounded-lg bg-skeleton"></div>
      </div>
    </div>

    <!-- ── пусто ── -->
    <div
      v-else-if="isEmpty"
      class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-10 text-center"
    >
      <span class="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
        <CalendarOff class="size-5" />
      </span>
      <p class="text-sm font-medium text-foreground">{{ t('Нет событий') }}</p>
      <p class="max-w-xs text-xs text-muted-foreground"> {{ t('На выбранный период задач и встреч нет.') }} <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs underline" @click="openCreateMeeting">{{ t('Добавьте встречу') }}</Button> {{ t('или') }} <Button type="button" variant="link" size="xs" class="h-auto px-0 py-0 text-xs underline" @click="accountsOpen = true">{{ t('подключите календарь') }}</Button>.
      </p>
    </div>

    <!-- ── agenda по дням ── -->
    <div v-else class="space-y-4">
      <div v-for="group in groups" :key="group.key">
        <!-- заголовок дня -->
        <div class="mb-1.5 flex items-center gap-2">
          <span
            class="text-xs font-semibold"
            :class="group.isToday ? 'text-primary' : 'text-muted-foreground'"
          >{{ capitalizeFirst(group.label) }}</span>
          <span
            v-if="group.isToday"
            class="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-bold uppercase tracking-wide text-primary"
          >{{ t('Сегодня') }}</span>
          <span class="ml-auto text-xs tabular-nums text-muted-foreground">{{ group.events.length }}</span>
        </div>

        <!-- события дня -->
        <ul class="space-y-1">
          <li v-for="event in group.events" :key="event.id">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-auto w-full justify-start gap-2.5 px-2.5 py-2 text-left font-normal [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :class="isClickable(event)
                ? 'hover:border-border hover:bg-row-hover'
                : 'cursor-default disabled:pointer-events-auto disabled:text-foreground'"
              :disabled="!isClickable(event)"
              @click="onEventClick(event)"
            >
              <!-- время -->
              <span class="w-[88px] shrink-0 text-xs tabular-nums text-muted-foreground">{{ timeText(event, group.date) }}</span>
              <!-- точка-цвет -->
              <span
                class="size-2.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
                :style="{ background: eventColor(event) }"
              ></span>
              <!-- заголовок -->
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {{ event.title || t('Без названия') }}
              </span>
              <!-- место -->
              <span
                v-if="event.location"
                class="hidden max-w-[120px] shrink-0 items-center gap-1 truncate text-xs text-muted-foreground sm:flex"
                :title="event.location"
              >
                <MapPin class="size-3! shrink-0" /> {{ event.location }}
              </span>
              <!-- иконка источника -->
              <component
                :is="SOURCE_ICON[event.source]"
                class="size-3.5 shrink-0 text-muted-foreground"
                :aria-label="SOURCE_LABEL[event.source]"
              />
            </Button>
          </li>
        </ul>
      </div>
    </div>

    <!-- ── легенда подключённых календарей ── -->
    <div
      v-if="activeAccounts.length"
      class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border pt-3"
    >
      <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Календари:') }}</span>
      <span
        v-for="acc in activeAccounts"
        :key="acc.id"
        class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        <span class="size-2 rounded-full" :style="{ background: acc.color }"></span>
        {{ acc.name }}
      </span>
    </div>

    <!-- ── диалоги ── -->
    <MeetingDialog v-model:open="meetingOpen" :meeting="editingMeeting" @saved="onMeetingSaved" @open-record="emit('open-record', $event)" />
    <CalendarAccountsDialog v-model:open="accountsOpen" @changed="onAccountsChanged" />
  </Card>
</template>
