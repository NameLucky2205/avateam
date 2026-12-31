<script setup lang="ts">
// Интерактивные мини-экраны для базовых и рабочих разделов:
// getting-started, shortcuts, tasks, calendar.

import { computed, onUnmounted, ref, watch } from 'vue';
import { getLocale } from '@avateam/shared';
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
import { bi } from '../help-i18n';
import type { HelpDemoId } from '../help-parser';
import HelpDemoShell, { type DemoEvent, type DemoEventTone } from './HelpDemoShell.vue';

const props = defineProps<{ demoId: Extract<HelpDemoId, 'getting-started' | 'shortcuts' | 'tasks' | 'calendar'> }>();

const locale = computed(() => getLocale());
const isEn = computed(() => locale.value === 'en');
const L = <T>(ru: T, en: T): T => bi(ru, en, locale.value);

const events = ref<DemoEvent[]>([]);
let seq = 0;
function pushEvent(badge: string, tone: DemoEventTone, title: string, detail: string, undo?: string): void {
  events.value = [{ id: ++seq, badge, tone, title, detail, undo }, ...events.value].slice(0, 6);
}

// ── 1. getting-started: мини-оболочка ──
type ShellTab = 'tasks' | 'mail' | 'docs';
const demoRecordCode = computed(() => L('ДОГ-418', 'CON-418'));
const shellTab = ref<ShellTab>('tasks');
const railOpen = ref(true);
const pinnedStart = ref<ShellTab>('tasks');
const selectedRowId = ref<string | null>(demoRecordCode.value);
const deletedRow = ref(false);

const shellTabOpts = computed<readonly SegmentedOption<ShellTab>[]>(() => [
  { value: 'tasks', label: L('Задачи', 'Tasks'), badge: 4 },
  { value: 'mail', label: L('Почта', 'Mail'), badge: 3 },
  { value: 'docs', label: L('Документы', 'Documents') },
]);

function shellTabLabel(tab: ShellTab): string {
  if (tab === 'tasks') return L('Задачи', 'Tasks');
  if (tab === 'mail') return L('Почта', 'Mail');
  return L('Документы', 'Documents');
}

function onShellTabChange(next: ShellTab): void {
  shellTab.value = next;
  const label = shellTabLabel(next);
  pushEvent(
    L('Навигация', 'Navigation'),
    'info',
    L(`Открыт раздел «${label}»`, `Opened "${label}"`),
    L(
      'Адрес #view= обновился, левый рейл переключился на фильтры этого раздела.',
      'The #view= URL updated and the left rail switched to filters for this section.',
    ),
  );
}
function toggleRail(): void {
  railOpen.value = !railOpen.value;
  pushEvent(
    L('Интерфейс', 'Layout'),
    'info',
    railOpen.value
      ? L('Рейл фильтров развёрнут', 'Filter rail expanded')
      : L('Рейл фильтров свёрнут', 'Filter rail collapsed'),
    L('Состояние панели запоминается для вашего браузера.', 'Panel state is remembered in your browser.'),
  );
}
function togglePinStart(): void {
  pinnedStart.value = shellTab.value;
  const label = shellTabLabel(shellTab.value);
  pushEvent(
    L('Стартовый экран', 'Start Screen'),
    'success',
    L(`«${label}» закреплён стартовым`, `"${label}" pinned as Start Screen`),
    L(
      'При следующем входе и клике по логотипу откроется именно этот раздел.',
      'This section will open automatically on your next sign-in or logo click.',
    ),
    L('Снимается повторным кликом', 'Click again to change'),
  );
}
function moveDemoToTrash(): void {
  deletedRow.value = true;
  selectedRowId.value = null;
  const code = demoRecordCode.value;
  pushEvent(
    L('Корзина', 'Trash'),
    'warning',
    L(`Запись ${code} перемещена в Корзину`, `Record ${code} moved to Trash`),
    L(
      'Запись скрыта из списка, но хранится с файлами и историей 30 дней.',
      'The record is hidden from the list and retained with files and history for 30 days.',
    ),
    L('Можно восстановить кнопкой ниже', 'Restore using the button below'),
  );
}
function restoreDemoFromTrash(): void {
  deletedRow.value = false;
  const code = demoRecordCode.value;
  selectedRowId.value = code;
  pushEvent(
    L('Восстановление', 'Restored'),
    'success',
    L(`Запись ${code} возвращена из Корзины`, `Record ${code} restored from Trash`),
    L(
      'Все комментарии, связи и версии файлов восстановлены.',
      'All comments, links, and file versions have been restored.',
    ),
  );
}

