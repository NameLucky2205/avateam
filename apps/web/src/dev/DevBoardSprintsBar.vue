<script setup lang="ts">
/*
 * Полоса спринтов внутри постоянной доски (GitLab #150, гибридный вариант C).
 * Отображается только на постоянных досках (kind = 'standard' | 'backlog'),
 * не затрагивая архивные доски-спринты старого образца (kind = 'sprint').
 */
import { computed, ref, watch } from 'vue';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import {
  AlertTriangle, CalendarRange, Check, CheckCircle2, ChevronDown, ChevronUp,
  History, ListPlus, Play, Plus, Target, X,
} from '@/components/icons';
import {
  api, type AssignSprintRecordsOptions, type Board, type BoardCard, type BoardSprint, type CloseBoardSprintPayload, type SprintTaskDecisionInput,
} from '../api';
import { currentUser } from '../auth';
import { personLabel, type Person } from '../lib/people';
import DevSelect from './DevSelect.vue';
import DevSprintCloseDialog from './DevSprintCloseDialog.vue';
import DevSprintDecisions from './DevSprintDecisions.vue';
import DevSprintDialog, { type SprintForm } from './DevSprintDialog.vue';
import type { SprintSelection } from './DevSprintPicker.vue';
import { sprintMissing, sprintOfList } from './sprint-view';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  board: Board;
  cards: BoardCard[];
  canManage: boolean;
  /** Список сотрудников для выбора «кто решил» при добавлении задачи вне плана (GitLab #406). */
  users?: readonly Person[];
  /** Экран «Спринт»: плашки и кнопки показывает он сам, здесь остаются история и окна. */
  compact?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:filterRecordIds', ids: number[] | null): void;
  (e: 'sprints-updated', sprints: BoardSprint[]): void;
  (e: 'cards-changed'): void;
  (e: 'update:selection', selection: SprintSelection): void;
}>();

type FilterMode = 'all' | 'backlog' | 'sprint';

const sprints = ref<BoardSprint[]>([]);
const loading = ref(false);
const filterMode = ref<FilterMode>('all');
const selectedSprintId = ref<number | null>(null);
const historyOpen = ref(false);

/** Окно спринта: новый, правка или запуск с дозаполнением. id — какой спринт правим. */
const EMPTY_FORM: SprintForm = { name: '', startsOn: null, endsOn: null, goal: '', capacity: null };
const form = ref<{ mode: 'create' | 'edit' | 'start'; id: number | null; initial: SprintForm }>({ mode: 'create', id: null, initial: EMPTY_FORM });
const formOpen = ref(false);
const savingForm = ref(false);

const assignOpen = ref(false);
const assignTargetSprintId = ref<number | null>(null);
const assignSearch = ref('');
const assignPickedIds = ref<number[]>([]);
const assignDecidedBy = ref<number | null>(null);
const assignReason = ref('');
const assignDisplacedIds = ref<number[]>([]);
const assigning = ref(false);

const closeOpen = ref(false);
const closing = ref(false);

const starting = ref(false);
let loadSeq = 0;

const activeSprint = computed<BoardSprint | null>(() => sprints.value.find((s) => s.state === 'active') ?? null);
const plannedSprints = computed<BoardSprint[]>(() => sprints.value.filter((s) => s.state === 'planned'));
const closedSprints = computed<BoardSprint[]>(() => sprints.value.filter((s) => s.state === 'closed'));
const openSprints = computed<BoardSprint[]>(() => sprints.value.filter((s) => s.state === 'active' || s.state === 'planned'));
const openSprintOptions = computed<Array<{ value: number | null; label: string }>>(() =>
  openSprints.value.map((sp) => ({
    value: sp.id,
    label: `${sp.name} (${sp.state === 'active' ? t('активный') : t('запланирован')})`,
  })),
);
const selectedSprint = computed<BoardSprint | null>(() => {
  if (filterMode.value !== 'sprint' || selectedSprintId.value == null) return null;
  return sprints.value.find((s) => s.id === selectedSprintId.value) ?? null;
});

const startCandidateSprint = computed<BoardSprint | null>(() => {
  if (activeSprint.value) return null;
  if (selectedSprint.value?.state === 'planned') return selectedSprint.value;
  return plannedSprints.value[0] ?? null;
});

