<script setup lang="ts">
import { inScope, productStrip, restoreProductScope, scopeProjectIds, scopeProjectsOf, type ProductScope, type ScopeProject } from './product-scope';
import {
  activeTopItem, boardOfProject, boardsToAskSprints, DEV_PROJECT_KEY, navLevel, projectForLink, projectHash, projectNav,
  screenAfterSwitch, screenWithProject, teamHasSprints, topNav,
} from './dev-nav';
import DevNavTabs from './DevNavTabs.vue';
import DevGlossaryDialog from './DevGlossaryDialog.vue';
import { openGlossary } from './dev-glossary';
import DevProductStrip from './DevProductStrip.vue';
import DevProjectSwitcher from './DevProjectSwitcher.vue';
import DevSelect from './DevSelect.vue';
import DevSidebarRail from './DevSidebarRail.vue';
import { confirmAction } from '@/lib/action-help';
import { openConfirmDialog, openPromptDialog } from '@/lib/confirm-dialog';
// Доска разработки: колонки с карточками, перенос мышью.
//
// Перенос карточки в колонку не просто двигает плитку: первичное размещение
// проецируется в статус записи, и задача остаётся видна остальной ERP такой
// же, как её видит разработчик. Поэтому колонку с проекцией статуса помечаем
// в подписи — чтобы перенос не выглядел безобидной перекладкой.
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type Board, type BoardCard, type BoardSprint, type BoardSummary, type BoardResult, type BoardStatusTransitions, type DevSavedView, type DevSavedViewFilters, type SprintFacts } from '../api';
import { allowedColumnsForCard, evaluateColumnDrop, FORBIDDEN_TRANSITION_HINT, type ColumnDropCheck } from './board-transitions';
import { estimatePickerOptions, estimateScaleOf, estimateTooltip, formatEstimate, parseEstimate, type EstimateScale } from './estimate-scale';
import { taskScopeKey, taskScopeParams } from '../tasks/task-view-scope';
import { toast } from '@/components/ui/sonner';
import { AlertTriangle, BookOpen, CalendarRange, ChevronDown, ChevronRight, Loader2, Plus, CalendarClock, RefreshCw, X, Lock, CheckCircle2, Circle, MoreHorizontal, PanelLeft, Search, Pencil, Target } from '@/components/icons';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import DevBoardCreate from './DevBoardCreate.vue';
import DevProjectDialog from './DevProjectDialog.vue';
import DevBoardSettings from './DevBoardSettings.vue';
import DevDisciplineTransferModal from './DevDisciplineTransferModal.vue';
import DevBoardAutomation from './DevBoardAutomation.vue';
import DevBoardSavedViews from './DevBoardSavedViews.vue';
import DevSavedViewsMenu from './DevSavedViewsMenu.vue';
import DevBoardSprintsBar from './DevBoardSprintsBar.vue';
import DevBoardAssigneeFilter from './DevBoardAssigneeFilter.vue';
import DevBoardDisplayMenu from './DevBoardDisplayMenu.vue';
import DevSprintHeader from './DevSprintHeader.vue';
import DevSprintFilters from './DevSprintFilters.vue';
import DevSprintPicker, { type SprintSelection } from './DevSprintPicker.vue';
import DevSprintDialog, { type SprintForm } from './DevSprintDialog.vue';
import {
  columnMeaning, lateBadgeTooltip, matchesPick, pickChips, sprintOfBoard, sprintOfList, sprintTotals, type PickContext, type SprintInfo, type SprintPick,
} from './sprint-view';
import DevBoardLegend from './DevBoardLegend.vue';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from './DevReturnReasonDialog.vue';
import { normalizeBoardViewFilters, type BoardViewFilters } from '../api/views';
import {
  disciplineLabel, severityLabel, TASK_DISCIPLINE_OPTIONS, TASK_SEVERITY_OPTIONS, type TaskDiscipline, type TaskSeverity, CARRY_WARN_FROM,
} from '@avateam/shared';
import DevAddCard from './DevAddCard.vue';
import DevSprintPanel from './DevSprintPanel.vue';
import DevVelocity from './DevVelocity.vue';
import DevSprintClose from './DevSprintClose.vue';
import { missedHint, missedText } from './sprint-close-plan';
import DevReleaseCloseDialog from './DevReleaseCloseDialog.vue';
import DevExportMenu from './DevExportMenu.vue';
import DevReports from './DevReports.vue';
import DevProjects from './DevProjects.vue';
import DevProjectsScreen from './DevProjectsScreen.vue';
import DevMyWork from './DevMyWork.vue';
import DevIntakeView from './DevIntakeView.vue';
import DevWiki from './DevWiki.vue';
import DevQuickCard from './DevQuickCard.vue';
import { GIT_FILTERS, gitBadges, matchesGitFilter, rememberBoardKeys, toneClass, type GitFilter } from './board-git';
import { pickerPeople, type Person } from '../lib/people';
import { COLUMN_COLORS, priorityFill, overdueDays, isDueOverdue } from './board-colors';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import { PHONE_ROW } from './phone-row';
import { useNavCounts } from './nav-counts';
import PriorityMark from './PriorityMark.vue';
import { slaTone, type DevTone } from './dev-tones';
// Цвет тега берём из справочника, с прежней раскладкой по имени как запасной.
import { tagStyle, loadTags } from '../tags';
import { useDisplaySettings } from './board-display';
import {
  ARCHIVE_GROUP, groupAfterArchive, groupBoardsByProject, mayCreateBoardIn, mayManageBoards, NO_PROJECT,
  openBoardsOf, resolveActiveGroup, type BoardGroup } from './board-groups';
import { currentUser } from '../auth';
import {
  DEV_SCREEN_KEY, devScreenHash, parseLinkId, parseDevScreen, pickStartBoard,
  type DevScreen, type StartChoice,
} from './board-start';
import { closingView, type ClosingView } from './board-closing';
import {
  boardCounts, boardNumberTitle, cardsInColumn, collectCardMetaOptions,
  crossProjectBlockersOf, formatBlockedBadgeLabel, formatBlockedBadgeTitle,
  formatCrossProjectBlockerLabel, formatCrossProjectBlockerTitle,
  matchesBlockerFilter, matchesCardMetaFilters,
  boardCardKey, isDoneTarget, openCardCount, severityBadgeClass, DISCIPLINE_BADGE_CLASS, NO_DISCIPLINE,
  type BlockerFilter,
} from './board-cards';
import { closedInOpenColumn, closedStatusBadge, isClosedCard } from './board-closed';
import {
  evaluateSeveritySlaRisk,
  slaRiskTooltip,
  type SeveritySlaRiskResult,
} from './severity-sla';
import { COLUMN_STAGES, columnStageMismatch, parseWipLimit } from './board-columns';
import { SETTINGS_SECTION_KEY, type SettingsSection } from './project-settings';
import { RELEASE_KEY, RELEASES_VIEW_KEY } from './release-list';
import { VERSION_ID_KEY, VERSION_PRODUCT_KEY } from './product-versions';
import { asyncScreen } from './async-screen';
import { columnForStatus, consentHelp, moveWithReopenConsent } from './closed-placement';
import { completeStep, uncompleteStep } from './card-completion';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from '../records/open-children-consent';
import { withReturnReasonPrompt } from '../records/return-reason-prompt';
import {
  BOARD_REFRESH_MIN_GAP_MS, BOARD_REFRESH_MS, boardNeedsSummary, boardPolls, createRefreshGuard, createRefreshThrottle,
} from './board-refresh';
import { useVisiblePolling } from '../composables/useVisiblePolling';
import { boardsInPersonalOrder, moveInOrder, projectKey, projectsInPersonalOrder } from './board-prefs';
import {
  boardOrder, devSidebarOpen, favProjects, lastProject, migrateLegacyNames, projectOrder, setBoardOrder, setDevSidebarOpen, setLastProject,
} from './board-prefs-store';
import DevBoardList from './DevBoardList.vue';
import DevMilestones from './DevMilestones.vue';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Phone, Users2, Settings, SlidersHorizontal, LayoutGrid, List, ListFilter, Flag, Star, Archive, Check, Bot, Zap, SearchX, GlassIcon } from '@/components/icons';
import { readHash, writeHash, writeHashKeys } from '../records/view-hash';
import TaskScopePicker from '../tasks/TaskScopePicker.vue';
import { t, intlLocale, tp } from '@/i18n';

const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

/*
 * Сигнал «запись поменялась в карточке».
 *
 * Доска держит свой список карточек и о правках в панели не знала: сменил
 * приоритет — цвет полосы на доске оставался прежним, пока человек не нажмёт
 * «Обновить». Родитель поднимает счётчик при каждой правке, доска
 * перечитывает карточки.
 */
const props = defineProps<{
  changedAt?: number;
  /** «Открой статью вики» из «Поиска везде»: id и метка времени запроса. */
  wikiOpen?: { id: number; at: number } | null;
}>();

const boards = ref<Board[]>([]);
/** Группы досок по проектам — раскладка вынесена в board-groups.ts и покрыта тестами. */
const boardGroups = computed(() => groupBoardsByProject(boards.value));
const activeBoardId = ref<number | null>(null);
const cards = ref<BoardCard[]>([]);
const loading = ref(true);
const cardsLoading = ref(false);
const error = ref('');
/**
 * Карточки какой доски сейчас в cards и не упала ли их загрузка.
 *
 * Было (аудит QA 16.10.2026, M9): пока карточки ехали и после ошибки каждая
 * колонка писала «пусто» — человек читал это как «задачи пропали». Стало:
 * «пусто» только когда карточки этой доски действительно получены; пока
 * едут — «Загружаем…», упали — полоса с «Повторить».
 */
const cardsBoardId = ref<number | null>(null);
const cardsError = ref('');
const cardsState = computed<'loading' | 'error' | 'ready'>(() => {
  if (activeBoardId.value !== null && cardsBoardId.value === activeBoardId.value) return 'ready';
  return cardsError.value ? 'error' : 'loading';
});
let boardsGeneration = 0;
let cardsGeneration = 0;
let summaryGeneration = 0;
const dragCardId = ref<number | null>(null);
const dragOverColumn = ref<number | null>(null);
const boardTransitions = ref<BoardStatusTransitions | null>(null);
const pendingTransition = ref<{
  cardId: number;
  cardTitle: string;
  columnId: number;
  columnName: string;
  rank: number;
} | null>(null);
const transitionComment = ref('');
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const createOpen = ref(false);
const projectCreateOpen = ref(false);
const projectVisibilityOpen = ref(false);
const visibilityProjectId = ref<number | null>(null);
const editingColumn = ref<number | null>(null);
const columnName = ref('');
const summary = ref<BoardSummary | null>(null);
const editingEstimate = ref<number | null>(null);
const estimateInput = ref('');
const results = ref<BoardResult[]>([]);
const closeOpen = ref(false);
const releaseCloseOpen = ref(false);
const boardSettingsOpen = ref(false);
/** Диалог «Автоматизация»: правила, двигающие карточки сами (жучок №75). */
const automationOpen = ref(false);

/** После правки настроек доски перечитываем список — имя/сроки/цель уже в шапке. */
async function onBoardUpdated(): Promise<void> {
  await loadBoards();
}

/** Правка из «Настроек проекта»: открытую в разделе доску тоже перечитываем, если переехали карточки. */
async function onSettingsChanged(cardsMoved: boolean): Promise<void> {
  await loadBoards();
  if (cardsMoved) await loadCards();
}

/**
 * Доску удалили — выбранной больше нет, список перечитываем и снимаем выбор.
 * Номер удалённой доски убираем и из адреса: иначе выбор при перечитке принял
 * бы его за ссылку и показал «Доска не найдена» вместо рабочей доски.
 */
async function onBoardDeleted(boardId: number): Promise<void> {
  if (activeBoardId.value === boardId) {
    activeBoardId.value = null;
    writeHash('board', null);
  }
  await loadBoards();
}
const SPRINT_OPEN_KEY = 'avateam.dev.sprint-open';
const sprintOpen = ref(localStorage.getItem(SPRINT_OPEN_KEY) === '1');
function toggleSprint(): void {
  sprintOpen.value = !sprintOpen.value;
  localStorage.setItem(SPRINT_OPEN_KEY, sprintOpen.value ? '1' : '0');
}
// Левая панель проектов и досок: по умолчанию раскрыта на широком экране,
// явное сворачивание/раскрытие хранится в localStorage и UiPrefs.devSidebarOpen.
// На телефоне панель закрывает собой экран, поэтому там она открывается только на время
// выбора и настройку монитора не меняет.
const narrow = ref(window.innerWidth < 768);
const asideOnPhone = ref(false);
const onNarrowChange = (): void => { narrow.value = window.innerWidth < 768; };
onMounted(() => window.addEventListener('resize', onNarrowChange));
onBeforeUnmount(() => window.removeEventListener('resize', onNarrowChange));
const asideOpen = computed<boolean>({
  get: () => (narrow.value ? asideOnPhone.value : devSidebarOpen.value ?? true),
  set: (open) => { if (narrow.value) asideOnPhone.value = open; else setDevSidebarOpen(open); },
});
const DevBacklogView = defineAsyncComponent(() => import('./DevBacklogView.vue'));
const DevOverview = defineAsyncComponent(() => import('./DevOverview.vue'));
const DevCodeView = defineAsyncComponent(() => import('./DevCodeView.vue'));
const DevPeopleView = defineAsyncComponent(() => import('./DevPeopleView.vue'));
const DevProjectSettings = defineAsyncComponent(() => import('./DevProjectSettings.vue'));
const DevReleasesScreen = asyncScreen(() => import('./DevReleasesScreen.vue'), t('Загружаем релизы…'));
const DevIdeasView = asyncScreen(() => import('./DevIdeasView.vue'), t('Загружаем замыслы…'));
const DevQaQueueView = asyncScreen(() => import('./DevQaQueueView.vue'), t('Загружаем очередь проверки…'));

// Deep-link на вики-статью: #view=dev&wiki=<id> («поделиться статьёй», №9).
const wikiLinkId = parseLinkId(readHash('wiki'));

/**
 * Вкладка раздела — из адреса (#screen=reports), «Доска» по умолчанию.
 *
 * Было (GitLab #145): вкладка жила только в памяти экрана — ссылкой на
 * «Отчёты» нельзя было поделиться, а набранный руками #view=dev оставлял
 * человека на прежней вкладке. Правила — в board-start.ts.
 */
/**
 * Проект экрана — из адреса (#project=<id>); null — «все проекты» или общий
 * экран над проектами. На доске главнее сама доска: она знает свой проект, и
 * ссылка #board=<id> остаётся короткой, какой была.
 */
const linkScreen = parseDevScreen(readHash(DEV_SCREEN_KEY), wikiLinkId != null);
const projectCtx = ref<number | null>(projectForLink(linkScreen, parseLinkId(readHash(DEV_PROJECT_KEY)), lastProject.value));
const screen = ref<DevScreen>(
  screenWithProject(linkScreen, projectCtx.value),
);

/** Какую статью показать вики прямо сейчас: из ссылки при входе или из поиска. */
const wikiPageId = ref<number | null>(screen.value === 'wiki' ? wikiLinkId : null);
/** Фильтр по релизу на экране «Проверка» (GitLab #429). */
const qaReleaseId = ref<number | null>(screen.value === 'qa' ? parseLinkId(readHash('qaRelease')) : null);

/**
 * Записать в адрес экран и проект одним шагом.
 *
 * Переход по щелчку — новый шаг истории (push), чтобы «Назад» возвращал на
 * прежний экран, а не выбрасывал из раздела. Остальное правит текущий шаг.
 * Ушли из вики — её статья уходит из адреса: иначе F5 снова уводил в вики,
 * хотя человек смотрел доску (жучок №47).
 */
function writeNavHash(push = false, more: Record<string, string | null> = {}): void {
  writeHashKeys({
    [DEV_SCREEN_KEY]: devScreenHash(screen.value),
    [DEV_PROJECT_KEY]: projectHash(screen.value, projectCtx.value, activeBoardId.value !== null),
    ...(screen.value === 'board' ? {} : { board: null }),
    ...(screen.value === 'wiki' ? {} : { wiki: null }),
    ...(screen.value === 'settings' ? {} : { [SETTINGS_SECTION_KEY]: null }),
    ...(screen.value === 'qa' ? {} : { qaRelease: null }),
    // Другой экран или другой проект — прежние релиз, версия и прогон агента в адресе уже ни при чём.
    [RELEASE_KEY]: null, [RELEASES_VIEW_KEY]: null, [VERSION_PRODUCT_KEY]: null, [VERSION_ID_KEY]: null, run: null,
    ...more,
  }, { push });
}
watch(screen, (s) => {
  if (s !== 'wiki') wikiPageId.value = null;
  if (s !== 'qa') qaReleaseId.value = null;
});
// Подставили последний проект — называем его в адресе: ссылкой можно поделиться.
onMounted(() => { if (readHash(DEV_PROJECT_KEY) === null && projectCtx.value !== null && screen.value !== 'board') writeNavHash(); });
watch(() => props.wikiOpen, (req) => {
  if (!req) return;
  screen.value = 'wiki';
  wikiPageId.value = req.id;
  writeNavHash();
}, { immediate: true });

// Ширина столбика досок настраивается перетаскиванием правой кромки и
// запоминается в браузере. Раньше так тянулся столбик проектов; он переехал в
// переключатель проекта, а ключ новый: ширина того столбика этому не подходит.
const BOARDS_WIDTH_KEY = 'avateam.dev.boards-width';
const BOARDS_WIDTH_MIN = 180;
const BOARDS_WIDTH_MAX = 480;
const BOARDS_WIDTH_DEFAULT = 256; // прежний фиксированный w-64
const boardsWidth = ref<number>((() => {
  const n = Number(localStorage.getItem(BOARDS_WIDTH_KEY));
  return Number.isFinite(n) && n >= BOARDS_WIDTH_MIN && n <= BOARDS_WIDTH_MAX ? n : BOARDS_WIDTH_DEFAULT;
})());