// ── 2. shortcuts: тренажёр ⌘K и горячих клавиш ──
const paletteQuery = ref('');
const paletteItems = computed(() =>
  isEn.value
    ? ([
        { id: 'rec-418', kind: 'Record', icon: 'docs' as const, title: 'CON-418 · Software Licensing — NorthTech Services LLC', meta: '#418 · Approved' },
        { id: 'rec-902', kind: 'Ticket', icon: 'life-buoy' as const, title: 'TKT-902 · SLA overdue on customer support request', meta: '#902 · Overdue' },
        { id: 'wiki-sla', kind: 'Knowledge Base', icon: 'wiki' as const, title: 'Ticket Triage & SLA Policy', meta: 'Support' },
        { id: 'sec-mail', kind: 'Section', icon: 'mail' as const, title: 'Go to → Mail (unread: 3)', meta: 'Section' },
      ] as const)
    : ([
        { id: 'rec-418', kind: 'Запись', icon: 'docs' as const, title: 'ДОГ-418 · Поставка лицензий ООО «СеверТех Сервис»', meta: '#418 · Согласован' },
        { id: 'rec-902', kind: 'Обращение', icon: 'life-buoy' as const, title: 'СЧ-902 · Просрочка SLA по заявке клиента', meta: '#902 · Просрочено' },
        { id: 'wiki-sla', kind: 'База знаний', icon: 'wiki' as const, title: 'Регламент обработки обращений и SLA', meta: 'Поддержка' },
        { id: 'sec-mail', kind: 'Раздел', icon: 'mail' as const, title: 'Перейти → Почта (непрочитано: 3)', meta: 'Раздел' },
      ] as const),
);

const filteredPalette = computed(() => {
  const q = paletteQuery.value.trim().toLowerCase();
  if (!q) return paletteItems.value;
  return paletteItems.value.filter((it) => `${it.title} ${it.kind} ${it.meta}`.toLowerCase().includes(q));
});

function fireShortcut(key: string, title: string, detail: string): void {
  pushEvent(L(`Клавиша ${key}`, `Key ${key}`), 'info', title, detail);
}

// ── 3. tasks: задачник, чек-лист, массовые действия и каскад подзадач ──
type TaskView = 'list' | 'board';
type TaskStatusKey = 'in_progress' | 'review' | 'done';
const TASK_STATUS_ORDER: readonly TaskStatusKey[] = ['in_progress', 'review', 'done'];

function taskStatusLabel(status: TaskStatusKey): string {
  if (status === 'in_progress') return L('В работе', 'In Progress');
  if (status === 'review') return L('На проверке', 'In Review');
  return L('Готово', 'Done');
}

const taskView = ref<TaskView>('list');
const taskViewOpts = computed<readonly SegmentedOption<TaskView>[]>(() => [
  { value: 'list', label: L('Список', 'List') },
  { value: 'board', label: L('Доска (Канбан)', 'Board (Kanban)') },
]);

interface DemoTask {
  id: string;
  code: string;
  title: string;
  status: TaskStatusKey;
  openSubtasks: number;
  selected: boolean;
}

const initialTasks = (): DemoTask[] =>
  isEn.value
    ? [
        { id: 't1', code: 'TSK-114', title: 'Prepare contract specification for NorthTech', status: 'in_progress', openSubtasks: 2, selected: false },
        { id: 't2', code: 'TSK-119', title: 'Verify acceptance act template in Documents', status: 'review', openSubtasks: 0, selected: false },
        { id: 't3', code: 'TSK-122', title: 'Reconcile November payments with 1C', status: 'in_progress', openSubtasks: 0, selected: false },
      ]
    : [
        { id: 't1', code: 'ЗАД-114', title: 'Подготовить спецификацию договора с СеверТех', status: 'in_progress', openSubtasks: 2, selected: false },
        { id: 't2', code: 'ЗАД-119', title: 'Проверить шаблон акта в документообороте', status: 'review', openSubtasks: 0, selected: false },
        { id: 't3', code: 'ЗАД-122', title: 'Сверка поступлений с 1С за ноябрь', status: 'in_progress', openSubtasks: 0, selected: false },
      ];

const initialChecklist = () =>
  isEn.value
    ? [
        { id: 'c1', text: 'Collect company billing details', done: true },
        { id: 'c2', text: 'Confirm contract amount and payment terms', done: true },
        { id: 'c3', text: 'Send final document for signature', done: false },
      ]
    : [
        { id: 'c1', text: 'Собрать реквизиты контрагента', done: true },
        { id: 'c2', text: 'Согласовать сумму и сроки оплаты', done: true },
        { id: 'c3', text: 'Отправить финальный файл на подпись', done: false },
      ];

