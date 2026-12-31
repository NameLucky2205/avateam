<script setup lang="ts">
// Экран «Бэклог» проекта (GitLab #380): очередь принятых задач по порядку — сверху
// то, что брать первым. Менеджер раскладывает её по вехам и набирает спринт, не
// заходя на доску. Колонка «Бэклог» на доске остаётся: это те же карточки.
import { computed, nextTick, onBeforeUnmount, ref, toRef, watch } from 'vue';
import type { BacklogItem, BacklogSprint, Board, DevSavedView, DevSavedViewFilters } from '../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Inbox, Loader2, Plus, RefreshCw, Zap } from '@/components/icons';
import DevBacklogCreateDialog from './DevBacklogCreateDialog.vue';
import DevBacklogEstimateDialog from './DevBacklogEstimateDialog.vue';
import DevBacklogMilestoneDialog from './DevBacklogMilestoneDialog.vue';
import DevBacklogPanel from './DevBacklogPanel.vue';
import DevBacklogQuickEstimateBar from './DevBacklogQuickEstimateBar.vue';
import DevBacklogRow from './DevBacklogRow.vue';
import DevSavedViewsMenu from './DevSavedViewsMenu.vue';
import DevSprintDialog from './DevSprintDialog.vue';
import DevTermHint from './DevTermHint.vue';
import { intakeBoards, setIntakeBoard } from './board-prefs-store';
import { PHONE_ROW } from './phone-row';
import { bulkEstimateScale, groupToExpandForNext, nextTaskId, parseQuickKey, visibleQueueIds } from './backlog-estimate';
import { estimateScaleOf, formatEstimate } from './estimate-scale';
import { intakeBoardKey, shortDate } from './intake-rows';
import {
  backlogSubtitle, ddmm, defaultSprint, groupBacklog, intoSprint, matchesBacklogFilter, milestoneForecast,
  neighboursAt, ofPoints, points, pointsText, sprintDates, sprintDone, sprintFit, sprintKey, tasksText, workdaysLeft,
  type BacklogFilter, type BacklogGroup,
} from './backlog-rows';
import { useBacklog } from './use-backlog';
import { t } from '@/i18n';

const props = defineProps<{ projectId: number; projectName: string; boards: Board[] }>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-board', boardId: number): void;
  (e: 'changed'): void;
}>();

const b = useBacklog({ projectId: toRef(props, 'projectId'), boards: toRef(props, 'boards'), onChanged: () => emit('changed') });
const { data, loading, error, busy, archived, archivedLoading, archivedError, workBoards, quickInFlight, keyOf, startForm } = b;

const items = computed(() => data.value?.items ?? []);
const queue = computed(() => items.value.filter((i) => i.sprintId == null));
const sprints = computed(() => data.value?.sprints ?? []);
const milestones = computed(() => data.value?.milestones ?? []);
const releases = computed(() => data.value?.releases ?? []);
const velocity = computed(() => data.value?.velocity ?? null);

// --- Отборы ---
const filter = ref<BacklogFilter | 'archive'>('all');
const onlyWaitingTickets = ref(false);
const CHIPS: ReadonlyArray<{ key: BacklogFilter; label: string }> = [
  { key: 'all', label: t('Все') },
  { key: 'ready', label: t('Готовы к спринту') },
  { key: 'no_estimate', label: t('Без оценки') },
  { key: 'no_milestone', label: t('Без вехи') },
  { key: 'bugs', label: t('Баги') },
  { key: 'stale', label: t('Не трогали 60 дней') },
];
const waitingClientsCount = computed(() => queue.value.filter((i) => (i.waitingTicketCount ?? 0) > 0).length);
const chips = computed(() => CHIPS.map((c) => ({ ...c, count: queue.value.filter((i) => matchesBacklogFilter(i, c.key)).length })));
watch([filter, () => props.projectId], ([f]) => { if (f === 'archive') void b.loadArchived(); });

const currentBacklogViewFilters = computed<DevSavedViewFilters>(() => ({
  ...(filter.value !== 'all' && filter.value !== 'archive' ? { backlogFilter: filter.value } : {}),
  ...(onlyWaitingTickets.value ? { hasWaitingTickets: true } : {}),
}));

const VALID_BACKLOG_FILTERS: ReadonlySet<string> = new Set(['all', 'ready', 'no_estimate', 'no_milestone', 'bugs', 'stale']);
function applyBacklogSavedView(view: DevSavedView): void {
  const f = view.filters.backlogFilter;
  filter.value = f && VALID_BACKLOG_FILTERS.has(f) ? (f as BacklogFilter) : 'all';
  onlyWaitingTickets.value = view.filters.hasWaitingTickets === true;
}
function resetBacklogSavedView(): void {
  filter.value = 'all';
  onlyWaitingTickets.value = false;
}