/** Ресайз столбика досок: ширина меняется на дельту движения от точки захвата. */
function startBoardsResize(e: PointerEvent): void {
  e.preventDefault();
  const startX = e.clientX;
  const startWidth = boardsWidth.value;
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'col-resize';
  const move = (ev: PointerEvent): void => {
    boardsWidth.value = Math.min(BOARDS_WIDTH_MAX, Math.max(BOARDS_WIDTH_MIN, startWidth + (ev.clientX - startX)));
  };
  const up = (): void => {
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    localStorage.setItem(BOARDS_WIDTH_KEY, String(boardsWidth.value));
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

/** Клавиатурный шаг изменения ширины панели проектов и досок (←/→/Home/End). */
function stepBoardsResize(delta: number): void {
  boardsWidth.value = Math.min(BOARDS_WIDTH_MAX, Math.max(BOARDS_WIDTH_MIN, boardsWidth.value + delta));
  localStorage.setItem(BOARDS_WIDTH_KEY, String(boardsWidth.value));
}
// Чьи доски показывает столбик: обычно проекта открытой доски, но «Архив» и
// только что созданный проект выбирают явно.
const pickedGroup = ref<string | null>(null);

// Избранные проекты — сверху, архив (закрытые доски всех проектов) — внизу,
// остальные посередине. Избранное личное: хранится в настройках вида человека
// (user_ui_prefs), а не в браузере, и опознаёт проект по id записи, а не по
// имени — см. board-prefs-store. ARCHIVE_GROUP — из board-groups.ts.

// Перенос проекта на «Архив» перетаскиванием: доски закрываются, задачи с
// подзадачами получают конечный статус. Действие массовое и необратимое,
// поэтому перед выполнением — подтверждение с цифрами.
const archiveConfirm = ref<{ name: string; boards: number; tasks: number } | null>(null);

function onProjectDrop(name: string): void {
  const g = boardGroups.value.find((x) => x.name === name);
  if (!g) return;
  const open = g.boards.filter((b) => !b.closedAt);
  if (open.length === 0) { toast.info(t('В проекте нет открытых досок')); return; }
  if (!mayManageBoards(open)) { toast.error(t('Архивировать доски проекта может создатель доски или проекта и администратор')); return; }
  archiveConfirm.value = {
    name,
    boards: open.length,
    tasks: open.reduce((a, b) => a + b.cardCount, 0),
  };
}

async function confirmArchive(): Promise<void> {
  const c = archiveConfirm.value;
  archiveConfirm.value = null;
  if (!c) return;
  const g = boardGroups.value.find((x) => x.name === c.name);
  const ids = (g?.boards ?? []).filter((b) => !b.closedAt).map((b) => b.id);
  if (ids.length === 0) return;
  try {
    const res = await api.boards.archive(ids);
    toast.success(t('В архиве: досок {v0}, задач со сменой статуса {v1}', { v0: res.boards, v1: res.tasks }));
    await loadBoards();
    await loadCards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось перенести в архив'));
  }
}

/** Ключ проекта в личных настройках: id записи, у групп без карточки — имя. */
function keyOfGroup(name: string): string {
  const g = boardGroups.value.find((x) => x.name === name);
  return projectKey({ name, projectId: g?.projectId ?? null });
}

function isFavProject(name: string): boolean {
  return favProjects.value.includes(keyOfGroup(name));
}

function orderedGroups(list: typeof boardGroups.value): typeof boardGroups.value {
  return projectsInPersonalOrder(list, projectOrder.value);
}

/*
 * Проект, у которого закрыты все доски, уходит из списка: его место — «Архив».
 * Избранный — остаётся, с пометкой «в архиве».
 *
 * 13.09.2026 закрыли последние доски четырёх проектов, и они молча исчезли из
 * избранного: человек решил, что потерялись настройки, и пошёл искать пропажу.
 * Проект, отмеченный звездой, человек держит на виду сознательно — пусть видит,
 * что тот уехал в архив, а не гадает, куда он делся.
 */
const visibleGroups = computed(() =>
  orderedGroups(boardGroups.value.filter(
    (g) => g.boards.some((b) => !b.closedAt) || isFavProject(g.name)
  ))
);
const archivedBoards = computed(() =>
  boardGroups.value.flatMap((g) => g.boards).filter((b) => b.closedAt)
);

/** Архив, сгруппированный по проектам, — как список архивных проектов. */
const archiveGroups = computed(() =>
  boardGroups.value
    .map((g) => ({ name: g.name, boards: g.boards.filter((b) => b.closedAt) }))
    .filter((g) => g.boards.length > 0)
);

/** Подсвеченный пункт слева: закрытая доска — это «Архив», а не её проект (GitLab #138). */
const activeGroup = computed<string>(() => {
  // Проект без открытых досок: доски нет, но это не повод показать доски первого попавшегося.
  if (activeBoardId.value === null && projectCtx.value !== null && pickedGroup.value !== ARCHIVE_GROUP) {
    return groupOfProject(projectCtx.value)?.name ?? '';
  }
  return resolveActiveGroup({
    picked: pickedGroup.value,
    visibleNames: visibleGroups.value.map((g) => g.name),
    groups: boardGroups.value,
    activeBoardId: activeBoardId.value,
  });
});

/** Подсвеченный пункт в постоянном левом меню проектов на всех экранах «Разработки». */
const sidebarActiveGroup = computed<string>(() => {
  if (screen.value === 'board') return activeGroup.value;
  if (currentProjectId.value !== null) return groupOfProject(currentProjectId.value)?.name ?? '';
  return '';
});

/** Левая панель проектов видна на всех экранах «Разработки». */
const showSidebarRail = computed(() => !error.value || boards.value.length > 0);

/** Куда ведёт «Назад» из архива; null — проектов в списке нет. */
const archiveBackGroup = computed<string | null>(() => groupAfterArchive({
  visibleNames: visibleGroups.value.map((g) => g.name),
  groups: boardGroups.value,
  activeBoardId: activeBoardId.value,
}));

/**
 * Доски выбранного проекта — только открытые.
 *
 * Закрытые показывались и здесь, и в «Архиве» (GitLab #138): одна и та же
 * доска в двух списках, и неясно, архив это или нет. Их место — «Архив».
 */
const activeGroupBoards = computed(() => {
  if (activeGroup.value === ARCHIVE_GROUP) return archivedBoards.value;
  const list = openBoardsOf(boardGroups.value.find((g) => g.name === activeGroup.value)?.boards ?? []);
  return boardsInPersonalOrder(list, boardOrder.value[keyOfGroup(activeGroup.value)] ?? []);
});

/*
 * Продукт — общий переключатель раздела (макет Б1, метка 12): выбранный продукт
 * сужает список проектов на доске, входящие, проекты, роадмап, отчёты и вики.
 * Выбор запоминается на устройстве.
 */
const PRODUCT_SCOPE_KEY = 'avateam.dev.productScope';
const scopeProjects = computed<ScopeProject[]>(() => scopeProjectsOf(boardGroups.value));
const strip = computed(() => productStrip(scopeProjects.value));
const productScopeRaw = ref<string | null>(localStorage.getItem(PRODUCT_SCOPE_KEY));
const productScope = computed<ProductScope>(() => restoreProductScope(productScopeRaw.value, scopeProjects.value));
function setProductScope(scope: ProductScope): void {
  productScopeRaw.value = scope === 'all' ? null : String(scope);
  if (scope === 'all') localStorage.removeItem(PRODUCT_SCOPE_KEY);
  else localStorage.setItem(PRODUCT_SCOPE_KEY, String(scope));
}
const scopeIds = computed(() => scopeProjectIds(scopeProjects.value, productScope.value));
const scopedBoards = computed(() => inScope(boards.value, scopeIds.value, (b) => b.projectId));
/** Переключатель нужен, когда есть что переключать: хотя бы один продукт или внешний проект. */
const showProductStrip = computed(() => strip.value.products.length > 0 || strip.value.external > 0);

/** Группа досок проекта; у проекта без досок её нет. */
function groupOfProject(id: number | null): BoardGroup | undefined {
  return boardGroups.value.find((g) => g.projectId === id);
}

/** Проект, в котором сейчас человек: на доске — проект доски, на остальных экранах — из адреса. */
const currentProjectId = computed<number | null>(() =>
  (screen.value === 'board' && activeBoard.value ? activeBoard.value.projectId : projectCtx.value));
const level = computed(() => navLevel(screen.value, currentProjectId.value));
/** Имена проектов, у которых нет ни одной доски: список досок о них не знает, знает карточка. */
const projectNames = ref(new Map<number, string>());
const projectTitle = computed<string>(() => {
  const id = currentProjectId.value;
  if (id != null) return groupOfProject(id)?.name ?? projectNames.value.get(id) ?? `№ ${id}`;
  if (screen.value !== 'board') return t('Все проекты');
  return activeBoard.value ? t(NO_PROJECT) : t('не выбран');
});
/** Проекты для экранов, которые умеют сужаться: один проект или выбранный продукт. */
const screenProjectIds = computed<Set<number> | null>(() =>
  (currentProjectId.value != null ? new Set([currentProjectId.value]) : scopeIds.value));
const screenBoards = computed(() => (currentProjectId.value != null
  ? boards.value.filter((b) => b.projectId === currentProjectId.value)
  : scopedBoards.value));
const scopedResults = computed(() => {
  if (currentProjectId.value === null && !scopeIds.value) return results.value;
  const boardIds = new Set(screenBoards.value.map((b) => b.id));
  return results.value.filter((r) => boardIds.has(r.boardId));
});
const productScopeLabel = computed<string | null>(() => {
  if (productScope.value === 'all') return null;
  if (productScope.value === 'external') return t('Внешние проекты');
  if (productScope.value === 'unsorted') return t('Без продукта');
  return strip.value.products.find((p) => p.id === productScope.value)?.name ?? null;
});

/*
 * «Спринт» или «Поток». Доска-спринт видна по самой доске, а про спринты
 * внутри постоянной доски знает только сервер: спрашиваем по доскам одного
 * открытого проекта и помним ответ. Не ответил — пункт остаётся «Потоком»,
 * экран за ним тот же.
 */
// Доски со спринтами помним в браузере: иначе экран «Спринт» на каждом входе
// сначала рисовался бы «Потоком» и перестраивался, когда придут спринты.
const SPRINT_BOARDS_KEY = 'avateam.dev.sprint-boards';
const sprintBoards = ref<Map<number, boolean>>(new Map(
  (localStorage.getItem(SPRINT_BOARDS_KEY) ?? '').split(',').map(Number).filter((id) => id > 0).map((id) => [id, true]),
));
const teamBoards = computed(() => boards.value.filter((b) => b.projectId === currentProjectId.value));
const hasSprints = computed(() => teamHasSprints(teamBoards.value, sprintBoards.value));
function rememberSprints(boardId: number, has: boolean): void {
  if (sprintBoards.value.get(boardId) === has) return;
  sprintBoards.value = new Map(sprintBoards.value).set(boardId, has);
  localStorage.setItem(SPRINT_BOARDS_KEY, [...sprintBoards.value].filter(([, yes]) => yes).map(([id]) => id).join(','));
}
// Открытую доску не спрашиваем: её спринты и так загрузит полоса спринтов.
const sprintQuestions = computed(() => (level.value === 'project'
  ? boardsToAskSprints(teamBoards.value, sprintBoards.value)
    .filter((id) => screen.value !== 'board' || id !== activeBoardId.value)
  : []));
const topItems = topNav();
// Числа на вкладках: после досок, чтобы не мешать открытию экрана; заново — со сменой экрана и после правок.
const navCounts = useNavCounts(
  computed(() => (boards.value.length && level.value === 'project' ? currentProjectId.value : null)), [screen, boards],
);
const projectItems = computed(() => projectNav({
  projectId: currentProjectId.value,
  hasSprints: hasSprints.value,
  looseBoards: screen.value === 'board' || boards.value.some((b) => b.projectId == null && !b.closedAt),
  counts: navCounts.value,
}));
/** Подпись области экрана для чтения с экрана. */
const panelLabelId = computed(() => (level.value === 'top' ? `dev-nav-top-${screen.value}` : `dev-nav-project-${screen.value}`));

/** Какую доску проекта открыть: последнюю открытую, если она отсюда, иначе первую в личном порядке. */
function boardForProject(projectId: number | null): number | null {
  const g = groupOfProject(projectId);
  if (!g) return null;
  return boardOfProject(
    boardsInPersonalOrder(g.boards, boardOrder.value[projectKey(g)] ?? []), parseLinkId(localStorage.getItem(LAST_BOARD_KEY)),
  );
}

/** Перейти на экран по щелчку — новый шаг истории браузера. */
async function navigate(to: DevScreen, projectId: number | null): Promise<void> {
  pickedGroup.value = null;
  if (to !== 'board') {
    screen.value = screenWithProject(to, projectId);
    projectCtx.value = navLevel(screen.value, projectId) === 'top' ? null : projectId;
    writeNavHash(true);
    return;
  }
  const current = activeBoard.value;
  const id = current && !current.closedAt && current.projectId === projectId ? current.id : boardForProject(projectId);
  screen.value = 'board';
  projectCtx.value = projectId;
  if (id === null) {
    await applyStartChoice({ kind: 'none' });
    writeNavHash(true, { board: null });
  } else if (id === activeBoardId.value) writeNavHash(true, { board: String(id) });
  else await selectBoard(id, true);
}
function openTop(to: DevScreen): void {
  void navigate(to, null);
}
function openInProject(to: DevScreen): void {
  void navigate(to, currentProjectId.value);
}
/** Другой проект — тот же экран, если он там есть (dev-nav.ts). */
function switchProject(projectId: number | null): void {
  void navigate(screenAfterSwitch(screen.value, currentProjectId.value, projectId), projectId);
}
function openArchive(): void {
  if (screen.value !== 'board') {
    screen.value = 'board';
    writeNavHash(true);
  }
  if (!asideOpen.value) asideOpen.value = true;
  pickedGroup.value = ARCHIVE_GROUP;
}
/** Карточка проекта: обзор, доски, команда, апдейты, история — экран «Обзор» этого проекта. */
function openProjectCard(projectId: number): void {
  void navigate('overview', projectId);
}
/** Перейти на экран «Проверка» с фильтром по релизу (из карточки релиза, GitLab #429). */
function openQaForRelease(releaseId: number): void {
  pickedGroup.value = null;
  qaReleaseId.value = releaseId;
  screen.value = 'qa';
  projectCtx.value = null;
  writeNavHash(true, { qaRelease: String(releaseId) });
}
function onQaReleaseChange(releaseId: number | null): void {
  qaReleaseId.value = releaseId;
  writeHash('qaRelease', releaseId == null ? null : String(releaseId));
}
function openWikiPage(pageId: number): void {
  wikiPageId.value = pageId;
  openInProject('wiki');
}
/** Настройки открытого проекта сразу на нужном разделе. */
function openSettingsSection(section: SettingsSection): void {
  screen.value = 'settings';
  writeNavHash(true, { [SETTINGS_SECTION_KEY]: section });
}
/** Настройки любого проекта из общего списка: сразу нужный раздел. */
function openProjectSettings(projectId: number, section: SettingsSection): void {
  pickedGroup.value = null;
  projectCtx.value = projectId;
  openSettingsSection(section);
}
function onProjectNamed(projectId: number, name: string): void {
  if (projectNames.value.get(projectId) !== name) projectNames.value = new Map(projectNames.value).set(projectId, name);
  if (level.value === 'project' && currentProjectId.value === projectId) setLastProject(projectId);
}

/**
 * Переименовать проект — то есть саму запись проекта. Имена досок при этом не
 * трогаются: раньше проект жил префиксом в их названиях, и переименование
 * переписывало их все, а название в карточке проекта оставалось прежним.
 */
async function renameProject(group: string): Promise<void> {
  if (group === ARCHIVE_GROUP || group === NO_PROJECT) return;
  const project = boardGroups.value.find((g) => g.name === group);
  const projectId = project?.projectId ?? null;
  if (projectId == null) { toast.error(t('У проекта нет карточки — переименовать нечего')); return; }
  const title = project?.title ?? group;
  const next = await openPromptDialog({
    title: t('Переименовать проект «{v0}»', { v0: title }),
    message: t('Новое название проекта:'),
    defaultValue: title,
    required: true,
    confirmLabel: t('Сохранить'),
  });
  if (next == null) return;
  const name = next.trim();
  if (!name || name === title) return;
  try {
    await api.updateRecord(projectId, { title: name });
    toast.success(t('Проект переименован'));
    if (pickedGroup.value === group) pickedGroup.value = name;
    await loadBoards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось переименовать проект'));
  }
}

/**
 * Завести проект. Пустой проект в списке не удержится — список строится из
 * досок, — поэтому вместе с ним сразу создаётся первая доска: без неё проект
 * исчез бы сразу после создания.
 */
/** «Новый продукт» — тот же проект; после создания ведём туда, где его отмечают продуктом. */
const creatingProduct = ref(false);
function startProjectCreate(what: 'project' | 'product'): void {
  creatingProduct.value = what === 'product';
  projectCreateOpen.value = true;
}
async function onProjectCreated(result: { projectId: number; title: string; board: Board }): Promise<void> {
  const product = creatingProduct.value;
  creatingProduct.value = false;
  try {
    await loadBoards();
    if (product) {
      openProjectSettings(result.projectId, 'code');
      toast.info(t('«{v0}» создан. Отметьте «Сам продукт» — и он сможет выпускать релизы', { v0: result.title }));
      return;
    }
    pickedGroup.value = null;
    screen.value = 'board';
    await selectBoard(result.board.id, true);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Проект создан, но не удалось обновить список досок'));
  }
}

function canManageProjectVisibility(group: string): boolean {
  const project = boardGroups.value.find((g) => g.name === group);
  return project?.projectId != null && project.boards.some((board) => board.projectCanManageVisibility === true);
}

function openProjectVisibility(group: string): void {
  if (!canManageProjectVisibility(group)) return;
  visibilityProjectId.value = boardGroups.value.find((g) => g.name === group)?.projectId ?? null;
  projectVisibilityOpen.value = true;
}

/** Что смотрящий вправе сделать с проектом из его карточки — те же проверки, что в меню проекта слева. */
function projectActionsOf(projectId: number): { visibility: boolean; rename: boolean; archive: boolean; remove: boolean } {
  const g = boardGroups.value.find((x) => x.projectId === projectId);
  if (!g) return { visibility: false, rename: false, archive: false, remove: false };
  return {
    visibility: canManageProjectVisibility(g.name),
    rename: g.name !== NO_PROJECT && g.name !== ARCHIVE_GROUP,
    archive: canManageGroup(g.name) && g.boards.some((b) => !b.closedAt),
    // Пуст ли проект, решает карточка (число задач) и окончательно — сервер.
    remove: g.name !== NO_PROJECT && g.name !== ARCHIVE_GROUP && canManageGroup(g.name),
  };
}
function manageProject(action: 'visibility' | 'rename' | 'archive' | 'remove', projectId: number): void {
  const g = boardGroups.value.find((x) => x.projectId === projectId);
  if (!g) return;
  if (action === 'visibility') openProjectVisibility(g.name);
  else if (action === 'rename') void renameProject(g.name);
  else if (action === 'remove') void removeEmptyProject(projectId, g.title);
  else askArchiveProject(g.name);
}

/** Удалить пустой проект. С задачами сервер откажет и назовёт причину — её и показываем. */
async function removeEmptyProject(projectId: number, title: string): Promise<void> {
  const ok = await openConfirmDialog({
    title: t('Удалить проект «{v0}»?', { v0: title }),
    message: t('Удалить можно только проект без задач. Он уйдёт в Корзину на 30 дней, его пустые доски скроются. Проект с задачами не удаляется — его убирают в архив.'),
    confirmLabel: t('Удалить'),
  });
  if (!ok) return;
  try {
    await api.boards.deleteProject(projectId);
    toast.success(t('Проект «{v0}» удалён — он в Корзине', { v0: title }));
    if (currentProjectId.value === projectId) await navigate('projects', null);
    await loadBoards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить проект'));
  }
}

/** Проекты для переноса доски: все группы, у которых есть запись проекта. */
const projectOptions = computed(() =>
  boardGroups.value
    .filter((g) => g.projectId != null)
    .map((g) => ({ id: g.projectId as number, name: g.name }))
);

/** Проект выбранной группы: к нему привязываются доски, созданные из неё. */
const activeProjectId = computed<number | null>(
  () => boardGroups.value.find((g) => g.name === activeGroup.value)?.projectId
    ?? (activeGroup.value === '' ? projectCtx.value : null)
);

/** Из «Настроек» доска заводится в их проект, а не в проект доски, открытой до этого. */
const newBoardProjectId = computed<number | null>(
  () => (screen.value === 'settings' ? currentProjectId.value : activeProjectId.value)
);

/** Спросить подтверждение на перенос проекта в архив — то же, что при перетаскивании. */
function askArchiveProject(group: string): void {
  const g = boardGroups.value.find((x) => x.name === group);
  if (!g) return;
  const open = g.boards.filter((b) => !b.closedAt);
  if (open.length === 0) { toast.info(t('В проекте нет открытых досок')); return; }
  archiveConfirm.value = {
    name: group,
    boards: open.length,
    tasks: open.reduce((a, b) => a + b.cardCount, 0),
  };
}

/**
 * Вернуть доски из архива. Задачи, отменённые архивацией, получают обратно
 * прежний статус — это делает сервер, здесь только показываем, скольких это
 * коснулось: без цифры непонятно, вернулась работа или пустая разметка.
 */
async function unarchive(boardIds: number[]): Promise<void> {
  if (boardIds.length === 0) return;
  try {
    const res = await api.boards.unarchive(boardIds);
    toast.success(t('Из архива: досок {v0}, задач восстановлено {v1}', { v0: res.boards, v1: res.tasks }));
    await loadBoards();
    await loadCards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось вернуть из архива'));
  }
}

/**
 * Перенести задачу на другую доску перетаскиванием.
 *
 * Карточку тащат из колонки в список досок слева — так же, как её двигают
 * между колонками. Кладём в первую колонку доски: конкретное место человек
 * выберет сам, а гадать за него, куда именно, неправильно.
 */
async function moveCardToBoard(boardId: number): Promise<void> {
  const cardId = dragCardId.value;
  dragCardId.value = null;
  if (cardId == null || boardId === activeBoardId.value) return;
  const target = boards.value.find((b) => b.id === boardId);
  const card = cards.value.find((c) => c.id === cardId);
  // Закрытая задача встаёт в колонку своего статуса, если такая на доске есть:
  // первая колонка («Бэклог») вернула бы её в работу (жучки №148, №158).
  const column = (card?.statusActive === false ? columnForStatus(target?.columns ?? [], card.statusKey) : null)
    ?? target?.columns[0];
  if (!column) { toast.error(t('На доске нет колонок — некуда положить')); return; }
  const from = activeBoardId.value ?? undefined;
  try {
    if (isDoneTarget(column) && !(await blockerDialog.value?.ask(card ?? cardId, column.name))) return;
    const moved = await moveClosingChildren(cardId, column.id, undefined, from);
    if (!moved) return;
    toast.success(t('Задача перенесена: {v0} → {v1}', { v0: target?.name ?? t('доска'), v1: column.name }));
    // Счётчик доски-получателя — с сервера: своих карточек её у нас нет (№135).
    await Promise.all([loadCards(), loadBoards()]);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось перенести задачу'));
  }
}

function dropBoardOn(from: number, targetId: number, groupName: string): void {
  if (from === targetId) return;

  const key = keyOfGroup(groupName);
  const list = openBoardsOf(boardGroups.value.find((g) => g.name === groupName)?.boards ?? []);
  const visible = boardsInPersonalOrder(list, boardOrder.value[key] ?? []).map((b) => b.id);
  setBoardOrder(key, moveInOrder(boardOrder.value[key] ?? [], from, targetId, visible));
}

const boardMode = ref<'kanban' | 'list' | 'milestones'>('kanban');
const display = useDisplaySettings();
const addingColumn = ref(false);
const newColumnName = ref('');
const users = ref<Person[]>([]);
// Фильтры доски — как в Weeek: применяются поверх, не трогая данные.
/**
 * Фильтр по исполнителям — набором, а не одним человеком.
 *
 * Задачу ведут вдвоём и смотрят «что у нас с Петей»: один выбранный человек
 * заставлял переключаться туда-сюда и складывать в уме (жалоба №36).
 * Пустой набор — показываем всех.
 */
const filterAssignees = ref<number[]>([]);
const filterOverdue = ref(false);
const filterGit = ref<GitFilter>('all');
const filterBlocker = ref<BlockerFilter>('all');
const filterSeverity = ref<TaskSeverity | ''>('');
const filterComponent = ref<string>('');
const filterEnvironment = ref<string>('');
const disciplineTransferOpen = ref(false);
const filterDiscipline = ref<TaskDiscipline | typeof NO_DISCIPLINE | ''>('');
const boardFiltersOpen = ref(false);
const activeBoardFilterCount = computed<number>(() => [
  filterOverdue.value,
  filterBlocker.value !== 'all',
  Boolean(filterSeverity.value),
  Boolean(filterComponent.value),
  Boolean(filterEnvironment.value),
  Boolean(filterDiscipline.value),
  filterGit.value !== 'all',
].filter(Boolean).length);
function resetBoardFilters(): void {
  filterOverdue.value = false;
  filterBlocker.value = 'all';
  filterSeverity.value = '';
  filterComponent.value = '';
  filterEnvironment.value = '';
  filterDiscipline.value = '';
  filterGit.value = 'all';
}
function onBoardFiltersKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && boardFiltersOpen.value) boardFiltersOpen.value = false;
}
onMounted(() => window.addEventListener('keydown', onBoardFiltersKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onBoardFiltersKeydown));

const severityFilterOptions = computed(() => [
  { value: '' as TaskSeverity | '', label: t('Серьёзность: все') },
  ...TASK_SEVERITY_OPTIONS.map((opt) => ({ value: opt.value as TaskSeverity | '', label: t(opt.label) })),
]);
const componentFilterOptions = computed(() => [
  { value: '', label: t('Компонент: все') },
  ...metaFilterOptions.value.components.map((comp) => ({ value: comp, label: comp })),
]);
const environmentFilterOptions = computed(() => [
  { value: '', label: t('Окружение: все') },
  ...metaFilterOptions.value.environments.map((env) => ({ value: env, label: env })),
]);
const disciplineFilterOptions = computed(() => [
  { value: '' as TaskDiscipline | typeof NO_DISCIPLINE | '', label: t('Направление: все') },
  ...TASK_DISCIPLINE_OPTIONS.map((opt) => ({ value: opt.value as TaskDiscipline | typeof NO_DISCIPLINE | '', label: t(opt.label) })),
  { value: NO_DISCIPLINE as TaskDiscipline | typeof NO_DISCIPLINE | '', label: t('Без направления') },
]);
const gitFilterOptions = computed(() => GIT_FILTERS.map((f) => ({ value: f.key, label: t(f.label) })));
const filterText = ref('');
/** Тег и быстрый отбор — только на экране «Спринт» (GitLab #391). */
const filterTag = ref('');
const quickPick = ref<SprintPick>('all');

const metaFilterOptions = computed(() => collectCardMetaOptions(cards.value));

const currentBoardViewFilters = computed<Partial<BoardViewFilters>>(() => ({
  assigneeId: filterAssignees.value[0] ?? null,
  assigneeIds: [...filterAssignees.value],
  blocker: filterBlocker.value,
  git: filterGit.value,
  overdue: filterOverdue.value,
  priority: null,
  ...(filterSeverity.value ? { severity: filterSeverity.value } : {}),
  ...(filterComponent.value ? { component: filterComponent.value } : {}),
  ...(filterEnvironment.value ? { environment: filterEnvironment.value } : {}),
  ...(filterDiscipline.value ? { discipline: filterDiscipline.value } : {}),
  ...(sprintMode.value && filterTag.value ? { tag: filterTag.value } : {}),
  ...(sprintMode.value && activePick.value !== 'all' ? { pick: activePick.value } : {}),
  search: filterText.value,
  groupBy: null,
  hideEmpty: false,
}));

// Поиск по части номера, Git и настройки вида уже учтены в visibleCards.
// Сервер повторно ограничивает присланные id правами, срезом и колонкой.
const boardExportParams = computed(() => ({
  ...taskScopeParams(),
  assigneeIds: filterAssignees.value.length ? filterAssignees.value.join(',') : undefined,
}));

function applyBoardSavedView(saved: BoardViewFilters): void {
  filterAssignees.value = saved.assigneeIds ?? (saved.assigneeId != null ? [saved.assigneeId] : []);
  filterBlocker.value = saved.blocker ?? 'all';
  filterGit.value = saved.git ?? 'all';
  filterOverdue.value = saved.overdue === true;
  filterSeverity.value = saved.severity ?? '';
  filterComponent.value = saved.component ?? '';
  filterEnvironment.value = saved.environment ?? '';
  filterDiscipline.value = saved.discipline ?? '';
  filterText.value = saved.search ?? '';
  filterTag.value = saved.tag ?? '';
  quickPick.value = saved.pick ?? 'all';
}

