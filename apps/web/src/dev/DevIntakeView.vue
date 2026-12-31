<script setup lang="ts">
// Экран «Разбор» разработки (в коде — intake, прежнее название «Входящие»; GitLab #354, #157, макет R1 v2): список находок людей и
// агентов с правой панелью «Разбор задачи» — принять в бэклог, склеить с дублем,
// отложить до даты / ответа автора, отклонить с причиной (+ закрытие в GitLab) и
// вернуть отклонённую, разобрать прогон агента пачкой, настроить дежурных по кругу.
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { currentUser } from '../auth';
import { parsePositiveRecordId, readHash, writeHash } from '../records/view-hash';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import DevIntakeAgentReport from './DevIntakeAgentReport.vue';
import DevIntakeDutyDialog from './DevIntakeDutyDialog.vue';
import DevIntakeMergeDialog from './DevIntakeMergeDialog.vue';
import DevIntakePanel, { type PanelHint } from './DevIntakePanel.vue';
import DevIntakeRejectDialog from './DevIntakeRejectDialog.vue';
import DevIntakeRejectedPanel from './DevIntakeRejectedPanel.vue';
import DevIntakeRejectedRow from './DevIntakeRejectedRow.vue';
import DevIntakeRow from './DevIntakeRow.vue';
import DevIntakeSnoozeDialog from './DevIntakeSnoozeDialog.vue';
import DevSelect from './DevSelect.vue';
import DevTermHint from './DevTermHint.vue';
import { PHONE_ROW } from './phone-row';
import { isDoneTarget } from './board-cards';
import { intakeBoards, setIntakeBoard } from './board-prefs-store';
import { taskKey } from './board-git';
import {
  backlogColumnId,
  defaultAcceptForm,
  intakeBoardKey,
  groupIntake,
  matchesFilter,
  mergePlan,
  nextDutyUserId,
  runMates,
  type AcceptForm,
  type IntakeFilter,
  type IntakeGroup,
  suggestBoard,
} from './intake-rows';
import { agentSummary, groupRejected, matchesReason, reasonOptions } from './intake-rejected';
import { useIntakeReject } from './use-intake-reject';
import { useIntakeRestore } from './use-intake-restore';
import {
  api,
  type AcceptIntakePayload,
  type AgentRunSummary,
  type Board,
  type IntakeAgentStat,
  type IntakeDuplicateHint,
  type IntakeGitlabAccess,
  type IntakeItem,
  type IntakeTab,
  type Person,
} from '../api';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Bot, Check, Inbox, ListFilter, Loader2, RefreshCw, Undo2 } from '@/components/icons';
import { canBeAssigned } from '../lib/people';
import { t, intlLocale, tp } from '@/i18n';

const DevAgentRunView = defineAsyncComponent(() => import('./DevAgentRunView.vue'));

const props = defineProps<{
  boards: Board[];
  users: Person[];
  /** Фиксированный проект (вкладка «Разбор» внутри проекта): фильтр «Все проекты» скрывается. */
  projectId?: number | null;
  /** Проекты выбранного продукта; null или нет — все проекты. */
  projectIds?: ReadonlySet<number> | null;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-settings', projectId: number): void;
  (e: 'changed'): void;
}>();

// --- Прогоны агентов (GitLab #382, Figma 422:1813) ---
const activeRunId = ref<number | null>(parsePositiveRecordId(readHash('run')));
const agentRuns = ref<AgentRunSummary[]>([]);

function openAgentRun(runId: number): void {
  activeRunId.value = runId;
  writeHash('run', String(runId), { push: true });
}
function closeAgentRun(): void {
  activeRunId.value = null;
  writeHash('run', null, { push: true });
}
function syncRunFromHash(): void {
  activeRunId.value = parsePositiveRecordId(readHash('run'));
}

let runsSeq = 0;
async function loadAgentRuns(): Promise<void> {
  if (typeof api.devAgentRuns?.list !== 'function') return;
  const seq = ++runsSeq;
  try {
    const res = await api.devAgentRuns.list({
      projectId: fixedProjectId.value ?? projectFilter.value ?? null,
      ...(props.projectIds ? { projectIds: props.projectIds } : {}),
    });
    if (seq === runsSeq) agentRuns.value = res.items ?? [];
  } catch {
    if (seq === runsSeq) agentRuns.value = [];
  }
}

/** Сколько строк просим у сервера: счётчики «от людей / от агентов» считаются по загруженному. */
const LIST_LIMIT = 200;

const filter = ref<IntakeFilter>('all');
const onlyWaitingTickets = ref(false);
const tab = computed<IntakeTab>(() => (filter.value === 'snoozed' || filter.value === 'rejected' ? filter.value : 'open'));
const projectFilter = ref<number | null>(null);
const loading = ref(true);
const error = ref('');
/** Строки текущей вкладки сервера (активные / отложенные / отклонённые). */
const items = ref<IntakeItem[]>([]);
/** Последний загруженный список активных — по нему считаются чипы и «уже во входящих». */
const openItems = ref<IntakeItem[]>([]);
const agentStats = ref<Record<number, IntakeAgentStat>>({});
const counts = ref({ open: 0, snoozed: 0, rejected: 0, rejectedRecent: 0 });
const gitlab = ref<IntakeGitlabAccess>({ available: true, reason: null });
const meId = computed(() => currentUser.value?.id ?? null);
/** Отбор «Отклонённых» по причине; пусто — все. */
const reasonFilter = ref('');
const busyId = ref<number | null>(null);
const bulkBusy = ref(false);

