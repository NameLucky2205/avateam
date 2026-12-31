<script setup lang="ts">
/**
 * «Затраченное время» — один блок на всю систему.
 *
 * Было два разных: в панели «Разработки» — два числовых поля со стрелочками,
 * пустая дата, что притворялась заполненной, и выпадающий список «я»; в полной
 * карточке — свой таймер и своя разметка. Одно и то же умение, две реализации
 * и оба неудобные.
 *
 * Здесь ввод — одна строка: «90», «1:30», «1ч 30м», «1,5ч» (разбор показан
 * подсказкой, чтобы человек видел, что его поняли). Всё редкое — за какой день
 * и чьё время — свёрнуто в одну ссылку «сегодня · я»: обычный случай пишется
 * в два действия, редкий по-прежнему доступен.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { api, type TimeEntry, type TimeSummary } from '../api';
import { currentUser } from '../auth';
import { confirmAction } from '@/lib/action-help';
import {
  changeTimers, finishTimer, hasAnotherTimer, inMemoryOnly, legacyStart, listenToTimers,
  runningSince, updateTimer, type TimerScope,
} from './record-timers';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Toolbar } from '@/components/ui/toolbar';
import { toast } from '@/components/ui/sonner';
import { Timer, Play, Square, Trash2, Pencil, ChevronDown, Bot } from '@/components/icons';

import { parseDuration, formatMinutes, localDayIso, TIME_NOTE_LIMIT } from './duration';
import { pickerGroups, personLabel, type Person } from '../lib/people';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  recordId: number;
  /** Пользователи аккаунта для выбора «чьё время»; пустой список прячет выбор. */
  people?: readonly Person[];
  /** Плотный вид для боковой панели: без рамки и крупных отступов. */
  dense?: boolean;
  /**
   * Может ли смотрящий списывать время (rights.logTime записи): наблюдатель
   * только читает журнал — ввода у него нет (жучок №228).
   */
  canLog?: boolean;
}>(), { people: () => [], dense: false, canLog: true });

const emit = defineEmits<{ (e: 'changed', totalMinutes: number): void }>();

const MS_PER_MINUTE = 60_000;
// Максимум одной записи в API (time-rules.ts). Парсер умеет разбирать и более длинные интервалы.
const MAX_DAY_MINUTES = 24 * 60;
const durationInput = ref<HTMLInputElement | null>(null);
const SECONDS_PER_MINUTE = 60;
const QUICK_MINUTES = [15, 30, 60] as const;
/** Сколько записей журнала показываем до нажатия «показать все». */
const LOG_PREVIEW = 5;
/**
 * Те же пределы, что на сервере (apps/api/src/time-rules.ts): примечание не
 * длиннее 500 и день не позже сегодняшнего. Поле не даёт набрать лишнее, а
 * календарь — выбрать будущий день (GitLab #84, #85).
 */
const TIME_NOTE_MAX = TIME_NOTE_LIMIT;
const todayIso = computed<string>(() => localDayIso(new Date(now.value)));

const summary = ref<TimeSummary | null>(null);
const input = ref('');
const note = ref('');
const spentOn = ref('');
const userId = ref('');
const SELF_USER = '__self__';
const saving = ref(false);
const editSaving = ref(false);
const showDetails = ref(false);
const showLog = ref(false);

const parsed = computed<number | null>(() => parseDuration(input.value));
const totalLabel = computed<string>(() => formatMinutes(summary.value?.totalMinutes ?? 0));
const hasTime = computed<boolean>(() => (summary.value?.totalMinutes ?? 0) > 0);

/*
 * Выбор «чьё время» — только у того, кому сервер разрешит записать за
 * коллегу (жучок №227): участник пишет своё. Кнопки «Исправить/Удалить» — у
 * записей, которые смотрящему можно править: чьё время, кто внёс, админ
 * (жучок №232). Права приходят со сводкой — их считает сервер.
 */
const canLogForOthers = computed<boolean>(() => summary.value?.canLogForOthers === true);
const groups = computed(() => (canLogForOthers.value ? pickerGroups(props.people, { includeNonAssignable: true }) : []));
const entries = computed(() => summary.value?.entries ?? []);
const visibleEntries = computed(() => showLog.value ? entries.value : entries.value.slice(0, LOG_PREVIEW));