const currentDevSavedViewFilters = computed<DevSavedViewFilters>(() => ({
  assigneeId: filterAssignees.value[0] ?? null,
  ...(filterAssignees.value.length ? { assigneeIds: [...filterAssignees.value] } : {}),
  ...(filterBlocker.value !== 'all' ? { blocker: filterBlocker.value } : {}),
  ...(filterGit.value !== 'all' ? { git: filterGit.value } : {}),
  ...(filterOverdue.value ? { overdue: true } : {}),
  ...(filterSeverity.value ? { severity: filterSeverity.value } : {}),
  ...(filterComponent.value ? { component: filterComponent.value } : {}),
  ...(filterEnvironment.value ? { environment: filterEnvironment.value } : {}),
  ...(filterDiscipline.value ? { discipline: filterDiscipline.value } : {}),
  ...(sprintMode.value && filterTag.value ? { tag: filterTag.value } : {}),
  ...(sprintMode.value && activePick.value !== 'all' ? { pick: activePick.value } : {}),
  ...(filterText.value.trim() ? { search: filterText.value.trim() } : {}),
}));

function applyDevSavedView(view: DevSavedView): void {
  applyBoardSavedView(normalizeBoardViewFilters(view.filters as Partial<BoardViewFilters>));
  if (view.groupBy === 'kanban' || view.groupBy === 'list' || (view.groupBy === 'milestones' && activeBoard.value?.kind === 'milestones')) {
    boardMode.value = view.groupBy;
  }
  if (view.sortBy === 'manual' || view.sortBy === 'priority' || view.sortBy === 'due') {
    display.sort = view.sortBy;
  }
}

function resetDevSavedView(): void {
  applyBoardSavedView(normalizeBoardViewFilters({}));
}
const boardHasGit = computed<boolean>(() => cards.value.some((c) => c.git));
const dragOverCard = ref<number | null>(null);

/** Проекты, известные по доскам: в них можно вложить новый проект. */
const knownProjects = computed(() => {
  const seen = new Map<number, { projectId: number; name: string }>();
  for (const b of boards.value) {
    if (b.projectId != null && b.projectName && !seen.has(b.projectId)) seen.set(b.projectId, { projectId: b.projectId, name: b.projectName });
  }
  return [...seen.values()];
});
/** Ключи задач, уже выданные проектам видимых досок: подбор нового ключа обходит их. */
const knownTaskKeys = computed(() => [...new Set(boards.value.map((b) => b.projectTaskKey).filter((k): k is string => !!k))]);
const activeBoard = computed<Board | null>(
  () => boards.value.find((b) => b.id === activeBoardId.value) ?? null
);

// Наблюдатели навигации — после activeBoard: они читают его сразу при создании.
// Запоминаем проект, в котором человек работает, а не любой номер из адреса.
// Список досок приходит позже адреса, поэтому «известен ли» — часть наблюдаемого.
watch(() => {
  const id = level.value === 'project' ? currentProjectId.value : null;
  return id != null && (groupOfProject(id) || projectNames.value.has(id)) ? id : null;
}, (id) => { if (id != null) setLastProject(id); });

watch(() => sprintQuestions.value.join(','), () => {
  for (const id of sprintQuestions.value) {
    void api.devSprints?.list(id).then((list) => rememberSprints(id, list.length > 0)).catch(() => { /* см. выше: остаётся «Поток» */ });
  }
});
const sprintsBarRef = ref<InstanceType<typeof DevBoardSprintsBar> | null>(null);
const boardSprints = ref<BoardSprint[]>([]);
const activeSprintFilterIds = ref<number[] | null>(null);
const activeSprintFilterRecordIds = computed<Set<number> | null>(
  () => (activeSprintFilterIds.value === null ? null : new Set(activeSprintFilterIds.value)),
);
const isPermanentSprintCapableBoard = computed<boolean>(() => {
  const k = activeBoard.value?.kind as string | undefined;
  return k === 'standard' || k === 'backlog';
});

// --- Экран «Спринт» (GitLab #391) ---

const isSprintBoard = computed(() => activeBoard.value?.kind === 'sprint');
/**
 * «Спринт» вместо «Потока»: доска-спринт или постоянная доска, где был хоть один
 * спринт. Доска без спринтов и доска вех остаются с прежней шапкой.
 */
const sprintMode = computed(() => isSprintBoard.value
  || (isPermanentSprintCapableBoard.value && sprintBoards.value.get(activeBoardId.value ?? 0) === true));
const sprintSelection = ref<SprintSelection>({ mode: 'all' });
const selectedSprint = computed<BoardSprint | null>(() => {
  const picked = sprintSelection.value;
  return picked.mode === 'sprint' ? boardSprints.value.find((s) => s.id === picked.id) ?? null : null;
});
const sprintInfo = computed<SprintInfo | null>(() => {
  if (!isSprintBoard.value) return selectedSprint.value ? sprintOfList(selectedSprint.value) : null;
  const closed = summary.value?.closing?.result;
  return {
    ...sprintOfBoard(activeBoard.value!),
    ...(closed ? { result: { points: closed.plannedPoints, donePoints: closed.donePoints, tasks: closed.plannedCards, doneTasks: closed.doneCards } } : {}),
  };
});
const sprintTitle = computed(() => sprintInfo.value?.name
  ?? (sprintSelection.value.mode === 'backlog' ? t('Вне спринта') : activeBoard.value?.name ?? ''));
/** Карточки выбранного спринта до фильтров: из них шапка, счётчики отборов и «скрыто». */
const scopeCards = computed<BoardCard[]>(() => {
  const ids = activeSprintFilterRecordIds.value;
  return ids === null ? cards.value : cards.value.filter((c) => ids.has(c.id));
});
const scopeTotals = computed(() => sprintTotals(scopeCards.value, activeBoard.value?.columns ?? []));

const sprintFacts = ref<SprintFacts | null>(null);
const factsState = ref<'loading' | 'ready' | 'error'>('loading');
let factsGeneration = 0;
async function loadSprintFacts(): Promise<void> {
  const boardId = activeBoardId.value;
  if (boardId === null || !sprintMode.value || !api.devSprints?.facts) return;
  const generation = ++factsGeneration;
  try {
    const facts = await api.devSprints.facts(boardId);
    if (generation !== factsGeneration || boardId !== activeBoardId.value) return;
    sprintFacts.value = facts;
    factsState.value = 'ready';
  } catch {
    // Карточки на экране есть: о скорости и возвратах говорит строка в шапке с «Повторить».
    if (generation === factsGeneration && sprintFacts.value === null) factsState.value = 'error';
  }
}
function resetSprintScreen(): void {
  factsGeneration += 1;
  sprintFacts.value = null;
  factsState.value = 'loading';
  sprintSelection.value = { mode: 'all' };
}
// О спринтах доски узнали после её карточек — догружаем здесь; если раньше,
// скорость и возвраты запросит сама загрузка карточек.
watch(sprintMode, (on) => { if (on && sprintFacts.value === null && cardsBoardId.value === activeBoardId.value) void loadSprintFacts(); });

const pickContext = computed<PickContext>(() => ({
  me: currentUser.value?.id ?? null,
  returns: sprintFacts.value ? new Map(sprintFacts.value.returns.map((r) => [r.recordId, r.count])) : null,
  // У доски-спринта момента запуска нет — о плане ERP ничего не знает.
  late: selectedSprint.value?.startedAt ? new Set(selectedSprint.value.lateRecordIds ?? []) : null,
}));
const sprintChips = computed(() => pickChips(scopeCards.value, pickContext.value));
/** «Заблокированы» — тот же фильтр, что у доски: сохранённые виды с ним работают на обоих экранах. */
const activePick = computed<SprintPick>(() => {
  if (filterBlocker.value === 'blocked') return 'blocked';
  return sprintChips.value.some((c) => c.key === quickPick.value) ? quickPick.value : 'all';
});
function setPick(pick: SprintPick): void {
  const next = activePick.value === pick ? 'all' : pick;
  quickPick.value = next === 'blocked' ? 'all' : next;
  if (next === 'blocked') filterBlocker.value = 'blocked';
  else if (filterBlocker.value === 'blocked') filterBlocker.value = 'all';
}
const returnsOf = (c: BoardCard): number => (sprintMode.value ? pickContext.value.returns?.get(c.id) ?? 0 : 0);
const carryCounts = computed(() => new Map((sprintFacts.value?.carries ?? []).map((r) => [r.recordId, r.count])));
/** Сколько закрытых спринтов задачу не успели сделать; о сделанной и об одном спринте молчим (GitLab #405). */
const missedOf = (c: BoardCard): number => {
  const n = sprintMode.value && !isDoneCard(c) ? carryCounts.value.get(c.id) ?? 0 : 0;
  return n >= CARRY_WARN_FROM ? n : 0;
};
const isLate = (c: BoardCard): boolean => sprintMode.value && pickContext.value.late?.has(c.id) === true;
const lateDetailsById = computed(() => new Map((selectedSprint.value?.lateDetails ?? []).map((d) => [d.recordId, d])));
const cardTags = computed(() => [...new Set(scopeCards.value.flatMap((c) => c.tags))].sort((a, b) => a.localeCompare(b, intlLocale())));

const activeBoardSprint = computed(() => openBoardSprints.value.find((s) => s.state === 'active') ?? null);
/** Закрыть можно идущий: выбран другой спринт — кнопки нет, чтобы не закрыть не тот. */
const canCloseSprint = computed(() => canManageBoard.value && !activeBoard.value?.closedAt && (isSprintBoard.value
  || (activeBoardSprint.value != null && (selectedSprint.value ?? activeBoardSprint.value).id === activeBoardSprint.value.id)));
const canStartSprint = computed(() => canManageBoard.value && !activeBoard.value?.closedAt && !isSprintBoard.value
  && activeBoardSprint.value == null && openBoardSprints.value.length > 0 && selectedSprint.value?.state !== 'closed');

/** Карточки, заведённые при открытом спринте, входят в него: иначе они тут же пропали бы с экрана. */
async function onCardAdded(recordId?: number): Promise<void> {
  const sprint = selectedSprint.value;
  const boardId = activeBoardId.value;
  if (recordId != null && boardId !== null && sprint && sprint.state !== 'closed') {
    try {
      await api.devSprints.assignRecords(boardId, sprint.id, [recordId]);
    } catch (e) {
      toast.error(t('Задача на доске, но в «{v0}» не попала: {v1}', { v0: sprint.name, v1: e instanceof Error ? e.message : t('ошибка сервера') }));
    }
  }
  if (boardId === activeBoardId.value) await loadCards();
}