const openAssignedIdSet = computed<Set<number>>(() => {
  const set = new Set<number>();
  for (const sp of openSprints.value) {
    for (const id of sp.recordIds) set.add(id);
  }
  return set;
});

const backlogCardIds = computed<number[]>(() =>
  props.cards.filter((c) => !openAssignedIdSet.value.has(c.id)).map((c) => c.id),
);

const cardOpenSprintById = computed<Map<number, BoardSprint>>(() => {
  const map = new Map<number, BoardSprint>();
  for (const sp of openSprints.value) {
    for (const id of sp.recordIds) map.set(id, sp);
  }
  return map;
});

const displayedGoalSprint = computed<BoardSprint | null>(() => {
  if (selectedSprint.value?.goal) return selectedSprint.value;
  if (activeSprint.value?.goal) return activeSprint.value;
  return null;
});

function suggestNextSprintName(baseName?: string): string {
  if (baseName) {
    const trimmed = baseName.trim();
    const match = /^(.*?)(\d+)(\s*)$/.exec(trimmed);
    if (match) return `${match[1]}${Number(match[2]) + 1}${match[3]}`;
    return t('{v0} (след.)', { v0: trimmed });
  }
  return t('Спринт {v0}', { v0: sprints.value.length + 1 });
}

function formatShortDay(iso: string | null): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', timeZone: 'UTC' });
}

function formatSprintDates(sp: Pick<BoardSprint, 'startsOn' | 'endsOn'>): string {
  if (sp.startsOn && sp.endsOn) return `${formatShortDay(sp.startsOn)} — ${formatShortDay(sp.endsOn)}`;
  if (sp.startsOn) return t('с {v0}', { v0: formatShortDay(sp.startsOn) });
  if (sp.endsOn) return t('до {v0}', { v0: formatShortDay(sp.endsOn) });
  return '';
}

function syncEmittedFilter(): void {
  emitFilter();
  emit('update:selection', selectedSprint.value ? { mode: 'sprint', id: selectedSprint.value.id }
    : { mode: filterMode.value === 'backlog' ? 'backlog' : 'all' });
}

function emitFilter(): void {
  if (filterMode.value === 'all') {
    emit('update:filterRecordIds', null);
    return;
  }
  if (filterMode.value === 'backlog') {
    emit('update:filterRecordIds', backlogCardIds.value);
    return;
  }
  const sp = selectedSprint.value;
  if (!sp) {
    filterMode.value = 'all';
    selectedSprintId.value = null;
    emit('update:filterRecordIds', null);
    return;
  }
  emit('update:filterRecordIds', [...sp.recordIds]);
}

function selectAllCards(): void {
  filterMode.value = 'all';
  selectedSprintId.value = null;
  syncEmittedFilter();
}

function selectBacklog(): void {
  filterMode.value = 'backlog';
  selectedSprintId.value = null;
  syncEmittedFilter();
}

function selectSprint(sprintId: number): void {
  if (filterMode.value === 'sprint' && selectedSprintId.value === sprintId) {
    selectAllCards();
    return;
  }
  filterMode.value = 'sprint';
  selectedSprintId.value = sprintId;
  syncEmittedFilter();
}