const demoTasks = ref<DemoTask[]>(initialTasks());
const checklist = ref(initialChecklist());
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
const primaryTask = computed(() => demoTasks.value.find((t) => t.id === 't1'));
const primaryTaskCode = computed(() => primaryTask.value?.code ?? L('ЗАД-114', 'TSK-114'));
const formattedTimer = computed(() => {
  const m = String(Math.floor(timerSec.value / 60)).padStart(2, '0');
  const s = String(timerSec.value % 60).padStart(2, '0');
  return `${m}:${s}`;
});

function toggleTaskRow(id: string): void {
  demoTasks.value = demoTasks.value.map((t) => (t.id === id ? { ...t, selected: !t.selected } : t));
  const count = selectedTaskCount.value;
  pushEvent(
    L('Выбор строк', 'Row Selection'),
    'info',
    count ? L(`Выбрано задач: ${count}`, `Tasks selected: ${count}`) : L('Выбор снят', 'Selection cleared'),
    count
      ? L('Появилась синяя панель массовых операций для всех отмеченных строк.', 'The blue bulk action bar appeared for all selected rows.')
      : L('Массовая панель скрыта.', 'The bulk action bar is hidden.'),
  );
}
function onTaskViewChange(next: TaskView): void {
  taskView.value = next;
  pushEvent(
    L('Вид задач', 'Task View'),
    'info',
    next === 'board'
      ? L('Включён вид «Доска (Канбан)»', 'Switched to "Board (Kanban)" view')
      : L('Включён табличный «Список»', 'Switched to table "List" view'),
    next === 'board'
      ? L('Те же задачи разложены по колонкам статусов; клик по карточке переводит её на следующий этап.', 'The same tasks are grouped by status column; clicking a card advances it to the next stage.')
      : L('Отображаются строки с чекбоксами для массовых действий.', 'Rows are displayed with checkboxes for bulk operations.'),
  );
}
function advanceTaskStage(id: string): void {
  const current = demoTasks.value.find((t) => t.id === id);
  if (!current) return;
  const nextStatus = TASK_STATUS_ORDER[(TASK_STATUS_ORDER.indexOf(current.status) + 1) % TASK_STATUS_ORDER.length]!;
  demoTasks.value = demoTasks.value.map((t) => (t.id === id ? { ...t, status: nextStatus } : t));
  const nextLabel = taskStatusLabel(nextStatus);
  pushEvent(
    L('Статус на доске', 'Board Status'),
    nextStatus === 'done' ? 'success' : 'info',
    L(`${current.code} → «${nextStatus === 'done' ? 'Готово' : nextLabel}»`, `${current.code} → "${nextLabel}"`),
    L('Статус задачи обновлён во всех представлениях (список, доска, календарь).', 'Task status updated across all views (List, Board, Calendar).'),
  );
}
function toggleChecklistItem(id: string): void {
  const target = checklist.value.find((c) => c.id === id);
  if (!target) return;
  const nextDone = !target.done;
  checklist.value = checklist.value.map((c) => (c.id === id ? { ...c, done: nextDone } : c));
  const doneCount = checklist.value.filter((x) => x.done).length;
  pushEvent(
    L('Чек-лист', 'Checklist'),
    'info',
    nextDone
      ? L(`Выполнен шаг: ${target.text}`, `Completed step: ${target.text}`)
      : L(`Шаг возвращён: ${target.text}`, `Reopened step: ${target.text}`),
    L(`Прогресс карточки обновлён: ${doneCount}/${checklist.value.length}.`, `Card progress updated: ${doneCount}/${checklist.value.length}.`),
  );
}
function bulkMarkStatus(status: TaskStatusKey): void {
  const count = selectedTaskCount.value;
  demoTasks.value = demoTasks.value.map((t) => (t.selected ? { ...t, status, selected: false } : t));
  const label = taskStatusLabel(status);
  pushEvent(
    L('Массовое действие', 'Bulk Action'),
    'success',
    L(`Обновлён статус у ${count} задач → «${label}»`, `Updated status for ${count} tasks → "${label}"`),
    L('Исполнителям отправлены уведомления в систему и Telegram.', 'Assignees received in-app and Telegram notifications.'),
  );
}
function tryCloseWithSubtasks(): void {
  const task = primaryTask.value;
  if (!task) return;
  if (task.openSubtasks > 0) {
    cascadeWarn.value = true;
    pushEvent(
      L('Защита подзадач', 'Subtask Guard'),
      'warning',
      L(`Найдено ${task.openSubtasks} незавершённые подзадачи у ${task.code}`, `Found ${task.openSubtasks} open subtasks under ${task.code}`),
      L(
        'Team ERP не даст потерять подзадачи — сначала предложит закрыть их каскадом или оставить открытыми.',
        'AVATEAM prevents orphaned subtasks by asking whether to cascade-close them or keep them open.',
      ),
    );
    return;
  }
  cascadeWarn.value = false;
  if (task.status !== 'done') {
    demoTasks.value = demoTasks.value.map((t) => (t.id === task.id ? { ...t, status: 'done', selected: false } : t));
    pushEvent(
      L('Каскад', 'Cascade Close'),
      'success',
      L(`${task.code} переведена в «Готово»`, `${task.code} moved to "Done"`),
      L('Открытых подзадач больше нет — задача закрыта сразу.', 'No open subtasks remain — the task was closed directly.'),
    );
    return;
  }
  pushEvent(
    L('Защита подзадач', 'Subtask Guard'),
    'info',
    L(`${task.code} и подзадачи уже закрыты`, `${task.code} and subtasks are already closed`),
    L('Нажмите «Сбросить», чтобы проиграть сценарий заново.', 'Click "Reset" to replay the scenario.'),
  );
}
function confirmCascadeClose(): void {
  const task = primaryTask.value;
  cascadeWarn.value = false;
  if (!task) return;
  const closedSubtasks = task.openSubtasks;
  demoTasks.value = demoTasks.value.map((t) =>
    t.id === task.id ? { ...t, status: 'done', openSubtasks: 0, selected: false } : t,
  );
  pushEvent(
    L('Каскад', 'Cascade Close'),
    'success',
    L(`${task.code} и ${closedSubtasks} подзадачи закрыты`, `${task.code} and ${closedSubtasks} subtasks closed`),
    L('История закрытия записана в ленте всех трёх карточек.', 'Closure history was logged across all three task timelines.'),
  );
}
function toggleTimer(): void {
  const code = primaryTaskCode.value;
  if (timerRunning.value) {
    stopTaskTimer();
    pushEvent(
      L('Учёт времени', 'Time Tracking'),
      'success',
      L(`Таймер остановлен (${formattedTimer.value})`, `Timer stopped (${formattedTimer.value})`),
      L(
        `Списание автоматически добавлено в карточку ${code} и отчёт по загрузке.`,
        `Time entry logged to ${code} and included in workload reports.`,
      ),
    );
  } else {
    if (timerHandle) clearInterval(timerHandle);
    timerRunning.value = true;
    timerHandle = setInterval(() => { timerSec.value += 1; }, 1000);
    pushEvent(
      L('Учёт времени', 'Time Tracking'),
      'info',
      L(`Таймер запущен для ${code}`, `Timer started for ${code}`),
      L(
        'Время идёт в фоне; при остановке система предложит зафиксировать трудозатраты.',
        'The timer runs in the background; stopping it logs the elapsed effort.',
      ),
    );
  }
}

