<script setup lang="ts">
// Интерактивные мини-экраны для базовых и рабочих разделов:
// getting-started, shortcuts, tasks, calendar.

import { computed, onUnmounted, ref, watch } from 'vue';
import {
  Check, Clock, GlassIcon, PanelLeftClose, PanelLeftOpen, Plus, RefreshCw, Search, Tag, Trash2,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import type { HelpDemoId } from '../help-parser';
import HelpDemoShell, { type DemoEvent, type DemoEventTone } from './HelpDemoShell.vue';

const props = defineProps<{ demoId: Extract<HelpDemoId, 'getting-started' | 'shortcuts' | 'tasks' | 'calendar'> }>();

const events = ref<DemoEvent[]>([]);
let seq = 0;
function pushEvent(badge: string, tone: DemoEventTone, title: string, detail: string, undo?: string): void {
  events.value = [{ id: ++seq, badge, tone, title, detail, undo }, ...events.value].slice(0, 6);
}

// ── 1. getting-started: мини-оболочка Team ERP ──
type ShellTab = 'tasks' | 'mail' | 'docs';
const shellTab = ref<ShellTab>('tasks');
const railOpen = ref(true);
const pinnedStart = ref<ShellTab>('tasks');
const selectedRowId = ref<string | null>('ДОГ-418');
const deletedRow = ref(false);

const SHELL_TAB_OPTS: readonly SegmentedOption<ShellTab>[] = [
  { value: 'tasks', label: 'Задачи', badge: 4 },
  { value: 'mail', label: 'Почта', badge: 3 },
  { value: 'docs', label: 'Документы' },
];

function onShellTabChange(next: ShellTab): void {
  shellTab.value = next;
  const label = next === 'tasks' ? 'Задачи' : next === 'mail' ? 'Почта' : 'Документы';
  pushEvent('Навигация', 'info', `Открыт раздел «${label}»`, 'Адрес #view= обновился, левый рейл переключился на фильтры этого раздела.');
}
function toggleRail(): void {
  railOpen.value = !railOpen.value;
  pushEvent('Интерфейс', 'info', railOpen.value ? 'Рейл фильтров развёрнут' : 'Рейл фильтров свёрнут', 'Состояние панели запоминается для вашего браузера.');
}
function togglePinStart(): void {
  pinnedStart.value = shellTab.value;
  const label = shellTab.value === 'tasks' ? 'Задачи' : shellTab.value === 'mail' ? 'Почта' : 'Документы';
  pushEvent('Стартовый экран', 'success', `«${label}» закреплён стартовым`, 'При следующем входе и клике по логотипу откроется именно этот раздел.', 'Снимается повторным кликом');
}
function moveDemoToTrash(): void {
  deletedRow.value = true;
  selectedRowId.value = null;
  pushEvent('Корзина', 'warning', 'Запись ДОГ-418 перемещена в Корзину', 'Запись скрыта из списка, но хранится с файлами и историей 30 дней.', 'Можно восстановить кнопкой ниже');
}
function restoreDemoFromTrash(): void {
  deletedRow.value = false;
  selectedRowId.value = 'ДОГ-418';
  pushEvent('Восстановление', 'success', 'Запись ДОГ-418 возвращена из Корзины', 'Все комментарии, связи и версии файлов восстановлены.');
}

// ── 2. shortcuts: тренажёр ⌘K и горячих клавиш ──
const paletteQuery = ref('');
const PALETTE_ITEMS = [
  { id: 'rec-418', kind: 'Запись', icon: 'docs' as const, title: 'ДОГ-418 · Поставка лицензий ООО «СеверТех Сервис»', meta: '#418 · Согласован' },
  { id: 'rec-902', kind: 'Обращение', icon: 'life-buoy' as const, title: 'СЧ-902 · Просрочка SLA по заявке клиента', meta: '#902 · Просрочено' },
  { id: 'wiki-sla', kind: 'База знаний', icon: 'wiki' as const, title: 'Регламент обработки обращений и SLA', meta: 'Поддержка' },
  { id: 'sec-mail', kind: 'Раздел', icon: 'mail' as const, title: 'Перейти → Почта (непрочитано: 3)', meta: 'Раздел' },
] as const;

const filteredPalette = computed(() => {
  const q = paletteQuery.value.trim().toLowerCase();
  if (!q) return PALETTE_ITEMS;
  return PALETTE_ITEMS.filter((it) => `${it.title} ${it.kind} ${it.meta}`.toLowerCase().includes(q));
});

function fireShortcut(key: string, title: string, detail: string): void {
  pushEvent(`Клавиша ${key}`, 'info', title, detail);
}

// ── 3. tasks: задачник, чек-лист, массовые действия и каскад подзадач ──
type TaskView = 'list' | 'board';
const taskView = ref<TaskView>('list');
const TASK_VIEW_OPTS: readonly SegmentedOption<TaskView>[] = [
  { value: 'list', label: 'Список' },
  { value: 'board', label: 'Доска (Канбан)' },
];
interface DemoTask {
  id: string;
  code: string;
  title: string;
  status: 'В работе' | 'На проверке' | 'Готово';
  openSubtasks: number;
  selected: boolean;
}
const initialTasks = (): DemoTask[] => [
  { id: 't1', code: 'ЗАД-114', title: 'Подготовить спецификацию договора с СеверТех', status: 'В работе', openSubtasks: 2, selected: false },
  { id: 't2', code: 'ЗАД-119', title: 'Проверить шаблон акта в документообороте', status: 'На проверке', openSubtasks: 0, selected: false },
  { id: 't3', code: 'ЗАД-122', title: 'Сверка поступлений с 1С за ноябрь', status: 'В работе', openSubtasks: 0, selected: false },
];
const demoTasks = ref<DemoTask[]>(initialTasks());
const checklist = ref([
  { id: 'c1', text: 'Собрать реквизиты контрагента', done: true },
  { id: 'c2', text: 'Согласовать сумму и сроки оплаты', done: true },
  { id: 'c3', text: 'Отправить финальный файл на подпись', done: false },
]);
const cascadeWarn = ref(false);
const timerRunning = ref(false);
const timerSec = ref(75);
let timerHandle: ReturnType<typeof setInterval> | null = null;

function stopTaskTimer(): void {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
  timerRunning.value = false;
}
onUnmounted(() => stopTaskTimer());

const selectedTaskCount = computed(() => demoTasks.value.filter((t) => t.selected).length);
const checklistDone = computed(() => checklist.value.filter((c) => c.done).length);
const formattedTimer = computed(() => {
  const m = String(Math.floor(timerSec.value / 60)).padStart(2, '0');
  const s = String(timerSec.value % 60).padStart(2, '0');
  return `${m}:${s}`;
});

function toggleTaskRow(id: string): void {
  demoTasks.value = demoTasks.value.map((t) => (t.id === id ? { ...t, selected: !t.selected } : t));
  const count = selectedTaskCount.value;
  pushEvent('Выбор строк', 'info', count ? `Выбрано задач: ${count}` : 'Выбор снят', count ? 'Появилась синяя панель массовых операций для всех отмеченных строк.' : 'Массовая панель скрыта.');
}
function onTaskViewChange(next: TaskView): void {
  taskView.value = next;
  pushEvent(
    'Вид задач',
    'info',
    next === 'board' ? 'Включён вид «Доска (Канбан)»' : 'Включён табличный «Список»',
    next === 'board' ? 'Те же задачи разложены по колонкам статусов; клик по карточке переводит её на следующий этап.' : 'Отображаются строки с чекбоксами для массовых действий.',
  );
}
function advanceTaskStage(id: string): void {
  const order: readonly DemoTask['status'][] = ['В работе', 'На проверке', 'Готово'];
  const current = demoTasks.value.find((t) => t.id === id);
  if (!current) return;
  const nextStatus = order[(order.indexOf(current.status) + 1) % order.length]!;
  demoTasks.value = demoTasks.value.map((t) => (t.id === id ? { ...t, status: nextStatus } : t));
  pushEvent('Статус на доске', nextStatus === 'Готово' ? 'success' : 'info', `${current.code} → «${nextStatus}»`, 'Статус задачи обновлён во всех представлениях (список, доска, календарь).');
}
function toggleChecklistItem(id: string): void {
  const target = checklist.value.find((c) => c.id === id);
  if (!target) return;
  const nextDone = !target.done;
  checklist.value = checklist.value.map((c) => (c.id === id ? { ...c, done: nextDone } : c));
  const doneCount = checklist.value.filter((x) => x.done).length;
  pushEvent('Чек-лист', 'info', nextDone ? `Выполнен шаг: ${target.text}` : `Шаг возвращён: ${target.text}`, `Прогресс карточки обновлён: ${doneCount}/${checklist.value.length}.`);
}
function bulkMarkStatus(status: DemoTask['status']): void {
  const count = selectedTaskCount.value;
  demoTasks.value = demoTasks.value.map((t) => (t.selected ? { ...t, status, selected: false } : t));
  pushEvent('Массовое действие', 'success', `Обновлён статус у ${count} задач → «${status}»`, 'Исполнителям отправлены уведомления в систему и Telegram.');
}
function tryCloseWithSubtasks(): void {
  cascadeWarn.value = true;
  pushEvent('Защита подзадач', 'warning', 'Найдено 2 незавершённые подзадачи у ЗАД-114', 'Team ERP не даст потерять подзадачи — сначала предложит закрыть их каскадом или оставить открытыми.');
}
function toggleTimer(): void {
  if (timerRunning.value) {
    stopTaskTimer();
    pushEvent('Учёт времени', 'success', `Таймер остановлен (${formattedTimer.value})`, 'Списание автоматически добавлено в карточку ЗАД-114 и отчёт по загрузке.');
  } else {
    if (timerHandle) clearInterval(timerHandle);
    timerRunning.value = true;
    timerHandle = setInterval(() => { timerSec.value += 1; }, 1000);
    pushEvent('Учёт времени', 'info', 'Таймер запущен для ЗАД-114', 'Время идёт в фоне; при остановке система предложит зафиксировать трудозатраты.');
  }
}

// ── 4. calendar: встречи, слоты и RSVP ──
type CalScale = 'day' | 'week' | 'month';
const calScale = ref<CalScale>('week');
const CAL_SCALE_OPTS: readonly SegmentedOption<CalScale>[] = [
  { value: 'day', label: 'День' },
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
];
type RsvpChoice = 'yes' | 'maybe' | 'no';
const rsvp = ref<RsvpChoice>('yes');
const slotBooked = ref(false);

function setRsvp(choice: RsvpChoice): void {
  rsvp.value = choice;
  const map: Record<RsvpChoice, { label: string; tone: DemoEventTone }> = {
    yes: { label: 'Принято', tone: 'success' },
    maybe: { label: 'Под вопросом', tone: 'warning' },
    no: { label: 'Отклонено', tone: 'danger' },
  };
  pushEvent('RSVP', map[choice].tone, `Ответ на встречу: «${map[choice].label}»`, 'Организатор сразу видит ваш статус в карточке встречи и в Google Calendar.');
}
function bookFreeSlot(): void {
  slotBooked.value = true;
  pushEvent('Новая встреча', 'success', 'Создана встреча «Демо UI-Kit с клиентом» (15:00–15:45)', 'Приглашения отправлены участникам, встреча автоматически привязана к контрагенту.');
}
function syncCal(): void {
  pushEvent('Синхронизация', 'info', 'Google Calendar и CalDAV синхронизированы', 'Подтянуто 2 внешних события с учётом вашего часового пояса.');
}

function resetDemo(): void {
  events.value = [];
  shellTab.value = 'tasks';
  railOpen.value = true;
  pinnedStart.value = 'tasks';
  selectedRowId.value = 'ДОГ-418';
  deletedRow.value = false;
  paletteQuery.value = '';
  taskView.value = 'list';
  demoTasks.value = initialTasks();
  checklist.value = [
    { id: 'c1', text: 'Собрать реквизиты контрагента', done: true },
    { id: 'c2', text: 'Согласовать сумму и сроки оплаты', done: true },
    { id: 'c3', text: 'Отправить финальный файл на подпись', done: false },
  ];
  cascadeWarn.value = false;
  stopTaskTimer();
  timerSec.value = 75;
  calScale.value = 'week';
  rsvp.value = 'yes';
  slotBooked.value = false;
}
watch(() => props.demoId, resetDemo);
</script>

<template>
  <!-- 1. getting-started -->
  <HelpDemoShell
    v-if="demoId === 'getting-started'"
    title="Мини-оболочка Team ERP"
    subtitle="Покликайте вкладки шапки, левый рейл, карточку справа и Корзину"
    icon="overview"
    hint="Нажмите на вкладку в шапке, сверните рейл или удалите демо-запись в Корзину — здесь появится, что происходит в системе."
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" aria-label="Демо-шапка Team ERP">
      <ToolbarGroup class="gap-1.5">
        <Button type="button" variant="ghost" size="icon-xs" :aria-label="railOpen ? 'Свернуть рейл' : 'Развернуть рейл'" @click="toggleRail">
          <PanelLeftClose v-if="railOpen" class="size-4" />
          <PanelLeftOpen v-else class="size-4" />
        </Button>
        <SegmentedControl :model-value="shellTab" :options="SHELL_TAB_OPTS" mode="tab" size="xs" aria-label="Разделы демо" @update:model-value="onShellTabChange" />
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="outline" size="xs" :selected="pinnedStart === shellTab" @click="togglePinStart">
          {{ pinnedStart === shellTab ? 'Стартовый ✓' : 'Сделать стартовым' }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div class="grid gap-2.5 sm:grid-cols-12">
      <div v-if="railOpen" class="rounded-lg border border-border bg-sidebar p-2.5 text-xs sm:col-span-3">
        <p class="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Фильтры</p>
        <div class="space-y-1 text-muted-foreground">
          <div class="rounded-md border border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] px-2 py-1 font-medium text-text-accent">Мои активные</div>
          <div class="px-2 py-1">Без исполнителя</div>
          <div class="px-2 py-1">Просроченные</div>
        </div>
      </div>

      <div :class="railOpen ? 'sm:col-span-5' : 'sm:col-span-7'" class="space-y-1.5 rounded-lg border border-border bg-surface-card p-2.5 text-xs">
        <p class="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Список раздела</p>
        <Banner v-if="deletedRow" tone="warning" title="ДОГ-418 в Корзине (30 дней)">
          Запись сохранена с историей.
          <template #actions>
            <Button type="button" variant="outline" size="xs" @click="restoreDemoFromTrash">Восстановить</Button>
          </template>
        </Banner>
        <Button
          v-else
          type="button"
          variant="ghost"
          size="sm"
          :selected="selectedRowId === 'ДОГ-418'"
          class="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-2.5 py-2 text-left font-normal"
          @click="selectedRowId = 'ДОГ-418'; pushEvent('Карточка', 'info', 'Открыта карточка ДОГ-418 справа', 'Список и фильтры остались на месте — можно быстро листать записи.')"
        >
          <span class="font-medium text-foreground">ДОГ-418 · ООО «СеверТех Сервис»</span>
          <span class="text-[11px] text-muted-foreground">Согласован · 4 850 000 ₽</span>
        </Button>
      </div>

      <div :class="railOpen ? 'sm:col-span-4' : 'sm:col-span-5'" class="space-y-2 rounded-lg border border-border bg-surface-card p-2.5 text-xs">
        <div class="flex items-center justify-between gap-1">
          <span class="font-semibold text-foreground">{{ selectedRowId ?? 'Карточка закрыта' }}</span>
          <Badge v-if="selectedRowId" variant="soft-success" class="text-[10px]">Открыта справа</Badge>
        </div>
        <p class="text-[11px] text-muted-foreground">
          {{ selectedRowId ? 'Правая карточка показывает поля, файлы и ленту комментариев без перезагрузки списка.' : 'Кликните по строке в списке или восстановите запись из Корзины.' }}
        </p>
        <Button
          v-if="selectedRowId"
          type="button"
          variant="destructive-soft"
          size="xs"
          class="w-full"
          @click="moveDemoToTrash"
        >
          <Trash2 class="size-3.5" />
          Удалить в Корзину
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 2. shortcuts -->
  <HelpDemoShell
    v-else-if="demoId === 'shortcuts'"
    title="Тренажёр палитры ⌘K и быстрых клавиш"
    subtitle="Введите «418», «SLA» или «Почта» либо нажмите на клавишу-команду"
    icon="search"
    hint="Попробуйте ввести запрос в поле поиска или кликнуть по любой горячей клавише ниже."
    :events="events"
    @reset="resetDemo"
  >
    <div class="relative">
      <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        v-model="paletteQuery"
        type="search"
        placeholder="Попробуйте: 418, СеверТех, SLA, Почта…"
        aria-label="Демо-поиск ⌘K"
        class="h-8 pl-8 text-xs"
      />
    </div>

    <div class="space-y-1 rounded-lg border border-border bg-surface-card p-1.5">
      <Button
        v-for="item in filteredPalette"
        :key="item.id"
        type="button"
        variant="ghost"
        size="sm"
        class="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-xs font-normal"
        @click="pushEvent('Переход ⌘K', 'success', `Открыт результат: ${item.title}`, `Тип: ${item.kind} (${item.meta}). Запись запомнена в «Недавних».`)"
      >
        <GlassIcon :name="item.icon" :size="16" class="shrink-0" />
        <span class="min-w-0 flex-1 truncate font-medium text-foreground">{{ item.title }}</span>
        <Badge variant="outline" class="shrink-0 text-[10px]">{{ item.kind }}</Badge>
      </Button>
      <p v-if="filteredPalette.length === 0" class="py-3 text-center text-xs text-muted-foreground">
        Совпадений нет — очистите строку, чтобы увидеть все демо-результаты.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <Button type="button" variant="outline" size="xs" @click="fireShortcut('F1', 'Открыта контекстная справка', 'Панель F1 сразу показывает инструкцию для активного раздела без потери фокуса.')">
        F1 · Справка
      </Button>
      <Button type="button" variant="outline" size="xs" @click="fireShortcut('/', 'Меню блоков в редакторе', 'Показывает список вставок: заголовок, таблица, чек-лист, цитата, файл.')">
        / · Вставка блока
      </Button>
      <Button type="button" variant="outline" size="xs" @click="fireShortcut('@', 'Упоминание @А. Смирнова', 'Сотруднику мгновенно уйдёт уведомление в колокольчик и Telegram.')">
        @ · Упомянуть
      </Button>
      <Button type="button" variant="outline" size="xs" @click="fireShortcut('[[', 'Внутренняя вики-ссылка', 'Связывает статью с «Регламент SLA» — ссылка не сломается даже после переименования.')">
        [[ · Вики-ссылка
      </Button>
    </div>
  </HelpDemoShell>

  <!-- 3. tasks -->
  <HelpDemoShell
    v-else-if="demoId === 'tasks'"
    title="Живой список задач, чек-лист и таймер"
    subtitle="Отметьте задачи для массовой панели, кликните пункты чек-листа или попробуйте закрыть родительскую задачу"
    icon="tasks"
    hint="Отметьте чекбоксы у 1–2 задач, запустите таймер или нажмите «Закрыть с подзадачами»."
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" aria-label="Панель задач">
      <ToolbarGroup>
        <SegmentedControl :model-value="taskView" :options="TASK_VIEW_OPTS" mode="tab" size="xs" aria-label="Вид задач" @update:model-value="onTaskViewChange" />
      </ToolbarGroup>
      <ToolbarGroup align="end" class="gap-1.5">
        <Button type="button" variant="outline" size="xs" :selected="timerRunning" @click="toggleTimer">
          <Clock class="size-3.5" />
          {{ timerRunning ? `Стоп ${formattedTimer}` : `Таймер ${formattedTimer}` }}
        </Button>
        <Button type="button" variant="outline" size="xs" @click="tryCloseWithSubtasks">
          Закрыть с подзадачами
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <Toolbar v-if="selectedTaskCount > 0" variant="selection" aria-label="Массовые действия по задачам">
      <ToolbarGroup>
        <Badge variant="soft-info">Выбрано: {{ selectedTaskCount }}</Badge>
      </ToolbarGroup>
      <ToolbarGroup align="end" class="gap-1.5">
        <Button type="button" variant="outline" size="xs" @click="bulkMarkStatus('На проверке')">
          <Tag class="size-3.5" /> На проверку
        </Button>
        <Button type="button" variant="default" size="xs" @click="bulkMarkStatus('Готово')">
          <Check class="size-3.5" /> Завершить
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <Banner v-if="cascadeWarn" tone="warning" title="У задачи ЗАД-114 ещё 2 открытые подзадачи" dismissible @dismiss="cascadeWarn = false">
      Выберите: закрыть подзадачи вместе с родительской или оставить их в работе.
      <template #actions>
        <Button type="button" variant="outline" size="xs" @click="cascadeWarn = false; pushEvent('Каскад', 'success', 'ЗАД-114 и 2 подзадачи закрыты', 'История закрытия записана в ленте всех трёх карточек.')">
          Закрыть все 3
        </Button>
      </template>
    </Banner>

    <div v-if="taskView === 'board'" class="grid gap-2 sm:grid-cols-3 text-xs">
      <div
        v-for="col in (['В работе', 'На проверке', 'Готово'] as const)"
        :key="col"
        class="space-y-1.5 rounded-lg border border-border bg-surface-subtle/50 p-2"
      >
        <div class="flex items-center justify-between px-0.5">
          <span class="text-[11px] font-semibold text-foreground">{{ col }}</span>
          <Badge variant="outline" class="text-[10px]">{{ demoTasks.filter((t) => t.status === col).length }}</Badge>
        </div>
        <Button
          v-for="t in demoTasks.filter((item) => item.status === col)"
          :key="t.id"
          type="button"
          variant="outline"
          size="xs"
          class="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-2 py-1.5 text-left font-normal motion-safe:active:translate-y-0"
          @click="advanceTaskStage(t.id)"
        >
          <span class="font-medium text-text-accent">{{ t.code }}</span>
          <span class="text-[11px] text-foreground">{{ t.title }}</span>
        </Button>
      </div>
    </div>

    <div v-else class="grid gap-2.5 md:grid-cols-12">
      <div class="space-y-1.5 md:col-span-7">
        <div
          v-for="t in demoTasks"
          :key="t.id"
          class="flex items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 py-2 text-xs"
          :class="t.selected ? 'border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)]/40' : ''"
        >
          <Checkbox :model-value="t.selected" :aria-label="`Выбрать ${t.code}`" @update:model-value="toggleTaskRow(t.id)" />
          <span class="font-medium text-text-accent">{{ t.code }}</span>
          <span class="min-w-0 flex-1 truncate text-foreground">{{ t.title }}</span>
          <Badge :variant="t.status === 'Готово' ? 'soft-success' : t.status === 'На проверке' ? 'soft-warning' : 'soft-info'" class="shrink-0 text-[10px]">
            {{ t.status }}
          </Badge>
        </div>
      </div>

      <div class="space-y-1.5 rounded-lg border border-border bg-surface-card p-2.5 text-xs md:col-span-5">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-foreground">Чек-лист ЗАД-114</span>
          <span class="tabular-nums text-[11px] text-muted-foreground">{{ checklistDone }} / {{ checklist.length }}</span>
        </div>
        <div v-for="c in checklist" :key="c.id" class="flex items-center gap-2">
          <Checkbox
            :model-value="c.done"
            :aria-label="c.text"
            @update:model-value="toggleChecklistItem(c.id)"
          />
          <span :class="c.done ? 'line-through text-muted-foreground' : 'text-foreground'">{{ c.text }}</span>
        </div>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 4. calendar -->
  <HelpDemoShell
    v-else
    title="Мини-календарь: слот встречи, RSVP и синхронизация"
    subtitle="Переключите масштаб, забронируйте свободный слот или смените ответ участника"
    icon="calendar"
    hint="Нажмите на свободный слот 15:00, смените RSVP-ответ или запустите синхронизацию."
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" aria-label="Панель календаря">
      <ToolbarGroup>
        <SegmentedControl
          v-model="calScale"
          :options="CAL_SCALE_OPTS"
          mode="radio"
          size="xs"
          aria-label="Масштаб календаря"
          @update:model-value="(v) => pushEvent('Масштаб', 'info', `Вид календаря: ${v === 'day' ? 'День' : v === 'week' ? 'Неделя' : 'Месяц'}`, 'Показываются встречи и задачи со сроками в вашем часовом поясе.')"
        />
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="outline" size="xs" @click="syncCal">
          <RefreshCw class="size-3.5" /> Синхронизировать
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div class="grid gap-2.5 sm:grid-cols-2">
      <div class="space-y-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-foreground">11:00 · Согласование договора СеверТех</span>
          <Badge variant="soft-info" class="text-[10px]">Встреча</Badge>
        </div>
        <p class="text-[11px] text-muted-foreground">Участники: А. Смирнова, ООО «СеверТех Сервис»</p>
        <ButtonGroup aria-label="RSVP-ответ">
          <Button type="button" variant="outline" size="xs" :selected="rsvp === 'yes'" @click="setRsvp('yes')">Принять</Button>
          <Button type="button" variant="outline" size="xs" :selected="rsvp === 'maybe'" @click="setRsvp('maybe')">Под вопросом</Button>
          <Button type="button" variant="outline" size="xs" :selected="rsvp === 'no'" @click="setRsvp('no')">Отклонить</Button>
        </ButtonGroup>
      </div>

      <div class="flex flex-col justify-between gap-2 rounded-lg border border-dashed border-border bg-surface-card p-3 text-xs">
        <template v-if="!slotBooked">
          <div>
            <p class="font-semibold text-foreground">15:00 – 15:45 · Свободный слот</p>
            <p class="text-[11px] text-muted-foreground">Клик по слоту создаёт встречу и связывает её с контактом CRM.</p>
          </div>
          <Button type="button" variant="default" size="xs" class="self-start" @click="bookFreeSlot">
            <Plus class="size-3.5" /> Забронировать слот
          </Button>
        </template>
        <template v-else>
          <div class="flex items-center justify-between">
            <span class="font-semibold text-foreground">15:00 · Демо UI-Kit с клиентом</span>
            <Badge variant="soft-success" class="text-[10px]">Создано</Badge>
          </div>
          <p class="text-[11px] text-muted-foreground">Приглашение отправлено и добавлено в карточку клиента.</p>
        </template>
      </div>
    </div>
  </HelpDemoShell>
</template>