async function loadSprints(resetSelection = false): Promise<void> {
  const seq = ++loadSeq;
  if (resetSelection) {
    filterMode.value = 'all';
    selectedSprintId.value = null;
    historyOpen.value = false;
    sprints.value = [];
    syncEmittedFilter();
  }
  if (!api.devSprints?.list) {
    sprints.value = [];
    emit('sprints-updated', []);
    return;
  }
  loading.value = true;
  try {
    const list = await api.devSprints.list(props.board.id);
    if (seq !== loadSeq) return;
    sprints.value = list;
    emit('sprints-updated', list);
    // Доску открывают ради идущего спринта. «Все карточки» — в один щелчок.
    if (resetSelection && activeSprint.value) {
      filterMode.value = 'sprint';
      selectedSprintId.value = activeSprint.value.id;
    }
    syncEmittedFilter();
  } catch {
    if (seq !== loadSeq) return;
    // Сбой перечитки оставляет на экране прежние спринты; при входе показывать нечего.
    if (!resetSelection) return;
    // Не знаем, есть ли спринты, — не значит, что их нет: прежний ответ о доске не стираем.
    toast.error(t('Не удалось загрузить спринты доски'));
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => props.board.id, () => { void loadSprints(true); }, { immediate: true });
watch(() => props.cards, () => { if (filterMode.value === 'backlog') syncEmittedFilter(); });

function openCreateDialog(): void {
  form.value = { mode: 'create', id: null, initial: { ...EMPTY_FORM, name: suggestNextSprintName() } };
  formOpen.value = true;
}

function openSprintForm(sp: BoardSprint, mode: 'edit' | 'start'): void {
  const { name, startsOn, endsOn, goal, capacity } = sprintOfList(sp);
  form.value = { mode, id: sp.id, initial: { name, startsOn, endsOn, goal, capacity } };
  formOpen.value = true;
}

async function submitForm(value: SprintForm): Promise<void> {
  const current = form.value;
  if (savingForm.value) return;
  savingForm.value = true;
  const body = { ...value, goal: value.goal || null };
  try {
    if (current.id == null) {
      const created = await api.devSprints.create(props.board.id, body);
      toast.success(t('Спринт «{v0}» создан', { v0: created.name }));
    } else {
      const saved = await api.devSprints.update(props.board.id, current.id, body);
      if (current.mode === 'start') {
        // Сохранённое не теряем, даже если запуск откажет: повторный запуск откроется уже без формы.
        await api.devSprints.start(props.board.id, current.id);
        toast.success(t('Спринт «{v0}» запущен', { v0: saved.name }));
        showStarted(current.id);
      } else toast.success(t('Спринт сохранён'));
    }
    formOpen.value = false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить спринт'));
  } finally {
    savingForm.value = false;
  }
  await loadSprints(false);
}

/** Запустили — его и показываем. */
function showStarted(id: number): void {
  filterMode.value = 'sprint';
  selectedSprintId.value = id;
}

async function handleStartSprint(): Promise<void> {
  const target = startCandidateSprint.value;
  if (!target || !api.devSprints?.start) return;
  if (sprintMissing(sprintOfList(target)).length > 0) {
    openSprintForm(target, 'start');
    return;
  }
  starting.value = true;
  try {
    const started = await api.devSprints.start(props.board.id, target.id);
    toast.success(t('Спринт «{v0}» запущен', { v0: started.name }));
    showStarted(target.id);
    await loadSprints(false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось запустить спринт'));
  } finally {
    starting.value = false;
  }
}

function openAssignDialog(preselectedCardId?: number): void {
  const defaultTarget = (selectedSprint.value && selectedSprint.value.state !== 'closed' ? selectedSprint.value : null)
    ?? activeSprint.value
    ?? plannedSprints.value[0]
    ?? null;
  if (!defaultTarget) return;
  assignTargetSprintId.value = defaultTarget.id;
  assignSearch.value = '';
  assignPickedIds.value = preselectedCardId != null ? [preselectedCardId] : [];
  assignDecidedBy.value = currentUser.value?.id ?? null;
  assignReason.value = '';
  assignDisplacedIds.value = [];
  assignOpen.value = true;
}

const assignTargetSprint = computed<BoardSprint | null>(
  () => openSprints.value.find((s) => s.id === assignTargetSprintId.value) ?? null,
);
const assignTargetIdSet = computed<Set<number>>(() => new Set(assignTargetSprint.value?.recordIds ?? []));
const assignIsActiveSprint = computed<boolean>(() => assignTargetSprint.value?.state === 'active');
const assignNewIds = computed<number[]>(() => assignPickedIds.value.filter((id) => !assignTargetIdSet.value.has(id)));
const doneColumnIds = computed<Set<number>>(
  () => new Set(props.board.columns.filter((c) => c.stage === 'done' || c.stage === 'cancelled').map((c) => c.id)),
);
const displaceableCards = computed<BoardCard[]>(() => {
  if (!assignIsActiveSprint.value) return [];
  return props.cards.filter(
    (c) => assignTargetIdSet.value.has(c.id) && c.statusActive !== false && !doneColumnIds.value.has(c.columnId),
  );
});
const deciderOptions = computed<Array<{ value: number | null; label: string }>>(() =>
  (props.users ?? [])
    .filter((u) => u.status === 'active' && u.kind !== 'client' && u.type !== 'group')
    .map((u) => ({ value: u.id, label: personLabel(u) })),
);
const estimateSumOf = (ids: readonly number[]): number => {
  const byId = new Map(props.cards.map((c) => [c.id, c.estimate ?? 0]));
  return ids.reduce((sum, id) => sum + (Number.isFinite(byId.get(id)) ? (byId.get(id) ?? 0) : 0), 0);
};
const assignAddedPoints = computed(() => estimateSumOf(assignNewIds.value));
const assignDisplacedPoints = computed(() => estimateSumOf(assignDisplacedIds.value));

watch(assignTargetSprintId, () => {
  assignDisplacedIds.value = [];
});

function toggleDisplacedCard(cardId: number): void {
  assignDisplacedIds.value = assignDisplacedIds.value.includes(cardId)
    ? assignDisplacedIds.value.filter((id) => id !== cardId)
    : [...assignDisplacedIds.value, cardId];
}

const filteredAssignCards = computed<BoardCard[]>(() => {
  const q = assignSearch.value.trim().toLowerCase();
  if (!q) return props.cards;
  return props.cards.filter((c) => c.title.toLowerCase().includes(q) || String(c.seq ?? c.id).includes(q));
});

function toggleAssignCard(cardId: number): void {
  assignPickedIds.value = assignPickedIds.value.includes(cardId)
    ? assignPickedIds.value.filter((id) => id !== cardId)
    : [...assignPickedIds.value, cardId];
}

async function submitAssignCards(): Promise<void> {
  const sprintId = assignTargetSprintId.value;
  const ids = assignNewIds.value;
  if (sprintId == null || ids.length === 0 || !api.devSprints?.assignRecords) return;
  const options: AssignSprintRecordsOptions = {};
  if (assignIsActiveSprint.value) {
    if (assignDecidedBy.value != null && assignDecidedBy.value !== currentUser.value?.id) {
      options.decidedBy = assignDecidedBy.value;
    }
    const reason = assignReason.value.trim();
    if (reason) options.reason = reason;
    const allowedDisplaced = new Set(displaceableCards.value.map((c) => c.id));
    const displaced = assignDisplacedIds.value.filter((id) => allowedDisplaced.has(id));
    if (displaced.length > 0) options.displacedRecordIds = displaced;
  }
  const hasOptions = options.decidedBy != null || Boolean(options.reason) || Boolean(options.displacedRecordIds?.length);
  assigning.value = true;
  try {
    const updated = hasOptions
      ? await api.devSprints.assignRecords(props.board.id, sprintId, ids, options)
      : await api.devSprints.assignRecords(props.board.id, sprintId, ids);
    assignOpen.value = false;
    const displacedNote = options.displacedRecordIds?.length ? t(', вытеснено: {v0}', { v0: options.displacedRecordIds.length }) : '';
    toast.success(t('В «{v0}» добавлено задач: {v1}{v2}', { v0: updated.name, v1: ids.length, v2: displacedNote }));
    await loadSprints(false);
    emit('cards-changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось добавить задачи в спринт'));
  } finally {
    assigning.value = false;
  }
}

async function removeCardFromSprint(sprintId: number, cardId: number): Promise<void> {
  if (!api.devSprints?.removeRecords) return;
  assigning.value = true;
  try {
    await api.devSprints.removeRecords(props.board.id, sprintId, [cardId]);
    assignPickedIds.value = assignPickedIds.value.filter((id) => id !== cardId);
    assignDisplacedIds.value = assignDisplacedIds.value.filter((id) => id !== cardId);
    toast.success(t('Задача убрана из спринта'));
    await loadSprints(false);
    emit('cards-changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось убрать задачу из спринта'));
  } finally {
    assigning.value = false;
  }
}