const groups = computed<BacklogGroup[]>(() => {
  const f = filter.value;
  if (f === 'archive') return [];
  const filtered = queue.value.filter(
    (i) => matchesBacklogFilter(i, f) && (!onlyWaitingTickets.value || (i.waitingTicketCount ?? 0) > 0),
  );
  return groupBacklog(filtered, milestones.value);
});
/** Длинную группу раскрываем порциями: 600 строк сразу — заметная задержка на телефоне. */
const PAGE = 50;
const opened = ref<Record<string, number>>({});
const limitOf = (key: string): number => opened.value[key] ?? PAGE;
const showMore = (key: string): void => { opened.value = { ...opened.value, [key]: limitOf(key) + PAGE }; };
watch([filter, onlyWaitingTickets, () => props.projectId], () => { opened.value = {}; });

const plannedRows = (s: BacklogSprint): BacklogItem[] => (s.source === 'sprint' ? items.value.filter((i) => i.sprintId === s.id) : []);
const sprintOf = (item: BacklogItem): BacklogSprint | null =>
  sprints.value.find((s) => s.source === 'sprint' && s.id === item.sprintId) ?? null;

function activeNote(s: BacklogSprint): string {
  const left = workdaysLeft(s.endsOn);
  return [sprintDone(s),
    ...(left == null ? [] : [left > 0 ? t('рабочих дней осталось: {v0}', { v0: left }) : t('срок вышел')])].join(' · ');
}

// --- Выбор ---
const selectedId = ref<number | null>(null);
/** Без явного выбора открыта верхняя задача очереди. */
const selected = computed<BacklogItem | null>(() => {
  if (filter.value === 'archive') return null;
  return items.value.find((i) => i.id === selectedId.value) ?? groups.value[0]?.items[0] ?? items.value[0] ?? null;
});
const panelRef = ref<InstanceType<typeof DevBacklogPanel> | null>(null);
const rootRef = ref<HTMLElement | null>(null);
/** Прокручиваем только свой экран: scrollIntoView сдвинул бы и оболочку вместе с шапкой. */
function scrollTo(el: Element | null | undefined): void {
  const root = rootRef.value;
  if (!root || !el) return;
  root.scrollTo?.({ top: root.scrollTop + el.getBoundingClientRect().top - root.getBoundingClientRect().top, behavior: 'smooth' });
}
async function select(item: BacklogItem): Promise<void> {
  if (item.sprintId != null && quickEstimate.value) quickEstimate.value = false;
  selectedId.value = item.id;
  // Уже lg панель стоит под списком: без прокрутки не видно, что строка выбрана.
  if (!window.matchMedia?.('(max-width: 1023.98px)').matches) return;
  await nextTick();
  scrollTo(panelRef.value?.$el as HTMLElement | undefined);
}

/** Уже lg — обратно к строке: до списка от панели бывает далеко. */
function backToList(): void {
  scrollTo(rootRef.value?.querySelector(`[data-test="backlog-item-${activeSelected.value?.id}"]`));
}

const checked = ref<ReadonlySet<number>>(new Set());
const visibleIds = computed<ReadonlySet<number>>(
  () => new Set(groups.value.flatMap((g) => g.items.map((i) => i.id))),
);
const checkedItems = computed(() =>
  queue.value.filter((i) => checked.value.has(i.id) && visibleIds.value.has(i.id)),
);
function toggle(ids: readonly number[], on: boolean): void {
  const next = new Set(checked.value);
  for (const id of ids) { if (on) next.add(id); else next.delete(id); }
  checked.value = next;
}
const selectable = (g: BacklogGroup): number[] => g.items.filter((i) => i.canChange).map((i) => i.id);
const allChecked = (g: BacklogGroup): boolean => selectable(g).length > 0 && selectable(g).every((id) => checked.value.has(id));
watch([filter, onlyWaitingTickets, () => props.projectId], () => { checked.value = new Set(); });

// --- Подписи строки ---
const scaleOf = (item: BacklogItem) => estimateScaleOf(b.boardOf(item.boardId)?.estimateScale);
function estimateLabel(item: BacklogItem): string {
  if (item.estimate == null) return '—';
  const scale = scaleOf(item);
  return scale === 'tshirt' ? formatEstimate(item.estimate, scale) : t('{v0} оч.', { v0: points(item.estimate) });
}
/** Главное действие строки: сначала веха, потом спринт. */
function rowAction(item: BacklogItem): { kind: 'milestone' | 'sprint' | 'new-sprint'; label: string; hint?: string } | null {
  if (item.milestoneId == null && item.parentId == null) return { kind: 'milestone', label: t('В веху') };
  const target = defaultSprint(item, sprints.value);
  if (target) return { kind: 'sprint', label: intoSprint(target.name) };
  return mayCreateSprint.value ? { kind: 'new-sprint', label: t('В новый спринт') } : null;
}
function act(item: BacklogItem): void {
  const action = rowAction(item);
  if (action?.kind === 'milestone') openMilestones([item]);
  else if (action?.kind === 'new-sprint') createKind.value = 'sprint';
  else if (action) void take([item], defaultSprint(item, sprints.value));
}
async function take(list: readonly BacklogItem[], sprint: BacklogSprint | null): Promise<void> {
  if (!sprint) return;
  if ((await b.takeToSprint(list, sprint)) > 0) checked.value = new Set();
}
function backToQueue(item: BacklogItem): void {
  const sprint = sprintOf(item);
  if (sprint) void b.removeFromSprint(item, sprint);
}
async function archive(list: readonly BacklogItem[]): Promise<void> {
  if ((await b.archive(list)) > 0) checked.value = new Set();
}
const bulkSprint = computed(() => defaultSprint(checkedItems.value[0] ?? null, sprints.value));