/** Подпись свёрнутых подробностей: «сегодня · я» или «10.09 · Клод Разработчик». */
const contextLabel = computed<string>(() => {
  const day = spentOn.value ? formatDay(spentOn.value) : t('сегодня');
  const chosen = props.people.find((p) => String(p.id) === userId.value);
  const who = userId.value ? (chosen ? personLabel(chosen) : t('другой')) : t('я');
  return `${day} · ${who}`;
});

// ── таймер ───────────────────────────────────────────────────────────────────
// Запуск переживает уход со страницы: таймер, пропадающий при переключении
// задачи, теряет время молча — а это ровно то, ради чего его включали.
const timerScope = computed<TimerScope | null>(() => {
  const owner = currentUser.value?.id;
  return props.canLog && owner && props.recordId > 0 ? { userId: owner, recordId: props.recordId } : null;
});
const checkingTimer = ref(false);
const legacyAvailable = ref(false);
const temporary = ref(false);
let unsubscribe: (() => void) | undefined;
let revision = 0;
let summaryRequest = 0;
let savedStart: number | null = null;
const startedAt = ref<number | null>(null);
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;

function timerMinutes(from: number, until: number): number {
  return Math.max(1, Math.round((until - from) / MS_PER_MINUTE));
}

const timerRunning = computed<boolean>(() => startedAt.value != null);
const timerTitle = computed(() => {
  if (startedAt.value == null) return t('Засечь время');
  return timerMinutes(startedAt.value, now.value) > MAX_DAY_MINUTES
    ? t('Остановить без записи') : t('Остановить и записать');
});
const timerElapsed = computed<string>(() => {
  if (startedAt.value == null) return '00:00';
  const totalSec = Math.max(0, Math.floor((now.value - startedAt.value) / 1000));
  const mm = String(Math.floor(totalSec / SECONDS_PER_MINUTE)).padStart(2, '0');
  const ss = String(totalSec % SECONDS_PER_MINUTE).padStart(2, '0');
  return `${mm}:${ss}`;
});

onMounted(() => {
  unsubscribe = listenToTimers(syncTimer);
  void load();
  restoreTimer();
});
onBeforeUnmount(() => {
  revision++;
  unsubscribe?.();
  stopTicker();
});
watch([() => props.recordId, () => currentUser.value?.id, () => props.canLog], () => {
  revision++;
  savedStart = null;
  checkingTimer.value = false;
  saving.value = false;
  editSaving.value = false;
  summary.value = null;
  userId.value = '';
  note.value = '';
  input.value = '';
  spentOn.value = '';
  cancelEdit();
  restoreTimer();
  void load();
}, { flush: 'sync' });

type LoadResult = 'ok' | 'stale' | 'error';

async function load(notify = false): Promise<LoadResult> {
  const version = revision;
  const request = ++summaryRequest;
  try {
    const result = await api.recordTime(props.recordId);
    if (version !== revision || request !== summaryRequest) return 'stale';
    summary.value = result;
    if (notify) emit('changed', result.totalMinutes);
    return 'ok';
  } catch {
    // Не сбрасываем уже загруженную сводку в null при сбое перечитывания (#704):
    // иначе после успешной записи/правки/удаления итог обнулялся бы в родителе.
    // При открытии новой карточки summary.value уже сброшен в null в watch выше.
    if (version !== revision || request !== summaryRequest) return 'stale';
    return 'error';
  }
}

function isTimeEntry(value: unknown): value is TimeEntry {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<TimeEntry>;
  return typeof item.id === 'number'
    && typeof item.userId === 'number'
    && typeof item.minutes === 'number'
    && typeof item.userName === 'string';
}