function openCloseDialog(): void {
  if (activeSprint.value) closeOpen.value = true;
}

async function submitCloseSprint(payload: CloseBoardSprintPayload): Promise<void> {
  const current = activeSprint.value;
  if (!current || closing.value) return;
  closing.value = true;
  try {
    const res = await api.devSprints.close(props.board.id, current.id, payload);
    closeOpen.value = false;
    if (selectedSprintId.value === current.id) selectAllCards();
    const went = (to: SprintTaskDecisionInput['to']): number => res.summary.decisions?.filter((d) => d.to === to).length ?? 0;
    toast.success([t('Спринт закрыт'), ...[
      [t('в «{v0}»', { v0: res.carryTargetSprint?.name ?? t('следующий спринт') }), res.summary.carriedOverTasks], [t('в бэклог'), went('backlog')], [t('не делаем'), went('drop')],
    ].filter(([, n]) => Number(n) > 0).map(([label, n]) => `${label} — ${n}`)].join(' · '));
    await loadSprints(false);
    emit('cards-changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось закрыть спринт'));
  } finally {
    closing.value = false;
  }
}

const closedCompletedCount = (sp: BoardSprint): number => sp.summary.completedTasks ?? sp.doneTasks;
const closedTotalCount = (sp: BoardSprint): number => sp.summary.totalTasks ?? sp.totalTasks;
const closedCarriedCount = (sp: BoardSprint): number => sp.summary.carriedOverTasks ?? 0;