const quickCards = new Map<number, { openForm: () => void }>();
function rememberQuickCard(columnId: number, el: unknown): void {
  if (el) quickCards.set(columnId, el as { openForm: () => void });
  else quickCards.delete(columnId);
}
const columnsRef = ref<HTMLElement | null>(null);
const newColumnInput = ref<HTMLInputElement | null>(null);
const activeMobileColumnId = ref<number | null>(null);
let mobileJumpUntil = 0;
const currentMobileColumnId = computed<number | null>(() => {
  const cols = activeBoard.value?.columns ?? [];
  if (!cols.length) return null;
  return cols.some((c) => c.id === activeMobileColumnId.value) ? activeMobileColumnId.value : cols[0]!.id;
});
watch([activeBoardId, boardMode], () => {
  activeMobileColumnId.value = null;
  mobileJumpUntil = 0;
  if (columnsRef.value) columnsRef.value.scrollLeft = 0;
});
function jumpToColumn(columnId: number): void {
  activeMobileColumnId.value = columnId;
  mobileJumpUntil = Date.now() + 450;
  const container = columnsRef.value;
  const el = container?.querySelector<HTMLElement>(`[data-column-id="${columnId}"]`);
  if (!container || !el) return;
  if (typeof container.scrollTo === 'function') {
    const left = Math.max(0, container.scrollLeft + el.getBoundingClientRect().left - container.getBoundingClientRect().left);
    container.scrollTo({ left, behavior: 'smooth' });
  } else {
    el.scrollIntoView?.({ behavior: 'smooth', inline: 'start', block: 'nearest' });
  }
}
function syncMobileColumn(): void {
  if (Date.now() < mobileJumpUntil) return;
  if (typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches) return;
  const container = columnsRef.value;
  const cols = activeBoard.value?.columns ?? [];
  if (!container || !cols.length || container.scrollWidth <= container.clientWidth) return;
  if (container.scrollLeft + container.clientWidth >= container.scrollWidth - 2) {
    activeMobileColumnId.value = cols[cols.length - 1]!.id;
    return;
  }
  const left = container.getBoundingClientRect().left;
  let bestId: number | null = null;
  let bestDist = Infinity;
  for (const section of container.querySelectorAll<HTMLElement>('[data-column-id]')) {
    const dist = Math.abs(section.getBoundingClientRect().left - left);
    if (dist < bestDist) {
      bestDist = dist;
      const parsed = Number(section.dataset.columnId);
      if (Number.isFinite(parsed)) bestId = parsed;
    }
  }
  if (bestId !== null) activeMobileColumnId.value = bestId;
}
/** «Новая задача» раскрывает форму первой рабочей колонки: в «Бэклог» спринта задачи не заводят. */
async function openNewTask(): Promise<void> {
  const columns = activeBoard.value?.columns ?? [];
  const target = columns.find((c) => !['backlog', 'done', 'cancelled'].includes(c.stage)) ?? columns[0];
  if (!target) return;
  boardMode.value = 'kanban';
  await nextTick();
  quickCards.get(target.id)?.openForm();
  columnsRef.value?.querySelector(`[data-column-id="${target.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
async function openNewColumn(): Promise<void> {
  boardMode.value = 'kanban';
  addingColumn.value = true;
  await nextTick();
  newColumnInput.value?.scrollIntoView({ block: 'nearest', inline: 'end' });
  newColumnInput.value?.focus();
}

/** Даты, цель и ёмкость доски-спринта; спринт внутри доски правит окно полосы спринтов. */
const boardPlanOpen = ref(false);
const boardPlanSaving = ref(false);
const boardPlan = computed<SprintForm>(() => ({
  name: activeBoard.value?.name ?? '', startsOn: activeBoard.value?.startsOn ?? null, endsOn: activeBoard.value?.endsOn ?? null,
  goal: activeBoard.value?.goal ?? '', capacity: activeBoard.value?.capacity ?? null,
}));
function openSprintPlan(): void {
  if (isSprintBoard.value) boardPlanOpen.value = true;
  else sprintsBarRef.value?.openEdit();
}
async function saveBoardPlan(value: SprintForm): Promise<void> {
  if (activeBoardId.value === null) return;
  boardPlanSaving.value = true;
  try {
    await api.boards.update(activeBoardId.value, { ...value, goal: value.goal || null });
    toast.success(t('Спринт сохранён'));
    boardPlanOpen.value = false;
    await onBoardUpdated();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить спринт'));
  } finally {
    boardPlanSaving.value = false;
  }
}

const moreOpen = ref(false);
interface MoreAction { key: string; label: string; run: () => void }
const moreActions = computed<MoreAction[]>(() => {
  const open = !activeBoard.value?.closedAt;
  const manage = open && canManageBoard.value;
  const inner = !isSprintBoard.value;
  return [
    ...(manage && inner ? [{ key: 'create', label: t('Новый спринт…'), run: () => sprintsBarRef.value?.openCreate() }] : []),
    ...(open && inner && openBoardSprints.value.length > 0
      ? [{ key: 'assign', label: t('Распределить в спринт…'), run: () => sprintsBarRef.value?.openAssign() }] : []),
    ...(manage && sprintInfo.value && sprintInfo.value.state !== 'closed'
      ? [{ key: 'plan', label: t('Даты, цель и ёмкость…'), run: openSprintPlan }] : []),
    ...(manage ? [{ key: 'automation', label: t('Автоматизация: {v0}', { v0: activeBoard.value?.moveOnStatus ? t('вкл') : t('выкл') }), run: () => { automationOpen.value = true; } }] : []),
    ...(isManager.value ? [{ key: 'discipline', label: t('Направление из тегов…'), run: () => { disciplineTransferOpen.value = true; } }] : []),
    { key: 'refresh', label: t('Обновить'), run: () => { void loadCards(); } },
  ];
});
function runMore(action: MoreAction): void {
  moreOpen.value = false;
  action.run();
}

const openBoardSprints = computed<BoardSprint[]>(() =>
  isPermanentSprintCapableBoard.value
    ? boardSprints.value.filter((s) => s.state === 'active' || s.state === 'planned')
    : [],
);
const cardOpenSprintById = computed<Map<number, BoardSprint>>(() => {
  const map = new Map<number, BoardSprint>();
  for (const sp of openBoardSprints.value) {
    for (const recId of sp.recordIds) map.set(recId, sp);
  }
  return map;
});
const activeBoardScale = computed<EstimateScale>(() => estimateScaleOf(activeBoard.value?.estimateScale));
const activeEstimateOptions = computed(() => estimatePickerOptions(activeBoardScale.value));
const activeEstimateSelectOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: '—' },
  ...activeEstimateOptions.value.map((opt) => ({ value: opt.points, label: opt.label })),
]);

const draggingCard = computed<BoardCard | null>(() =>
  dragCardId.value == null ? null : cards.value.find((c) => c.id === dragCardId.value) ?? null
);
const dragColumnChecks = computed<Map<number, ColumnDropCheck>>(() => {
  if (!draggingCard.value || !activeBoard.value) return new Map();
  return allowedColumnsForCard(draggingCard.value, activeBoard.value.columns, boardTransitions.value);
});
function isColumnDisallowed(columnId: number): boolean {
  return dragCardId.value !== null && dragColumnChecks.value.get(columnId)?.allowed === false;
}
function blockedBadgeLabel(c: BoardCard): string {
  return formatBlockedBadgeLabel(c);
}
function blockedBadgeTitle(c: BoardCard): string {
  return formatBlockedBadgeTitle(c);
}
function hasCrossProjectBlocker(c: BoardCard): boolean {
  return crossProjectBlockersOf(c).length > 0;
}
function crossProjectBlockerLabel(c: BoardCard): string {
  return formatCrossProjectBlockerLabel(c);
}
function crossProjectBlockerTitle(c: BoardCard): string {
  return formatCrossProjectBlockerTitle(c);
}
const agentIds = computed(() => new Set(users.value.filter((u) => u.kind === 'agent').map((u) => u.id)));
const personKind = (id: number): 'person' | 'agent' => (agentIds.value.has(id) ? 'agent' : 'person');
/** Есть ли что показать строкой под исполнителем: без неё пустая строка раздвигала бы карточку. */
const hasSignals = (c: BoardCard): boolean => (c.frozen && display.priority) || (c.blockedByCount ?? 0) > 0 || (c.blockingCount ?? 0) > 0
  || isLate(c) || returnsOf(c) > 0 || missedOf(c) > 0 || cardSlaById.value.has(c.id);
type CardSlaBadge = SeveritySlaRiskResult & { tone: DevTone; title: string };
const cardSlaById = computed<Map<number, CardSlaBadge>>(() => {
  const map = new Map<number, CardSlaBadge>();
  for (const c of cards.value) {
    const deadlineAt = c.slaDeadlineAt ?? c.dueAt ?? null;
    const result = evaluateSeveritySlaRisk({
      severity: c.severity,
      deadlineAt,
      createdAt: c.createdAt ?? null,
      isClosed: isDoneCard(c),
      slaOutcome: c.slaOutcome ?? null,
    });
    if (result.level === 'none') continue;
    map.set(c.id, {
      ...result,
      tone: slaTone(result.level),
      title: slaRiskTooltip(result, c.severity, deadlineAt),
    });
  }
  return map;
});
function toggleBlockerFilter(mode: Exclude<BlockerFilter, 'all'>): void {
  filterBlocker.value = filterBlocker.value === mode ? 'all' : mode;
}
function cardEstimateLabel(c: BoardCard): string {
  return c.estimate == null ? '?' : formatEstimate(c.estimate, activeBoardScale.value);
}
function cardEstimateTitle(c: BoardCard): string {
  if (c.canChange === false) return t('Оценка — менять её может постановщик или исполнитель');
  return estimateTooltip(c.estimate, activeBoardScale.value);
}

/*
 * Доска «Вехи» (жучок №245) открывается своим экраном — списком вех с ходом.
 * Канбан и список у неё остаются: веху двигают по колонкам так же, как задачу.
 * Ушли на доску другого вида — экран вех там не к чему, возвращаем канбан.
 */
// Ключ — строка, а не массив: новый массив на каждом перечитывании досок
// считался бы переменой и сбрасывал выбранный человеком канбан обратно в вехи.
watch(() => `${activeBoard.value?.id ?? ''}:${activeBoard.value?.kind ?? ''}`, () => {
  if (activeBoard.value?.kind === 'milestones') boardMode.value = 'milestones';
  else if (boardMode.value === 'milestones') boardMode.value = 'kanban';
}, { immediate: true });

/*
 * Право управления (GitLab #133): колонки, WIP, автоматизацию, архив и
 * закрытие спринта настраивает администратор, создатель доски и создатель её
 * проекта. Кнопки остальным не показываем — сервер всё равно ответит 403.
 */
const isManager = computed(() => currentUser.value?.role === 'owner' || currentUser.value?.role === 'admin');
const canManageBoard = computed(() => activeBoard.value != null && mayManageBoards([activeBoard.value]));
const canCreateBoard = computed(() => mayCreateBoardIn(
  boardGroups.value.find((g) => g.name === activeGroup.value) ?? null, isManager.value,
));
function canManageGroup(name: string): boolean {
  const g = boardGroups.value.find((x) => x.name === name);
  return !!g && mayManageBoards(g.boards.filter((b) => !b.closedAt));
}

/** Карточки колонки в выбранном порядке — правила в board-cards.ts. */
function cardsOf(columnId: number): BoardCard[] {
  return cardsInColumn(visibleCards.value, columnId, {
    sort: display.sort,
    doneLast: display.doneLast,
  });
}

/** Сумма оценок колонки — в шапке рядом со счётчиком, как в Weeek. */
function pointsOf(columnId: number): number {
  return cardsOf(columnId).reduce((a, c) => a + (c.estimate ?? 0), 0);
}

/** Занятость колонки против WIP-лимита считается по всем карточкам, не по отфильтрованным. */
function wipState(col: { id: number; wipLimit: number | null }): 'ok' | 'reached' | 'over' | null {
  if (col.wipLimit == null) return null;
  const n = cards.value.filter((c) => c.columnId === col.id).length;
  if (n > col.wipLimit) return 'over';
  if (n === col.wipLimit) return 'reached';
  return 'ok';
}

const LAST_BOARD_KEY = 'avateam.dev.last-board';
const lastBoardId = (): number | null => parseLinkId(localStorage.getItem(LAST_BOARD_KEY));

/**
 * Ссылка на доску, которой нет в списке человека: удалена или в скрытом проекте.
 *
 * Было (GitLab #135): такая ссылка молча открывала другую доску и переписывала
 * адрес — человек считал, что ему прислали не ту ссылку. Теперь экран говорит
 * «не найдена или нет доступа», а адрес остаётся прежним.
 */
const missingBoardId = ref<number | null>(null);
/** Список досок хотя бы раз загружен (пустой — тоже ответ). */
const boardsLoaded = ref(false);

/** Первые открытые доски избранных проектов — в порядке избранного. */
function favoriteOpenBoardIds(): number[] {
  return favProjects.value.flatMap((key) => {
    const g = boardGroups.value.find((x) => keyOfGroup(x.name) === key);
    const open = g?.boards.find((b) => !b.closedAt);
    return open ? [open.id] : [];
  });
}

/**
 * Какую доску открыть: ссылка (#board=<id>) → проект из адреса → последний
 * проект или доска → избранный проект → первая открытая. Закрытая — только по ссылке (GitLab #137).
 * Правила — в board-start.ts.
 */
function startChoice(linkId: number | null): StartChoice {
  const lastId = parseLinkId(localStorage.getItem(LAST_BOARD_KEY));
  if (linkId === null && projectCtx.value !== null) {
    // Адрес называет проект, но не доску: доска — его, чужую не подставляем.
    const id = boardForProject(projectCtx.value);
    if (id !== null) return { kind: 'board', id };
    if (screen.value === 'board') return { kind: 'none' };
  }
  /*
   * Последний проект переезжает между устройствами, последняя доска — нет.
   * Если здесь последней была доска другого проекта, верим проекту: на нём
   * человек остановился. Доска без проекта остаётся собой.
   */
  const last = boards.value.find((b) => b.id === lastId);
  const sameProject = last && !last.closedAt && (last.projectId == null || last.projectId === lastProject.value);
  const ofProject = sameProject || lastProject.value === null ? null : boardForProject(lastProject.value);
  return pickStartBoard({
    boards: boards.value,
    linkId,
    lastId: ofProject ?? lastId,
    favoriteIds: favoriteOpenBoardIds(),
  });
}

/** Открыть выбранное. «Не найдена» и «открытых нет» — без доски и без правки адреса. */
async function applyStartChoice(choice: StartChoice): Promise<void> {
  if (choice.kind === 'board') {
    await selectBoard(choice.id);
    return;
  }
  // Загрузка карточек прежней доски обесценена поколением и свой флаг уже не
  // снимет — снимаем здесь, иначе «Обновить» и фоновая перечитка встанут.
  ++cardsGeneration;
  ++summaryGeneration;
  cardsLoading.value = false;
  cardsError.value = '';
  missingBoardId.value = choice.kind === 'missing' ? choice.id : null;
  activeBoardId.value = null;
  cards.value = [];
  cardsBoardId.value = null;
  summary.value = null;
  boardTransitions.value = null;
  boardSprints.value = [];
  activeSprintFilterIds.value = null;
  resetSprintScreen();
}

/** Из архива возвращаем и список, и саму доску, а не только подсветку проекта. */
async function leaveArchive(): Promise<void> {
  const group = archiveBackGroup.value;
  pickedGroup.value = group;
  const current = boards.value.find((b) => b.id === activeBoardId.value);
  if (current && !current.closedAt) return;
  const first = boardGroups.value.find((g) => g.name === group)?.boards.find((b) => !b.closedAt);
  await applyStartChoice(first ? { kind: 'board', id: first.id } : startChoice(null));
}

/** «Открыть мою доску» с экрана «не найдена»: ссылку убираем, выбираем как без неё. */
async function openDefaultBoard(): Promise<void> {
  writeHash('board', null);
  await applyStartChoice(startChoice(null));
}

/**
 * Адрес поменяли руками или кнопками «назад/вперёд» — показать то, что в нём.
 *
 * Было (GitLab #136): доска читала адрес один раз при открытии раздела, и
 * #board=161 вместо #board=160 без F5 не менял ничего. Свои правки адреса
 * (writeHash) идут через replaceState и сюда не попадают — слушаем только
 * чужие.
 */
async function onHashChange(): Promise<void> {
  if (readHash('view') !== 'dev') return;
  const wikiId = parseLinkId(readHash('wiki'));
  const asked = parseDevScreen(readHash(DEV_SCREEN_KEY), wikiId != null);
  projectCtx.value = projectForLink(asked, parseLinkId(readHash(DEV_PROJECT_KEY)), lastProject.value);
  screen.value = screenWithProject(asked, projectCtx.value);
  if (readHash(DEV_PROJECT_KEY) === null && projectCtx.value !== null) writeNavHash();
  if (wikiId != null && screen.value === 'wiki') wikiPageId.value = wikiId;
  if (screen.value === 'qa') qaReleaseId.value = parseLinkId(readHash('qaRelease'));
  // Список досок ещё едет — адрес прочтёт его загрузка. Пустой загруженный
  // список — не «едет»: ссылка на чужую доску и тогда «не найдена» (#135).
  if (!boardsLoaded.value) return;
  const linkId = parseLinkId(readHash('board'));
  if (linkId === null) {
    if (screen.value !== 'board') return;
    // Доску из адреса стёрли: открытую оставляем и возвращаем её в адрес.
    // Но если адрес назвал другой проект, оставлять нечего.
    const current = boards.value.find((b) => b.id === activeBoardId.value);
    const fits = projectCtx.value === null || current?.projectId === projectCtx.value;
    if (current && !current.closedAt && fits) writeHash('board', String(current.id));
    else await applyStartChoice(startChoice(null));
    return;
  }
  if (linkId === activeBoardId.value) return;
  pickedGroup.value = null;
  await applyStartChoice(startChoice(linkId));
}
// Выбрали проект или доску на телефоне — панель уступает место экрану.
watch([currentProjectId, activeBoardId], () => { asideOnPhone.value = false; });
onMounted(() => window.addEventListener('hashchange', onHashChange));
onBeforeUnmount(() => window.removeEventListener('hashchange', onHashChange));

async function loadBoards(): Promise<void> {
  const generation = ++boardsGeneration;
  loading.value = true;
  error.value = '';
  try {
    const [list, res] = await Promise.all([api.boards.list(), api.boards.results()]);
    if (generation !== boardsGeneration) return;
    boards.value = list;
    rememberBoardKeys(list);
    boardsLoaded.value = true;
    results.value = res;
    // Имена проектов известны только теперь — переносим раскладку старого образца.
    migrateLegacyNames(boardGroups.value);
    // Доска из адреса — ссылка при входе; после выбора там всегда открытая.
    // Разошлись — значит, адрес поменяли, пока список перечитывался
    // (hashchange в это время ждёт загрузки), и прав адрес.
    const linkId = parseLinkId(readHash('board'));
    if (activeBoardId.value === null || (linkId !== null && linkId !== activeBoardId.value)) {
      await applyStartChoice(startChoice(linkId));
    }
  } catch (e) {
    if (generation === boardsGeneration) error.value = e instanceof Error && e.message ? e.message : t('Список недоступен');
  } finally {
    if (generation === boardsGeneration) loading.value = false;
  }
}

/**
 * Перечитать только сводку спринта.
 *
 * Карточки на экране мы двигаем сами и без сервера, а вот итоги («сделано
 * очков», «карточек», «не оценено», burndown) считает он. Сводка не
 * пересчитывалась ни после «Снять с доски», ни после переноса в колонку без
 * проекции статуса: карточка уезжала, а числа наверху оставались прежними.
 */
async function reloadSummary(): Promise<void> {
  if (activeBoardId.value === null || !boardNeedsSummary(activeBoard.value)) return;
  const generation = ++summaryGeneration;
  const boardId = activeBoardId.value;
  // Гасим намеренно: на экране остаётся прежняя сводка (не нули), а тихая
  // перечитка доски раз в 20 с пересчитает её снова — тост на каждый сбой
  // перечитки был бы шумом.
  const result = await api.boards.summary(boardId).catch(() => null);
  if (generation === summaryGeneration && boardId === activeBoardId.value && result) summary.value = result;
}

/**
 * Тихая перечитка доски — догнать переносы из других вкладок и от коллег
 * (GitLab #108, board-refresh.ts). Без крутилки и без тоста об ошибке: сеть
 * моргнула — следующая попытка через 20 секунд, а на экране остаётся то, что
 * было. Ответ отбрасываем, если тем временем человек сам что-то двигал,
 * тянет карточку или переключил доску.
 */
const refreshGuard = createRefreshGuard();
/*
 * Один источник тихих перечиток: таймер, возврат на вкладку и фокус окна
 * идут через одного сторожа. Было три — таймер с перечиткой, отдельный
 * обработчик возврата с полной загрузкой и фокус, — и возврат на вкладку
 * давал до четырёх пар «карточки + сводка» разом (аудит 22.10.2026).
 */
const refreshThrottle = createRefreshThrottle(BOARD_REFRESH_MIN_GAP_MS);

async function refreshQuietly(): Promise<void> {
  const boardId = activeBoardId.value;
  if (boardId === null || !boardPolls(activeBoard.value)) return;
  if (cardsLoading.value || dragCardId.value !== null || !refreshGuard.idle()) return;
  if (!refreshThrottle.take()) return;
  const mark = refreshGuard.mark();
  const generation = cardsGeneration;
  const withSummary = boardNeedsSummary(activeBoard.value);
  try {
    const [list, sum] = await Promise.all([
      api.boards.cards(boardId),
      withSummary ? api.boards.summary(boardId) : Promise.resolve(null),
    ]);
    const stillValid = refreshGuard.fresh(mark) && generation === cardsGeneration
      && boardId === activeBoardId.value && dragCardId.value === null;
    if (!stillValid) return;
    cards.value = list;
    summary.value = sum;
    syncBoardCounts(boardId, list);
  } catch {
    // Тихая перечитка: ошибку покажет следующая явная загрузка, а не фон.
  } finally {
    refreshThrottle.done();
  }
}

// Скрытая вкладка в сеть не ходит (useVisiblePolling); при возврате — одна перечитка.
useVisiblePolling(refreshQuietly, BOARD_REFRESH_MS, () => boardPolls(activeBoard.value));
onMounted(() => window.addEventListener('focus', refreshQuietly));
onBeforeUnmount(() => window.removeEventListener('focus', refreshQuietly));

/** Счётчики доски в списке слева — из её карточек, оба сразу (board-cards.ts). */
function syncBoardCounts(boardId: number, list: readonly BoardCard[]): void {
  const counts = boardCounts(list);
  boards.value = boards.value.map((b) => (b.id === boardId ? { ...b, ...counts } : b));
}

async function loadCards(): Promise<void> {
  const generation = ++cardsGeneration;
  if (activeBoardId.value === null) return;
  const boardId = activeBoardId.value;
  const currentSummaryGeneration = ++summaryGeneration;
  cardsLoading.value = true;
  cardsError.value = '';
  try {
    // Сводку спрашиваем, только если доска её показывает (спринт, закрытая).
    const [list, sum, tr] = await Promise.all([
      api.boards.cards(boardId),
      boardNeedsSummary(activeBoard.value) ? api.boards.summary(boardId) : Promise.resolve(null),
      api.boards.transitions ? api.boards.transitions(boardId).catch(() => null) : Promise.resolve(null),
    ]);
    if (generation !== cardsGeneration || boardId !== activeBoardId.value) return;
    cards.value = list;
    cardsBoardId.value = boardId;
    boardTransitions.value = tr;
    if (currentSummaryGeneration === summaryGeneration) summary.value = sum;
    /*
     * Счётчик у доски в списке слева — из того же источника, что и карточки.
     *
     * Он приезжал вместе со списком досок и после добавления карточки оставался
     * прежним: на доске три задачи, в панели «2 задач». Перечитывать весь список
     * досок ради одного числа незачем — оно уже посчитано здесь.
     *
     * Считаем незакрытые, как и сервер: выполненные видно на самой доске, а в
     * списке нужен остаток работы (жучок №56). И «из скольких» — тоже: его не
     * пересчитывали, и подпись «открыто X из Y» врала после правок (№135).
     */
    syncBoardCounts(boardId, list);
    if (boardSprints.value.length > 0) void sprintsBarRef.value?.reload();
    void loadSprintFacts();
  } catch (e) {
    if (generation === cardsGeneration) {
      const msg = e instanceof Error ? e.message : t('Не удалось загрузить карточки');
      cardsError.value = msg;
      // Карточки этой доски уже на экране — хватит тоста; пустую доску
      // объясняет полоса над колонками.
      if (cardsBoardId.value === boardId) toast.error(msg);
    }
  } finally {
    if (generation === cardsGeneration) cardsLoading.value = false;
  }
}

// Правка в панели задачи → перечитать карточки доски. Доска открыта тут же,
// рядом с панелью: несовпадение видно сразу и выглядит как поломка.
watch(() => props.changedAt, (v) => { if (v) void loadCards(); });
watch(taskScopeKey, () => {
  ++cardsGeneration;
  ++summaryGeneration;
  boards.value = [];
  boardsLoaded.value = false;
  results.value = [];
  cards.value = [];
  cardsBoardId.value = null;
  summary.value = null;
  void loadBoards();
  void loadCards();
}, { flush: 'sync' });

async function openProjectBoard(boardId: number, projectId: number): Promise<void> {
  if (!boards.value.some(b => b.id === boardId && b.projectId === projectId)) return;
  // Группу (или архив) определит сама доска, даже если раньше выбирали другую.
  pickedGroup.value = null;
  screen.value = 'board';
  await selectBoard(boardId, true);
}

/** Карточка релиза — на экране «Релизы» его продукта (GitLab #392). */
function openRelease(board: Board): void {
  pickedGroup.value = null;
  screen.value = 'roadmap';
  projectCtx.value = board.projectId;
  writeNavHash(true, { [RELEASE_KEY]: String(board.id) });
}

/** Открыть карточку релиза по boardId (из страницы релиза в вики проекта, GitLab #398). */
function openReleaseById(boardId: number): void {
  const board = boards.value.find((b) => b.id === boardId);
  if (board) { openRelease(board); return; }
  pickedGroup.value = null;
  screen.value = 'roadmap';
  writeNavHash(true, { [RELEASE_KEY]: String(boardId) });
}

/** Доска спринта с «Моей работы»: у неё может и не быть проекта. Доска релиза открывается его карточкой. */
async function openWorkBoard(boardId: number): Promise<void> {
  const target = boards.value.find((b) => b.id === boardId);
  if (!target) return;
  if (target.release) { openRelease(target); return; }
  await openBoardView(boardId);
}

async function openBoardView(boardId: number): Promise<void> {
  pickedGroup.value = null;
  screen.value = 'board';
  await selectBoard(boardId, true);
}

/** Открыть доску; push — человек перешёл на неё сам, и «Назад» вернёт прежний экран. */
async function selectBoard(id: number, push = false): Promise<void> {
  missingBoardId.value = null;
  activeBoardId.value = id;
  localStorage.setItem(LAST_BOARD_KEY, String(id));
  // Адрес всегда показывает открытую доску на экране доски — его можно скопировать и отправить.
  if (screen.value === 'board') {
    projectCtx.value = boards.value.find((b) => b.id === id)?.projectId ?? null;
    writeNavHash(push, { board: String(id) });
  }
  cards.value = [];
  cardsBoardId.value = null;
  summary.value = null;
  boardTransitions.value = null;
  boardSprints.value = [];
  activeSprintFilterIds.value = null;
  resetSprintScreen();
  await loadCards();
}

/** Вопрос перед переносом: вернуть закрытую в работу или положить сверх WIP-лимита. */
function askMoveConsent(message: string, kind: 'reopen' | 'wip'): Promise<boolean> {
  return confirmAction(message, consentHelp(kind));
}

function onDragStart(card: BoardCard): void {
  dragCardId.value = card.id;
}

// Ранг между соседями: кладём карточку между rank соседних, чтобы не
// перенумеровывать всю колонку при каждом переносе.
function rankBetween(list: BoardCard[], index: number): number {
  const prev = list[index - 1]?.rank;
  const next = list[index]?.rank;
  if (prev == null && next == null) return 1000;
  if (prev == null) return (next ?? 0) - 1;
  if (next == null) return prev + 1;
  return (prev + next) / 2;
}

/**
 * Перенос в колонку, которая закрывает задачу: открытые подзадачи — только с
 * согласием (жучок №226). Сервер отвечает 409 open_children, спрашиваем и
 * повторяем с флагом. null — человек отказался, ничего не перенесено.
 */
async function moveClosingChildren(
  id: number, columnId: number, rank?: number, fromBoardId?: number, comment?: string,
): Promise<{ statusChanged: boolean } | null> {
  let statusChanged = false;
  let reasonProvided = true;
  // Снаружи — согласие закрыть открытые подзадачи (жучок №226), внутри —
  // вернуть закрытую в работу (№148, №158), WIP-лимит (GitLab #107) и причина
  // возврата (#404): подтверждения копятся и не запрашиваются повторно.
  const moved = await withOpenChildrenConsent(
    (closeChildren) => moveWithReopenConsent(async (opts) => {
      reasonProvided = true;
      const result = await withReturnReasonPrompt(
        async (returnAnswer) => {
          ({ statusChanged } = await api.boards.move(
            id, columnId, rank, fromBoardId, {
              ...opts,
              ...(closeChildren ? { closeChildren } : {}),
              ...(comment !== undefined ? { comment } : {}),
              ...(returnAnswer ?? {}),
            },
          ));
          return true as const;
        },
        () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
      );
      if (result === undefined) reasonProvided = false;
    }, askMoveConsent),
    (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
  );
  return moved && reasonProvided ? { statusChanged } : null;
}

/** Можно ли двигать карточку: наблюдатель и посторонний — только смотрят (жучки №228, №230). */
function canMoveCard(c: BoardCard): boolean {
  return !activeBoard.value?.closedAt && c.canChange !== false;
}

function onColumnDragOver(columnId: number, e: DragEvent): void {
  if (dragCardId.value !== null && isColumnDisallowed(columnId)) {
    if (dragOverColumn.value === columnId) dragOverColumn.value = null;
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    return;
  }
  e.preventDefault();
  dragOverColumn.value = columnId;
}

function onCardDragOver(columnId: number, cardId: number, e: DragEvent): void {
  if (dragCardId.value !== null && isColumnDisallowed(columnId)) {
    if (dragOverColumn.value === columnId) dragOverColumn.value = null;
    if (dragOverCard.value === cardId) dragOverCard.value = null;
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    return;
  }
  e.preventDefault();
  dragOverCard.value = cardId;
  dragOverColumn.value = columnId;
}

async function executeCardMove(card: BoardCard, columnId: number, rank: number, comment?: string): Promise<void> {
  // Показываем перенос сразу, не дожидаясь сервера: иначе карточка «прыгает»
  // обратно на время запроса. При ошибке возвращаем на место.
  const id = card.id;
  const before = cards.value;
  const generation = cardsGeneration;
  refreshGuard.begin();
  cards.value = cards.value.map((c) => (c.id === id ? { ...c, columnId, rank } : c));
  try {
    const moved = await moveClosingChildren(id, columnId, rank, undefined, comment);
    if (!moved) { if (generation === cardsGeneration) cards.value = before; return; }
    if (moved.statusChanged) await loadCards();
    // Итоги пересчитывает сервер: перенос меняет «сделано очков» и burndown
    // даже тогда, когда статус не поменялся (колонка без проекции).
    await reloadSummary();
  } catch (e) {
    if (generation === cardsGeneration) cards.value = before;
    toast.error(e instanceof Error ? e.message : t('Не удалось перенести карточку'));
  } finally {
    refreshGuard.end();
  }
}

async function confirmTransitionComment(): Promise<void> {
  const pending = pendingTransition.value;
  const text = transitionComment.value.trim();
  if (!pending || !text) return;
  const card = cards.value.find((c) => c.id === pending.cardId);
  pendingTransition.value = null;
  transitionComment.value = '';
  if (!card) return;
  await executeCardMove(card, pending.columnId, pending.rank, text);
}

async function onDrop(columnId: number, beforeCardId?: number): Promise<void> {
  const id = dragCardId.value;
  dragCardId.value = null;
  dragOverColumn.value = null;
  dragOverCard.value = null;
  if (id === null || id === beforeCardId) return;
  const card = cards.value.find((c) => c.id === id);
  if (!card) return;
  if (card.canChange === false) { toast.error(t('Вы наблюдатель этой задачи — двигать её нельзя')); return; }

  const targetCol = activeBoard.value?.columns.find((c) => c.id === columnId);
  const dropCheck = targetCol
    ? evaluateColumnDrop(card, targetCol, boardTransitions.value)
    : { allowed: true, requireComment: false };
  if (!dropCheck.allowed) {
    toast.error(dropCheck.reason ?? t(FORBIDDEN_TRANSITION_HINT));
    return;
  }

  const columnCards = cards.value
    .filter((c) => c.columnId === columnId && c.id !== id)
    .sort((a, b) => a.rank - b.rank || a.id - b.id);
  const index = beforeCardId != null
    ? columnCards.findIndex((c) => c.id === beforeCardId)
    : columnCards.length;
  const rank = rankBetween(columnCards, index < 0 ? columnCards.length : index);
  if (card.columnId === columnId && card.rank === rank) return;

  if (targetCol && isDoneTarget(targetCol) && card.columnId !== columnId && (card.blockedByCount || card.git?.unreleased)
    && !(await blockerDialog.value?.ask(card, targetCol.name))) return;

  if (dropCheck.requireComment) {
    pendingTransition.value = {
      cardId: card.id,
      cardTitle: card.title,
      columnId,
      columnName: targetCol?.name ?? '',
      rank,
    };
    transitionComment.value = '';
    return;
  }

  await executeCardMove(card, columnId, rank);
}

/**
 * Стадия колонки — не оформление, а поведение: по ней кружок «выполнить» ищет
 * «Готово». До 14.09.2026 её нельзя было изменить нигде, и доски, приехавшие
 * импортом из Weeek, получили все колонки «В работе» — колонка с названием
 * «Готово» на них не работала, и починить это было нечем (жучок №55).
 */
async function setColumnStage(columnId: number, stage: string): Promise<void> {
  try {
    await api.boards.patchColumn(columnId, { stage });
    await loadBoards();
    toast.success(t('Стадия колонки изменена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить стадию'));
  }
}

/** Колонка, которую сейчас тащат за шапку. */
const dragColumn = ref<number | null>(null);
const dragOverColumnHead = ref<number | null>(null);

/**
 * Переставить колонки перетаскиванием шапки.
 *
 * Ряд колонок складывался в порядке заведения и не правился нигде: колонка,
 * добавленная позже, навсегда оставалась последней — «Можно тестировать»
 * правее «Готово» (жучок №57).
 *
 * В отличие от списка досок слева, этот порядок НЕ личный: колонка — этап
 * работы, и он у команды общий, поэтому уезжает на сервер, а не в настройки
 * вида. Раскладку показываем сразу, не дожидаясь ответа: иначе колонка
 * возвращается на место и через полсекунды уезжает снова.
 */
async function dropColumnOn(targetId: number): Promise<void> {
  const from = dragColumn.value;
  dragColumn.value = null;
  dragOverColumnHead.value = null;
  const board = activeBoard.value;
  if (from == null || !board || from === targetId) return;

  const current = board.columns.map((c) => c.id);
  const order = moveInOrder(current, from, targetId, current);
  const byId = new Map(board.columns.map((c) => [c.id, c]));
  const reordered = order
    .map((id, i) => { const c = byId.get(id); return c ? { ...c, position: i } : null; })
    .filter((c): c is NonNullable<typeof c> => c !== null);

  const before = boards.value;
  const generation = boardsGeneration;
  const scope = taskScopeKey.value;
  boards.value = boards.value.map((b) => (b.id === board.id ? { ...b, columns: reordered } : b));
  try {
    await api.boards.reorderColumns(board.id, order);
  } catch (e) {
    if (generation === boardsGeneration && scope === taskScopeKey.value) boards.value = before;
    toast.error(e instanceof Error ? e.message : t('Не удалось переставить колонки'));
  }
}

async function setColumnColor(columnId: number, color: string | null): Promise<void> {
  const prevBoards = boards.value;
  const generation = boardsGeneration;
  const scope = taskScopeKey.value;
  boards.value = boards.value.map((b) => ({
    ...b,
    columns: b.columns.map((c) => (c.id === columnId ? { ...c, color } : c)),
  }));
  try {
    await api.boards.patchColumn(columnId, { color });
  } catch (e) {
    if (generation === boardsGeneration && scope === taskScopeKey.value) boards.value = prevBoards;
    toast.error(e instanceof Error ? e.message : t('Не удалось сменить цвет'));
  }
}

/**
 * Удалить колонку. Пустую — сразу; непустую — только вместе с ответом на вопрос
 * «а куда денутся карточки»: сервер откажет, пока не сказано куда, и правильно
 * сделает — эти карточки чья-то работа.
 */
async function removeColumn(col: { id: number; name: string }): Promise<void> {
  const board = activeBoard.value;
  if (!board) return;
  const columnCardCount = cards.value.filter((c) => c.columnId === col.id).length;
  const others = board.columns.filter((c) => c.id !== col.id);
  if (others.length === 0) { toast.error(t('Нельзя удалить единственную колонку')); return; }

  let moveTo: number | null = null;
  if (columnCardCount > 0) {
    const names = others.map((c, i) => `${i + 1}. ${c.name}`).join('\n');
    const answer = await openPromptDialog({
      title: t('Удалить колонку «{v0}»?', { v0: col.name }),
      message: t('В колонке {v0} задач. Куда их перенести?\n\n{v1}\n\nУкажите номер колонки:', { v0: columnCardCount, v1: names }),
      defaultValue: '1',
      required: true,
      confirmLabel: t('Перенести и удалить'),
    });
    if (answer == null) return;
    const idx = Number(answer.trim()) - 1;
    const target = others[idx];
    if (!target) { toast.error(t('Такой колонки нет')); return; }
    moveTo = target.id;
  } else if (!(await confirmAction(t('Удалить пустую колонку «{v0}»?', { v0: col.name }), {'effect': t('Колонка исчезнет с доски.'), 'scope': t('Только выбранная пустая колонка.'), 'undo': t('Создайте колонку заново и настройте её правила.')}))) {
    return;
  }

  try {
    const { moved } = await api.boards.deleteColumn(board.id, col.id, moveTo);
    toast.success(moved > 0 ? t('Колонка удалена, задач перенесено: {v0}', { v0: moved }) : t('Колонка удалена'));
    await loadBoards();
    await loadCards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить колонку'));
  }
}

/** Переименовать колонку. Пустое имя не сохраняем: колонка без названия не читается. */
async function renameColumn(columnId: number, raw: string): Promise<void> {
  const name = raw.trim().slice(0, 60);
  const current = activeBoard.value?.columns.find((c) => c.id === columnId);
  if (!current || !name || name === current.name) return;

  const prev = boards.value;
  const generation = boardsGeneration;
  const scope = taskScopeKey.value;
  boards.value = boards.value.map((b) => ({
    ...b,
    columns: b.columns.map((c) => (c.id === columnId ? { ...c, name } : c)),
  }));
  try {
    await api.boards.patchColumn(columnId, { name });
  } catch (e) {
    if (generation === boardsGeneration && scope === taskScopeKey.value) boards.value = prev;
    toast.error(e instanceof Error ? e.message : t('Не удалось переименовать колонку'));
  }
}

async function setWipLimit(columnId: number, raw: string): Promise<void> {
  const limit = parseWipLimit(raw);
  if (limit === undefined) {
    toast.error(t('Предел — целое число задач'));
    return;
  }
  const prevBoards = boards.value;
  const generation = boardsGeneration;
  const scope = taskScopeKey.value;
  boards.value = boards.value.map((b) => ({
    ...b,
    columns: b.columns.map((c) => (c.id === columnId ? { ...c, wipLimit: limit } : c)),
  }));
  try {
    await api.boards.patchColumn(columnId, { wipLimit: limit });
  } catch (e) {
    if (generation === boardsGeneration && scope === taskScopeKey.value) boards.value = prevBoards;
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить предел'));
  }
}

/** Срок красный, только если его день прошёл и задача не закрыта (GitLab #152, board-colors.ts). */
function dueClass(c: BoardCard): string {
  return isDueOverdue(c.dueAt, isDoneCard(c)) ? 'text-destructive' : 'text-muted-foreground';
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
}

async function removeCard(card: BoardCard): Promise<void> {
  if (activeBoardId.value === null) return;
  const boardName = activeBoard.value?.name;
  const ok = await confirmAction(
    boardName ? t('Снять «{v0}» с доски «{v1}»?', { v0: card.title, v1: boardName }) : t('Снять «{v0}» с доски?', { v0: card.title }),
    {
      effect: t('Карточка исчезнет с этой доски, сама задача останется в системе.'),
      scope: t('Только размещение на текущей доске; сама задача и её история не удаляются.'),
      undo: t('Добавьте задачу обратно на доску через кнопку поиска карточек в колонке.'),
    },
  );
  if (!ok) return;
  const before = cards.value;
  const generation = cardsGeneration;
  const boardId = activeBoardId.value;
  cards.value = cards.value.filter((c) => c.id !== card.id);
  try {
    const { keptProject } = await api.boards.removeCard(boardId, card.id);
    // Счётчик в списке слева оставался прежним до F5 (жучок №135).
    if (generation === cardsGeneration && boardId === activeBoardId.value) syncBoardCounts(boardId, cards.value);
    if (boardId === activeBoardId.value && boardSprints.value.length > 0) void sprintsBarRef.value?.reload();
    await reloadSummary();
    // Проект закрытой доски сервер оставляет задаче, чтобы она не открылась
    // всем, — говорим об этом, а не меняем молча (жучок №158).
    toast.success(keptProject
      ? t('Карточка снята с доски. Задача осталась в закрытом проекте «{v0}»', { v0: keptProject.title ?? `#${keptProject.id}` })
      : t('Карточка снята с доски'));
  } catch (e) {
    if (generation === cardsGeneration) cards.value = before;
    toast.error(e instanceof Error ? e.message : t('Не удалось снять карточку'));
  }
}