function applyAddedFallback(minutes: number, created: unknown): void {
  const current = summary.value;
  if (!current) return;
  if (isTimeEntry(created)) {
    const entry: TimeEntry = { ...created, canEdit: created.canEdit ?? true };
    const existingUser = current.byUser.find((u) => u.userId === entry.userId);
    const byUser = existingUser
      ? current.byUser.map((u) => (u.userId === entry.userId ? { ...u, minutes: u.minutes + entry.minutes } : u))
      : [...current.byUser, { userId: entry.userId, name: entry.userName, kind: entry.userKind, minutes: entry.minutes }];
    summary.value = {
      ...current,
      entries: [entry, ...current.entries],
      byUser,
      totalMinutes: current.totalMinutes + entry.minutes,
    };
    return;
  }
  summary.value = { ...current, totalMinutes: current.totalMinutes + minutes };
}

function applyEditedFallback(id: number, minutes: number, nextNote: string): void {
  const current = summary.value;
  if (!current) return;
  const existing = current.entries.find((e) => e.id === id);
  if (!existing) return;
  const delta = minutes - existing.minutes;
  summary.value = {
    ...current,
    entries: current.entries.map((e) => (e.id === id ? { ...e, minutes, note: nextNote } : e)),
    byUser: current.byUser.map((u) => (u.userId === existing.userId ? { ...u, minutes: Math.max(0, u.minutes + delta) } : u)),
    totalMinutes: Math.max(0, current.totalMinutes + delta),
  };
}

function applyRemovedFallback(id: number): void {
  const current = summary.value;
  if (!current) return;
  const existing = current.entries.find((e) => e.id === id);
  if (!existing) return;
  summary.value = {
    ...current,
    entries: current.entries.filter((e) => e.id !== id),
    byUser: current.byUser
      .map((u) => (u.userId === existing.userId ? { ...u, minutes: Math.max(0, u.minutes - existing.minutes) } : u))
      .filter((u) => u.minutes > 0),
    totalMinutes: Math.max(0, current.totalMinutes - existing.minutes),
  };
}

// После записи в другой вкладке меняется и итог. Своя остановка уже
// обновила сводку в write(). События storage и focus могут прийти подряд.
function syncTimer(): void {
  const previous = startedAt.value;
  restoreTimer();
  if (previous != null && previous !== startedAt.value && previous !== savedStart) {
    void load(true);
  }
}

function restoreTimer(): void {
  const scope = timerScope.value;
  const at = scope && runningSince(scope);
  legacyAvailable.value = !!scope && !at && legacyStart(scope.recordId) != null;
  temporary.value = !!scope && !!at && inMemoryOnly(scope);
  if (startedAt.value === at) return;
  startedAt.value = at;
  if (at == null) stopTicker();
  else startTicker();
}

function startTicker(): void {
  stopTicker();
  now.value = Date.now();
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
}

function stopTicker(): void {
  if (ticker != null) { clearInterval(ticker); ticker = null; }
}

async function startTimer(restore = false): Promise<void> {
  const scope = timerScope.value;
  if (!scope || timerRunning.value || checkingTimer.value || (restore && !summary.value)) return;
  const previous = restore ? legacyStart(scope.recordId) : null;
  if (restore && !previous) return;
  const version = revision;
  checkingTimer.value = true;
  try {
    // Проверяем ещё раз после ответа: пользователь мог закрыть карточку,
    // а в соседней вкладке уже могли запустить таймер этой же задачи.
    const attempt = (confirmed: boolean) => changeTimers(() => {
      if (version !== revision) return false;
      restoreTimer();
      if (timerRunning.value || (restore && previous !== legacyStart(scope.recordId))) return false;
      if (!confirmed && (restore || hasAnotherTimer(scope))) return true;
      updateTimer(scope, previous ?? Date.now(), restore);
      return false;
    });
    const needsConfirmation = await attempt(false);
    if (!needsConfirmation || version !== revision) return;
    const accepted = await confirmAction(
      restore ? t('Восстановить прежний таймер этой задачи?') : t('У вас уже работает таймер другой задачи. Запустить ещё один?'),
      {
        effect: restore
          ? t('У прежнего таймера на этом устройстве нет владельца. Восстановите его, только если он ваш.')
          : t('При параллельной работе таймеров одно и то же время можно записать дважды.'),
        scope: !restore ? t('Запустится таймер открытой задачи. Первый таймер продолжит работу.')
          : hasAnotherTimer(scope) ? t('У вас уже работает таймер другой задачи. Оба будут считать время параллельно.')
          : t('Таймер открытой задачи будет привязан к вашей учётной записи.'),
        undo: t('Нажмите «Отмена», чтобы ничего не менять. После запуска каждый таймер можно остановить в его задаче.'),
      },
      { confirmLabel: restore ? t('Это мой таймер, восстановить') : t('Запустить параллельно') },
    );
    if (accepted) await attempt(true);
  } finally {
    if (version === revision) checkingTimer.value = false;
  }
}