// ── 4. calendar: встречи, слоты и RSVP ──
type CalScale = 'day' | 'week' | 'month';
const calScale = ref<CalScale>('week');
const calScaleOpts = computed<readonly SegmentedOption<CalScale>[]>(() => [
  { value: 'day', label: L('День', 'Day') },
  { value: 'week', label: L('Неделя', 'Week') },
  { value: 'month', label: L('Месяц', 'Month') },
]);
type RsvpChoice = 'yes' | 'maybe' | 'no';
const rsvp = ref<RsvpChoice>('yes');
const slotBooked = ref(false);

function setRsvp(choice: RsvpChoice): void {
  rsvp.value = choice;
  const map: Record<RsvpChoice, { label: string; tone: DemoEventTone }> = {
    yes: { label: L('Принято', 'Accepted'), tone: 'success' },
    maybe: { label: L('Под вопросом', 'Tentative'), tone: 'warning' },
    no: { label: L('Отклонено', 'Declined'), tone: 'danger' },
  };
  pushEvent(
    'RSVP',
    map[choice].tone,
    L(`Ответ на встречу: «${map[choice].label}»`, `Meeting RSVP: "${map[choice].label}"`),
    L(
      'Организатор сразу видит ваш статус в карточке встречи и в Google Calendar.',
      'The organizer sees your response immediately in the meeting card and in Google Calendar.',
    ),
  );
}
function bookFreeSlot(): void {
  slotBooked.value = true;
  pushEvent(
    L('Новая встреча', 'New Meeting'),
    'success',
    L('Создана встреча «Демо UI-Kit с клиентом» (15:00–15:45)', 'Scheduled "Customer Product Demo" (15:00–15:45)'),
    L(
      'Приглашения отправлены участникам, встреча автоматически привязана к контрагенту.',
      'Invitations sent to attendees and the meeting is automatically linked to the Company.',
    ),
  );
}
function syncCal(): void {
  pushEvent(
    L('Синхронизация', 'Calendar Sync'),
    'info',
    L('Google Calendar и CalDAV синхронизированы', 'Google Calendar and CalDAV synced'),
    L(
      'Подтянуто 2 внешних события с учётом вашего часового пояса.',
      'Imported 2 external events adjusted to your personal time zone.',
    ),
  );
}