function startEstimate(card: BoardCard): void {
  editingEstimate.value = card.id;
  estimateInput.value = card.estimate == null ? '' : formatEstimate(card.estimate, activeBoardScale.value);
}

async function saveEstimatePoints(card: BoardCard, points: number | null): Promise<void> {
  editingEstimate.value = null;
  if (points === card.estimate) return;
  try {
    await api.boards.setEstimate(card.id, points);
    await loadCards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить оценку'));
  }
}

// Пустое поле снимает оценку: иначе от ошибочно поставленной цифры нельзя
// было бы избавиться, а спринт считал бы очки, которых никто не давал.
async function saveEstimate(card: BoardCard): Promise<void> {
  const parsed = parseEstimate(estimateInput.value, activeBoardScale.value);
  editingEstimate.value = null;
  if (parsed === 'invalid') {
    toast.error(t('Некорректная оценка'));
    return;
  }
  await saveEstimatePoints(card, parsed);
}

function startRename(columnId: number, current: string): void {
  editingColumn.value = columnId;
  columnName.value = current;
}

// Переименование сохраняем сразу по Enter или потере фокуса: колонка — не
// форма, отдельная кнопка «Сохранить» здесь только мешала бы.
async function saveColumnName(): Promise<void> {
  const id = editingColumn.value;
  const name = columnName.value.trim();
  editingColumn.value = null;
  if (id === null || name.length === 0) return;
  const col = activeBoard.value?.columns.find((c) => c.id === id);
  if (!col || col.name === name) return;
  const previous = col.name;
  boards.value = boards.value.map((b) => ({
    ...b,
    columns: b.columns.map((c) => (c.id === id ? { ...c, name } : c)),
  }));
  try {
    await api.boards.patchColumn(id, { name });
  } catch (e) {
    boards.value = boards.value.map((b) => ({
      ...b,
      columns: b.columns.map((c) => (c.id === id ? { ...c, name: previous } : c)),
    }));
    toast.error(e instanceof Error ? e.message : t('Не удалось переименовать колонку'));
  }
}

// После закрытия перечитываем всё: у доски появился признак закрытия, итог
// добавился в скорость, а незакрытые карточки уехали на другую доску.
async function onSprintClosed(): Promise<void> {
  await loadBoards();
  await loadCards();
}

async function addColumn(): Promise<void> {
  const name = newColumnName.value.trim();
  addingColumn.value = false;
  newColumnName.value = '';
  if (!name || activeBoardId.value === null) return;
  try {
    const col = await api.boards.addColumn(activeBoardId.value, name);
    boards.value = boards.value.map((b) =>
      b.id === activeBoardId.value ? { ...b, columns: [...b.columns, col] } : b
    );
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось добавить колонку'));
  }
}

/** Кружок подзадачи в карточке — как в Weeek: щелчок закрывает подзадачу. */
async function completeSubtask(sub: { id: number; done: boolean }): Promise<void> {
  if (sub.done) return;
  try {
    if (!(await blockerDialog.value?.ask(sub.id))) return;
    await api.setStatus(sub.id, 'done');
    await loadCards();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось завершить подзадачу'));
  }
}

function columnOf(c: BoardCard): Board['columns'][number] | undefined {
  return activeBoard.value?.columns.find((x) => x.id === c.columnId);
}

/** Кружок-чекбокс на карточке — как в Weeek: щелчок завершает задачу
 * переносом в колонку «Готово» этой доски (проекция статуса сделает своё).
 * Закрытой считается и отменённая в «Бэклоге» — по статусу (жучок №134). */
function isDoneCard(c: BoardCard): boolean {
  return isClosedCard(c, columnOf(c));
}

/** Подпись конечного статуса, когда колонка о нём молчит (жучок №134). */
function statusBadge(c: BoardCard): string | null {
  return closedStatusBadge(c, columnOf(c));
}

/**
 * Кружок на карточке: выполнить или вернуть в работу.
 *
 * У выполненной карточки кружок не делал ничего — отменить ошибочное
 * выполнение можно было только перетаскиванием, и то если знать куда. Жучок №42.
 *
 * Выключенная «Автоматизация доски» соблюдается и здесь: кружок только меняет
 * статус, карточка остаётся в своей колонке (жучок №217, card-completion.ts).
 */
async function uncompleteCard(c: BoardCard): Promise<void> {
  const board = activeBoard.value;
  const step = uncompleteStep(board?.columns ?? [], board?.moveOnStatus === true, c.columnId);
  if (!step) { toast.error(t('Некуда вернуть: на доске нет рабочей колонки')); return; }
  if (step.kind === 'status') {
    await setCardStatus(c, step.statusKey, t('Задача снова в работе'), t('Не удалось вернуть задачу'));
    return;
  }
  const back = step.column;
  const before = cards.value;
  const generation = cardsGeneration;
  refreshGuard.begin();
  cards.value = cards.value.map((x) => (x.id === c.id ? { ...x, columnId: back.id } : x));
  try {
    let returned = true;
    const moved = await moveWithReopenConsent(async (opts) => {
      const res = await withReturnReasonPrompt(
        (returnAnswer) => api.boards.move(c.id, back.id, undefined, undefined, { ...opts, ...(returnAnswer ?? {}) }),
        () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
      );
      if (res === undefined) returned = false;
    }, askMoveConsent);
    if (!moved || !returned) {
      if (generation === cardsGeneration) cards.value = before;
      return;
    }
    await loadCards();
    toast.success(t('Задача вернулась в «{v0}»', { v0: back.name }));
  } catch (e) {
    if (generation === cardsGeneration) cards.value = before;
    toast.error(e instanceof Error ? e.message : t('Не удалось вернуть задачу'));
  } finally {
    refreshGuard.end();
  }
}

/** Сменить только статус задачи: карточка остаётся там, где её положили. */
async function setCardStatus(c: BoardCard, statusKey: string, ok: string, fail: string): Promise<void> {
  try {
    // Автоперенос выключен — меняется только статус; открытые подзадачи и тут
    // закрываются лишь с согласием (жучок №226).
    const done = await withReturnReasonPrompt(
      (returnAnswer) => withOpenChildrenConsent(
        (closeChildren) => api.setStatus(
          c.id,
          statusKey,
          undefined,
          { ...(closeChildren ? { closeChildren } : {}), ...(returnAnswer ?? {}) },
        ),
        (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
      ),
      () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
    );
    if (done === undefined) return;
    await loadCards();
    toast.success(ok);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : fail);
  }
}

async function completeCard(c: BoardCard): Promise<void> {
  const board = activeBoard.value;
  const step = completeStep(board?.columns ?? [], board?.moveOnStatus === true);
  if (!step) {
    /*
     * Прежний текст «На доске нет колонки „Готово“» человека обманывал: колонка
     * с таким названием чаще всего есть, но у неё другая стадия — а ищем мы по
     * стадии. Жучок №55: «На доске есть колонка готово, но не могу завершить».
     * Поэтому называем настоящую причину и говорим, где чинить.
     */
    const named = board?.columns.find((x) => /готов/i.test(x.name));
    toast.error(named
      ? t('У колонки «{v0}» не задана стадия «Готово». Меню колонки → «Что значит колонка»', { v0: named.name })
      : t('На доске нет колонки со стадией «Готово». Задайте её в меню колонки'));
    return;
  }
  if ((c.blockedByCount || c.git?.unreleased) && !(await blockerDialog.value?.ask(c, step.kind === 'move' ? step.column.name : undefined))) return;
  if (step.kind === 'status') {
    await setCardStatus(c, step.statusKey, t('Задача выполнена'), t('Не удалось выполнить задачу'));
    return;
  }
  const done = step.column;
  if (c.columnId === done.id) return;
  const before = cards.value;
  const generation = cardsGeneration;
  refreshGuard.begin();
  cards.value = cards.value.map((x) => (x.id === c.id ? { ...x, columnId: done.id } : x));
  try {
    const moved = await moveClosingChildren(c.id, done.id);
    if (!moved) { if (generation === cardsGeneration) cards.value = before; return; }
    const { statusChanged } = moved;
    // Без смены статуса карточки не перечитываем — свои мы уже передвинули, —
    // но очки «сделано» и сгорание считает сервер: без перечитки сводки они
    // оставались прежними (аудит QA 16.10.2026, L7).
    if (statusChanged) await loadCards();
    else void reloadSummary();
    toast.success(t('Задача выполнена'));
  } catch (e) {
    if (generation === cardsGeneration) cards.value = before;
    toast.error(e instanceof Error ? e.message : t('Не удалось выполнить задачу'));
  } finally {
    refreshGuard.end();
  }
}

async function onBoardCreated(board: Board): Promise<void> {
  boards.value = [...boards.value, board];
  // Завели из «Настроек» — там и остаёмся: доску собираются настраивать.
  if (screen.value === 'settings') return;
  await selectBoard(board.id, true);
}

const filteredCount = computed<number>(() => (sprintMode.value ? scopeCards.value : cards.value).length - visibleCards.value.length);

/** Подписи закрытой доски: итог и что на ней сейчас (GitLab #139, board-closing.ts). */
const closedView = computed<ClosingView | null>(() => {
  const closing = summary.value?.closing;
  if (!activeBoard.value?.closedAt || !closing) return null;
  return closingView(closing, summary.value?.totalCards ?? 0);
});

// Видимые карточки: фильтр — предикат поверх загруженного, как в Weeek,
// где фильтры не меняют данные, а сужают представление.
const visibleCards = computed<BoardCard[]>(() => {
  const text = filterText.value.trim().toLowerCase();
  return cards.value.filter((c) => {
    if (activeSprintFilterRecordIds.value !== null && !activeSprintFilterRecordIds.value.has(c.id)) return false;
    if (!display.showDone && isDoneCard(c)) return false;
    /*
     * Переключатель «Подзадачи» стоит в «Отображении задач» рядом с
     * «Выполненными» — то есть обещает убрать сами карточки, а убирал только
     * чек-лист на родителе. Подзадача на доске остаётся отдельной карточкой,
     * и именно её человек и хочет спрятать.
     */
    if (!display.showSubtasks && c.parentId != null) return false;
    if (filterAssignees.value.length
      && !c.assignees.some((a) => filterAssignees.value.includes(a.id))) return false;
    // Закрытая задача не просрочена, независимо от фильтра кода.
    if (filterOverdue.value && !isDueOverdue(c.dueAt, isDoneCard(c))) return false;
    if (!matchesBlockerFilter(c, filterBlocker.value)) return false;
    if (!matchesCardMetaFilters(c, {
      severity: filterSeverity.value || null,
      component: filterComponent.value || null,
      environment: filterEnvironment.value || null,
      discipline: filterDiscipline.value || null,
    })) return false;
    if (!matchesGitFilter(c, filterGit.value)) return false;
    if (sprintMode.value && !matchesPick(c, activePick.value, pickContext.value)) return false;
    if (sprintMode.value && filterTag.value && !c.tags.includes(filterTag.value)) return false;
    if (text && !c.title.toLowerCase().includes(text) && !boardCardKey(c.seq, c.id, activeBoard.value?.projectTaskKey).toLowerCase().includes(text)
      // Старое написание AVA-… тоже находит задачу проекта со своим ключом.
      && !boardCardKey(c.seq, c.id).toLowerCase().includes(text)) return false;
    return true;
  });
});

/*
 * Доска сама не знает о чужих правках: карточка, на которую человека добавили
 * наблюдателем, появлялась только после «Обновить» (жучок №230, доп.).
 * Возврат на вкладку и фокус окна перечитывают карточки через тихую
 * перечитку (refreshQuietly выше) — не чаще раза в BOARD_REFRESH_MIN_GAP_MS.
 */

onMounted(async () => {
  // Справочник тегов: цвета чипов на карточках берутся из него.
  void loadTags();
  await loadBoards();
  try {
    // Фильтр по исполнителю: действующие учётки, агенты первыми (lib/people.ts).
    users.value = pickerPeople(await api.users(), { includeNonAssignable: true });
  } catch {
    users.value = [];
  }
});