/** В пределах суток сразу записываем время. Более длинный интервал человек разбирает вручную. */
async function stopTimer(): Promise<void> {
  const scope = timerScope.value;
  const from = startedAt.value;
  if (!scope || from == null || saving.value || checkingTimer.value) return;
  const version = revision;
  const minutes = timerMinutes(from, Date.now());
  const overLimit = minutes > MAX_DAY_MINUTES;
  checkingTimer.value = true;
  try {
    if (runningSince(scope) !== from) return;
    if (overLimit) {
      const confirmed = await confirmAction(t('Остановить таймер без записи времени?'), {
        effect: t('Прошло {v0}. За один день можно записать до 24 ч. Внесите фактическое время вручную по дням.', { v0: formatMinutes(minutes) }),
        scope: t('Остановится только таймер открытой задачи. В журнал время не попадёт.'),
        undo: t('Нажмите «Отмена», чтобы продолжить отсчёт. После остановки восстановить таймер нельзя.'),
      }, { confirmLabel: t('Остановить без записи'), destructive: true });
      if (!confirmed) return;
    }
    const stopped = await finishTimer(scope, from, async () => {
      if (version !== revision) return false;
      const saved = overLimit || await write(minutes);
      if (saved && version === revision) savedStart = from;
      return saved;
    });
    if (stopped && overLimit && version === revision) {
      toast.success(t('Таймер остановлен. Внесите время вручную по дням.'));
      durationInput.value?.focus();
    }
  } finally {
    if (version === revision) {
      checkingTimer.value = false;
      syncTimer();
      savedStart = null;
    }
  }
}

// ── запись ───────────────────────────────────────────────────────────────────

/** Быстрая кнопка прибавляет к уже набранному: 15 + 15 = 30 мин. */
function addQuick(minutes: number): void {
  input.value = formatInput((parsed.value ?? 0) + minutes);
}

async function save(): Promise<void> {
  // Повторный Enter во время сохранения игнорируется (#703).
  if (saving.value) return;
  const minutes = parsed.value;
  if (minutes == null) {
    toast.error(t('Не понял длительность. Например: 90, 1:30, 1ч 30м'));
    return;
  }
  await write(minutes);
}

async function write(minutes: number): Promise<boolean> {
  if (saving.value) return false;
  const version = revision;
  saving.value = true;
  try {
    const created = await api.addTimeFor(props.recordId, {
      minutes,
      note: note.value.trim() || undefined,
      spentOn: spentOn.value || undefined,
      userId: userId.value ? Number(userId.value) : undefined,
    });
    if (version !== revision) return true;
    input.value = '';
    note.value = '';
    const status = await load();
    if (version === revision) {
      if (status === 'error') applyAddedFallback(minutes, created);
      if (status !== 'stale' && summary.value != null) {
        emit('changed', summary.value.totalMinutes);
      }
      toast.success(t('Записано {v0}', { v0: formatMinutes(minutes) }));
    }
    return true;
  } catch (e) {
    if (version === revision) toast.error((e as Error).message);
    return false;
  } finally {
    if (version === revision) saving.value = false;
  }
}

/*
 * Правка записи времени.
 *
 * Исправить ошибку было нечем: только стереть и завести заново, теряя
 * примечание и день. Правим на месте — минуты и примечание, строкой того же
 * вида, что и при вводе («1ч 30м»). Жучок №40.
 */
const editingId = ref<number | null>(null);
const editInput = ref('');
const editNote = ref('');

function startEdit(e: { id: number; minutes: number; note: string }): void {
  editingId.value = e.id;
  editInput.value = formatInput(e.minutes);
  editNote.value = e.note ?? '';
}