/** Пустую полосу спринтов не рисуем: без спринтов она отнимала 46px вертикали; создать первый спринт можно из тулбара. */
const showBar = computed<boolean>(() =>
  props.compact ? historyOpen.value && closedSprints.value.length > 0 : sprints.value.length > 0,
);

defineExpose({
  openAssignForCard: (cardId: number) => openAssignDialog(cardId),
  reload: () => loadSprints(false),
  /** Экран «Спринт» открывает то же самое своими кнопками. */
  select: (value: SprintSelection) => {
    filterMode.value = value.mode;
    selectedSprintId.value = value.mode === 'sprint' ? value.id : null;
    syncEmittedFilter();
  },
  openCreate: openCreateDialog,
  openEdit: () => { if (selectedSprint.value) openSprintForm(selectedSprint.value, 'edit'); },
  openAssign: () => openAssignDialog(),
  openClose: openCloseDialog,
  openHistory: () => { historyOpen.value = true; },
  start: handleStartSprint,
});
</script>

<template>
  <div
    v-if="showBar"
    data-test="board-sprints-bar"
    class="flex flex-col gap-1.5 rounded-md border border-border/80 bg-muted/20 px-2.5 py-1.5 text-xs"
  >
    <div v-if="compact" class="flex items-center justify-between">
      <span class="text-sm font-medium">{{ t('История спринтов') }}</span>
      <Button
        type="button" variant="ghost" size="icon-xs" :aria-label="t('Скрыть историю спринтов')" data-test="sprint-history-close"
        class="size-6 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="historyOpen = false"
      ><X class="size-3.5" /></Button>
    </div>
    <div v-else class="flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="xs"
        :selected="filterMode === 'all'"
        data-test="sprint-filter-all"
        class="h-6 gap-1 rounded-full px-2.5 text-xs shadow-none"
        :class="filterMode === 'all' ? '' : 'border-border bg-background text-muted-foreground hover:text-foreground'"
        @click="selectAllCards"
      >{{ t('Все карточки') }}</Button>

      <Button
        v-if="sprints.length > 0"
        type="button"
        variant="outline"
        size="xs"
        :selected="filterMode === 'backlog'"
        data-test="sprint-filter-backlog"
        class="h-6 gap-1 rounded-full px-2.5 text-xs shadow-none"
        :class="filterMode === 'backlog' ? '' : 'border-border bg-background text-muted-foreground hover:text-foreground'"
        @click="selectBacklog"
      >
        <span>{{ t('Вне спринта (бэклог)') }}</span>
        <span class="rounded-full bg-muted px-1.5 py-px text-xs tabular-nums">{{ backlogCardIds.length }}</span>
      </Button>

      <Button
        v-if="activeSprint"
        type="button"
        :variant="filterMode === 'sprint' && selectedSprintId === activeSprint.id ? 'default' : 'outline'"
        size="xs"
        data-test="sprint-pill-active"
        :data-sprint-id="activeSprint.id"
        :title="activeSprint.goal ? t('Цель: {v0}', { v0: activeSprint.goal }) : activeSprint.name"
        class="h-6 gap-1.5 rounded-full px-2.5 text-xs shadow-none"
        :class="filterMode === 'sprint' && selectedSprintId === activeSprint.id
          ? ''
          : 'border-status-success-border bg-status-success-bg text-status-success-fg hover:border-status-success-border hover:bg-status-success-bg hover:opacity-90'"
        @click="selectSprint(activeSprint.id)"
      >
        <span class="size-1.5 rounded-full bg-current"></span>
        <span class="max-w-44 truncate">{{ activeSprint.name }}</span>
        <span v-if="formatSprintDates(activeSprint)" class="text-xs opacity-80">{{ formatSprintDates(activeSprint) }}</span>
        <span data-test="sprint-active-progress" class="rounded-full bg-background/80 px-1.5 py-px text-xs font-semibold tabular-nums text-foreground">
          {{ activeSprint.doneTasks }}/{{ activeSprint.totalTasks }}
        </span>
      </Button>

      <Button
        v-for="sp in plannedSprints"
        :key="sp.id"
        type="button"
        variant="outline"
        size="xs"
        :selected="filterMode === 'sprint' && selectedSprintId === sp.id"
        data-test="sprint-pill-planned"
        :data-sprint-id="sp.id"
        :title="sp.goal ? t('Цель: {v0}', { v0: sp.goal }) : sp.name"
        class="h-6 gap-1.5 rounded-full px-2.5 text-xs shadow-none [&_svg:not(.v5b-glass-icon)]:size-3"
        :class="filterMode === 'sprint' && selectedSprintId === sp.id
          ? ''
          : 'border-border bg-background text-muted-foreground hover:text-foreground'"
        @click="selectSprint(sp.id)"
      >
        <CalendarRange class="size-3 shrink-0 opacity-70" />
        <span class="max-w-40 truncate">{{ sp.name }}</span>
        <span v-if="formatSprintDates(sp)" class="text-xs opacity-75">{{ formatSprintDates(sp) }}</span>
        <span class="rounded-full bg-muted px-1.5 py-px text-xs tabular-nums">{{ sp.doneTasks }}/{{ sp.totalTasks }}</span>
      </Button>

      <Button
        v-if="closedSprints.length > 0"
        type="button"
        variant="outline"
        size="xs"
        data-test="sprint-history-toggle"
        class="h-6 gap-1 rounded-full border-border bg-background px-2.5 text-xs font-normal text-muted-foreground shadow-none hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
        @click="historyOpen = !historyOpen"
      >
        <History class="size-3" />
        <span>{{ t('История спринтов (') }}{{ closedSprints.length }})</span>
        <ChevronUp v-if="historyOpen" class="size-3" />
        <ChevronDown v-else class="size-3" />
      </Button>

      <span class="flex-1"></span>

      <Button
        v-if="!board.closedAt && openSprints.length > 0"
        type="button"
        variant="outline"
        size="xs"
        data-test="sprint-assign-btn"
        class="h-6 gap-1 rounded-md border-border bg-background px-2 text-xs shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="openAssignDialog()"
      ><ListPlus class="size-3.5" /> {{ t('В спринт…') }}</Button>

      <Button
        v-if="canManage && !board.closedAt && startCandidateSprint"
        type="button"
        variant="outline"
        size="xs"
        data-test="sprint-start-btn"
        :disabled="starting"
        :title="t('Запустить спринт «{v0}»', { v0: startCandidateSprint.name })"
        class="h-6 gap-1 rounded-md border-status-success-border bg-status-success-bg px-2 text-xs text-status-success-fg shadow-none hover:border-status-success-border hover:bg-status-success-bg hover:opacity-90 disabled:pointer-events-auto disabled:opacity-50 [&_svg:not(.v5b-glass-icon)]:size-3"
        @click="handleStartSprint"
      ><Play class="size-3" /> {{ t('Запустить спринт') }}</Button>

      <Button
        v-if="canManage && !board.closedAt && activeSprint"
        type="button"
        variant="outline"
        size="xs"
        data-test="sprint-close-btn"
        class="h-6 gap-1 rounded-md border-border bg-background px-2 text-xs shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="openCloseDialog"
      ><CheckCircle2 class="size-3.5" /> {{ t('Закрыть спринт') }}</Button>

      <Button
        v-if="canManage && !board.closedAt"
        type="button"
        variant="outline"
        size="xs"
        data-test="sprint-create-btn"
        class="h-6 gap-1 rounded-md border-border bg-background px-2 text-xs shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="openCreateDialog"
      ><Plus class="size-3.5" /> {{ t('Спринт') }}</Button>
    </div>

    <div v-if="displayedGoalSprint && !compact" data-test="sprint-goal-subline" class="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Target class="size-3 shrink-0 text-primary" />
      <span class="font-medium text-foreground">{{ displayedGoalSprint.name }}:</span>
      <span class="truncate">{{ displayedGoalSprint.goal }}</span>
    </div>

    <div v-if="historyOpen && closedSprints.length > 0" data-test="sprint-history-panel" class="mt-0.5 space-y-1 border-t border-border/70 pt-1.5">
      <div
        v-for="sp in closedSprints"
        :key="sp.id"
        data-test="sprint-history-item"
        class="flex flex-wrap items-center gap-2 rounded-md bg-background/80 px-2 py-1 text-xs"
      >
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-h-6 px-0 py-0 text-xs font-medium underline-offset-2"
          :class="filterMode === 'sprint' && selectedSprintId === sp.id ? 'text-primary underline' : 'text-foreground'"
          @click="selectSprint(sp.id)"
        >{{ sp.name }}</Button>
        <span v-if="formatSprintDates(sp)" class="text-muted-foreground">{{ formatSprintDates(sp) }}</span>
        <span class="rounded bg-muted px-1.5 py-px font-medium text-foreground"> {{ t('Завершено') }} {{ closedCompletedCount(sp) }} {{ t('из') }} {{ closedTotalCount(sp) }}
        </span>
        <span v-if="closedCarriedCount(sp) > 0" class="rounded bg-muted px-1.5 py-px text-muted-foreground"> {{ t('Перенесено') }} {{ closedCarriedCount(sp) }}
        </span>
        <span v-if="sp.goalAchieved === true" class="rounded bg-status-success-bg px-1.5 py-px font-medium text-status-success-fg"> {{ t('Цель достигнута') }} </span>
        <span v-else-if="sp.goalAchieved === false" class="rounded bg-status-danger-bg px-1.5 py-px font-medium text-status-danger-fg"> {{ t('Цель не достигнута') }} </span>
        <span v-if="sp.retrospective" class="min-w-0 flex-1 truncate text-muted-foreground" :title="sp.retrospective">
          — {{ sp.retrospective }}
        </span>
        <DevSprintDecisions v-if="sp.summary.decisions?.length" :sprint="sp" :sprints="sprints" :cards="cards" :task-key="board.projectTaskKey ?? null" />
      </div>
    </div>
  </div>

  <DevSprintDialog
    :open="formOpen" :mode="form.mode" :initial="form.initial" :saving="savingForm" :board-name="board.name"
    @close="formOpen = false" @submit="submitForm"
  />

    <!-- Диалог назначения задач в спринт -->
    <Dialog :open="assignOpen" @update:open="(v) => { assignOpen = v; }">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader><DialogTitle>{{ t('Распределить карточки в спринт') }}</DialogTitle></DialogHeader>
        <div class="space-y-3 text-sm" data-test="sprint-assign-dialog">
          <div class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground">{{ t('Целевой спринт') }}</label>
            <DevSelect
              v-model="assignTargetSprintId"
              :options="openSprintOptions"
              :aria-label="t('Целевой спринт')"
              data-test="sprint-assign-target"
              class="h-8 w-full text-sm"
            />
          </div>
          <input
            v-model="assignSearch"
            type="text"
            data-test="sprint-assign-search"
            :placeholder="t('Поиск карточки по № или названию…')"
            class="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-primary"
          />
          <div class="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-1.5">
            <div v-for="c in filteredAssignCards" :key="c.id" class="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted/60">
              <template v-if="assignTargetIdSet.has(c.id)">
                <Check class="size-3.5 shrink-0 text-status-success-fg" />
                <span class="text-muted-foreground">#{{ c.seq ?? c.id }}</span>
                <span class="min-w-0 flex-1 truncate">{{ c.title }}</span>
                <Button
                  v-if="assignTargetSprintId != null"
                  type="button"
                  variant="outline"
                  size="xs"
                  :data-test="`sprint-remove-card-${c.id}`"
                  :disabled="assigning"
                  class="h-auto min-h-6 gap-0.5 rounded border-border bg-transparent px-1.5 py-0.5 text-xs font-normal text-muted-foreground shadow-none hover:bg-background hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3"
                  @click="removeCardFromSprint(assignTargetSprintId, c.id)"
                ><X class="size-3" /> {{ t('Убрать') }}</Button>
              </template>
              <label v-else class="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  :data-test="`sprint-pick-card-${c.id}`"
                  :checked="assignPickedIds.includes(c.id)"
                  @change="toggleAssignCard(c.id)"
                />
                <span class="text-muted-foreground">#{{ c.seq ?? c.id }}</span>
                <span class="min-w-0 flex-1 truncate">{{ c.title }}</span>
                <span v-if="cardOpenSprintById.get(c.id)" class="shrink-0 rounded bg-muted px-1.5 py-px text-xs text-muted-foreground"> {{ t('в «') }}{{ cardOpenSprintById.get(c.id)?.name }}»
                </span>
              </label>
            </div>
            <p v-if="filteredAssignCards.length === 0" class="py-4 text-center text-xs text-muted-foreground"> {{ t('Подходящих карточек на доске нет') }} </p>
          </div>
          <!-- Спринт уже запущен: фиксируем решение «вне плана» и что вытеснено (GitLab #406). -->
          <div
            v-if="assignIsActiveSprint && assignNewIds.length > 0"
            data-test="sprint-unplanned-box"
            class="space-y-2 rounded-md border border-status-warning-border bg-status-warning-bg/70 p-2.5 text-xs"
          >
            <p class="flex items-start gap-1.5 font-medium text-status-warning-fg">
              <AlertTriangle class="mt-0.5 size-3.5 shrink-0 text-status-warning-icon" aria-hidden="true" />
              <span>{{ t('Спринт уже идёт — выбранные задачи получат метку «вне плана».') }}</span>
            </p>
            <div v-if="deciderOptions.length > 0" class="space-y-1">
              <label class="text-xs text-muted-foreground">{{ t('Кто решил') }}</label>
              <DevSelect
                v-model="assignDecidedBy"
                :options="deciderOptions"
                :aria-label="t('Кто решил добавить вне плана')"
                data-test="sprint-unplanned-decider"
                class="h-8 w-full bg-background text-xs"
              />
            </div>
            <div class="space-y-1">
              <label class="text-xs text-muted-foreground" for="sprint-unplanned-reason">{{ t('Причина (необязательно)') }}</label>
              <input
                id="sprint-unplanned-reason"
                v-model="assignReason"
                type="text"
                maxlength="500"
                data-test="sprint-unplanned-reason"
                :placeholder="t('Например: срочный баг у клиента')"
                class="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-primary"
              />
            </div>
            <div v-if="displaceableCards.length > 0" class="space-y-1">
              <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{{ t('Что вытесняют из спринта (необязательно)') }}</span>
                <span v-if="assignAddedPoints > 0 || assignDisplacedPoints > 0" class="tabular-nums text-foreground">
                  +{{ assignAddedPoints }} / −{{ assignDisplacedPoints }} {{ t('оч.') }} </span>
              </div>
              <div class="max-h-32 space-y-0.5 overflow-y-auto rounded border border-border/80 bg-background/90 p-1">
                <label
                  v-for="dc in displaceableCards"
                  :key="dc.id"
                  class="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-muted/60"
                >
                  <input
                    type="checkbox"
                    :data-test="`sprint-displace-card-${dc.id}`"
                    :checked="assignDisplacedIds.includes(dc.id)"
                    @change="toggleDisplacedCard(dc.id)"
                  />
                  <span class="shrink-0 tabular-nums text-muted-foreground">#{{ dc.seq ?? dc.id }}</span>
                  <span class="min-w-0 flex-1 truncate">{{ dc.title }}</span>
                  <span v-if="dc.estimate != null" class="shrink-0 tabular-nums text-muted-foreground">{{ dc.estimate }} {{ t('оч.') }}</span>
                </label>
              </div>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" @click="assignOpen = false">{{ t('Закрыть') }}</Button>
          <Button
            type="button"
            variant="default"
            size="default"
            data-test="sprint-assign-submit"
            :disabled="assigning || assignTargetSprintId == null || assignNewIds.length === 0"
            @click="submitAssignCards"
          >{{ t('Добавить в спринт') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

  <DevSprintCloseDialog
    :open="closeOpen" :board="board" :sprint="activeSprint" :cards="cards" :planned="plannedSprints"
    :suggested-name="suggestNextSprintName(activeSprint?.name)" :saving="closing"
    @close="closeOpen = false" @submit="submitCloseSprint"
  />
</template>