// --- Быстрая оценка списком и пачкой (GitLab #442) ---
const bulkEstimateOpen = ref(false);
const bulkEstimateMeta = computed(() => bulkEstimateScale(checkedItems.value, scaleOf));
const bulkHasEstimate = computed(() => checkedItems.value.some((i) => i.estimate != null));
watch(() => checkedItems.value.length, (n) => { if (n === 0) bulkEstimateOpen.value = false; });
async function submitBulkEstimate(value: number | null): Promise<void> {
  const n = await b.setEstimateMany(checkedItems.value, value);
  if (n > 0) {
    bulkEstimateOpen.value = false;
    checked.value = new Set();
  }
}

const quickEstimate = ref(false);
const quickDoneCount = ref(0);
const unestimatedCount = computed(() => queue.value.filter((i) => i.estimate == null).length);
const quickSelected = computed<BacklogItem | null>(() => {
  if (filter.value === 'archive') return null;
  const visible = visibleQueueIds(groups.value, limitOf);
  if (visible.length === 0) return null;
  if (selectedId.value != null && visible.includes(selectedId.value)) {
    return queue.value.find((i) => i.id === selectedId.value) ?? null;
  }
  return queue.value.find((i) => i.id === visible[0]) ?? null;
});
/** В режиме быстрой оценки строки, панель и полоса всегда указывают на одну и ту же задачу. */
const activeSelected = computed<BacklogItem | null>(() => (quickEstimate.value ? quickSelected.value : selected.value));
watch([quickEstimate, quickSelected], ([on, current]) => {
  if (on) selectedId.value = current?.id ?? null;
});
function toggleQuickEstimate(): void {
  if (quickEstimate.value) {
    quickEstimate.value = false;
    return;
  }
  if (filter.value === 'archive') filter.value = 'no_estimate';
  quickDoneCount.value = 0;
  quickEstimate.value = true;
  const first = quickSelected.value;
  if (first) selectedId.value = first.id;
}
function focusQueueRow(id: number | null): void {
  if (id == null) return;
  void nextTick(() => {
    const el = rootRef.value?.querySelector<HTMLElement>(`[data-test="backlog-item-${id}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  });
}
function stepQuick(dir: 1 | -1): void {
  const current = quickSelected.value;
  if (dir === 1 && current) {
    const expandKey = groupToExpandForNext(groups.value, limitOf, current.id);
    if (expandKey) showMore(expandKey);
  }
  const ids = visibleQueueIds(groups.value, limitOf);
  const nextId = nextTaskId(ids, current?.id ?? null, dir, false);
  if (nextId != null) {
    selectedId.value = nextId;
    focusQueueRow(nextId);
  }
}
function applyQuickEstimate(value: number | null): void {
  const current = quickSelected.value;
  if (!current || !current.canChange || busy.value) return;
  const expandKey = groupToExpandForNext(groups.value, limitOf, current.id);
  if (expandKey) showMore(expandKey);
  const ids = visibleQueueIds(groups.value, limitOf);
  const leavesFilter = (filter.value === 'no_estimate' && value !== null)
    || (filter.value === 'ready' && value === null);
  const nextId = nextTaskId(ids, current.id, 1, leavesFilter);
  const changed = current.estimate !== value;
  void b.setEstimateQuick(current, value).then((ok) => {
    if (ok && changed && value !== null) quickDoneCount.value += 1;
  });
  selectedId.value = nextId;
  focusQueueRow(nextId);
}
function hasOpenOverlay(): boolean {
  if (milestoneFor.value.length > 0 || bulkEstimateOpen.value || createKind.value != null || startForm.value != null) return true;
  return typeof document !== 'undefined' && Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'));
}
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
  return Boolean(target.closest('[role="combobox"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'));
}
function onQuickKeydown(e: KeyboardEvent): void {
  if (e.defaultPrevented || !quickEstimate.value || filter.value === 'archive' || hasOpenOverlay()) return;
  if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
  const scale = quickSelected.value ? scaleOf(quickSelected.value) : 'number';
  const action = parseQuickKey(e.key, scale, e.code);
  if (!action) return;
  if (e.repeat && action.kind === 'estimate') return;
  e.preventDefault();
  if (action.kind === 'exit') quickEstimate.value = false;
  else if (action.kind === 'move') stepQuick(action.dir);
  else applyQuickEstimate(action.points);
}
watch(quickEstimate, (on) => {
  if (on) window.addEventListener('keydown', onQuickKeydown);
  else window.removeEventListener('keydown', onQuickKeydown);
});
watch(() => props.projectId, () => { quickEstimate.value = false; bulkEstimateOpen.value = false; quickDoneCount.value = 0; });
onBeforeUnmount(() => { window.removeEventListener('keydown', onQuickKeydown); });

// --- «В веху» ---
const milestoneFor = ref<readonly BacklogItem[]>([]);
const milestoneSaving = ref(false);
function openMilestones(list: readonly BacklogItem[]): void {
  // Подзадаче веху задаёт родитель: сменить его отсюда — вынуть её из своей задачи.
  milestoneFor.value = list.filter((i) => i.parentId == null);
}
const bulkNested = computed(() => checkedItems.value.length > 0 && checkedItems.value.every((i) => i.parentId != null));
async function submitMilestone(choice: { id: number | null } | { title: string; dueAt: string | null } | { releaseId: number }): Promise<void> {
  if (milestoneSaving.value) return;
  milestoneSaving.value = true;
  try {
    if ('releaseId' in choice) {
      const list = milestoneFor.value;
      // У одной задачи прежний релиз виден рядом — выбор другого и есть перенос; пачку без спроса не переносим.
      const changed = await setRelease(list, choice.releaseId, list.length === 1);
      if (changed > 0) { milestoneFor.value = []; checked.value = new Set(); }
      return;
    }
    const fresh = 'title' in choice;
    const id = fresh ? await b.createMilestone(choice.title, choice.dueAt) : choice.id;
    if (fresh && id == null) return;
    const title = fresh ? choice.title : milestones.value.find((m) => m.id === id)?.title ?? '';
    const n = await b.setMilestone(milestoneFor.value, id, title);
    milestoneFor.value = [];
    if (n > 0) checked.value = new Set();
  } finally {
    milestoneSaving.value = false;
  }
}

const setRelease = (list: readonly BacklogItem[], id: number | null, move: boolean): Promise<number> =>
  b.setRelease(list, id, releases.value.find((r) => r.id === id)?.name ?? '', move);

// --- Завести задачу или спринт ---
const createKind = ref<'task' | 'sprint' | null>(null);
const sprintBoards = computed(() => workBoards.value.filter((x) => x.canManage !== false));
const mayCreateSprint = computed(() => sprintBoards.value.length > 0);
const lastBoardId = computed(() => intakeBoards.value[intakeBoardKey(props.projectId)] ?? null);
async function submitCreate(v: { boardId: number; title: string; startsOn: string | null; endsOn: string | null }): Promise<void> {
  if (workBoards.value.length > 1) setIntakeBoard(intakeBoardKey(props.projectId), v.boardId);
  const ok = createKind.value === 'sprint'
    ? await b.createSprint(v.boardId, { name: v.title, startsOn: v.startsOn, endsOn: v.endsOn })
    : await b.createTask(v.boardId, v.title);
  if (ok) createKind.value = null;
}

// --- Перетаскивание: порядок, веха, спринт ---
const dragId = ref<number | null>(null);
const over = ref<{ id: number; side: 'before' | 'after' } | null>(null);
const overGroup = ref<string | null>(null);
function dragStart(item: BacklogItem, e: DragEvent): void {
  dragId.value = item.id;
  if (!e.dataTransfer) return;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(item.id));
  const row = (e.target as HTMLElement | null)?.closest?.('article');
  if (row) e.dataTransfer.setDragImage?.(row, 16, 16);
}
function dragEnd(): void { dragId.value = null; over.value = null; overGroup.value = null; }
function overRow(item: BacklogItem, e: DragEvent): void {
  if (dragId.value == null || item.sprintId != null) return;
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  over.value = { id: item.id, side: e.clientY < box.top + box.height / 2 ? 'before' : 'after' };
}
async function dropOnGroup(g: BacklogGroup): Promise<void> {
  const item = items.value.find((i) => i.id === dragId.value);
  const spot = over.value;
  dragEnd();
  if (!item || busy.value) return;
  const place = spot ? neighboursAt(g.items, item.id, spot.id, spot.side) : null;
  if (item.sprintId != null) {
    const sprint = sprintOf(item);
    if (!sprint || (await b.removeFromSprint(item, sprint)) === 0) return;
  }
  const milestoneId = g.kind === 'none' ? null : g.milestone?.id;
  if (milestoneId !== undefined && milestoneId !== item.milestoneId && item.parentId == null
    && (await b.setMilestone([item], milestoneId, g.milestone?.title ?? '')) === 0) return;
  if (place) await b.reorder(item, place);
}
function dropOnSprint(s: BacklogSprint): void {
  const item = items.value.find((i) => i.id === dragId.value);
  dragEnd();
  if (item && item.sprintId !== s.id) void take([item], s);
}

/** То же с клавиатуры и телефона: «Выше», «Ниже», «В начало» внутри своей группы. */
function move(where: 'top' | 'up' | 'down'): void {
  const item = activeSelected.value;
  const list = groups.value.find((g) => g.items.some((i) => i.id === item?.id))?.items;
  if (!item || !list) return;
  const at = list.findIndex((i) => i.id === item.id);
  const target = list[where === 'top' ? 0 : where === 'up' ? at - 1 : at + 1];
  const place = target && target.id !== item.id ? neighboursAt(list, item.id, target.id, where === 'down' ? 'after' : 'before') : null;
  if (place) void b.reorder(item, place);
}

const groupHead = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-border bg-muted/40 px-4 py-2';
const groupTitle = 'min-w-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <!-- Раскладка как у «Разбора»: уже lg — одна колонка с общей прокруткой, с lg — список и панель. -->
  <div ref="rootRef" class="flex min-h-0 w-full flex-1 flex-col gap-4 max-lg:overflow-y-auto lg:flex-row lg:gap-6">
    <div class="flex min-w-0 flex-col gap-4 max-lg:shrink-0 lg:min-h-0 lg:flex-1">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1 basis-64">
          <div class="flex items-center gap-1.5">
            <h2 class="text-2xl font-semibold text-foreground">{{ t('Бэклог') }}</h2>
            <DevTermHint term="backlog" />
          </div>
          <p class="mt-1 text-sm text-muted-foreground" data-test="backlog-subtitle">{{ data ? backlogSubtitle(data) : '' }}</p>
        </div>
        <div class="flex items-center gap-2">
          <Button
            type="button" size="sm" :variant="quickEstimate ? 'secondary' : 'outline'" :aria-pressed="quickEstimate"
            class="disabled:pointer-events-auto"
            data-test="backlog-quick-estimate" :disabled="loading && !data"
            :title="t('Быстро оценивать задачи подряд с клавиатуры (клавиши 1–7, ↑↓, Esc)')"
            @click="toggleQuickEstimate"
          ><Zap /> {{ t('Быстрая оценка') }}</Button>
          <Button
            type="button" variant="default" size="sm" class="disabled:pointer-events-auto" data-test="backlog-new-task" :disabled="busy || workBoards.length === 0"
            :title="workBoards.length === 0 ? t('У проекта нет открытой доски — заведите её на экране «Спринт» или «Поток»') : undefined"
            @click="createKind = 'task'"
          ><Plus /> {{ t('Новая задача') }}</Button>
          <Button type="button" size="sm" variant="ghost" class="disabled:pointer-events-auto" :aria-label="t('Обновить список')" :title="t('Обновить')" :disabled="loading" @click="b.load()">
            <RefreshCw :class="loading ? 'animate-spin' : ''" />
          </Button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2" :class="PHONE_ROW" role="group" :aria-label="t('Отбор бэклога')">
        <Button
          v-for="chip in chips" :key="chip.key" type="button" variant="outline" size="xs"
          :selected="filter === chip.key" :data-test="`backlog-filter-${chip.key}`" :aria-pressed="filter === chip.key"
          class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-sm font-normal"
          @click="filter = chip.key"
        >{{ chip.label }} · {{ chip.count }}</Button>
        <Button
          type="button" variant="outline" size="xs"
          :selected="onlyWaitingTickets" data-test="backlog-filter-waiting-tickets" :aria-pressed="onlyWaitingTickets"
          class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-sm font-normal"
          :class="onlyWaitingTickets ? 'enabled:data-[selected=true]:border-status-warning-border enabled:data-[selected=true]:bg-status-warning-bg enabled:data-[selected=true]:text-status-warning-fg enabled:aria-[pressed=true]:border-status-warning-border enabled:aria-[pressed=true]:bg-status-warning-bg enabled:aria-[pressed=true]:text-status-warning-fg' : ''"
          @click="onlyWaitingTickets = !onlyWaitingTickets"
        >{{ t('Ждут клиенты ·') }} {{ waitingClientsCount }}</Button>
        <Button
          type="button" variant="outline" size="xs"
          :selected="filter === 'archive'" data-test="backlog-filter-archive" :aria-pressed="filter === 'archive'"
          class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-sm font-normal"
          @click="filter = 'archive'"
        >{{ t('Архив') }}</Button>
        <DevSavedViewsMenu
          :project-id="projectId"
          :filters="currentBacklogViewFilters"
          group-by="milestone"
          sort-by="manual"
          @apply="applyBacklogSavedView"
          @reset="resetBacklogSavedView"
        />
      </div>

      <div v-if="error" role="alert" class="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
        <span class="min-w-0 flex-1">{{ error }}</span>
        <Button type="button" size="sm" variant="outline" @click="b.load()">{{ t('Повторить') }}</Button>
      </div>
      <p v-if="data && data.total > items.length" class="text-sm text-status-warning-fg" data-test="backlog-cut"> {{ t('Показаны первые') }} {{ items.length }} {{ t('из') }} {{ data.total }} {{ t('по порядку. Счётчики отборов — по показанным.') }} </p>

      <DevBacklogQuickEstimateBar
        v-if="quickEstimate && filter !== 'archive' && data"
        :item="quickSelected"
        :task-key="quickSelected ? keyOf(quickSelected.id) : null"
        :scale="quickSelected ? scaleOf(quickSelected) : 'number'"
        :done-count="quickDoneCount"
        :left-count="unestimatedCount"
        :saving-count="quickInFlight"
        @estimate="applyQuickEstimate"
        @move="stepQuick"
        @close="quickEstimate = false"
      />

      <div v-if="checkedItems.length > 0" class="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm" data-test="backlog-bulk">
        <span class="mr-auto font-medium">{{ t('Выбрано:') }} {{ checkedItems.length }}</span>
        <Button type="button" size="sm" variant="outline" data-test="backlog-bulk-estimate" :disabled="busy" @click="bulkEstimateOpen = true">{{ t('Оценить') }}</Button>
        <Button
          type="button" size="sm" variant="outline" class="disabled:pointer-events-auto" data-test="backlog-bulk-milestone" :disabled="busy || bulkNested"
          :title="bulkNested ? t('Подзадачам веху задаёт родительская задача') : undefined" @click="openMilestones(checkedItems)"
        >{{ t('В веху') }}</Button>
        <Button v-if="bulkSprint" type="button" size="sm" variant="outline" class="max-w-44" data-test="backlog-bulk-sprint" :disabled="busy" @click="take(checkedItems, bulkSprint)">
          <span class="truncate">{{ intoSprint(bulkSprint.name) }}</span>
        </Button>
        <Button type="button" size="sm" variant="outline" data-test="backlog-bulk-archive" :disabled="busy" @click="archive(checkedItems)">{{ t('В архив') }}</Button>
        <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="checked = new Set()">{{ t('Снять') }}</Button>
      </div>

      <div v-if="loading && !data" class="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем бэклог…') }} </div>

      <!-- Архив бэклога -->
      <div v-else-if="filter === 'archive'" class="rounded-lg border border-border bg-card lg:min-h-0 lg:overflow-y-auto" data-test="backlog-archived">
        <div v-if="archivedLoading && !archived" class="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground" role="status">
          <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Загружаем архив…') }}
        </div>
        <div v-else-if="archivedError && !archived" class="flex flex-col items-center gap-2 p-6 text-center text-sm" role="alert" data-test="backlog-archived-error">
          <p class="text-destructive">{{ archivedError }}</p>
          <Button type="button" size="sm" variant="outline" data-test="backlog-archived-retry" @click="b.loadArchived()">{{ t('Повторить') }}</Button>
        </div>
        <p v-else-if="!archived || archived.length === 0" class="p-6 text-center text-sm text-muted-foreground">{{ t('В архиве пусто. Сюда попадают задачи, которые убрали кнопкой «В архив».') }}</p>
        <div v-for="a in archived ?? []" :key="a.id" class="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
          <div class="min-w-0 flex-1">
            <p class="truncate text-xs text-muted-foreground">{{ keyOf(a.id) }} {{ t('· в архиве с') }} {{ shortDate(a.archivedAt) }}<template v-if="a.archivedByName"> · {{ a.archivedByName }}</template></p>
            <Button type="button" variant="link" size="xs" class="h-auto min-h-6 max-w-full justify-start px-0 py-0.5 text-left text-sm text-foreground" @click="emit('open-record', a.id)"><span class="truncate">{{ a.title }}</span></Button>
          </div>
          <Button type="button" size="sm" variant="outline" :data-test="`backlog-restore-${a.id}`" :disabled="busy || !a.canChange" @click="b.restore(a)">{{ t('Вернуть') }}</Button>
        </div>
      </div>

      <div v-else-if="data" class="flex flex-col gap-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        <!-- Спринты: идущий — строкой, запланированные — со своими задачами -->
        <div v-if="sprints.length > 0" class="shrink-0 overflow-hidden rounded-lg border border-border bg-card" data-test="backlog-sprints">
          <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -- цель перетаскивания; то же делает кнопка «В спринт» -->
          <section
            v-for="s in sprints" :key="sprintKey(s)" class="border-t border-border first:border-t-0" :data-test="`backlog-sprint-${s.id}`"
            :class="overGroup === sprintKey(s) ? 'ring-2 ring-inset ring-primary' : ''"
            @dragover.prevent="overGroup = sprintKey(s); over = null" @drop.prevent="dropOnSprint(s)"
          >
            <div :class="[groupHead, s.state === 'planned' ? 'border-b' : '']">
              <h3 :class="groupTitle">{{ s.name }}<template v-if="s.state === 'active'"> {{ t('· идёт') }}</template><template v-if="sprintDates(s)"> · {{ sprintDates(s) }}</template> · {{ tasksText(s.tasks) }}</h3>
              <span class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <template v-if="s.state === 'active'">{{ activeNote(s) }}</template>
                <span v-else :class="sprintFit(s, velocity).overload ? 'text-status-warning-fg' : ''">
                  <template v-if="velocity">{{ t('набрано') }} {{ points(s.points) }} {{ t('из ~') }}{{ ofPoints(Math.round(velocity.points)) }} · </template>{{ sprintFit(s, velocity).text }}
                </span>
                <Button
                  v-if="s.state === 'planned' && s.source === 'sprint' && b.canManageBoard(s.boardId)"
                  type="button" size="sm" variant="ghost" :data-test="`backlog-start-${s.id}`" :disabled="busy" @click="b.startSprint(s)"
                >{{ t('Запустить') }}{{ s.startsOn ? ` ${ddmm(s.startsOn)}` : '' }}</Button>
                <Button v-else type="button" size="sm" variant="ghost" @click="emit('open-board', s.boardId)">{{ t('Открыть доску') }}</Button>
              </span>
            </div>
            <template v-if="s.state === 'planned'">
              <div v-if="velocity" class="flex items-center gap-3 px-4 py-2">
                <Progress :model-value="sprintFit(s, velocity).percent ?? 0" class="h-1.5" :aria-label="t('Набрано в «{v0}»', { v0: s.name })" />
                <span class="shrink-0 text-xs text-muted-foreground">{{ Math.round(velocity.points) }} {{ t('— средняя скорость, спринтов:') }} {{ velocity.sprints }}</span>
              </div>
              <DevBacklogRow
                v-for="item in plannedRows(s)" :key="item.id" :item="item" :task-key="keyOf(item.id)" :selected="activeSelected?.id === item.id" :checked="false"
                :busy="busy" :estimate="estimateLabel(item)" :sprint-name="s.name" :action="t('В бэклог')" :drop="null"
                @select="select(item)" @open-record="emit('open-record', item.id)" @act="backToQueue(item)" @drag-start="dragStart(item, $event)" @drag-end="dragEnd"
              />
              <p class="border-b border-border bg-muted/40 px-4 py-2 text-center text-xs text-muted-foreground last:border-b-0">
                <span class="max-sm:hidden">{{ t('Перетащите задачу из бэклога сюда — или нажмите «') }}{{ intoSprint(s.name) }}{{ t('» в строке.') }}</span>
                <template v-if="s.source === 'board' && s.tasks > 0"> {{ t('Задачи этого спринта — на его доске.') }}</template>
                <template v-else-if="s.tasks > plannedRows(s).length"> {{ t('Ещё') }} {{ tasksText(s.tasks - plannedRows(s).length) }} {{ t('спринта уже в работе или не в бэклоге доски.') }}</template>
              </p>
            </template>
          </section>
        </div>

        <div v-if="groups.length === 0" class="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground" data-test="backlog-empty">
          <Inbox class="size-8 opacity-40" />
          <p v-if="filter === 'all' && !onlyWaitingTickets">{{ t('Очередь пуста. Сюда попадают задачи, принятые в «Разборе», и новые задачи проекта.') }}</p>
          <p v-else>{{ t('Под этот отбор ничего не подходит.') }}</p>
        </div>
        <div v-else class="shrink-0 overflow-hidden rounded-lg border border-border bg-card">
          <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -- цель перетаскивания; то же делают «В веху» и «Выше / Ниже» -->
          <section
            v-for="g in groups" :key="g.key" class="border-t border-border first:border-t-0" :data-test="`backlog-group-${g.key}`"
            :class="overGroup === g.key && !over ? 'ring-2 ring-inset ring-primary' : ''"
            @dragover.prevent="overGroup = g.key" @drop.prevent="dropOnGroup(g)"
          >
            <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
            <div :class="groupHead" class="border-b" @dragover="over = null">
              <h3 v-if="g.kind === 'none'" :class="groupTitle">{{ t('Без вехи ·') }} {{ tasksText(g.items.length) }} · {{ g.items.filter((i) => i.estimate == null).length }} {{ t('без оценки') }}</h3>
              <h3 v-else-if="g.milestone" :class="groupTitle">{{ t('Веха «') }}{{ g.milestone.title }}»<template v-if="g.milestone.dueAt"> {{ t('· до') }} {{ ddmm(g.milestone.dueAt) }}</template> · {{ tasksText(g.milestone.openTasks) }} · {{ pointsText(g.milestone.openPoints) }}</h3>
              <h3 v-else :class="groupTitle">{{ t('Веха вам не видна ·') }} {{ tasksText(g.items.length) }}</h3>
              <span class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span v-if="g.kind === 'none'">{{ t('сначала веха и оценка — потом спринт') }}</span>
                <span v-else-if="g.milestone" :class="milestoneForecast(g.milestone, velocity).tone === 'warn' ? 'text-status-warning-fg' : ''">{{ milestoneForecast(g.milestone, velocity).text }}</span>
                <Badge v-if="g.milestone && g.items.length < g.milestone.openTasks" variant="secondary" class="rounded-full" :title="t('Остальные уже в спринте, в работе или не подходят под отбор')">{{ t('здесь') }} {{ g.items.length }}</Badge>
                <Button type="button" size="sm" variant="ghost" :data-test="`backlog-all-${g.key}`" :disabled="busy || selectable(g).length === 0" @click="toggle(selectable(g), !allChecked(g))">{{ allChecked(g) ? t('Снять все') : t('Выбрать все') }}</Button>
                <Button v-if="g.milestone" type="button" size="sm" variant="ghost" @click="emit('open-record', g.milestone.id)">{{ t('Открыть веху') }}</Button>
              </span>
            </div>
            <DevBacklogRow
              v-for="item in g.items.slice(0, limitOf(g.key))" :key="item.id" :item="item" :task-key="keyOf(item.id)"
              :selected="activeSelected?.id === item.id" :checked="checked.has(item.id)" :busy="busy" :estimate="estimateLabel(item)" :sprint-name="null"
              :action="rowAction(item)?.label ?? null" :drop="over?.id === item.id && dragId !== item.id ? over.side : null" :quick-mode="quickEstimate"
              @select="select(item)" @toggle="(on) => toggle([item.id], on)" @open-record="emit('open-record', item.id)" @act="act(item)"
              @drag-start="dragStart(item, $event)" @drag-end="dragEnd" @dragover="overRow(item, $event)"
            />
            <div v-if="g.items.length > limitOf(g.key)" class="border-b border-border px-4 py-2 text-center last:border-b-0">
              <Button type="button" size="sm" variant="ghost" :data-test="`backlog-more-${g.key}`" @click="showMore(g.key)">{{ t('Показать ещё') }} {{ Math.min(PAGE, g.items.length - limitOf(g.key)) }} {{ t('из') }} {{ g.items.length - limitOf(g.key) }}</Button>
            </div>
          </section>
        </div>
      </div>

      <p class="text-xs text-muted-foreground"> {{ t('Порядок общий для команды: он же у колонки «Бэклог» на доске. Что не трогали 60 дней — повод вернуть в «Разбор» или убрать в архив. Из ERP ничего не удаляется.') }} </p>
    </div>

    <DevBacklogPanel
      v-if="activeSelected"
      ref="panelRef"
      class="max-lg:shrink-0 max-lg:overflow-visible lg:w-[420px] lg:shrink-0 min-[2200px]:w-[560px]"
      :item="activeSelected" :task-key="keyOf(activeSelected.id)" :parent-key="activeSelected.parentId != null ? keyOf(activeSelected.parentId) : null"
      :project-name="projectName" :board-name="b.boardOf(activeSelected.boardId)?.name ?? null" :scale="scaleOf(activeSelected)"
      :milestones="milestones" :releases="releases" :sprints="sprints" :velocity="velocity" :busy="busy" :can-create-sprint="mayCreateSprint"
      @open-record="(id) => emit('open-record', id)"
      @field="(field, value) => b.setField(activeSelected!, field, value)"
      @milestone="(id) => b.setMilestone([activeSelected!], id, milestones.find((m) => m.id === id)?.title ?? '')"
      @release="(id) => setRelease([activeSelected!], id, true)"
      @back-to-list="backToList"
      @pick-milestone="openMilestones([activeSelected])"
      @take="(s) => take([activeSelected!], s)"
      @to-backlog="backToQueue(activeSelected)"
      @new-sprint="createKind = 'sprint'"
      @move="move"
      @return="b.returnToIntake(activeSelected)"
      @archive="archive([activeSelected])"
      @reload="b.load()"
    />

    <DevBacklogEstimateDialog
      :open="bulkEstimateOpen && checkedItems.length > 0"
      :subject="checkedItems.length === 1 ? keyOf(checkedItems[0]!.id) : tasksText(checkedItems.length)"
      :scale="bulkEstimateMeta.scale"
      :mixed="bulkEstimateMeta.mixed"
      :has-any-estimate="bulkHasEstimate"
      :submitting="busy"
      @update:open="(v) => { bulkEstimateOpen = v; }"
      @submit="submitBulkEstimate"
    />
    <DevBacklogMilestoneDialog
      :open="milestoneFor.length > 0"
      :subject="milestoneFor.length === 1 ? keyOf(milestoneFor[0]!.id) : tasksText(milestoneFor.length)"
      :milestones="milestones" :velocity="velocity" :current-id="milestoneFor.length === 1 ? milestoneFor[0]!.milestoneId : null" :submitting="milestoneSaving"
      :releases="releases" :current-release-id="milestoneFor.length === 1 ? milestoneFor[0]!.release?.id ?? null : null"
      @update:open="(v) => { if (!v) milestoneFor = []; }"
      @submit="submitMilestone"
    />
    <DevBacklogCreateDialog
      :kind="createKind" :boards="createKind === 'sprint' ? sprintBoards : workBoards" :last-board-id="lastBoardId" :submitting="busy"
      @close="createKind = null" @submit="submitCreate"
    />
    <DevSprintDialog
      v-if="startForm" open mode="start" :initial="startForm.initial" :saving="busy"
      @close="startForm = null" @submit="(plan) => b.launch(startForm!.sprint, plan)"
    />
  </div>
</template>