function cancelEdit(): void {
  editingId.value = null;
  editInput.value = '';
  editNote.value = '';
}

async function saveEdit(id: number): Promise<void> {
  if (editSaving.value) return;
  const minutes = parseDuration(editInput.value);
  if (minutes == null) { toast.error(t('Не понял время — можно «90», «1:30», «1ч 30м»')); return; }
  const nextNote = editNote.value.trim();
  const version = revision;
  editSaving.value = true;
  try {
    await api.updateTime(id, { minutes, note: nextNote });
    if (version !== revision) return;
    cancelEdit();
    const status = await load();
    if (version === revision) {
      if (status === 'error') applyEditedFallback(id, minutes, nextNote);
      if (status !== 'stale' && summary.value != null) {
        emit('changed', summary.value.totalMinutes);
      }
      toast.success(t('Запись исправлена'));
    }
  } catch (e) {
    if (version === revision) toast.error((e as Error).message);
  } finally {
    if (version === revision) editSaving.value = false;
  }
}

async function remove(id: number): Promise<void> {
  const version = revision;
  const entry = entries.value.find((item) => item.id === id);
  const durationText = entry ? ` (${formatMinutes(entry.minutes)})` : '';
  const confirmed = await confirmAction(
    t('Удалить запись времени{v0}?', { v0: durationText }),
    {
      effect: t('Запись будет удалена из журнала, а итоговое затраченное время по задаче пересчитается.'),
      scope: t('Только выбранная запись времени.'),
      undo: t('Восстановления нет — при необходимости время придётся внести заново.'),
    },
    { confirmLabel: t('Удалить'), destructive: true },
  );
  if (!confirmed || version !== revision) return;
  try {
    await api.deleteTime(id);
    if (version !== revision) return;
    const status = await load();
    if (version === revision) {
      if (status === 'error') applyRemovedFallback(id);
      if (status !== 'stale' && summary.value != null) {
        emit('changed', summary.value.totalMinutes);
      }
      toast.success(t('Запись удалена'));
    }
  } catch (e) {
    if (version === revision) toast.error((e as Error).message);
  }
}

// ── мелочи вида ──────────────────────────────────────────────────────────────

/** Минуты → то, что человек сам бы написал в поле: «1ч 30м», «45м». */
function formatInput(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return t('{v0}м', { v0: m });
  return m ? t('{v0}ч {v1}м', { v0: h, v1: m }) : t('{v0}ч', { v0: h });
}

/** «2026-09-10» → «10.09». Год показываем только у прошлогодних записей. */
function formatDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  if (!y || !m || !d) return iso;
  const thisYear = String(new Date().getFullYear());
  return y === thisYear ? `${d}.${m}` : `${d}.${m}.${y.slice(2)}`;
}

/** Время агента помечаем значком: в сводке видно, что часть работы сделал он. */
function isAgentKind(kind: string | undefined): boolean {
  return kind === 'agent';
}

defineExpose({ reload: () => load() });
</script>