function resetDemo(): void {
  events.value = [];
  shellTab.value = 'tasks';
  railOpen.value = true;
  pinnedStart.value = 'tasks';
  selectedRowId.value = demoRecordCode.value;
  deletedRow.value = false;
  paletteQuery.value = '';
  taskView.value = 'list';
  demoTasks.value = initialTasks();
  checklist.value = initialChecklist();
  cascadeWarn.value = false;
  stopTaskTimer();
  timerSec.value = 75;
  calScale.value = 'week';
  rsvp.value = 'yes';
  slotBooked.value = false;
}
watch(() => props.demoId, resetDemo);
watch(locale, resetDemo);
</script>

<template>
  <!-- 1. getting-started -->
  <HelpDemoShell
    v-if="demoId === 'getting-started'"
    :title="L('Мини-оболочка Team ERP', 'Mini AVATEAM Workspace')"
    :subtitle="L('Покликайте вкладки шапки, левый рейл, карточку справа и Корзину', 'Try clicking header tabs, the filter rail, the detail card, and Trash')"
    icon="overview"
    :hint="L('Нажмите на вкладку в шапке, сверните рейл или удалите демо-запись в Корзину — здесь появится, что происходит в системе.', 'Click a header tab, toggle the rail, or move the demo record to Trash to see how the system responds.')"
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" :aria-label="L('Демо-шапка Team ERP', 'Demo AVATEAM header')">
      <ToolbarGroup class="gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          :aria-label="railOpen ? L('Свернуть рейл', 'Collapse rail') : L('Развернуть рейл', 'Expand rail')"
          @click="toggleRail"
        >
          <PanelLeftClose v-if="railOpen" class="size-4" />
          <PanelLeftOpen v-else class="size-4" />
        </Button>
        <SegmentedControl
          :model-value="shellTab"
          :options="shellTabOpts"
          mode="tab"
          size="xs"
          :aria-label="L('Разделы демо', 'Demo sections')"
          @update:model-value="onShellTabChange"
        />
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="outline" size="xs" :selected="pinnedStart === shellTab" @click="togglePinStart">
          {{ pinnedStart === shellTab ? L('Стартовый ✓', 'Start Screen ✓') : L('Сделать стартовым', 'Set as Start') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div class="grid gap-2.5 sm:grid-cols-12">
      <div v-if="railOpen" class="rounded-lg border border-border bg-sidebar p-2.5 text-xs sm:col-span-3">
        <p class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ L('Фильтры', 'Filters') }}</p>
        <div class="space-y-1 text-muted-foreground">
          <div class="rounded-md border border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] px-2 py-1 font-medium text-text-accent">
            {{ L('Мои активные', 'My Active') }}
          </div>
          <div class="px-2 py-1">{{ L('Без исполнителя', 'Unassigned') }}</div>
          <div class="px-2 py-1">{{ L('Просроченные', 'Overdue') }}</div>
        </div>
      </div>

      <div :class="railOpen ? 'sm:col-span-5' : 'sm:col-span-7'" class="space-y-1.5 rounded-lg border border-border bg-surface-card p-2.5 text-xs">
        <p class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ L('Список раздела', 'Section List') }}</p>
        <Banner v-if="deletedRow" tone="warning" :title="L(`${demoRecordCode} в Корзине (30 дней)`, `${demoRecordCode} in Trash (30 days)`)">
          {{ L('Запись сохранена с историей.', 'The record is retained with full history.') }}
          <template #actions>
            <Button type="button" variant="outline" size="xs" @click="restoreDemoFromTrash">{{ L('Восстановить', 'Restore') }}</Button>
          </template>
        </Banner>
        <Button
          v-else
          type="button"
          variant="ghost"
          size="sm"
          :selected="selectedRowId === demoRecordCode"
          class="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-2.5 py-2 text-left font-normal"
          @click="selectedRowId = demoRecordCode; pushEvent(L('Карточка', 'Detail Panel'), 'info', L(`Открыта карточка ${demoRecordCode} справа`, `Opened ${demoRecordCode} in the right panel`), L('Список и фильтры остались на месте — можно быстро листать записи.', 'The list and active filters stay intact so you can step through records quickly.'))"
        >
          <span class="font-medium text-foreground">{{ L('ДОГ-418 · ООО «СеверТех Сервис»', 'CON-418 · NorthTech Services LLC') }}</span>
          <span class="text-xs text-muted-foreground">{{ L('Согласован · 4 850 000 ₽', 'Approved · $48,500') }}</span>
        </Button>
      </div>

      <div :class="railOpen ? 'sm:col-span-4' : 'sm:col-span-5'" class="space-y-2 rounded-lg border border-border bg-surface-card p-2.5 text-xs">
        <div class="flex items-center justify-between gap-1">
          <span class="font-semibold text-foreground">{{ selectedRowId ?? L('Карточка закрыта', 'Panel closed') }}</span>
          <Badge v-if="selectedRowId" variant="soft-success" class="text-xs">{{ L('Открыта справа', 'Open on right') }}</Badge>
        </div>
        <p class="text-xs text-muted-foreground">
          {{ selectedRowId
            ? L('Правая карточка показывает поля, файлы и ленту комментариев без перезагрузки списка.', 'The right panel displays fields, files, and comments without reloading the list.')
            : L('Кликните по строке в списке или восстановите запись из Корзины.', 'Click a row in the list or restore the record from Trash.') }}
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
          {{ L('Удалить в Корзину', 'Move to Trash') }}
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 2. shortcuts -->
  <HelpDemoShell
    v-else-if="demoId === 'shortcuts'"
    :title="L('Тренажёр палитры ⌘K и быстрых клавиш', 'Command Palette (⌘K) & Shortcuts Sandbox')"
    :subtitle="L('Введите «418», «SLA» или «Почта» либо нажмите на клавишу-команду', 'Type “418”, “SLA”, or “Mail”, or click any shortcut button')"
    icon="search"
    :hint="L('Попробуйте ввести запрос в поле поиска или кликнуть по любой горячей клавише ниже.', 'Try typing a search term or clicking one of the shortcuts below.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="relative">
      <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        v-model="paletteQuery"
        type="search"
        :placeholder="L('Попробуйте: 418, СеверТех, SLA, Почта…', 'Try: 418, NorthTech, SLA, Mail…')"
        :aria-label="L('Демо-поиск ⌘K', 'Demo ⌘K search')"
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
        @click="pushEvent(L('Переход ⌘K', '⌘K Jump'), 'success', L(`Открыт результат: ${item.title}`, `Opened result: ${item.title}`), L(`Тип: ${item.kind} (${item.meta}). Запись запомнена в «Недавних».`, `Type: ${item.kind} (${item.meta}). Saved in your Recent items.`))"
      >
        <GlassIcon :name="item.icon" :size="16" class="shrink-0" />
        <span class="min-w-0 flex-1 truncate font-medium text-foreground">{{ item.title }}</span>
        <Badge variant="outline" class="shrink-0 text-xs">{{ item.kind }}</Badge>
      </Button>
      <p v-if="filteredPalette.length === 0" class="py-3 text-center text-xs text-muted-foreground">
        {{ L('Совпадений нет — очистите строку, чтобы увидеть все демо-результаты.', 'No matches — clear the input to view all demo results.') }}
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="xs"
        @click="fireShortcut('F1', L('Открыта контекстная справка', 'Context-sensitive help opened'), L('Панель F1 сразу показывает инструкцию для активного раздела без потери фокуса.', 'The F1 drawer opens the guide for your active section without losing focus.'))"
      >
        {{ L('F1 · Справка', 'F1 · Help') }}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        @click="fireShortcut('/', L('Меню блоков в редакторе', 'Editor block menu opened'), L('Показывает список вставок: заголовок, таблица, чек-лист, цитата, файл.', 'Displays quick inserts: heading, table, checklist, callout, and file.'))"
      >
        {{ L('/ · Вставка блока', '/ · Insert block') }}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        @click="fireShortcut('@', L('Упоминание @А. Смирнова', 'Mentioned @A. Carter'), L('Сотруднику мгновенно уйдёт уведомление в колокольчик и Telegram.', 'The teammate immediately receives an in-app and Telegram notification.'))"
      >
        {{ L('@ · Упомянуть', '@ · Mention') }}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        @click="fireShortcut('[[', L('Внутренняя вики-ссылка', 'Internal wiki link inserted'), L('Связывает статью с «Регламент SLA» — ссылка не сломается даже после переименования.', 'Links to “Ticket Triage & SLA Policy” — stays intact even if the article is renamed.'))"
      >
        {{ L('[[ · Вики-ссылка', '[[ · Wiki link') }}
      </Button>
    </div>
  </HelpDemoShell>

  <!-- 3. tasks -->
  <HelpDemoShell
    v-else-if="demoId === 'tasks'"
    :title="L('Живой список задач, чек-лист и таймер', 'Live Task List, Checklist & Timer')"
    :subtitle="L('Отметьте задачи для массовой панели, кликните пункты чек-листа или попробуйте закрыть родительскую задачу', 'Select tasks for bulk actions, check off steps, or try closing a parent task')"
    icon="tasks"
    :hint="L('Отметьте чекбоксы у 1–2 задач, запустите таймер или нажмите «Закрыть с подзадачами».', 'Check 1–2 tasks, start the timer, or click “Close with subtasks”.')"
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" :aria-label="L('Панель задач', 'Tasks toolbar')">
      <ToolbarGroup>
        <SegmentedControl
          :model-value="taskView"
          :options="taskViewOpts"
          mode="tab"
          size="xs"
          :aria-label="L('Вид задач', 'Task view')"
          @update:model-value="onTaskViewChange"
        />
      </ToolbarGroup>
      <ToolbarGroup align="end" class="gap-1.5">
        <Button type="button" variant="outline" size="xs" :selected="timerRunning" @click="toggleTimer">
          <Clock class="size-3.5" />
          {{ timerRunning ? L(`Стоп ${formattedTimer}`, `Stop ${formattedTimer}`) : L(`Таймер ${formattedTimer}`, `Timer ${formattedTimer}`) }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-test="help-demo-cascade-trigger"
          @click="tryCloseWithSubtasks"
        >
          {{ L('Закрыть с подзадачами', 'Close with subtasks') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <Toolbar v-if="selectedTaskCount > 0" variant="selection" :aria-label="L('Массовые действия по задачам', 'Bulk task actions')">
      <ToolbarGroup>
        <Badge variant="soft-info">{{ L(`Выбрано: ${selectedTaskCount}`, `Selected: ${selectedTaskCount}`) }}</Badge>
      </ToolbarGroup>
      <ToolbarGroup align="end" class="gap-1.5">
        <Button type="button" variant="outline" size="xs" @click="bulkMarkStatus('review')">
          <Tag class="size-3.5" /> {{ L('На проверку', 'Send to Review') }}
        </Button>
        <Button type="button" variant="default" size="xs" @click="bulkMarkStatus('done')">
          <Check class="size-3.5" /> {{ L('Завершить', 'Complete') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <Banner
      v-if="cascadeWarn && primaryTask && primaryTask.openSubtasks > 0"
      tone="warning"
      data-test="help-demo-cascade-banner"
      :title="L(`У задачи ${primaryTask.code} ещё ${primaryTask.openSubtasks} открытые подзадачи`, `${primaryTask.code} still has ${primaryTask.openSubtasks} open subtasks`)"
      dismissible
      @dismiss="cascadeWarn = false"
    >
      {{ L('Выберите: закрыть подзадачи вместе с родительской или оставить их в работе.', 'Choose whether to close the subtasks together with the parent task or leave them open.') }}
      <template #actions>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-test="help-demo-cascade-confirm"
          @click="confirmCascadeClose"
        >
          {{ L(`Закрыть все ${primaryTask.openSubtasks + 1}`, `Close all ${primaryTask.openSubtasks + 1}`) }}
        </Button>
      </template>
    </Banner>

    <div v-if="taskView === 'board'" class="grid gap-2 sm:grid-cols-3 text-xs">
      <div
        v-for="col in TASK_STATUS_ORDER"
        :key="col"
        :data-test="`help-demo-board-col-${col}`"
        class="space-y-1.5 rounded-lg border border-border bg-surface-subtle/50 p-2"
      >
        <div class="flex items-center justify-between px-0.5">
          <span class="text-xs font-semibold text-foreground">{{ taskStatusLabel(col) }}</span>
          <Badge variant="outline" class="text-xs">{{ demoTasks.filter((t) => t.status === col).length }}</Badge>
        </div>
        <Button
          v-for="t in demoTasks.filter((item) => item.status === col)"
          :key="t.id"
          type="button"
          variant="outline"
          size="xs"
          :data-task-id="t.id"
          :data-task-status="t.status"
          class="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-2 py-1.5 text-left font-normal motion-safe:active:translate-y-0"
          @click="advanceTaskStage(t.id)"
        >
          <span class="font-medium text-text-accent">{{ t.code }}</span>
          <span class="text-xs text-foreground">{{ t.title }}</span>
        </Button>
      </div>
    </div>

    <div v-else class="grid gap-2.5 md:grid-cols-12">
      <div class="space-y-1.5 md:col-span-7">
        <div
          v-for="t in demoTasks"
          :key="t.id"
          :data-task-id="t.id"
          :data-task-status="t.status"
          class="flex items-center gap-2 rounded-lg border border-border bg-surface-card px-2.5 py-2 text-xs"
          :class="t.selected ? 'border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)]/40' : ''"
        >
          <Checkbox :model-value="t.selected" :aria-label="L(`Выбрать ${t.code}`, `Select ${t.code}`)" @update:model-value="toggleTaskRow(t.id)" />
          <span class="font-medium text-text-accent">{{ t.code }}</span>
          <span class="min-w-0 flex-1 truncate text-foreground">{{ t.title }}</span>
          <Badge :variant="t.status === 'done' ? 'soft-success' : t.status === 'review' ? 'soft-warning' : 'soft-info'" class="shrink-0 text-xs">
            {{ taskStatusLabel(t.status) }}
          </Badge>
        </div>
      </div>

      <div class="space-y-1.5 rounded-lg border border-border bg-surface-card p-2.5 text-xs md:col-span-5">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-foreground">{{ L(`Чек-лист ${primaryTaskCode}`, `${primaryTaskCode} Checklist`) }}</span>
          <span class="tabular-nums text-xs text-muted-foreground">{{ checklistDone }} / {{ checklist.length }}</span>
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
    :title="L('Мини-календарь: слот встречи, RSVP и синхронизация', 'Mini Calendar: Booking, RSVP & Sync')"
    :subtitle="L('Переключите масштаб, забронируйте свободный слот или смените ответ участника', 'Switch scale, book an open time slot, or change your RSVP')"
    icon="calendar"
    :hint="L('Нажмите на свободный слот 15:00, смените RSVP-ответ или запустите синхронизацию.', 'Click the open 15:00 slot, change your RSVP response, or trigger sync.')"
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" :aria-label="L('Панель календаря', 'Calendar toolbar')">
      <ToolbarGroup>
        <SegmentedControl
          v-model="calScale"
          :options="calScaleOpts"
          mode="radio"
          size="xs"
          :aria-label="L('Масштаб календаря', 'Calendar scale')"
          @update:model-value="(v) => pushEvent(L('Масштаб', 'Scale'), 'info', L(`Вид календаря: ${v === 'day' ? 'День' : v === 'week' ? 'Неделя' : 'Месяц'}`, `Calendar view: ${v === 'day' ? 'Day' : v === 'week' ? 'Week' : 'Month'}`), L('Показываются встречи и задачи со сроками в вашем часовом поясе.', 'Displays meetings and scheduled tasks in your personal time zone.'))"
        />
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="outline" size="xs" @click="syncCal">
          <RefreshCw class="size-3.5" /> {{ L('Синхронизировать', 'Sync Now') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div class="grid gap-2.5 sm:grid-cols-2">
      <div class="space-y-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-foreground">{{ L('11:00 · Согласование договора СеверТех', '11:00 · NorthTech Contract Review') }}</span>
          <Badge variant="soft-info" class="text-xs">{{ L('Встреча', 'Meeting') }}</Badge>
        </div>
        <p class="text-xs text-muted-foreground">{{ L('Участники: А. Смирнова, ООО «СеверТех Сервис»', 'Attendees: A. Carter, NorthTech Services LLC') }}</p>
        <ButtonGroup :aria-label="L('RSVP-ответ', 'RSVP response')">
          <Button type="button" variant="outline" size="xs" :selected="rsvp === 'yes'" @click="setRsvp('yes')">{{ L('Принять', 'Accept') }}</Button>
          <Button type="button" variant="outline" size="xs" :selected="rsvp === 'maybe'" @click="setRsvp('maybe')">{{ L('Под вопросом', 'Tentative') }}</Button>
          <Button type="button" variant="outline" size="xs" :selected="rsvp === 'no'" @click="setRsvp('no')">{{ L('Отклонить', 'Decline') }}</Button>
        </ButtonGroup>
      </div>

      <div class="flex flex-col justify-between gap-2 rounded-lg border border-dashed border-border bg-surface-card p-3 text-xs">
        <template v-if="!slotBooked">
          <div>
            <p class="font-semibold text-foreground">{{ L('15:00 – 15:45 · Свободный слот', '15:00 – 15:45 · Open Slot') }}</p>
            <p class="text-xs text-muted-foreground">{{ L('Клик по слоту создаёт встречу и связывает её с контактом CRM.', 'Clicking an open slot creates a meeting and links it to the CRM Contact.') }}</p>
          </div>
          <Button type="button" variant="default" size="xs" class="self-start" @click="bookFreeSlot">
            <Plus class="size-3.5" /> {{ L('Забронировать слот', 'Book Slot') }}
          </Button>
        </template>
        <template v-else>
          <div class="flex items-center justify-between">
            <span class="font-semibold text-foreground">{{ L('15:00 · Демо UI-Kit с клиентом', '15:00 · Customer Product Demo') }}</span>
            <Badge variant="soft-success" class="text-xs">{{ L('Создано', 'Booked') }}</Badge>
          </div>
          <p class="text-xs text-muted-foreground">{{ L('Приглашение отправлено и добавлено в карточку клиента.', 'Invitation sent and logged on the customer timeline.') }}</p>
        </template>
      </div>
    </div>
  </HelpDemoShell>
</template>