</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
    <!-- Полноэкранная загрузка — только пока досок ещё нет вовсе.
         Было (аудит QA 16.10.2026, M8): любая перечитка досок (после настроек,
         удаления, смены области) размонтировала весь раздел — вкладки, открытую
         статью Вики, «Мои задачи» — и собирала заново; а при ошибке оставался
         один красный текст без выхода. Стало: раздел живёт, ошибка — полосой
         над вкладками с «Повторить». -->
    <div v-if="loading && !boards.length && !error" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка досок…') }} </div>

    <template v-else>
      <div
        v-if="error"
        role="alert"
        class="flex items-center gap-3 rounded-md border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-sm text-[var(--tone-danger-fg)]"
      >
        <span class="min-w-0 flex-1">{{ t('Не удалось загрузить доски:') }} {{ error }}</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          class="h-auto min-h-6 shrink-0 rounded-md border-[var(--tone-danger-border)] bg-transparent px-2 py-0.5 text-xs font-normal text-[var(--tone-danger-fg)] shadow-none hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] disabled:opacity-50"
          :disabled="loading"
          @click="loadBoards()"
        > {{ t('Повторить') }} </Button>
      </div>

      <!-- Уровень 1 — над проектами; уровень 2 — внутри проекта (GitLab #387). -->
      <div class="flex min-w-0 flex-col gap-1.5 border-b border-border/80" :class="level === 'project' ? 'pb-0' : 'pb-2'">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <DevNavTabs
            class="max-w-full" name="top" :label="t('Разработка: над проектами')" panel-id="dev-screen"
            :items="topItems" :current="activeTopItem(screen, currentProjectId)" @open="openTop"
          />
          <div class="ml-auto flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-test="dev-glossary-btn"
              :aria-label="t('Словарь раздела «Разработка»')"
              :title="t('Словарь раздела «Разработка»: продукт, релиз, веха, спринт, разбор, бэклог')"
              class="shrink-0 gap-1.5 rounded-md border-border/60 bg-background px-2 text-muted-foreground shadow-none hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
              @click="openGlossary()"
            >
              <BookOpen class="size-3.5" aria-hidden="true" />
              <span class="hidden sm:inline">{{ t('Словарь') }}</span>
            </Button>
            <!-- «Чьи задачи» — здесь, а не в шапке приложения (22.11.2026). -->
            <TaskScopePicker v-if="level === 'top' && screen !== 'mine'" />
          </div>
        </div>
        <div v-if="level === 'project'" class="flex min-w-0 flex-wrap items-center gap-2" data-test="dev-project-bar">
          <DevProjectSwitcher
            :title="projectTitle"
            :project-id="currentProjectId"
            :loose-open="screen === 'board' && activeBoard !== null && activeBoard.projectId === null"
            :archive-open="screen === 'board' && activeGroup === ARCHIVE_GROUP"
            :groups="boardGroups"
            :visible-groups="visibleGroups"
            :archived-count="archivedBoards.length"
            :strip="showProductStrip ? strip : null"
            :scope="productScope"
            :scope-ids="scopeIds"
            :can-manage-group="canManageGroup"
            :can-set-visibility="canManageProjectVisibility"
            @pick="switchProject"
            @pick-loose="navigate('board', null)"
            @open-archive="openArchive"
            @create="startProjectCreate('project')"
            @open-card="openProjectCard"
            @visibility="openProjectVisibility"
            @rename="renameProject"
            @archive="askArchiveProject"
            @archive-drop="onProjectDrop"
            @scope="setProductScope"
          />
          <!-- На телефоне пункты — своей строкой под переключателем. -->
          <DevNavTabs
            class="order-last w-full md:order-none md:w-auto md:flex-1" name="project" :label="t('Проект «{v0}»', { v0: projectTitle })" panel-id="dev-screen"
            :items="projectItems" :current="screen" @open="openInProject"
          />
          <TaskScopePicker class="ml-auto" />
        </div>
      </div>
    </template>

    <div
      v-if="!loading || boards.length || error"
      id="dev-screen" role="tabpanel" :aria-labelledby="panelLabelId"
      class="flex min-h-0 flex-1 gap-3 overflow-hidden"
    >
      <!-- Постоянное сворачиваемое левое меню проектов и досок на всех экранах «Разработки». -->
      <DevSidebarRail
        v-if="showSidebarRail"
        :open="asideOpen"
        :width="boardsWidth"
        :active-group="sidebarActiveGroup"
        :active-board-id="screen === 'board' ? activeBoardId : null"
        :groups="boardGroups"
        :visible-groups="visibleGroups"
        :archive-groups="archiveGroups"
        :archived-count="archivedBoards.length"
        :archive-back-group="archiveBackGroup"
        :scope-ids="scopeIds"
        :can-create-board="canCreateBoard"
        :can-manage-group="canManageGroup"
        :can-set-visibility="canManageProjectVisibility"
        :drag-card-id="dragCardId"
        :short-date="shortDate"
        @update:open="(v) => { asideOpen = v; }"
        @select-board="(id) => openWorkBoard(id)"
        @pick-project="(id) => switchProject(id)"
        @pick-loose="navigate('board', null)"
        @open-archive="openArchive"
        @leave-archive="leaveArchive"
        @unarchive="unarchive"
        @create-board="createOpen = true"
        @create-project="projectCreateOpen = true"
        @open-card="openProjectCard"
        @visibility="openProjectVisibility"
        @rename="renameProject"
        @archive="askArchiveProject"
        @move-card-to-board="moveCardToBoard"
        @drop-board="dropBoardOn"
        @archive-drop="onProjectDrop"
        @start-resize="startBoardsResize"
        @resize-step="stepBoardsResize"
      />

      <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
      <!-- Отбор по продукту — там, где показаны все проекты: внутри одного проекта сужать нечего; верхнее дерево вики глобальное. -->
      <DevProductStrip
        v-if="showProductStrip && screen !== 'mine' && screen !== 'projects' && screen !== 'wiki' && (level === 'top' || (currentProjectId === null && screen !== 'board'))"
        :strip="strip" :scope="productScope" @pick="setProductScope"
      />

      <DevIntakeView
        v-if="screen === 'intake'"
        :boards="screenBoards"
        :project-id="currentProjectId"
        :project-ids="screenProjectIds"
        :users="users"
        @open-record="(id) => emit('open-record', id)"
        @open-settings="(pid) => openProjectSettings(pid, 'intake')"
        @changed="loadBoards()"
      />

      <DevIdeasView
        v-if="screen === 'ideas' && currentProjectId !== null"
        :key="`ideas-${currentProjectId}`"
        :project-id="currentProjectId"
        :changed-at="changedAt"
        @open-record="(id) => emit('open-record', id)"
        @changed="loadBoards()"
      />

      <DevBacklogView
        v-if="screen === 'backlog' && currentProjectId !== null"
        :key="`backlog-${currentProjectId}`"
        :project-id="currentProjectId" :project-name="projectTitle" :boards="screenBoards"
        @open-record="(id) => emit('open-record', id)"
        @open-board="(id) => currentProjectId !== null && openProjectBoard(id, currentProjectId)"
        @changed="loadBoards()"
      />

      <DevMyWork
        v-if="screen === 'mine'"
        :boards="boards" :users="users" :last-board-id="lastBoardId()"
        @open-record="(id) => emit('open-record', id)"
        @open-board="openWorkBoard"
        @open-intake="(projectId) => navigate('intake', projectId)"
        @open-releases="openTop('roadmap')"
        @created="loadBoards()"
      />

      <DevProjectsScreen
        v-if="screen === 'projects'"
        :boards="boards" :strip="strip" :scope="productScope" :scope-ids="scopeIds" :archived="archivedBoards.length" :project-actions="projectActionsOf"
        @open="navigate" @open-board="openProjectBoard" @open-settings="openProjectSettings" @open-archive="openArchive"
        @create="startProjectCreate" @manage="manageProject" @pick-scope="setProductScope" @changed="loadBoards()"
      >
        <!-- Прежний список с карточкой рядом открывается на том, где человек работал: до него один щелчок. -->
        <template #analytics="{ openId }">
          <DevProjects
            :key="`analytics-${openId ?? 'last'}`"
            :boards="scopedBoards"
            :project-ids="scopeIds"
            :open-project-id="openId ?? (lastProject !== null && groupOfProject(lastProject) && (!scopeIds || scopeIds.has(lastProject)) ? lastProject : null)"
            :project-actions="projectActionsOf"
            @open-board="openProjectBoard"
            @open-project="openProjectCard"
            @open-release="openReleaseById"
            @open-version="(pid) => navigate('code', pid ?? currentProjectId)"
            @project-named="onProjectNamed"
            @manage="manageProject"
            @changed="loadBoards()"
          />
        </template>
      </DevProjectsScreen>
      <DevOverview
        v-if="screen === 'overview' && currentProjectId !== null"
        :key="`overview-${currentProjectId}`"
        :project-id="currentProjectId" :boards="boards" :users="users" :last-board-id="lastBoardId()"
        :actions="projectActionsOf(currentProjectId)"
        @open-record="(id) => emit('open-record', id)"
        @open-screen="openInProject"
        @open-board="openWorkBoard"
        @open-page="openWikiPage"
        @open-project="openProjectCard"
        @open-release="openReleaseById"
        @open-version="(pid) => navigate('code', pid ?? currentProjectId)"
        @project-named="onProjectNamed"
        @manage="manageProject"
        @created="loadBoards()"
        @changed="loadBoards()"
      />
      <DevCodeView
        v-if="screen === 'code' && currentProjectId !== null"
        :key="`code-${currentProjectId}`"
        :project-id="currentProjectId"
        @open-record="(id) => emit('open-record', id)"
        @open-settings="openSettingsSection"
        @project-named="onProjectNamed"
      />
      <DevProjectSettings
        v-if="screen === 'settings' && currentProjectId !== null"
        :key="`settings-${currentProjectId}`"
        :project-id="currentProjectId"
        :boards="boards"
        :active-board-id="activeBoardId"
        :users="users"
        :project-options="projectOptions"
        :can-create-board="mayCreateBoardIn(groupOfProject(currentProjectId) ?? null, isManager)"
        :actions="projectActionsOf(currentProjectId)"
        @changed="onSettingsChanged"
        @board-deleted="onBoardDeleted"
        @create-board="createOpen = true"
        @unarchive="unarchive"
        @manage="manageProject"
        @project-named="onProjectNamed"
      />
      <DevReleasesScreen
        v-if="screen === 'roadmap'" :key="`roadmap-${currentProjectId}`"
        :project-id="currentProjectId" :project-ids="screenProjectIds" :boards="boards" :changed-at="changedAt"
        @open-record="(id) => emit('open-record', id)" @open-board="openBoardView" @changed="loadBoards()"
        @open-settings="openProjectSettings" @open-qa="openQaForRelease"
      />
      <DevQaQueueView
        v-if="screen === 'qa'" :key="`qa-${currentProjectId}`"
        :project-id="currentProjectId" :product-id="currentProjectId === null && typeof productScope === 'number' ? productScope : null" :project-ids="screenProjectIds" :initial-release-id="qaReleaseId" :changed-at="changedAt"
        @open-record="(id) => emit('open-record', id)" @changed="loadBoards()" @release-change="onQaReleaseChange"
      />
      <DevPeopleView v-if="screen === 'people'" :boards="scopedBoards" :project-ids="scopeIds" @open-record="(id) => emit('open-record', id)" @open-board="openWorkBoard" />

      <DevReports
        v-if="screen === 'reports'"
        :key="`reports-${currentProjectId}`"
        :boards="screenBoards"
        :results="scopedResults"
        :project-id="currentProjectId"
        :project-ids="screenProjectIds"
        :product-scope="productScope"
        :scope-label="productScopeLabel"
        :project-name="projectTitle"
        @open-record="(id) => emit('open-record', id)"
        @open-board="openWorkBoard"
      />

      <!-- Дерево вики у раздела общее; в проекте появляется папка живых страниц релизов (GitLab #398). -->
      <DevWiki
        v-if="screen === 'wiki'"
        :boards="currentProjectId !== null ? boards : scopedBoards"
        :initial-page-id="wikiPageId"
        :project-id="currentProjectId"
        :project-name="projectTitle"
        @open-record="(id) => emit('open-record', id)"
        @open-release="openReleaseById"
        @open-version="(pid) => navigate('code', pid ?? currentProjectId)"
      />

      <!-- Доска проекта; левое меню проектов и досок вынесено на уровень всей «Разработки». -->
      <div v-if="screen === 'board' && (!error || boards.length > 0)" class="flex min-h-0 flex-1 overflow-hidden">
        <!-- доска; на телефоне прокручивается целиком: под панелью колонкам иначе не остаётся высоты -->
        <div class="relative max-md:overflow-y-auto flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
          <!-- Ссылка на доску, которой нет в списке: адрес не трогаем и
               другую доску молча не подставляем (GitLab #135). Проверяется раньше
               «Досок пока нет»: кому не видно ни одной доски, тому ссылка — тоже «не найдена». -->
          <div
            v-if="missingBoardId !== null"
            role="alert"
            class="m-4 rounded-md border border-dashed border-border p-8 text-center text-sm text-muted-foreground"
          >
            <SearchX class="mx-auto mb-2 size-6 opacity-60" />
            <p class="font-medium text-foreground">{{ t('Доска #') }}{{ missingBoardId }} {{ t('не найдена или у вас нет к ней доступа') }}</p>
            <p class="mx-auto mt-1 max-w-md text-xs"> {{ t('Её могли удалить, или она в проекте, который вам не открыт. Если ссылку прислали по делу — попросите владельца проекта открыть вам доступ.') }} </p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              class="mt-3 h-auto gap-1 rounded-md border-border px-3 py-1.5 text-xs font-medium text-foreground shadow-none hover:bg-muted"
              @click="openDefaultBoard()"
            > {{ t('Открыть мою доску') }} </Button>
          </div>
          <div v-else-if="boards.length === 0" class="m-4 flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/60 px-6 py-12 text-center">
            <GlassIcon name="overview" :size="56" class="mb-3" />
            <p class="text-sm font-semibold text-foreground">{{ t('Досок пока нет') }}</p>
            <p class="mt-1 mb-4 max-w-xs text-xs text-muted-foreground">{{ t('Создайте первую доску проекта, чтобы планировать спринты и отслеживать задачи разработки.') }}</p>
            <Button
              v-if="isManager"
              type="button"
              variant="default"
              size="sm"
              class="h-auto gap-1.5 rounded-lg px-3.5 py-2 text-xs shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_1px_2px_rgba(15,23,42,0.12)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
              @click="createOpen = true"
            >
              <Plus class="size-3.5" /> {{ t('Создать доску') }} </Button>
          </div>


          <!-- Открытых досок нет, а закрытую без ссылки не открываем (GitLab #137). -->
          <div
            v-else-if="activeBoardId === null"
            class="m-4 rounded-md border border-dashed border-border p-8 text-center text-sm text-muted-foreground"
          >
            <GlassIcon name="archive" :size="48" class="mx-auto mb-3" />
            <p class="mb-3">{{ t('Открытых досок нет — закрытые лежат в «Архиве»') }}</p>
            <!-- Заводить доску — по праву (GitLab #133), как и «Добавить доску» слева. -->
            <Button
              v-if="canCreateBoard"
              type="button"
              variant="default"
              size="xs"
              class="h-auto gap-1 rounded-md px-3 py-1.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
              @click="createOpen = true"
            >
              <Plus class="size-3.5" /> {{ t('Создать доску') }} </Button>
          </div>

          <template v-else>
            <!-- Экран «Спринт»: цель и ход сверху, редкое — под «Фильтры» и «Ещё» (GitLab #391). -->
            <template v-if="sprintMode">
              <DevSprintHeader
                :sprint="sprintInfo" :title="sprintTitle" :team="activeBoard?.projectName ?? null" :totals="scopeTotals"
                :velocity="sprintFacts?.velocity ?? null" :facts-state="factsState" :partial="taskScopeKey !== 'all'"
                :cards-ready="cardsState === 'ready'" :can-manage="canManageBoard"
                @fill="openSprintPlan()" @retry="loadSprintFacts()"
              >
                <Button v-if="canManageBoard && !activeBoard?.closedAt" type="button" size="sm" variant="outline" data-test="sprint-add-column" @click="openNewColumn"><Plus /> {{ t('Колонка') }}</Button>
                <Button v-if="canManageBoard && !activeBoard?.closedAt" type="button" size="sm" variant="outline" data-test="sprint-board-settings" @click="boardSettingsOpen = true">{{ t('Настройки доски') }}</Button>
                <DevBoardDisplayMenu :display="display" @change="(patch) => Object.assign(display, patch)">
                  <Button type="button" size="sm" variant="outline" :title="t('Что показывать на карточках: поля, подзадачи, выполненные')">{{ t('Карточки') }} <ChevronDown class="!size-3 opacity-60" /></Button>
                </DevBoardDisplayMenu>
                <Popover v-model:open="moreOpen">
                  <PopoverTrigger as-child>
                    <Button type="button" size="sm" variant="outline" data-test="sprint-more">{{ t('Ещё') }} <ChevronDown class="!size-3 opacity-60" /></Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" class="w-60 p-1">
                    <Button
                      v-for="action in moreActions" :key="action.key" type="button" variant="ghost" size="sm" :data-test="`sprint-more-${action.key}`"
                      class="h-auto w-full justify-start whitespace-normal rounded-md px-2 py-1.5 text-left text-sm font-normal hover:bg-accent motion-safe:active:translate-y-0"
                      @click="runMore(action)"
                    >{{ action.label }}</Button>
                    <div class="[&_button]:w-full [&_button]:py-1.5 [&_button]:text-sm [&_button]:text-foreground">
                      <DevExportMenu
                        v-if="activeBoard"
                        :endpoint="`/api/dev/export/board/${activeBoard.id}`" :params="boardExportParams" :cards="visibleCards"
                        :disabled="cardsLoading || cardsState !== 'ready'" :fallback-name="activeBoard.name"
                      />
                    </div>
                  </PopoverContent>
                </Popover>
                <Button v-if="canCloseSprint" type="button" size="sm" variant="outline" data-test="sprint-close" @click="isSprintBoard ? (closeOpen = true) : sprintsBarRef?.openClose()">{{ t('Закрыть спринт…') }}</Button>
                <Button v-if="canStartSprint" type="button" size="sm" variant="outline" data-test="sprint-start" @click="sprintsBarRef?.start()">{{ t('Запустить спринт…') }}</Button>
                <Button v-if="!activeBoard?.closedAt && (activeBoard?.columns.length ?? 0) > 0" type="button" variant="default" size="sm" class="max-md:order-first" data-test="sprint-new-task" @click="openNewTask"><Plus /> {{ t('Новая задача') }}</Button>
              </DevSprintHeader>

              <div class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <Button
                  v-if="!asideOpen"
                  type="button"
                  size="sm" variant="ghost" class="px-2 md:hidden" data-test="sprint-boards-panel" :aria-expanded="asideOpen"
                  :aria-label="t('Развернуть панель досок')"
                  :title="t('Панель досок: порядок, архив, перенос карточки на другую доску')"
                  @click="asideOpen = true"
                ><PanelLeft /></Button>
                <ButtonGroup :aria-label="t('Как показать')">
                  <Button
                    v-for="m in ([['kanban', t('Доски')], ['list', t('Список')]] as const)" :key="m[0]"
                    type="button" variant="outline" size="sm" :aria-pressed="boardMode === m[0]"
                    class="text-xs shadow-none"
                    :class="boardMode === m[0] ? '' : 'text-muted-foreground hover:text-foreground'"
                    @click="boardMode = m[0]"
                  >{{ m[1] }}</Button>
                </ButtonGroup>
                <DevSprintPicker
                  v-if="activeBoard"
                  :board-id="activeBoard.id" :board-name="activeBoard.name" :sprints="isSprintBoard ? [] : boardSprints" :selection="sprintSelection"
                  :outside="cards.filter((c) => !cardOpenSprintById.has(c.id)).length" :boards="activeGroupBoards"
                  @select="(v) => sprintsBarRef?.select(v)" @board="(id) => selectBoard(id, true)" @history="sprintsBarRef?.openHistory()"
                />
                <input
                  v-model="filterText" :aria-label="t('Найти по названию или номеру')" :placeholder="t('Найти по названию или №')"
                  class="h-8 min-w-[10rem] flex-1 rounded-lg border border-control bg-background px-3 text-xs outline-none placeholder:text-muted-foreground focus-visible:focus-ring sm:w-52 sm:flex-none"
                />
                <DevBoardAssigneeFilter v-slot="{ label, active }" v-model="filterAssignees" :users="users">
                  <Button type="button" size="sm" variant="outline" :class="active ? 'border-primary text-primary' : ''">{{ label }} <ChevronDown class="!size-3 opacity-60" /></Button>
                </DevBoardAssigneeFilter>
                <DevSprintFilters
                  v-model:overdue="filterOverdue" v-model:blocker="filterBlocker" v-model:severity="filterSeverity"
                  v-model:component="filterComponent" v-model:environment="filterEnvironment" v-model:discipline="filterDiscipline"
                  v-model:tag="filterTag" v-model:git="filterGit"
                  :components="metaFilterOptions.components" :environments="metaFilterOptions.environments" :tags="cardTags" :has-git="boardHasGit"
                />
                <DevBoardSavedViews v-if="activeBoardId != null" :board-id="activeBoardId" :filters="currentBoardViewFilters" @apply="applyBoardSavedView" />
                <DevSavedViewsMenu
                  :project-id="activeBoard?.projectId ?? currentProjectId ?? null"
                  :filters="currentDevSavedViewFilters"
                  :group-by="boardMode"
                  :sort-by="display.sort"
                  @apply="applyDevSavedView"
                  @reset="resetDevSavedView"
                />
                <span v-if="filteredCount > 0" class="text-xs text-muted-foreground" data-test="sprint-hidden">{{ t('скрыто:') }} {{ filteredCount }}</span>
              </div>

              <div class="flex min-w-0 flex-wrap items-center gap-1.5" :class="PHONE_ROW" role="group" :aria-label="t('Быстрый отбор')">
                <Button
                  v-for="chip in sprintChips" :key="chip.key" type="button" variant="outline" size="xs"
                  :data-test="`sprint-chip-${chip.key}`" :aria-pressed="activePick === chip.key"
                  class="h-auto rounded-full px-2.5 py-0.5 text-sm font-normal shadow-none"
                  :class="activePick === chip.key ? '' : 'border-control text-foreground hover:border-control-hover hover:bg-accent'"
                  @click="setPick(chip.key)"
                >{{ chip.label }} · {{ chip.count }}</Button>
              </div>
            </template>

            <!-- тулбар доски: одна компактная строка на 1440px, перенос на узком экране (<md) без обрезки кнопок -->
            <div v-else class="flex min-w-0 flex-col gap-1.5">
              <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 text-xs" data-test="board-toolbar">
                <Button
                  v-if="!asideOpen"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground md:hidden"
                  :title="t('Развернуть панель досок')"
                  :aria-label="t('Развернуть панель досок')"
                  @click="asideOpen = true"
                >
                  <PanelLeft class="size-4" />
                </Button>
                <span
                  class="min-w-0 max-w-[200px] truncate text-sm font-semibold xl:max-w-[260px]"
                  :title="activeBoard?.name"
                >{{ activeBoard?.name }}</span>
                <span class="mx-0.5 h-4 w-px shrink-0 bg-border"></span>
                <!-- режим показа: доски или список, как в Weeek -->
                <ButtonGroup class="shrink-0" :aria-label="t('Режим показа')">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="boardMode === 'kanban'"
                    class="gap-1 rounded-md px-2 shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :class="boardMode === 'kanban' ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
                    @click="boardMode = 'kanban'"
                  >
                    <LayoutGrid class="size-3.5" /> {{ t('Доски') }} </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="boardMode === 'list'"
                    class="gap-1 rounded-md px-2 shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :class="boardMode === 'list' ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
                    @click="boardMode = 'list'"
                  >
                    <List class="size-3.5" /> {{ t('Список') }} </Button>
                  <Button
                    v-if="activeBoard?.kind === 'milestones'"
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="boardMode === 'milestones'"
                    class="gap-1 rounded-md px-2 shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :class="boardMode === 'milestones' ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
                    @click="boardMode = 'milestones'"
                  >
                    <Flag class="size-3.5" /> {{ t('Вехи') }} </Button>
                </ButtonGroup>
                <input
                  v-model="filterText"
                  :aria-label="t('Найти по названию или номеру')"
                  class="h-7 min-w-[10rem] flex-1 rounded-md border border-control bg-background px-2.5 outline-none placeholder:text-muted-foreground focus:border-primary sm:w-48 sm:flex-none"
                  :placeholder="t('Найти по названию или №')"
                />
                <DevBoardAssigneeFilter v-slot="{ label, active }" v-model="filterAssignees" :users="users">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="active"
                    class="shrink-0 rounded-md px-2 text-left font-normal shadow-none"
                    :class="active ? '' : 'text-muted-foreground hover:text-foreground'"
                  >{{ label }}</Button>
                </DevBoardAssigneeFilter>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  :selected="activeBoardFilterCount > 0 || boardFiltersOpen"
                  data-test="board-filters-toggle"
                  :aria-expanded="boardFiltersOpen"
                  class="shrink-0 gap-1 rounded-md px-2 shadow-none [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :class="activeBoardFilterCount > 0 || boardFiltersOpen
                    ? ''
                    : 'text-muted-foreground hover:text-foreground'"
                  :title="t('Фильтры по просрочке, блокерам, серьёзности, компоненту, окружению и направлению')"
                  @click="boardFiltersOpen = !boardFiltersOpen"
                >
                  <ListFilter class="size-3.5" aria-hidden="true" />
                  <span>{{ t('Фильтры') }}<template v-if="activeBoardFilterCount > 0"> · {{ activeBoardFilterCount }}</template></span>
                  <ChevronDown class="!size-3 opacity-60 transition-transform" :class="boardFiltersOpen ? 'rotate-180' : ''" aria-hidden="true" />
                </Button>
                <DevBoardSavedViews
                  v-if="activeBoardId != null"
                  :board-id="activeBoardId"
                  :filters="currentBoardViewFilters"
                  @apply="applyBoardSavedView"
                />
                <DevSavedViewsMenu
                  :project-id="activeBoard?.projectId ?? currentProjectId ?? null"
                  :filters="currentDevSavedViewFilters"
                  :group-by="boardMode"
                  :sort-by="display.sort"
                  @apply="applyDevSavedView"
                  @reset="resetDevSavedView"
                />
                <span v-if="filteredCount > 0" class="shrink-0 text-muted-foreground"> {{ t('скрыто:') }} {{ filteredCount }}
                </span>
                <div class="flex max-w-full flex-wrap items-center gap-1 md:ml-auto md:shrink-0" :class="PHONE_ROW">
                <!-- Что показывать на карточках: переименовано из «Вид» → «Карточки», чтобы не путать с «Виды». -->
                <DevBoardDisplayMenu :display="display" @change="(patch) => Object.assign(display, patch)">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-test="board-display-trigger"
                    class="shrink-0 gap-1 rounded-md px-2 font-normal text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :title="t('Что показывать на карточках: порядок, поля, подзадачи, выполненные')"
                  >
                    <SlidersHorizontal class="size-3.5" aria-hidden="true" /> {{ t('Карточки') }} </Button>
                </DevBoardDisplayMenu>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-auto disabled:opacity-50 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="t('Обновить задачи доски')"
                  :aria-label="t('Обновить')"
                  :disabled="cardsLoading"
                  @click="loadCards()"
                >
                  <RefreshCw class="size-3.5" :class="cardsLoading ? 'animate-spin' : ''" aria-hidden="true" />
                  <span class="sr-only">{{ t('Обновить') }}</span>
                </Button>
                <DevExportMenu
                  v-if="activeBoard"
                  compact
                  :endpoint="`/api/dev/export/board/${activeBoard.id}`"
                  :params="boardExportParams"
                  :cards="visibleCards"
                  :disabled="cardsLoading || cardsState !== 'ready'"
                  :fallback-name="activeBoard.name"
                />
                <Button
                  v-if="activeBoard && isPermanentSprintCapableBoard && boardSprints.length === 0 && !activeBoard.closedAt && canManageBoard"
                  type="button"
                  variant="outline"
                  size="xs"
                  data-test="toolbar-sprint-create-btn"
                  class="shrink-0 gap-1 rounded-md px-2 font-normal text-muted-foreground shadow-none hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="t('Создать спринт на этой доске')"
                  @click="sprintsBarRef?.openCreate()"
                >
                  <Plus class="size-3.5" aria-hidden="true" /> {{ t('Спринт') }} </Button>
                <Button
                  v-if="activeBoard && !activeBoard.closedAt && activeBoard.kind === 'sprint' && canManageBoard"
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="shrink-0 gap-1 rounded-md px-2 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  @click="closeOpen = true"
                >
                  <Lock class="size-3.5" aria-hidden="true" /> {{ t('Закрыть спринт') }} </Button>
                <Button
                  v-if="activeBoard && !activeBoard.closedAt && activeBoard.kind === 'milestones' && canManageBoard"
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="shrink-0 gap-1 rounded-md px-2 text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  @click="releaseCloseOpen = true"
                >
                  <Lock class="size-3.5" aria-hidden="true" /> {{ t('Закрыть релиз') }} </Button>
                <Button
                  v-if="activeBoard && !activeBoard.closedAt && canManageBoard"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="t('Настройки доски: имя, тип, сроки, цель')"
                  :aria-label="t('Настройки доски')"
                  @click="boardSettingsOpen = true"
                >
                  <Settings class="size-3.5" aria-hidden="true" />
                  <span class="sr-only">{{ t('Настройки доски') }}</span>
                </Button>
                <!-- Автоматизация — отдельной кнопкой с индикатором состояния автопереноса. -->
                <Button
                  v-if="activeBoard && !activeBoard.closedAt && canManageBoard"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="relative shrink-0 rounded-md hover:bg-muted [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :class="activeBoard.moveOnStatus ? 'text-primary' : 'text-muted-foreground hover:text-foreground'"
                  :title="activeBoard.moveOnStatus
                    ? t('Автоматизация: вкл — перенос карточки в колонку статуса при смене статуса задачи')
                    : t('Автоматизация: переносить ли карточку в колонку статуса при смене статуса задачи')"
                  :aria-label="activeBoard.moveOnStatus ? t('Автоматизация: вкл') : t('Автоматизация')"
                  @click="automationOpen = true"
                >
                  <Zap class="size-3.5" aria-hidden="true" />
                  <span
                    v-if="activeBoard.moveOnStatus"
                    class="absolute right-1 top-1 size-1.5 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                  <span class="sr-only">{{ t('Автоматизация') }}{{ activeBoard.moveOnStatus ? t(': вкл') : '' }}</span>
                </Button>
                </div>
              </div>

              <!-- Панель фильтров доски: раскрывается по кнопке «Фильтры». -->
              <div
                v-show="boardFiltersOpen"
                data-test="board-filters-panel"
                class="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 text-xs"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="rounded-md px-2 shadow-none"
                  :class="filterOverdue
                    ? 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)] hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)]'
                    : 'text-muted-foreground hover:text-foreground'"
                  @click="filterOverdue = !filterOverdue"
                >{{ t('Просроченные') }}</Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-test="filter-blocked"
                  class="rounded-md px-2 shadow-none"
                  :class="filterBlocker === 'blocked'
                    ? 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)] hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)]'
                    : 'text-muted-foreground hover:text-foreground'"
                  :title="t('Показать только задачи с открытыми блокерами')"
                  @click="toggleBlockerFilter('blocked')"
                >{{ t('Заблокированные') }}</Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-test="filter-blocking"
                  class="rounded-md px-2 shadow-none"
                  :class="filterBlocker === 'blocking'
                    ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)] hover:border-[var(--tone-warning-border)] hover:bg-[var(--tone-warning-bg)]'
                    : 'text-muted-foreground hover:text-foreground'"
                  :title="t('Показать только задачи, которые блокируют другие открытые задачи')"
                  @click="toggleBlockerFilter('blocking')"
                >{{ t('Блокирует') }}</Button>
                <DevSelect
                  v-model="filterSeverity"
                  :options="severityFilterOptions"
                  data-test="filter-severity"
                  :aria-label="t('Фильтр по серьёзности')"
                  :title="t('Фильтр по серьёзности (P0–P3)')"
                  class="h-7 w-auto gap-1.5 rounded-md border-control bg-background px-2 text-xs shadow-none"
                  :class="filterSeverity ? 'text-foreground' : 'text-muted-foreground'"
                />
                <DevSelect
                  v-model="filterComponent"
                  :options="componentFilterOptions"
                  data-test="filter-component"
                  :aria-label="t('Фильтр по компоненту')"
                  :title="t('Фильтр по компоненту')"
                  class="h-7 w-auto gap-1.5 rounded-md border-control bg-background px-2 text-xs shadow-none"
                  :class="filterComponent ? 'text-foreground' : 'text-muted-foreground'"
                />
                <DevSelect
                  v-model="filterEnvironment"
                  :options="environmentFilterOptions"
                  data-test="filter-environment"
                  :aria-label="t('Фильтр по окружению')"
                  :title="t('Фильтр по окружению')"
                  class="h-7 w-auto gap-1.5 rounded-md border-control bg-background px-2 text-xs shadow-none"
                  :class="filterEnvironment ? 'text-foreground' : 'text-muted-foreground'"
                />
                <DevSelect
                  v-model="filterDiscipline"
                  :options="disciplineFilterOptions"
                  data-test="filter-discipline"
                  :aria-label="t('Фильтр по направлению работы')"
                  :title="t('Фильтр по направлению работы')"
                  class="h-7 w-auto gap-1.5 rounded-md border-control bg-background px-2 text-xs shadow-none"
                  :class="filterDiscipline ? 'text-foreground' : 'text-muted-foreground'"
                />
                <!-- Перенос направления из тегов: считает и показывает до записи (GitLab #359). -->
                <Button
                  v-if="isManager"
                  type="button"
                  variant="outline"
                  size="xs"
                  data-test="discipline-transfer-open"
                  class="rounded-md px-2 font-normal text-muted-foreground shadow-none hover:text-foreground"
                  :title="t('Проставить направление задачам по их тегам — с предпросмотром')"
                  @click="disciplineTransferOpen = true"
                >{{ t('из тегов…') }}</Button>
                <DevSelect
                  v-if="boardHasGit || filterGit !== 'all'"
                  v-model="filterGit"
                  :options="gitFilterOptions"
                  data-test="filter-git"
                  :aria-label="t('Фильтр по коду задачи')"
                  :title="t('Отбор по коду задачи: пайплайн, выкладка, MR')"
                  class="h-7 w-auto gap-1.5 rounded-md border-control bg-background px-2 text-xs shadow-none"
                  :class="filterGit === 'all' ? 'text-muted-foreground' : 'text-foreground'"
                />
                <Button
                  v-if="activeBoardFilterCount > 0"
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-test="board-filters-reset"
                  class="ml-auto rounded-md px-2 text-muted-foreground hover:bg-muted hover:text-foreground"
                  @click="resetBoardFilters"
                >{{ t('Сбросить') }}</Button>
              </div>
            </div>

            <!-- Спринты внутри постоянной доски (GitLab #150; старые доски-спринты не затрагиваются) -->
            <DevBoardSprintsBar
              v-if="activeBoard && isPermanentSprintCapableBoard"
              ref="sprintsBarRef"
              :board="activeBoard"
              :cards="cards"
              :users="users"
              :can-manage="canManageBoard"
              :compact="sprintMode"
              @update:selection="(v) => { sprintSelection = v; }"
              @update:filter-record-ids="(ids) => { activeSprintFilterIds = ids; }"
              @sprints-updated="(list) => { boardSprints = list; if (activeBoardId !== null) rememberSprints(activeBoardId, list.length > 0); }"
              @cards-changed="loadCards()"
            />

            <!-- Закрытая доска: итог закрытия, что на ней сейчас и куда ушли
                 задачи. Была одна строка «итог в скорость уже вошёл» — неправда
                 для досок, закрытых «В архив», — и пустые колонки (GitLab #139). -->
            <div
              v-if="activeBoard?.closedAt"
              class="flex flex-col gap-0.5 self-start rounded-md bg-muted px-2.5 py-1.5 text-xs text-muted-foreground"
            >
              <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
                <CheckCircle2 class="size-3.5" /> {{ closedView?.title ?? t('Доска закрыта') }}
              </span>
              <template v-if="closedView">
                <span>{{ closedView.result }}</span>
                <span>{{ closedView.now }}</span>
                <span v-if="summary?.closing?.movedTo.length" class="flex flex-wrap items-center gap-x-1.5"> {{ t('Задачи доски теперь ведутся на:') }} <Button
                    v-for="target in summary.closing.movedTo"
                    :key="target.boardId"
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto px-0 py-0 text-xs font-medium text-foreground underline-offset-2"
                    :title="t('Открыть доску «{v0}»', { v0: target.name })"
                    @click="selectBoard(target.boardId)"
                  >«{{ target.name }}» — {{ target.cards }}</Button>
                </span>
              </template>
            </div>

            <!-- Цель спринта — на виду у всей доски, а не только в настройках. -->
            <p
              v-if="activeBoard?.goal && !isSprintBoard"
              class="inline-flex items-center gap-1.5 self-start rounded-md bg-primary/5 px-2 py-1 text-xs text-foreground"
            >
              <Target class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
              <span>{{ activeBoard.goal }}</span>
            </p>

            <!-- Сводка спринта: свёрнута в полоску — очки и сгорание нужны на
                 планёрке, а не при каждом взгляде на доску. -->
            <div v-if="summary && activeBoard?.kind === 'sprint' && summary.totalCards > 0">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto gap-1.5 rounded-md px-2 py-1 text-xs font-normal text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-expanded="sprintOpen"
                @click="toggleSprint"
              >
                <ChevronDown v-if="sprintOpen" class="size-3.5 shrink-0" aria-hidden="true" />
                <ChevronRight v-else class="size-3.5 shrink-0" aria-hidden="true" /> {{ t('Сводка спринта и график сгорания') }} </Button>
              <DevSprintPanel v-if="sprintOpen" :summary="summary" class="mt-1" />
            </div>

            <div
              v-if="cardsState === 'error'"
              role="alert"
              class="flex items-center gap-3 rounded-md border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-sm text-[var(--tone-danger-fg)]"
            >
              <span class="min-w-0 flex-1">{{ t('Не удалось загрузить задачи доски:') }} {{ cardsError }}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                class="h-auto min-h-6 shrink-0 rounded-md border-[var(--tone-danger-border)] bg-transparent px-2 py-0.5 text-xs font-normal text-[var(--tone-danger-fg)] shadow-none hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] disabled:opacity-50"
                :disabled="cardsLoading"
                @click="loadCards()"
              > {{ t('Повторить') }} </Button>
            </div>

            <DevBoardList
              v-if="boardMode === 'list' && activeBoard"
              :board="activeBoard"
              :cards="visibleCards"
              :state="cardsState"
              @open-record="(id) => emit('open-record', id)"
              @complete="completeCard"
            />

            <DevMilestones
              v-if="boardMode === 'milestones' && activeBoard"
              class="max-md:flex-none max-md:overflow-visible"
              :board="activeBoard"
              :cards="visibleCards"
              :all-cards="cards"
              :state="cardsState"
              :boards="boards"
              @open-record="(id) => emit('open-record', id)"
              @changed="loadCards()"
              @release-changed="loadBoards()"
              @open-release="openRelease(activeBoard)"
              @closed="onSprintClosed"
            />

            <!-- мобильный быстрый переход по колонкам канбана (GitLab #402, 390px) -->
            <div
              v-if="boardMode === 'kanban' && (activeBoard?.columns.length ?? 0) > 1"
              class="flex min-w-0 items-center gap-1.5 md:hidden"
              :class="PHONE_ROW"
              role="group"
              :aria-label="t('Колонки доски')"
              data-test="board-mobile-columns"
            >
              <Button
                v-for="col in activeBoard?.columns ?? []"
                :key="`jump-${col.id}`"
                type="button"
                variant="outline"
                size="xs"
                :data-test="`board-mobile-col-${col.id}`"
                :aria-pressed="currentMobileColumnId === col.id"
                class="gap-1.5 rounded-full px-2.5 shadow-none"
                :class="currentMobileColumnId === col.id ? '' : 'text-muted-foreground hover:text-foreground'"
                @click="jumpToColumn(col.id)"
              >
                <span v-if="col.color" class="size-2 shrink-0 rounded-full" :style="{ backgroundColor: col.color }" aria-hidden="true" />
                <span>{{ col.name }}</span>
                <span class="tabular-nums opacity-75">{{ cardsOf(col.id).length }}</span>
              </Button>
            </div>

            <!-- колонки -->
            <!-- relative: иначе скрытые подписи кнопок в колонках растягивают всю страницу вбок. -->
            <div v-if="boardMode === 'kanban'" ref="columnsRef" class="relative flex min-h-0 flex-1 gap-2.5 overflow-x-auto pb-2 2xl:gap-3 max-md:min-h-96 max-md:shrink-0 max-md:snap-x max-md:snap-proximity" @scroll.passive="syncMobileColumn">
              <section
                v-for="col in activeBoard?.columns ?? []"
                :key="col.id"
                :data-column-id="col.id"
                :data-drop-allowed="isColumnDisallowed(col.id) ? 'false' : 'true'"
                :title="isColumnDisallowed(col.id) ? t(FORBIDDEN_TRANSITION_HINT) : undefined"
                class="flex h-full min-h-0 w-[268px] shrink-0 flex-col overflow-hidden rounded-lg border border-border/50 transition-all max-md:snap-start 2xl:w-[288px]"
                :class="[
                  isColumnDisallowed(col.id) ? 'opacity-45 cursor-not-allowed bg-muted/40' : sprintMode ? 'bg-muted/40' : 'bg-muted/25',
                  dragOverColumn === col.id && !isColumnDisallowed(col.id) ? 'bg-primary/5 ring-1 ring-primary/40' : '',
                ]"
                @dragover="onColumnDragOver(col.id, $event)"
                @dragleave="dragOverColumn === col.id ? (dragOverColumn = null) : undefined"
                @drop.prevent="dragColumn !== null ? dropColumnOn(col.id) : onDrop(col.id)"
              >
                <!-- Шапку тащат, чтобы переставить колонку; при переименовании
                     перетаскивание выключаем, иначе не выделить текст в поле. -->
                <header
                  class="flex items-center gap-2 rounded-t-lg px-2 py-1.5 transition-colors"
                  :class="[
                    dragColumn === col.id ? 'opacity-50' : '',
                    dragOverColumnHead === col.id && dragColumn !== col.id ? 'bg-primary/10' : '',
                    activeBoard?.closedAt || !canManageBoard ? '' : 'cursor-grab active:cursor-grabbing',
                  ]"
                  :style="col.color ? { boxShadow: `inset 0 3px 0 0 ${col.color}` } : undefined"
                  :draggable="editingColumn !== col.id && !activeBoard?.closedAt && canManageBoard"
                  @dragstart="dragColumn = col.id"
                  @dragend="dragColumn = null; dragOverColumnHead = null"
                  @dragover.prevent.stop="dragColumn !== null ? (dragOverColumnHead = col.id) : undefined"
                  @dragleave="dragOverColumnHead === col.id ? (dragOverColumnHead = null) : undefined"
                  @drop.prevent.stop="dragColumn !== null ? dropColumnOn(col.id) : onDrop(col.id)"
                >
                  <input
                    v-if="editingColumn === col.id"
                    v-model="columnName"
                    class="min-w-0 flex-1 rounded border border-primary bg-background px-1 py-0.5 text-sm font-semibold outline-none"
                    @keydown.enter.prevent="saveColumnName()"
                    @keydown.esc.prevent="editingColumn = null"
                    @blur="saveColumnName()"
                  />
                  <!--
                    Без подсказки браузера на названии колонки.

                    Она висела на самом широком элементе шапки и всплывала под
                    курсором — то есть поверх соседней колонки, накрывая её
                    строку «+ Задача». Подсказку браузера не подвинуть, поэтому
                    сам жест объясняем там, где переименование и живёт: в меню
                    колонки, рядом с полем «Название».
                  -->
                  <span
                    v-else
                    class="min-w-0 flex-1 cursor-text truncate text-sm font-semibold"
                    @dblclick="canManageBoard ? startRename(col.id, col.name) : undefined"
                  >{{ col.name }}</span>
                  <span
                    v-if="columnStageMismatch(col.name, col.stage)"
                    role="img"
                    data-test="board-col-stage-warning"
                    class="inline-flex shrink-0 items-center text-status-warning-icon"
                    :title="canManageBoard && !activeBoard?.closedAt
                      ? t('{v0}. Исправить — в меню колонки «⋯» или в настройках проекта.', { v0: columnStageMismatch(col.name, col.stage)!.message })
                      : `${columnStageMismatch(col.name, col.stage)!.message}.`"
                    :aria-label="columnStageMismatch(col.name, col.stage)!.message"
                  >
                    <AlertTriangle class="size-3.5" aria-hidden="true" />
                  </span>
                  <span
                    class="rounded-full px-1.5 text-xs tabular-nums"
                    :class="wipState(col) === 'over' ? 'bg-[var(--tone-danger-bg)] font-semibold text-[var(--tone-danger-fg)]'
                      : wipState(col) === 'reached' ? 'bg-status-success-bg font-semibold text-status-success-fg'
                      : 'bg-muted text-muted-foreground'"
                    :title="col.wipLimit != null ? t('Предел одновременной работы: {v0}', { v0: col.wipLimit }) : undefined"
                  >{{ cardsOf(col.id).length }}<template v-if="col.wipLimit != null">/{{ col.wipLimit }}</template></span>
                  <!-- Закрытые задачи в рабочей колонке — ложная загрузка
                       (жучок №134). Их не двигаем, но и не прячем в счётчике. -->
                  <span
                    v-if="closedInOpenColumn(visibleCards, col) > 0"
                    class="text-xs tabular-nums text-muted-foreground"
                    :title="t('Из них закрыто по статусу: {v0}. Это выполненные или отменённые задачи, которые лежат в рабочей колонке. Скрыть их — «Карточки» → «Выполненные и отменённые задачи».', { v0: closedInOpenColumn(visibleCards, col) })"
                  >{{ t('закр.') }} {{ closedInOpenColumn(visibleCards, col) }}</span>
                  <span
                    v-if="pointsOf(col.id) > 0"
                    class="text-xs tabular-nums text-muted-foreground"
                    :title="t('Сумма оценок колонки')"
                  >{{ pointsOf(col.id) }} {{ t('оч.') }}</span>
                  <DevExportMenu
                    v-if="activeBoard"
                    compact
                    :endpoint="`/api/dev/export/board/${activeBoard.id}`"
                    :params="{ ...boardExportParams, columnId: col.id }"
                    :cards="cardsOf(col.id)"
                    :disabled="cardsLoading || cardsState !== 'ready'"
                    :label="t('Выгрузить колонку «{v0}»', { v0: col.name })"
                    :fallback-name="`${activeBoard.name} — ${col.name}`"
                  />
                  <DropdownMenu v-if="canManageBoard">
                    <DropdownMenuTrigger as-child>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                        :aria-label="t('Настроить колонку')"
                        :title="t('Настроить колонку')"
                      >
                        <MoreHorizontal class="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" class="w-56">
                      <DropdownMenuLabel>{{ t('Название') }}</DropdownMenuLabel>
                      <div class="px-2 pb-2">
                        <input
                          type="text"
                          class="h-7 w-full rounded border border-control bg-background px-1.5 text-xs"
                          :value="col.name"
                          maxlength="60"
                          @keydown.enter.prevent="renameColumn(col.id, ($event.target as HTMLInputElement).value)"
                          @blur="renameColumn(col.id, ($event.target as HTMLInputElement).value)"
                        />
                        <p class="mt-1 text-xs leading-snug text-muted-foreground"> {{ t('Или двойной щелчок по названию колонки на доске.') }} </p>
                      </div>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>{{ t('Цвет шапки') }}</DropdownMenuLabel>
                      <div class="grid grid-cols-7 gap-1 px-2 pb-2">
                        <Button
                          v-for="cc in COLUMN_COLORS"
                          :key="cc.key"
                          type="button"
                          variant="outline"
                          size="icon-xs"
                          class="size-6 rounded-full p-0 shadow-none transition-transform hover:scale-110 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
                          :class="col.color === cc.value ? 'border-foreground hover:border-foreground' : 'border-border'"
                          :style="cc.value ? { backgroundColor: cc.value } : undefined"
                          :aria-label="t('Цвет шапки: {v0}', { v0: t(cc.label) })"
                          :title="t(cc.label)"
                          @click="setColumnColor(col.id, cc.value)"
                        >
                          <X v-if="!cc.value" class="size-3 text-muted-foreground" />
                        </Button>
                      </div>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>{{ t('Что значит колонка') }}</DropdownMenuLabel>
                      <div class="px-2 pb-2">
                        <DevSelect
                          :model-value="col.stage"
                          :options="COLUMN_STAGES.map((s) => ({ ...s, label: t(s.label) }))"
                          :aria-label="t('Стадия колонки')"
                          class="h-7 w-full rounded border-control bg-background px-2 text-xs shadow-none"
                          @update:model-value="(v) => setColumnStage(col.id, String(v))"
                        />
                        <p class="mt-1 text-xs text-muted-foreground"> {{ t('Кружок «выполнить» ищет колонку со стадией «Готово», а не с таким названием.') }} </p>
                        <div
                          v-if="columnStageMismatch(col.name, col.stage)"
                          role="status"
                          data-test="board-col-menu-warning"
                          class="mt-1.5 rounded border border-status-warning-border bg-status-warning-bg p-1.5 text-xs text-status-warning-fg"
                        >
                          <p class="flex items-start gap-1.5 leading-snug">
                            <AlertTriangle class="mt-0.5 size-3.5 shrink-0 text-status-warning-icon" aria-hidden="true" />
                            <span>{{ columnStageMismatch(col.name, col.stage)!.message }}.</span>
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            data-test="board-col-menu-stage-fix"
                            class="mt-1.5 h-auto w-full whitespace-normal rounded border-status-warning-border bg-background/80 px-2 py-1 text-center text-xs font-medium text-status-warning-fg shadow-none hover:border-status-warning-border hover:bg-background"
                            @click="setColumnStage(col.id, columnStageMismatch(col.name, col.stage)!.expected)"
                          >{{ t('Поставить «') }}{{ columnStageMismatch(col.name, col.stage)!.expectedLabel }}»</Button>
                        </div>
                      </div>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>{{ t('Предел задач (WIP)') }}</DropdownMenuLabel>
                      <div class="flex items-center gap-2 px-2 pb-2">
                        <input
                          type="number"
                          min="1"
                          class="h-7 w-20 rounded border border-control bg-background px-1.5 text-xs"
                          :placeholder="t('нет')"
                          :value="col.wipLimit ?? ''"
                          @keydown.enter.prevent="setWipLimit(col.id, ($event.target as HTMLInputElement).value)"
                          @blur="setWipLimit(col.id, ($event.target as HTMLInputElement).value)"
                        />
                        <span class="text-xs text-muted-foreground">{{ t('пусто — без предела') }}</span>
                      </div>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        class="text-destructive focus:text-destructive"
                        @click="removeColumn(col)"
                      > {{ t('Удалить колонку') }} </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </header>
                <p v-if="sprintMode" class="truncate px-2 pb-1 text-xs text-muted-foreground" data-test="column-meaning">{{ columnMeaning(col) }}</p>

                <div
                  v-if="isColumnDisallowed(col.id)"
                  data-test="column-transition-forbidden"
                  class="mx-2 mt-1 rounded border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-center text-xs font-medium text-[var(--tone-danger-fg)]"
                > {{ t('Переход запрещён') }} </div>

                <!-- добавление сразу под шапкой, как в Weeek -->
                <div class="flex items-center gap-1 px-1 py-1">
                  <DevQuickCard
                    v-if="activeBoard && !activeBoard.closedAt"
                    :ref="(el) => rememberQuickCard(col.id, el)"
                    class="min-w-0 flex-1"
                    :project-id="activeBoard.projectId"
                    :board-id="activeBoard.id"
                    :column-id="col.id"
                    :users="users"
                    :sprint-ends-on="activeBoard?.endsOn ?? null"
                    @created="onCardAdded"
                  />
                  <DevAddCard
                    v-if="activeBoardId !== null && !activeBoard?.closedAt"
                    :board-id="activeBoardId"
                    :column-id="col.id"
                    :columns="activeBoard?.columns ?? []"
                    @added="onCardAdded"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-background hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                      :aria-label="t('Добавить существующую задачу')"
                      :title="t('Добавить существующую задачу')"
                    >
                      <Search class="size-3.5" />
                    </Button>
                  </DevAddCard>
                </div>

                <!-- overscroll-contain: докрутив колонку до конца, человек не должен
                     внезапно утаскивать за собой всю страницу. -->
                <div class="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-2">
                  <article
                    v-for="c in cardsOf(col.id)"
                    :key="c.id"
                    :draggable="canMoveCard(c)"
                    class="group/card relative flex min-h-[124px] cursor-pointer flex-col rounded-lg border border-border bg-background p-2.5 shadow-sm transition-shadow hover:shadow"
                    :class="[
                      dragCardId === c.id ? 'opacity-50' : '',
                      dragOverCard === c.id && dragCardId !== c.id ? 'border-t-2 border-t-primary' : '',
                    ]"
                    :style="display.priority ? priorityFill(c.priority, c.frozen) : {}"
                    @dragstart="onDragStart(c)"
                    @dragend="dragCardId = null; dragOverColumn = null; dragOverCard = null"
                    @dragover.stop="onCardDragOver(col.id, c.id, $event)"
                    @dragleave="dragOverCard === c.id ? (dragOverCard = null) : undefined"
                    @drop.prevent.stop="onDrop(col.id, c.id)"
                    @keydown.enter.self.prevent="emit('open-record', c.id)"
                    @keydown.space.self.prevent="emit('open-record', c.id)"
                    @click="emit('open-record', c.id)"
                  >
                    <!-- верх: номер, серьёзность, компонент, окружение, тип, просрочка, связи -->
                    <div class="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span v-if="display.number" class="rounded border border-border/60 bg-muted/60 px-1 py-px tabular-nums" :title="boardNumberTitle(c.seq, c.id)">{{ boardCardKey(c.seq, c.id, activeBoard?.projectTaskKey) }}</span>
                      <PriorityMark v-if="display.priority" :priority="c.priority" />
                      <span
                        v-if="c.severity"
                        data-test="card-severity"
                        :data-severity="c.severity"
                        class="inline-flex items-center rounded border px-1 py-px text-xs"
                        :class="severityBadgeClass(c.severity)"
                        :title="severityLabel(c.severity)"
                      >{{ c.severity }}</span>
                      <span
                        v-if="c.component"
                        data-test="card-component"
                        class="inline-flex items-center rounded border border-border/70 bg-muted/50 px-1 py-px text-xs font-medium text-muted-foreground"
                        :title="t('Компонент: {v0}', { v0: c.component })"
                      >{{ c.component }}</span>
                      <span
                        v-if="c.environment"
                        data-test="card-environment"
                        class="inline-flex items-center rounded border border-border/70 bg-muted/40 px-1 py-px text-xs text-muted-foreground"
                        :title="t('Окружение: {v0}', { v0: c.environment })"
                      >{{ c.environment }}</span>
                      <span
                        v-if="c.discipline"
                        data-test="card-discipline"
                        class="inline-flex items-center rounded border px-1 py-px text-xs"
                        :class="DISCIPLINE_BADGE_CLASS"
                        :title="t('Направление: {v0}', { v0: disciplineLabel(c.discipline) })"
                      >{{ disciplineLabel(c.discipline) }}</span>
                      <Phone v-if="display.ttype && c.ttype === 'call'" class="size-3" />
                      <Users2 v-else-if="display.ttype && c.ttype === 'meet'" class="size-3" />
                      <!-- Статус закрытой задачи, когда колонка его не говорит:
                           отменённая в «Бэклоге» выглядела рабочей (жучок №134). -->
                      <span
                        v-if="statusBadge(c)"
                        class="rounded bg-muted px-1 py-px font-medium text-foreground/70"
                        :title="t('Задача в статусе «{v0}», а карточка — в колонке «{v1}». Колонку доска сама не меняет.', { v0: statusBadge(c), v1: columnOf(c)?.name ?? '' })"
                      >{{ statusBadge(c) }}</span>
                      <span v-if="display.overdue && !isDoneCard(c) && overdueDays(c.dueAt) > 0" data-test="card-overdue" class="font-semibold text-destructive">
                        {{ overdueDays(c.dueAt) }} {{ tp(overdueDays(c.dueAt), ['день', 'дня', 'дней'], ['day', 'days']) }}
                      </span>
                      <!-- Открыт этот же спринт — его название на каждой карточке лишнее, остаётся кнопка «сменить». -->
                      <Button
                        v-if="selectedSprint && cardOpenSprintById.get(c.id)?.id === selectedSprint.id"
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        data-test="card-sprint-change"
                        class="size-6 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                        :aria-label="t('Спринт: {v0}. Сменить', { v0: selectedSprint.name })"
                        :title="t('Спринт: {v0}. Сменить', { v0: selectedSprint.name })"
                        @click.stop="canMoveCard(c) ? sprintsBarRef?.openAssignForCard(c.id) : undefined"
                      ><CalendarRange class="size-3.5" /></Button>
                      <Button
                        v-else-if="cardOpenSprintById.get(c.id)"
                        type="button"
                        variant="outline"
                        size="xs"
                        data-test="card-sprint-badge"
                        class="h-auto min-h-6 max-w-full rounded px-1.5 py-0.5 text-xs shadow-none"
                        :class="cardOpenSprintById.get(c.id)?.state === 'active'
                          ? 'border-status-success-border bg-status-success-bg text-status-success-fg hover:border-status-success-border hover:bg-status-success-bg'
                          : 'border-border/70 bg-muted/60 text-muted-foreground hover:text-foreground'"
                        :title="t('Спринт: {v0}', { v0: cardOpenSprintById.get(c.id)?.name })"
                        @click.stop="canMoveCard(c) ? sprintsBarRef?.openAssignForCard(c.id) : undefined"
                      ><span class="truncate">{{ cardOpenSprintById.get(c.id)?.name }}</span></Button>
                      <!-- Видны под курсором и с клавиатуры поверх угла карточки: в строке они держали
                           место и раздвигали номер с названием. Без курсора (телефон) — всегда и в строке. -->
                      <span
                        v-if="canMoveCard(c)" data-test="card-actions"
                        class="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-md bg-background p-0.5 opacity-0 shadow-sm transition-opacity focus-within:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:ml-auto [@media(hover:none)]:bg-transparent [@media(hover:none)]:p-0 [@media(hover:none)]:opacity-100 [@media(hover:none)]:shadow-none"
                      >
                        <Button
                          v-if="openBoardSprints.length > 0 && !cardOpenSprintById.get(c.id)"
                          type="button"
                          variant="outline"
                          size="xs"
                          data-test="card-sprint-assign"
                          class="h-auto min-h-6 rounded border-dashed border-control bg-transparent px-1.5 py-0 text-xs font-normal text-muted-foreground shadow-none hover:border-primary hover:text-foreground"
                          :title="t('Включить задачу в спринт')"
                          @click.stop="sprintsBarRef?.openAssignForCard(c.id)"
                        >{{ t('В спринт') }}</Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          class="size-6 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                          :title="t('Снять с доски')" :aria-label="t('Снять с доски')"
                          @click.stop="removeCard(c)"
                        >
                          <X class="size-3.5" />
                        </Button>
                      </span>
                    </div>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-test="card-title-btn"
                      class="mb-auto block h-auto w-full whitespace-normal break-words rounded-sm border-0 p-0 pb-2 text-left text-sm font-normal hover:bg-transparent hover:text-primary active:bg-transparent motion-safe:active:translate-y-0 max-md:line-clamp-2 md:line-clamp-3"
                      :class="isDoneCard(c) ? 'text-muted-foreground line-through' : ''"
                      @click.stop="emit('open-record', c.id)"
                    >{{ c.title }}</Button>

                    <div class="mt-auto">
                    <!-- исполнители + кружок выполнения справа, как в Weeek -->
                    <div class="flex items-center gap-1.5">
                      <div v-if="display.assignee" class="flex -space-x-1.5">
                        <PersonAvatar
                          v-for="a in c.assignees.slice(0, 3)" :key="a.id" :name="a.name" :kind="personKind(a.id)" :title="a.name"
                          class="size-6 border border-background text-xs"
                        />
                        <span
                          v-if="c.assignees.length > 3"
                          class="grid h-6 min-w-6 place-items-center rounded-full border border-background bg-muted px-0.5 text-xs font-semibold"
                        >+{{ c.assignees.length - 3 }}</span>
                      </div>
                      <span v-if="display.date && c.dueAt" class="inline-flex items-center gap-1 whitespace-nowrap text-xs" :class="dueClass(c)">
                        <CalendarClock class="size-3 shrink-0" /> {{ shortDate(c.dueAt) }}
                      </span>
                      <span class="flex-1"></span>
                      <DevSelect
                        v-if="editingEstimate === c.id && activeBoardScale !== 'number'"
                        :model-value="c.estimate ?? null"
                        :options="activeEstimateSelectOptions"
                        default-open
                        :aria-label="t('Оценка карточки')"
                        data-test="card-estimate-select"
                        class="h-6 w-auto min-w-14 border-primary bg-background px-1.5 text-xs shadow-none"
                        @click.stop
                        @update:model-value="(val) => saveEstimatePoints(c, val)"
                        @update:open="(open) => { if (!open) editingEstimate = null; }"
                      />
                      <input
                        v-else-if="editingEstimate === c.id"
                        v-model="estimateInput"
                        class="w-12 rounded border border-primary bg-background px-1 text-xs outline-none"
                        :placeholder="t('очки')"
                        @click.stop
                        @keydown.enter.prevent="saveEstimate(c)"
                        @keydown.esc.prevent="editingEstimate = null"
                        @blur="saveEstimate(c)"
                      />
                      <Button
                        v-else-if="display.estimate"
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-test="card-estimate"
                        class="h-auto min-h-6 min-w-6 rounded px-1.5 py-0 text-xs tabular-nums hover:bg-muted"
                        :class="c.estimate == null ? 'font-normal text-muted-foreground' : 'font-medium text-foreground'"
                        :title="cardEstimateTitle(c)"
                        @click.stop="c.canChange !== false && startEstimate(c)"
                      >{{ cardEstimateLabel(c) }}</Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        class="group size-6 shrink-0 rounded-full hover:bg-muted/60"
                        :aria-label="isDoneCard(c) ? t('Вернуть задачу в работу') : t('Выполнить задачу')"
                        :title="activeBoard?.closedAt
                          ? t('Спринт закрыт — задачу выполняют в её карточке')
                          : c.canChange === false
                            ? t('Вы наблюдатель этой задачи — менять её нельзя')
                            : isDoneCard(c)
                              ? t('{v0} — щёлкните, чтобы вернуть в работу', { v0: statusBadge(c) ?? t('Выполнена') })
                              : t('Выполнить задачу')"
                        @click.stop="!canMoveCard(c)
                          ? undefined
                          : isDoneCard(c) ? uncompleteCard(c) : completeCard(c)"
                      >
                        <CheckCircle2 v-if="isDoneCard(c)" class="size-4 text-status-success-fg" />
                        <Circle v-else class="size-4 text-muted-foreground transition-colors group-hover:text-status-success-fg" />
                      </Button>
                    </div>

                    <!-- Что требует внимания — под исполнителем, как в макете «Спринта». -->
                    <div v-if="hasSignals(c)" class="mt-1.5 flex flex-wrap items-center gap-1" data-test="card-signals">
                      <DevTag small v-if="c.frozen && display.priority" tone="info" :title="t('Задача на паузе')" data-test="card-frozen-badge">{{ t('заморожена') }}</DevTag>
                      <DevTag small v-if="(c.blockedByCount ?? 0) > 0" tone="danger" data-test="card-blocked-badge" :title="blockedBadgeTitle(c)">{{ blockedBadgeLabel(c) }}</DevTag>
                      <DevTag small v-if="hasCrossProjectBlocker(c)" tone="warning" data-test="card-cross-project-blocker-badge" :title="crossProjectBlockerTitle(c)">{{ crossProjectBlockerLabel(c) }}</DevTag>
                      <DevTag small
                        v-if="(c.blockingCount ?? 0) > 0" tone="warning" data-test="card-blocking-badge"
                        :title="t('Блокирует открытых задач: {v0}', { v0: c.blockingCount })"
                      >{{ t('Блокирует') }} {{ c.blockingCount }}</DevTag>
                      <DevTag small v-if="isLate(c)" tone="neutral" data-test="card-late-badge" :title="lateBadgeTooltip(lateDetailsById.get(c.id))">{{ t('вне плана') }}</DevTag>
                      <DevTag small
                        v-if="returnsOf(c) > 0" tone="danger" data-test="card-returned-badge"
                        :title="t('Задачу возвращали с проверки или из закрытых: {v0} {v1}', { v0: returnsOf(c), v1: tp(returnsOf(c), ['раз', 'раза', 'раз'], ['time', 'times']) })"
                      >{{ t('возврат') }} {{ returnsOf(c) }}</DevTag>
                      <DevTag small v-if="missedOf(c) > 0" tone="warning" data-test="card-missed-badge" :title="missedHint(missedOf(c))">{{ missedText(missedOf(c)) }}</DevTag>
                      <DevTag small
                        v-if="cardSlaById.get(c.id)" :tone="cardSlaById.get(c.id)!.tone" data-test="sla-risk-badge" :title="cardSlaById.get(c.id)?.title"
                      >{{ cardSlaById.get(c.id)?.label }}</DevTag>
                    </div>

                    <!-- подзадачи чек-листом с прогресс-баром, как в Weeek -->
                    <div v-if="display.showSubtasks && c.subtasks > 0" class="mt-1.5">
                      <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span class="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                          <span
                            class="block h-full rounded-full bg-primary/70"
                            :style="{ width: `${c.subtasks > 0 ? (c.subtasksDone / c.subtasks) * 100 : 0}%` }"
                          ></span>
                        </span>
                        <span class="tabular-nums">{{ c.subtasksDone }}/{{ c.subtasks }}</span>
                      </div>
                      <div
                        v-for="sub in c.subtaskPreview"
                        :key="sub.id"
                        class="mt-1 flex items-center gap-1 text-xs"
                        :class="sub.done ? 'text-muted-foreground line-through' : ''"
                      >
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          class="group -my-1 -ml-1 size-6 shrink-0 rounded-full hover:bg-muted/60 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                          :aria-label="sub.done ? t('Подзадача выполнена') : t('Выполнить подзадачу')"
                          :title="sub.done ? t('Выполнена') : t('Выполнить подзадачу')"
                          @click.stop="completeSubtask(sub)"
                        >
                          <CheckCircle2 v-if="sub.done" class="size-3.5 text-status-success-fg" />
                          <Circle v-else class="size-3.5 text-muted-foreground group-hover:text-status-success-fg" />
                        </Button>
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          class="block h-auto min-w-0 flex-1 truncate border-0 p-0 text-left text-xs font-normal text-inherit hover:underline"
                          @click.stop="emit('open-record', sub.id)"
                        >{{ sub.title }}</Button>
                      </div>
                    </div>

                    <!-- Код задачи: MR, пайплайн, где выложено (GitLab #166). -->
                    <div v-if="c.git" class="mt-1.5 flex flex-wrap items-center gap-1">
                      <span
                        v-for="b in gitBadges(c.git)"
                        :key="b.key"
                        :data-git-badge="b.key"
                        class="rounded px-1 py-px text-xs font-medium"
                        :class="toneClass(b.tone)"
                        :title="b.title"
                      >{{ b.label }}</span>
                    </div>

                    <!-- теги внизу, как в Weeek -->
                    <div v-if="display.tags && c.tags.length" class="mt-1.5 flex flex-wrap gap-1">
                      <span
                        v-for="t in c.tags.slice(0, 4)"
                        :key="t"
                        class="rounded px-1.5 py-px text-xs font-medium"
                        :style="tagStyle(t)"
                      >{{ t }}</span>
                    </div>
                    </div>
                  </article>

                  <p
                    v-if="cardsOf(col.id).length === 0 && cardsState !== 'error'"
                    class="px-2 py-4 text-center text-xs text-muted-foreground"
                  >
                    {{ cardsState === 'ready' ? t('пусто') : t('Загружаем…') }}
                  </p>
                </div>
              </section>

              <!-- + Добавить колонку, как в Weeek -->
              <div class="w-64 shrink-0 pt-1" :class="(addingColumn || (!activeBoard?.closedAt && canManageBoard)) && 'max-md:snap-start'">
                <input
                  v-if="addingColumn"
                  ref="newColumnInput"
                  v-model="newColumnName"
                  class="w-full rounded-md border border-primary bg-background px-2.5 py-1.5 text-sm outline-none"
                  :placeholder="t('Название колонки')"
                  @keydown.enter.prevent="addColumn()"
                  @keydown.esc.prevent="addingColumn = false"
                  @blur="addColumn()"
                />
                <Button
                  v-else-if="!activeBoard?.closedAt && canManageBoard"
                  type="button"
                  variant="outline"
                  size="sm"
                  class="h-auto w-full justify-start rounded-md border-dashed border-border bg-transparent px-2.5 py-1.5 text-left text-sm font-normal text-muted-foreground shadow-none hover:bg-row-hover hover:text-foreground motion-safe:active:translate-y-0"
                  @click="addingColumn = true"
                >{{ t('+ Добавить колонку') }}</Button>
              </div>
            </div>

            <!-- Легенда обозначений под доской (GitLab #338) -->
            <DevBoardLegend
              v-if="activeBoard"
              :has-git="boardHasGit"
              :priority="display.priority"
              :overdue="display.overdue"
              :date="display.date"
              :ttype="display.ttype"
              :subtasks="display.showSubtasks"
              :assignee="display.assignee"
              :estimate="display.estimate"
              :tags="display.tags"
            />
          </template>
        </div>
      </div>
      </div>
    </div>

    <DevBlockedMoveDialog :key="activeBoardId ?? 0" ref="blockerDialog" />
    <DevReturnReasonDialog :key="`rr-${activeBoardId ?? 0}`" ref="returnReasonDialog" />
    <DevSprintDialog
      :open="boardPlanOpen" mode="edit" :initial="boardPlan" :saving="boardPlanSaving"
      @close="boardPlanOpen = false" @submit="saveBoardPlan"
    />
    <DevDisciplineTransferModal v-if="isManager" v-model:open="disciplineTransferOpen" @applied="loadCards" />

    <Dialog :open="pendingTransition !== null" @update:open="(v) => { if (!v) { pendingTransition = null; transitionComment = ''; } }">
      <DialogContent class="sm:max-w-md">
        <DialogHeader><DialogTitle>{{ t('Комментарий к переходу') }}</DialogTitle></DialogHeader>
        <div class="space-y-2 text-sm" data-test="transition-comment-dialog">
          <p class="text-muted-foreground"> {{ t('Для переноса «') }}<span class="font-medium text-foreground">{{ pendingTransition?.cardTitle }}</span>{{ t('» в «') }}<span class="font-medium text-foreground">{{ pendingTransition?.columnName }}</span>{{ t('» требуется комментарий.') }} </p>
          <textarea
            v-model="transitionComment"
            rows="3"
            autofocus
            data-test="transition-comment-input"
            class="w-full rounded-md border border-control bg-background px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
            :placeholder="t('Укажите комментарий перехода…')"
            @keydown.meta.enter.prevent="confirmTransitionComment()"
            @keydown.ctrl.enter.prevent="confirmTransitionComment()"
          ></textarea>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" @click="pendingTransition = null; transitionComment = ''">{{ t('Отмена') }}</Button>
          <Button
            type="button"
            variant="default"
            size="default"
            data-test="transition-comment-submit"
            :disabled="!transitionComment.trim()"
            @click="confirmTransitionComment()"
          >{{ t('Перенести') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="archiveConfirm !== null" @update:open="(v) => { if (!v) archiveConfirm = null; }">
      <DialogContent class="sm:max-w-md">
        <DialogHeader><DialogTitle>{{ t('Перенести «') }}{{ archiveConfirm?.name }}{{ t('» в архив') }}</DialogTitle></DialogHeader>
        <div class="space-y-2 text-sm">
          <p> {{ t('Закроются доски:') }} <b>{{ archiveConfirm?.boards }}</b>{{ t('. Задачи на них —') }} <b>{{ archiveConfirm?.tasks }}</b> {{ t('— и все их подзадачи получат статус «Отменена».') }} </p>
          <p class="text-xs text-muted-foreground"> {{ t('Действие массовое: каждая смена статуса попадёт в историю задач. Вернуть можно только вручную.') }} </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" @click="archiveConfirm = null">{{ t('Отмена') }}</Button>
          <Button type="button" variant="destructive" size="default" @click="confirmArchive">{{ t('В архив') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <DevProjectDialog
      v-model:open="projectCreateOpen"
      :existing-project-names="boardGroups.map((group) => group.name)"
      :projects="knownProjects"
      :taken-task-keys="knownTaskKeys"
      @created="onProjectCreated"
    />
    <DevProjectDialog
      v-model:open="projectVisibilityOpen"
      :project-id="visibilityProjectId"
      @saved="onBoardUpdated"
    />
    <DevBoardCreate
      v-model:open="createOpen"
      :project-id="newBoardProjectId"
      :project-name="newBoardProjectId !== null ? groupOfProject(newBoardProjectId)?.name ?? projectTitle : null"
      @created="onBoardCreated"
    />
    <DevBoardAutomation
      v-model:open="automationOpen"
      :board="activeBoard ?? null"
      @updated="onBoardUpdated"
    />
    <DevBoardSettings
      v-model:open="boardSettingsOpen"
      :board="activeBoard ?? null"
      :projects="projectOptions"
      @updated="onBoardUpdated"
      @deleted="onBoardDeleted"
    />
    <DevSprintClose
      v-if="activeBoard"
      v-model:open="closeOpen"
      :board="activeBoard"
      :summary="summary"
      :boards="boards"
      @closed="onSprintClosed"
    />
    <DevReleaseCloseDialog
      v-if="activeBoard && activeBoard.kind === 'milestones'"
      v-model:open="releaseCloseOpen"
      :board="activeBoard"
      :boards="boards"
      @closed="onSprintClosed"
    />
    <DevGlossaryDialog />
  </div>
</template>