<template>
  <div :class="dense ? 'border-b border-border py-3' : 'rounded-lg border border-border p-4'">
    <div class="mb-2 flex items-center gap-2 text-sm font-medium">
      <Timer class="size-4 text-muted-foreground" /> {{ t('Затраченное время') }} <span class="flex-1"></span>
      <span class="tabular-nums" :class="hasTime ? 'text-foreground' : 'text-muted-foreground'">
        {{ hasTime ? totalLabel : '—' }}
      </span>
    </div>

    <p v-if="!canLog" class="text-xs text-muted-foreground">{{ t('Вы наблюдатель этой записи — списывать время на неё нельзя.') }}</p>
    <template v-else>
    <!-- Ввод: одна строка вместо двух числовых полей со стрелочками -->
    <Toolbar variant="plain" :aria-label="t('Учёт времени')" class="gap-1.5">
      <input
        ref="durationInput"
        v-model="input"
        type="text"
        inputmode="text"
        :placeholder="t('1ч 30м')"
        :aria-label="t('Сколько времени записать')"
        :disabled="saving"
        class="h-8 w-24 rounded-md border border-border bg-background px-2 text-sm outline-none focus:border-primary disabled:opacity-50"
        @keydown.enter.prevent="save"
      />

      <ButtonGroup :aria-label="t('Быстрое добавление времени')">
        <Button
          v-for="q in QUICK_MINUTES"
          :key="q"
          type="button"
          variant="outline"
          size="sm"
          class="px-2 font-normal text-muted-foreground hover:text-foreground"
          :title="t('Прибавить {v0}', { v0: formatMinutes(q) })"
          @click="addQuick(q)"
        >+{{ q < 60 ? t('{v0}м', { v0: q }) : t('{v0}ч', { v0: q / 60 }) }}</Button>
      </ButtonGroup>

      <Button
        type="button"
        :variant="timerRunning ? 'destructive-soft' : 'outline'"
        size="sm"
        class="gap-1.5 px-2 font-normal disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :class="timerRunning ? '' : 'text-muted-foreground hover:text-foreground'"
        :title="timerTitle"
        :disabled="!timerScope || checkingTimer || saving"
        @click="timerRunning ? stopTimer() : startTimer()"
      >
        <component :is="timerRunning ? Square : Play" class="size-3.5" />
        <span class="tabular-nums">{{ timerRunning ? timerElapsed : t('Таймер') }}</span>
      </Button>

      <span class="flex-1"></span>

      <Button
        type="button"
        variant="default"
        size="sm"
        :disabled="saving || parsed == null"
        @click="save"
      >{{ t('Записать') }}</Button>
    </Toolbar>

    <Button
      v-if="legacyAvailable && summary"
      type="button"
      variant="link"
      size="xs"
      class="mt-1 h-auto justify-start whitespace-normal px-0 py-0 text-left text-xs font-normal underline"
      :disabled="checkingTimer || saving"
      @click="startTimer(true)"
    >{{ t('Восстановить прежний таймер на этом устройстве') }}</Button>
    <p v-if="temporary" class="mt-1 text-xs text-muted-foreground"> {{ t('Хранилище недоступно. Таймер работает только в этой вкладке до перезагрузки.') }} </p>

    <!-- Разбор ввода: человек видит, как его поняли, до нажатия кнопки -->
    <div class="mt-1 flex flex-wrap items-center gap-x-3 text-xs">
      <span v-if="parsed != null" class="text-muted-foreground">= {{ formatMinutes(parsed) }}</span>
      <span v-else-if="input.trim()" class="text-destructive">{{ t('не понял — можно «90», «1:30», «1ч 30м»') }}</span>

      <Button
        type="button"
        variant="ghost"
        size="xs"
        :aria-expanded="showDetails"
        class="h-auto gap-1 px-1 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
        :title="t('За какой день и чьё время')"
        @click="showDetails = !showDetails"
      >
        {{ contextLabel }}
        <ChevronDown class="size-3 transition" :class="showDetails ? 'rotate-180' : ''" />
      </Button>
    </div>

    <!-- Редкое — за коллегу и задним числом — не занимает место, пока не нужно -->
    <div v-if="showDetails" class="mt-2 flex flex-wrap items-center gap-1.5">
      <input
        v-model="spentOn"
        type="date"
        :max="todayIso"
        :title="t('За какой день засчитать')"
        class="h-8 rounded-md border border-border bg-background px-2 text-sm"
      />
      <Select
        v-if="groups.length"
        :model-value="userId || SELF_USER"
        @update:model-value="(v) => { userId = v === SELF_USER || v == null ? '' : String(v); }"
      >
        <SelectTrigger class="h-8 w-auto min-w-36" :title="t('Чьё это время')" :aria-label="t('Чьё это время')">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="SELF_USER">{{ t('моё время') }}</SelectItem>
          <SelectGroup v-for="g in groups" :key="g.key">
            <SelectLabel>{{ g.label }}</SelectLabel>
            <SelectItem v-for="p in g.people" :key="p.id" :value="String(p.id)">
              {{ personLabel(p) }}
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <input
        v-model="note"
        type="text"
        :maxlength="TIME_NOTE_MAX"
        :placeholder="t('За что (необязательно)')"
        :disabled="saving"
        class="h-8 min-w-40 flex-1 rounded-md border border-border bg-background px-2 text-sm disabled:opacity-50"
        @keydown.enter.prevent="save"
      />
    </div>
    </template>

    <!-- Сводка по людям: сколько на задачу потратил каждый -->
    <div v-if="summary?.byUser?.length" class="mt-3 flex flex-col gap-0.5">
      <div v-for="u in summary.byUser" :key="u.userId" class="flex items-center gap-2 text-sm">
        <!-- Слот под значок держим и у людей: иначе имена стоят лесенкой -->
        <span class="grid w-4 shrink-0 place-items-center">
          <Bot v-if="isAgentKind(u.kind)" class="size-3.5 text-muted-foreground" />
        </span>
        <span class="min-w-0 flex-1 truncate">{{ u.name.trim() }}</span>
        <span class="shrink-0 tabular-nums text-muted-foreground">{{ formatMinutes(u.minutes) }}</span>
      </div>
    </div>

    <!-- Журнал: кто, когда и за что записал; отсюда же удаляют ошибочное -->
    <div v-if="entries.length" class="mt-2 border-t border-border pt-2">
      <div class="flex flex-col gap-0.5">
        <div
          v-for="e in visibleEntries"
          :key="e.id"
          class="group flex items-baseline gap-2 text-xs text-muted-foreground"
        >
          <span class="w-10 shrink-0 tabular-nums">{{ e.spentOn ? formatDay(e.spentOn) : '' }}</span>
          <span class="w-16 shrink-0 tabular-nums">{{ formatMinutes(e.minutes) }}</span>
          <!-- Имя показываем всегда: по одной заметке не понять, чьи это часы -->
          <span class="min-w-0 max-w-40 truncate text-foreground/70">{{ e.userName.trim() }}</span>
          <template v-if="editingId === e.id">
            <input
              v-model="editInput"
              :disabled="editSaving"
              class="h-6 w-20 shrink-0 rounded border border-border bg-background px-1.5 text-xs disabled:opacity-50"
              :placeholder="t('1ч 30м')"
              @keydown.enter.prevent="saveEdit(e.id)"
              @keydown.esc.prevent="cancelEdit"
            />
            <input
              v-model="editNote"
              :maxlength="TIME_NOTE_MAX"
              :disabled="editSaving"
              class="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-xs disabled:opacity-50"
              :placeholder="t('за что')"
              @keydown.enter.prevent="saveEdit(e.id)"
              @keydown.esc.prevent="cancelEdit"
            />
            <Button type="button" variant="link" size="xs" class="h-auto shrink-0 px-0 py-0 text-xs font-normal" :disabled="editSaving" @click="saveEdit(e.id)">{{ t('сохранить') }}</Button>
            <Button type="button" variant="ghost" size="xs" class="h-auto shrink-0 px-1 py-0 text-xs font-normal text-muted-foreground hover:text-foreground" :disabled="editSaving" @click="cancelEdit">{{ t('отмена') }}</Button>
          </template>
          <template v-else>
            <span v-if="e.note" class="min-w-0 flex-1 truncate">{{ e.note }}</span>
            <span v-else class="flex-1"></span>
            <ButtonGroup v-if="e.canEdit" :attached="false" :aria-label="t('Действия с записью времени')" class="shrink-0 items-center gap-1 self-center">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Исправить запись времени')"
                :aria-label="t('Исправить запись времени')"
                @click="startEdit(e)"
              >
                <Pencil class="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Удалить запись времени')"
                :aria-label="t('Удалить запись времени')"
                @click="remove(e.id)"
              >
                <Trash2 class="size-3.5" />
              </Button>
            </ButtonGroup>
          </template>
        </div>
      </div>
      <Button
        v-if="entries.length > LOG_PREVIEW"
        type="button"
        variant="ghost"
        size="xs"
        class="mt-1 h-auto px-1 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground"
        @click="showLog = !showLog"
      >{{ showLog ? t('свернуть журнал') : t('показать все записи ({v0})', { v0: entries.length }) }}</Button>
    </div>
  </div>
</template>