const inScope = (i: IntakeItem): boolean => !props.projectIds
  || (i.projectId != null && props.projectIds.has(i.projectId));
const matchesProjectFilter = (i: IntakeItem): boolean =>
  projectFilter.value == null || i.projectId === projectFilter.value;
/** В выбранном продукте — только его входящие; без проекта видны во «всех продуктах». */
const scopedItems = computed(() => items.value.filter(inScope));
const scopedOpen = computed(() => openItems.value.filter((i) => inScope(i) && matchesProjectFilter(i)));
const waitingClientsCount = computed(() => scopedOpen.value.filter((i) => (i.waitingTicketCount ?? 0) > 0).length);
const shownItems = computed(() => scopedItems.value.filter((i) => matchesFilter(i, filter.value)
  && (!onlyWaitingTickets.value || (i.waitingTicketCount ?? 0) > 0)
  && (tab.value !== 'rejected' || matchesReason(i, reasonFilter.value))));
const reasonChoices = computed(() => reasonOptions(scopedItems.value));

const assignees = computed(() => props.users.filter(canBeAssigned));
const assignableIds = computed(() => new Set(assignees.value.map((u) => u.id)));
const openBoards = computed(() => props.boards.filter((b) => !b.closedAt));

/** Единственный фиксированный проект (вкладка проекта или продукт из одного проекта): фильтр проектов скрыт. */
const fixedProjectId = computed<number | null>(() => {
  if (props.projectId != null) return props.projectId;
  if (props.projectIds && props.projectIds.size === 1) return [...props.projectIds][0]!;
  return null;
});

const projects = computed(() => {
  const byId = new Map<number, string>();
  for (const b of props.boards) {
    if (b.projectId != null && b.projectName && !byId.has(b.projectId)) {
      if (!props.projectIds || props.projectIds.has(b.projectId)) {
        byId.set(b.projectId, b.projectName);
      }
    }
  }
  return [...byId.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
});
const projectOptions = computed(() => [
  { value: null, label: t('Все проекты') },
  ...projects.value.map((p) => ({ value: p.id, label: p.name })),
]);
const projectKeys = computed(() => {
  const byId = new Map<number, string>();
  for (const b of props.boards) {
    if (b.projectId != null && b.projectTaskKey) byId.set(b.projectId, b.projectTaskKey);
  }
  return byId;
});

const chips = computed<Array<{ key: IntakeFilter; label: string; count: number }>>(() => [
  { key: 'all', label: t('Все'), count: counts.value.open },
  { key: 'people', label: t('От людей'), count: scopedOpen.value.filter((i) => matchesFilter(i, 'people')).length },
  { key: 'agents', label: t('От агентов'), count: scopedOpen.value.filter((i) => matchesFilter(i, 'agents')).length },
  { key: 'dups', label: t('Похоже на дубль'), count: scopedOpen.value.filter((i) => matchesFilter(i, 'dups')).length },
  { key: 'snoozed', label: t('Отложенные'), count: counts.value.snoozed },
  { key: 'rejected', label: t('Отклонённые'), count: counts.value.rejected },
]);

const groups = computed<IntakeGroup[]>(() => {
  if (tab.value === 'rejected') return groupRejected(shownItems.value, agentStats.value);
  if (tab.value !== 'open') {
    return shownItems.value.length
      ? [{ key: tab.value, kind: 'plain', title: '', items: shownItems.value, acceptedPct: null }]
      : [];
  }
  return groupIntake(shownItems.value, agentStats.value);
});

// --- Дежурный для подзаголовка ---
const dutyUserId = ref<number | null>(null);
async function loadDutyLine(): Promise<void> {
  try {
    const cfg = await api.devIntake.getDuty(fixedProjectId.value ?? projectFilter.value ?? 0);
    dutyUserId.value = nextDutyUserId(cfg.userIds, cfg.cursorIndex, assignableIds.value);
  } catch {
    // Подзаголовок обойдётся без дежурного; саму ошибку покажет диалог «Правила разбора».
    dutyUserId.value = null;
  }
}
const subtitle = computed(() => {
  if (tab.value === 'rejected') {
    if (counts.value.rejected === 0) return t('Пока ничего не отклоняли');
    const recent = counts.value.rejectedRecent;
    const head = recent > 0
      ? t('{v0} {v1} за 30 дней', { v0: recent, v1: tp(recent, ['задача отклонена', 'задачи отклонены', 'задач отклонено'], ['task rejected', 'tasks rejected']) })
      : t('За 30 дней ничего не отклоняли');
    return t('{v0} · ничего не удалено, любую можно вернуть', { v0: head });
  }
  const n = chips.value[0]!.count;
  const parts = [n > 0
    ? t('{v0} {v1} разбора', { v0: n, v1: tp(n, ['задача ждёт', 'задачи ждут', 'задач ждут'], ['task awaits', 'tasks await']) })
    : t('Всё разобрано')];
  const project = projects.value.find((p) => p.id === projectFilter.value);
  if (project) parts.push(project.name);
  const duty = props.users.find((u) => u.id === dutyUserId.value);
  if (duty) parts.push(t('следующую задачу из GitLab разбирает: {v0}', { v0: duty.name }));
  return parts.join(' · ');
});

let loadSeq = 0;
async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devIntake.list({
      tab: tab.value,
      projectId: projectFilter.value,
      ...(props.projectIds ? { projectIds: props.projectIds } : {}),
      limit: LIST_LIMIT,
    });
    if (seq !== loadSeq) return;
    items.value = res.items;
    counts.value = { open: res.counts.open, snoozed: res.counts.snoozed, rejected: res.counts.rejected ?? 0, rejectedRecent: res.counts.rejectedRecent ?? 0 };
    if (res.gitlab) gitlab.value = res.gitlab;
    if (tab.value === 'open') {
      openItems.value = res.items;
    }
    agentStats.value = res.agentStats ?? {};
    if (!reasonChoices.value.some((o) => o.value === reasonFilter.value)) reasonFilter.value = '';
    const alive = new Set(res.items.map((i) => i.id));
    checked.value = new Set([...checked.value].filter((id) => alive.has(id)));
  } catch (e) {
    if (seq === loadSeq) error.value = e instanceof Error ? e.message : t('Не удалось загрузить задачи на разбор');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

// Смена продукта — тоже новый запрос: счётчики чипов считает сервер по тем же проектам.
const scopeKey = computed(() => (props.projectIds ? [...props.projectIds].sort((a, b) => a - b).join(',') : null));
watch(scopeKey, () => {
  projectFilter.value = null;
});
watch([tab, projectFilter, scopeKey], () => {
  void load();
});
// Строки прежней вкладки под новыми кнопками не показываем, пока грузится новая.
watch(tab, () => {
  items.value = [];
  checked.value = new Set();
  reasonFilter.value = '';
}, { flush: 'sync' });
watch([projectFilter, fixedProjectId], () => {
  void loadDutyLine();
  void loadAgentRuns();
});
watch([() => props.projectId, scopeKey], () => {
  if (activeRunId.value !== null) {
    activeRunId.value = null;
    writeHash('run', null);
  }
  void loadAgentRuns();
});

// --- Выбранная строка и форма «Принять» ---
const selectedId = ref<number | null>(null);
/** Без явного выбора разбирается верхняя строка — в том порядке, в каком группы показаны. */
const selected = computed<IntakeItem | null>(() =>
  shownItems.value.find((i) => i.id === selectedId.value) ?? groups.value[0]?.items[0] ?? null);

const form = ref<AcceptForm>({
  projectId: null, boardId: null, needsBoard: false, columnId: null, severity: '', area: '', assigneeId: null, reason: '',
});
const formBoards = computed(() => (form.value.projectId == null
  ? openBoards.value
  : openBoards.value.filter((b) => b.projectId === form.value.projectId)));
const formColumns = computed(() => openBoards.value.find((b) => b.id === form.value.boardId)?.columns ?? []);

function resetForm(item: IntakeItem | null): void {
  if (!item) return;
  form.value = defaultAcceptForm(item, openBoards.value, assignableIds.value, intakeBoards.value);
}
watch(() => selected.value?.id, () => resetForm(selected.value), { immediate: true });
// Доски приходят позже списка: пока форму не трогали, подставляем доску проекта.
watch(openBoards, () => {
  if (form.value.boardId == null || !openBoards.value.some((b) => b.id === form.value.boardId)) resetForm(selected.value);
});

// Проект задачи сервер при принятии не меняет: поле «Проект» лишь отбирает доски.
// Поэтому без доски в нём всегда стоит проект самой задачи — иначе форма обещала
// бы перенос, которого не будет.
function onProjectChange(): void {
  const item = selected.value;
  if (item && form.value.projectId != null && form.value.projectId !== item.projectId && formBoards.value.length === 0) {
    const name = projects.value.find((p) => p.id === form.value.projectId)?.name ?? '';
    toast.info(t('В проекте «{v0}» нет открытых досок — проект задачи не изменён', { v0: name }));
    form.value.projectId = item.projectId;
  }
  // Первую доску проекта не подставляем и здесь: единственная, прошлый выбор — или спросить.
  const { board, needsBoard } = suggestBoard(form.value.projectId, openBoards.value, intakeBoards.value);
  form.value.boardId = board?.id ?? null;
  form.value.needsBoard = needsBoard;
  form.value.columnId = backlogColumnId(board);
}
function onBoardChange(): void {
  const item = selected.value;
  const board = openBoards.value.find((b) => b.id === form.value.boardId);
  form.value.needsBoard = false;
  if (!board && item) form.value.projectId = item.projectId;
  form.value.columnId = backlogColumnId(board);
  // Выбор доски своего проекта запоминается: в следующий раз она подставится сама.
  if (board && item?.projectId != null && board.projectId === item.projectId) {
    setIntakeBoard(intakeBoardKey(item.projectId), board.id);
  }
}

/** Доска не выбрана — принимать нечего: показываем панель и ставим фокус на «Куда». */
async function askForBoard(): Promise<void> {
  await nextTick();
  const el = panelRef.value?.$el as HTMLElement | undefined;
  if (window.matchMedia?.('(max-width: 1023.98px)').matches) el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  el?.querySelector<HTMLElement>('[data-test="accept-board"]')?.focus({ preventScroll: true });
}

function select(item: IntakeItem): void {
  selectedId.value = item.id;
}

/** Уже lg панель стоит под списком: без прокрутки к ней не видно, что строка выбрана. */
const panelRef = ref<InstanceType<typeof DevIntakePanel> | InstanceType<typeof DevIntakeRejectedPanel> | null>(null);
async function selectFromRow(item: IntakeItem): Promise<void> {
  select(item);
  if (!window.matchMedia?.('(max-width: 1023.98px)').matches) return;
  await nextTick();
  const el = panelRef.value?.$el as HTMLElement | undefined;
  el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

const acceptSubmitting = ref(false);
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);

function acceptPayload(f: AcceptForm): AcceptIntakePayload {
  return {
    ...(f.boardId != null ? { boardId: f.boardId } : {}),
    ...(f.boardId != null && f.columnId != null ? { columnId: f.columnId } : {}),
    ...(f.severity ? { severity: f.severity } : {}),
    ...(f.area.trim() ? { area: f.area.trim() } : {}),
    ...(f.assigneeId != null ? { assigneeId: f.assigneeId } : {}),
    ...(f.reason.trim() ? { reason: f.reason.trim() } : {}),
  };
}

/** Принять выбранную задачу с тем, что стоит в панели. */
async function submitAccept(event?: Event): Promise<void> {
  const item = selected.value;
  if (!item || acceptSubmitting.value || tab.value === 'rejected') return;
  if (form.value.needsBoard) { await askForBoard(); return; }
  const trigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const column = formColumns.value.find((c) => c.id === form.value.columnId);
  if (form.value.boardId != null && !column) { toast.error(t('Выберите колонку доски')); return; }
  const dialog = blockerDialog.value;
  acceptSubmitting.value = true;
  try {
    // Принятие меняет поля и исполнителя ещё до переноса на доску.
    if (column && isDoneTarget(column) && !(await dialog?.ask(item.id, column.name))) return;
    if (dialog !== blockerDialog.value || item.id !== selected.value?.id || column?.id !== (form.value.columnId ?? undefined)) return;
    await api.devIntake.accept(item.id, acceptPayload(form.value));
    toast.success(t('Задача {v0} принята', { v0: keyOf(item) }));
    emit('changed');
    await load();
  } catch (e) {
    if (item.id === selected.value?.id) toast.error(e instanceof Error ? e.message : t('Не удалось принять задачу'));
  } finally {
    acceptSubmitting.value = false;
    await nextTick();
    if (trigger?.isConnected && dialog === blockerDialog.value) trigger.focus();
  }
}

/**
 * «Принять» в строке: выбрать задачу и принять с предложенными значениями панели.
 * Если доску ещё надо выбрать, ничего не отправляется — фокус уходит на «Куда».
 */
async function acceptRow(item: IntakeItem, event: Event): Promise<void> {
  if (selected.value?.id !== item.id) {
    select(item);
    await nextTick();
  }
  await submitAccept(event);
}

// --- Пачка: «Принять выбранные», «Принять все» у прогона ---
const checked = ref<Set<number>>(new Set());
function toggleChecked(id: number, on: boolean): void {
  const next = new Set(checked.value);
  if (on) next.add(id); else next.delete(id);
  checked.value = next;
}
const checkedItems = computed(() => shownItems.value.filter((i) => checked.value.has(i.id)));

async function acceptMany(list: readonly IntakeItem[]): Promise<void> {
  if (list.length === 0 || bulkBusy.value) return;
  bulkBusy.value = true;
  let done = 0;
  let skipped = 0;
  let noBoard = 0;
  const failed: string[] = [];
  try {
    for (const item of list) {
      const f = defaultAcceptForm(item, openBoards.value, assignableIds.value, intakeBoards.value);
      // Пачка не угадывает доску: без известной доски задача остаётся в разборе.
      if (f.needsBoard) { noBoard += 1; continue; }
      const column = openBoards.value.find((b) => b.id === f.boardId)?.columns.find((c) => c.id === f.columnId);
      // В «Готово» пачкой не принимаем: там нужен вопрос про блокеры по каждой задаче.
      if (column && isDoneTarget(column)) { skipped += 1; continue; }
      try {
        await api.devIntake.accept(item.id, acceptPayload(f));
        done += 1;
      } catch (e) {
        failed.push(`${keyOf(item)}: ${e instanceof Error ? e.message : t('ошибка')}`);
      }
    }
    if (done > 0) toast.success(t('Принято: {v0} {v1}', { v0: done, v1: tp(done, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }));
    if (skipped > 0) toast.info(t('Пропущено: {v0} — их доска начинается с колонки «Готово», примите по одной', { v0: skipped }));
    if (noBoard > 0) {
      toast.info(t('Пропущено: {v0} — не выбрана доска. Откройте задачу и укажите «Куда»: для проекта выбор запомнится', { v0: noBoard }));
    }
    if (failed.length > 0) toast.error(t('Не удалось принять {v0}: {v1}', { v0: failed.length, v1: failed.slice(0, 3).join('; ') }));
    checked.value = new Set();
    if (done > 0) emit('changed');
    await load();
  } finally {
    bulkBusy.value = false;
  }
}

// --- Окно «Отложить» ---
const snoozeTarget = ref<IntakeItem | null>(null);
/** Клавиша S откладывает «на 2 недели»: дата подставлена, остаётся подтвердить. */
const snoozePreset = ref(false);
function openSnoozeModal(item: IntakeItem, preset = false): void {
  snoozeTarget.value = item;
  snoozePreset.value = preset;
}
async function onSnoozed(): Promise<void> {
  snoozeTarget.value = null;
  await load();
}

// --- Отклонить и вернуть ---
async function reloadChanged(): Promise<void> {
  emit('changed');
  await load();
}
const rejecting = useIntakeReject({ keyOf, changed: reloadChanged });
const { target: rejectTarget, rest: rejectRest, wholeRun: rejectWholeRun, check: rejectCheck, permitted: rejectPermitted,
  deniedCount: rejectDenied, submitting: rejectSubmitting } = rejecting;
function openRejectModal(item: IntakeItem): void {
  rejecting.open(item, tab.value === 'open' ? runMates(groups.value, item.id) : []);
}
function openRejectRun(group: IntakeGroup): void {
  const [first, ...mates] = group.items;
  if (first) rejecting.open(first, mates, true);
}

const { restoring, restore } = useIntakeRestore({ keyOf, changed: reloadChanged });
/** Открытый «Отчёт по агенту». */
const reportAgent = ref<{ id: number; name: string } | null>(null);
function openReport(group: IntakeGroup): void {
  if (group.agentId != null) reportAgent.value = { id: group.agentId, name: group.items[0]?.authorName ?? t('Агент') };
}

// --- Модалка «Склеить дубль» + быстрая склейка в один клик ---
const mergeTarget = ref<IntakeItem | null>(null);
const mergeSubmitting = ref(false);

function openMergeModal(item: IntakeItem): void {
  mergeTarget.value = item;
}

async function performMerge(sourceId: number, targetId: number, reason?: string): Promise<void> {
  busyId.value = sourceId;
  mergeSubmitting.value = true;
  try {
    const res = await api.devIntake.mergeDuplicate(sourceId, targetId, reason);
    const parts: string[] = [];
    if (res.transferredAttachments > 0) parts.push(t('вложений: {v0}', { v0: res.transferredAttachments }));
    if (res.transferredWatchers > 0) parts.push(t('наблюдателей: {v0}', { v0: res.transferredWatchers }));
    const suffix = parts.length ? t(' (перенесено — {v0})', { v0: parts.join(', ') }) : '';
    toast.success(t('Задача {v0} склеена с {v1}{v2}', { v0: keyById(sourceId), v1: keyById(targetId), v2: suffix }));
    mergeTarget.value = null;
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось склеить дубль'));
  } finally {
    busyId.value = null;
    mergeSubmitting.value = false;
  }
}

// --- Подсказки дублей: «похоже на соседа по входящим» или «уже есть в ERP» ---
const openIds = computed(() => new Set(openItems.value.map((i) => i.id)));

/** Ключ задачи для показа — один вид во всём «Разборе» (GitLab #402). */
function keyOf(task: { id: number; projectId: number | null }): string {
  return taskKey(task.id, task.projectId != null ? projectKeys.value.get(task.projectId) : null);
}
/** То же по номеру: проект ищем среди входящих и их подсказок; неизвестный — общая приставка. */
function keyById(id: number): string {
  for (const item of items.value) {
    const found = item.id === id ? item : item.duplicateHints.find((h) => h.id === id);
    if (found) return keyOf(found);
  }
  return taskKey(id);
}
function panelHints(item: IntakeItem): PanelHint[] {
  return item.duplicateHints.map((hint) => {
    const plan = mergePlan(item, hint, openItems.value);
    const key = (id: number): string => keyOf(id === item.id ? item : hint);
    return { hint, key: keyOf(hint), ...plan, sourceKey: key(plan.sourceId), targetKey: key(plan.targetId) };
  });
}
const selectedHints = computed(() => (selected.value ? panelHints(selected.value) : []));

function quickMerge(item: IntakeItem, hint: IntakeDuplicateHint): Promise<void> {
  const plan = mergePlan(item, hint, openItems.value);
  return performMerge(plan.sourceId, plan.targetId);
}

// --- Правила разбора: дежурные по кругу ---
const dutyOpen = ref(false);
watch(dutyOpen, (isOpen) => {
  if (!isOpen) void loadDutyLine();
});

// --- Клавиши A / S / D / X для выбранной задачи ---
function onKeydown(e: KeyboardEvent): void {
  if (activeRunId.value != null) return;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const item = selected.value;
  if (!item || tab.value === 'rejected' || busyId.value != null || bulkBusy.value) return;
  const el = e.target instanceof HTMLElement ? e.target : null;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
  // Список выбора: закрытый ищет пункт по первой букве, открытый — листает.
  if (el?.closest('[role="combobox"], [role="listbox"]')) return;
  // Поверх экрана открыто окно, карточка задачи или меню — клавиши принадлежат им.
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
  if (e.code === 'KeyA') void submitAccept();
  else if (e.code === 'KeyS') openSnoozeModal(item, true);
  else if (e.code === 'KeyD') openMergeModal(item);
  else if (e.code === 'KeyX') openRejectModal(item);
  else return;
  e.preventDefault();
}

onMounted(() => {
  void load();
  void loadDutyLine();
  void loadAgentRuns();
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('popstate', syncRunFromHash);
  window.addEventListener('hashchange', syncRunFromHash);
  window.addEventListener('avateam:navigation', syncRunFromHash);
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown);
  window.removeEventListener('popstate', syncRunFromHash);
  window.removeEventListener('hashchange', syncRunFromHash);
  window.removeEventListener('avateam:navigation', syncRunFromHash);
});
</script>

<template>
  <DevAgentRunView
    v-if="activeRunId !== null"
    :run-id="activeRunId"
    :boards="boards"
    @back="closeAgentRun"
    @open-record="(id) => emit('open-record', id)"
    @open-run="openAgentRun"
    @open-settings="(pid) => emit('open-settings', pid)"
    @changed="reloadChanged(); loadAgentRuns()"
  />
  <!-- Уже lg экран прокручивается целиком: шапка, чипы, список в полную высоту, потом панель.
       С lg — две колонки, каждая прокручивается сама. -->
  <!-- Во всю ширину окна, как остальные экраны раздела: на широком растёт и панель справа. -->
  <div v-else class="flex min-h-0 w-full flex-1 flex-col gap-4 max-lg:overflow-y-auto lg:flex-row lg:gap-6">
    <div class="flex min-w-0 flex-col gap-4 max-lg:shrink-0 lg:min-h-0 lg:flex-1">
      <!-- Заголовок: что ждёт разбора, правила, пачка -->
      <div class="flex flex-wrap items-start justify-between gap-3 xl:flex-nowrap">
        <div class="min-w-0 flex-1 basis-64">
          <div class="flex items-center gap-1.5">
            <h2 class="text-2xl font-semibold text-foreground">{{ tab === 'rejected' ? t('Отклонённые') : t('Разбор') }}</h2>
            <DevTermHint v-if="tab !== 'rejected'" term="intake" />
          </div>
          <p class="mt-1 text-sm text-muted-foreground" data-test="intake-subtitle">{{ subtitle }}</p>
        </div>
        <div class="flex max-w-full flex-wrap items-center gap-2 lg:shrink-0">
          <DevSelect
            v-if="fixedProjectId === null && projects.length > 0"
            v-model="projectFilter"
            :aria-label="t('Фильтр по проекту')"
            data-test="intake-project-filter"
            class="w-auto max-w-56"
            :options="projectOptions"
          />
          <DevSelect
            v-if="tab === 'rejected'"
            v-model="reasonFilter"
            :aria-label="t('Отбор по причине')"
            data-test="intake-reason-filter"
            class="w-auto max-w-64"
            :options="reasonChoices"
          />
          <Button type="button" size="sm" variant="ghost" data-test="intake-duty-btn" :title="t('Правила разбора')" @click="dutyOpen = true">
            <ListFilter /> <span :class="tab === 'rejected' ? 'sr-only' : ''">{{ t('Правила разбора') }}</span>
          </Button>
          <Button
            v-if="tab === 'rejected'"
            type="button"
            variant="default"
            size="sm"
            data-test="intake-restore-checked"
            :disabled="checkedItems.length === 0 || restoring"
            @click="restore(checkedItems)"
          >
            <Undo2 /> {{ t('Вернуть выбранные') }}<template v-if="checkedItems.length > 0"> · {{ checkedItems.length }}</template>
          </Button>
          <Button
            v-else
            type="button"
            variant="default"
            size="sm"
            data-test="intake-accept-checked"
            :disabled="checkedItems.length === 0 || bulkBusy"
            @click="acceptMany(checkedItems)"
          >
            <Check /> {{ t('Принять выбранные') }}<template v-if="checkedItems.length > 0"> · {{ checkedItems.length }}</template>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            class="disabled:pointer-events-auto"
            :aria-label="t('Обновить список')"
            :title="t('Обновить')"
            :disabled="loading"
            @click="load"
          >
            <RefreshCw :class="loading ? 'animate-spin' : ''" />
          </Button>
        </div>
      </div>

      <!-- Фильтры -->
      <div class="flex flex-wrap items-center gap-2" :class="PHONE_ROW" role="group" :aria-label="t('Фильтр разбора')">
        <Button
          v-for="chip in chips"
          :key="chip.key"
          type="button"
          variant="outline"
          size="xs"
          :selected="filter === chip.key"
          :data-test="`intake-filter-${chip.key}`"
          :aria-pressed="filter === chip.key"
          class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-sm font-normal"
          @click="filter = chip.key"
        >
          {{ chip.label }} · {{ chip.count }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          :selected="onlyWaitingTickets"
          data-test="intake-filter-waiting-tickets"
          :aria-pressed="onlyWaitingTickets"
          class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-sm font-normal"
          :class="onlyWaitingTickets
            ? 'enabled:data-[selected=true]:border-status-warning-border enabled:data-[selected=true]:bg-status-warning-bg enabled:data-[selected=true]:text-status-warning-fg enabled:aria-[pressed=true]:border-status-warning-border enabled:aria-[pressed=true]:bg-status-warning-bg enabled:aria-[pressed=true]:text-status-warning-fg'
            : ''"
          @click="onlyWaitingTickets = !onlyWaitingTickets"
        > {{ t('Ждут клиенты ·') }} {{ waitingClientsCount }}
        </Button>
      </div>

      <!-- Последние прогоны агентов (GitLab #382) -->
      <div
        v-if="agentRuns.length > 0"
        class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card/60 px-3 py-2 text-xs"
        data-test="intake-agent-runs-strip"
      >
        <span class="inline-flex items-center gap-1 font-medium text-muted-foreground">
          <Bot class="size-3.5 text-purple-600 dark:text-purple-400" aria-hidden="true" /> {{ t('Прогоны агентов:') }} </span>
        <Button
          v-for="r in agentRuns.slice(0, 6)"
          :key="r.id"
          type="button"
          variant="outline"
          size="xs"
          :data-test="`intake-open-run-${r.id}`"
          class="h-auto gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-normal shadow-none"
          @click="openAgentRun(r.id)"
        >
          <span class="max-w-44 truncate font-medium">{{ r.title }}</span>
          <span class="tabular-nums text-muted-foreground">
            {{ r.counts.pending > 0 ? t('ждут {v0} из {v1}', { v0: r.counts.pending, v1: r.counts.total }) : `${r.counts.accepted}/${r.counts.total}` }}
          </span>
        </Button>
      </div>

      <div
        v-if="error"
        role="alert"
        class="flex items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
      >
        <span class="min-w-0 flex-1">{{ error }}</span>
        <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
      </div>

      <div v-if="loading && items.length === 0" class="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ tab === 'rejected' ? t('Загружаем отклонённые задачи…') : t('Загружаем задачи на разбор…') }}
      </div>

      <div
        v-else-if="shownItems.length === 0 && !error"
        class="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground"
      >
        <Inbox class="size-8 opacity-40" />
        <p v-if="filter === 'all'">{{ t('Всё разобрано — новых задач нет.') }}</p>
        <p v-else-if="filter === 'snoozed'">{{ t('Отложенных задач нет.') }}</p>
        <template v-else-if="filter === 'rejected'">
          <p class="font-medium text-foreground">{{ t('Отклонённых задач нет') }}</p>
          <p>{{ t('Здесь появятся задачи, которые отклонили в «Разборе», — с причиной и кнопкой «Вернуть».') }}</p>
        </template>
        <p v-else>{{ t('Под этот фильтр ничего не подходит.') }}</p>
      </div>

      <!-- Строки -->
      <div v-else-if="shownItems.length > 0" class="rounded-lg border border-border bg-card lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
        <template v-for="group in groups" :key="group.key">
          <div
            v-if="group.title"
            class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2"
            :data-test="`intake-group-${group.kind}`"
          >
            <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ group.title }}</span>
            <span v-if="group.kind === 'run'" class="flex flex-wrap items-center gap-2">
              <span v-if="group.acceptedPct != null" class="text-xs text-muted-foreground"> {{ t('у этого агента принимают') }} {{ group.acceptedPct }} {{ t('% задач') }} </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-test="intake-run-accept"
                :disabled="bulkBusy"
                @click="acceptMany(group.items)"
              > {{ t('Принять все') }} </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-test="intake-run-reject"
                :disabled="bulkBusy"
                @click="openRejectRun(group)"
              > {{ t('Отклонить все') }} </Button>
            </span>
            <span v-else-if="group.kind === 'agent' && group.agentId != null" class="flex flex-wrap items-center gap-x-2">
              <span class="text-xs text-muted-foreground">{{ agentSummary(agentStats[group.agentId]) }}</span>
              <Button type="button" size="sm" variant="ghost" data-test="intake-agent-restore" :disabled="restoring" @click="restore(group.items)"> {{ t('Вернуть все') }} </Button>
              <Button type="button" size="sm" variant="ghost" data-test="intake-agent-report-btn" @click="openReport(group)">{{ t('Отчёт по агенту') }}</Button>
            </span>
          </div>

          <template v-if="tab === 'rejected'">
            <DevIntakeRejectedRow
              v-for="item in group.items"
              :key="item.id"
              :item="item"
              :task-key="keyOf(item)"
              :selected="selected?.id === item.id"
              :checked="checked.has(item.id)"
              :busy="restoring"
              @select="selectFromRow(item)"
              @toggle="(on) => toggleChecked(item.id, on)"
              @open-record="(id) => emit('open-record', id)"
              @restore="restore([item])"
            />
          </template>
          <template v-else>
            <DevIntakeRow
              v-for="item in group.items"
              :key="item.id"
              :item="item"
              :task-key="keyOf(item)"
              :selected="selected?.id === item.id"
              :checked="checked.has(item.id)"
              :hint-in-inbox="item.duplicateHints[0] != null && openIds.has(item.duplicateHints[0].id)"
              :hint-key="item.duplicateHints[0] ? keyOf(item.duplicateHints[0]) : null"
              :busy="busyId != null || bulkBusy"
              :accepting="acceptSubmitting"
              @select="selectFromRow(item)"
              @toggle="(on) => toggleChecked(item.id, on)"
              @open-record="(id) => emit('open-record', id)"
              @accept="(event) => acceptRow(item, event)"
              @snooze="openSnoozeModal(item)"
              @reject="openRejectModal(item)"
              @quick-merge="quickMerge(item, item.duplicateHints[0]!)"
            />
          </template>
        </template>
      </div>

      <p v-if="tab === 'rejected'" class="text-xs text-muted-foreground" data-test="intake-rejected-footer">
        <template v-if="items.length >= LIST_LIMIT">{{ t('Показаны последние') }} {{ LIST_LIMIT }}. </template>{{ t('Отклонённые задачи хранятся бессрочно. Из ERP ничего не удаляется.') }} </p>
      <p v-else class="text-xs text-muted-foreground"> {{ t('Сюда попадают задачи из GitLab и задачи разработки, которым ещё не назначили серьёзность, компонент или исполнителя и которые не стоят на доске. Принятая задача уходит в бэклог доски.') }} </p>
    </div>

    <!-- Разбор выбранной задачи -->
    <DevIntakeRejectedPanel
      v-if="selected && tab === 'rejected'"
      ref="panelRef"
      class="max-lg:shrink-0 max-lg:overflow-visible lg:w-[420px] lg:shrink-0 min-[2200px]:w-[560px]"
      :item="selected"
      :task-key="keyOf(selected)"
      :gitlab="gitlab"
      :me-id="meId"
      :busy="restoring"
      @open-record="(id) => emit('open-record', id)"
      @restore="restore([selected])"
    />
    <DevIntakePanel
      v-else-if="selected"
      ref="panelRef"
      v-model:form="form"
      class="max-lg:shrink-0 max-lg:overflow-visible lg:w-[420px] lg:shrink-0 min-[2200px]:w-[560px]"
      :item="selected"
      :tab="tab"
      :projects="projects"
      :boards="formBoards"
      :all-boards="openBoards"
      :columns="formColumns"
      :assignees="assignees"
      :hints="selectedHints"
      :busy="busyId === selected.id || bulkBusy"
      :accepting="acceptSubmitting"
      @open-record="(id) => emit('open-record', id)"
      @accept="submitAccept"
      @quick-merge="(h) => performMerge(h.sourceId, h.targetId)"
      @merge="openMergeModal(selected)"
      @snooze="openSnoozeModal(selected)"
      @reject="openRejectModal(selected)"
      @project-change="onProjectChange"
      @board-change="onBoardChange"
    />

    <!-- Вопрос про блокеры перед принятием в «Готово» -->
    <DevBlockedMoveDialog ref="blockerDialog" :key="`${selected?.id}:${form.boardId}:${form.columnId}`" />

    <DevIntakeSnoozeDialog
      :item="snoozeTarget"
      :task-key="snoozeTarget ? keyOf(snoozeTarget) : ''"
      :preset="snoozePreset"
      @close="snoozeTarget = null"
      @done="onSnoozed"
    />

    <DevIntakeRejectDialog
      :item="rejectTarget"
      :task-key="rejectTarget ? keyOf(rejectTarget) : ''"
      :rest="rejectRest"
      :whole-run="rejectWholeRun"
      :check="rejectCheck"
      :permitted-count="rejectPermitted.length"
      :denied-count="rejectDenied"
      :gitlab="gitlab"
      :me-id="meId"
      :submitting="rejectSubmitting"
      @close="rejecting.close"
      @recheck="rejecting.runCheck"
      @submit="rejecting.submit"
    />

    <DevIntakeAgentReport
      :open="reportAgent != null"
      :name="reportAgent?.name ?? ''"
      :stat="reportAgent ? agentStats[reportAgent.id] : undefined"
      @close="reportAgent = null"
    />

    <DevIntakeMergeDialog
      :item="mergeTarget"
      :key-of="keyOf"
      :submitting="mergeSubmitting"
      @update:open="(v) => { if (!v) mergeTarget = null; }"
      @submit="(targetId, reason) => mergeTarget && performMerge(mergeTarget.id, targetId, reason)"
    />

    <!-- Модалка «Дежурные по кругу» -->
    <DevIntakeDutyDialog
      :open="dutyOpen"
      :project-id="projectFilter"
      :users="users"
      @update:open="(v) => { dutyOpen = v; }"
    />
  </div>
</template>
