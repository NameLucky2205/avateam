<script setup lang="ts">
import { confirmAction, RECORD_DELETE_HELP } from '@/lib/action-help';
import ActionHelp from '@/components/ActionHelp.vue';
// Карточка задачи в панели «Разработки»: «Выполнить» сверху, поля колонкой,
// связи, путь до прода, агент, затем описание, подзадачи, время, файлы, лента.
// Порядок и состав — по описи GitLab #337 (docs/modules/dev/task-card.md):
// ни одна функция не убрана, редкие действия шапки ушли в меню «…».
//
// Это лицо карточки, а не вторая реализация записи: все действия идут через
// те же ручки, что и полная карточка. Кнопка «Полная карточка» открывает
// прежний развёрнутый вид со всеми разделами.
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ImageMarkupDialog, useImageMarkup } from '../records/use-image-markup';
import { imagePointLabel } from '../records/image-markup';
import { previewKind } from '../records/attachment-browser';
import { canManageAttachment } from '../records/attachment-rules';
import AttachmentThumbnail from '../records/AttachmentThumbnail.vue';
import { formatBytes } from '../mail/mail-types';
import {
  buildCommentHtmlWithImages, commentImageUrls, fileKeyFromUrl, renderDevCommentHtml,
} from './dev-comment-html';
import {
  api, type RecordFull, type RecordActionsMeta, type RecordAttachment, type RecordHistoryEntry,
  type AgentUsageSummary, type CommitRef, type RecordGit, type RecordLink, type SearchHit, type EstimateScale,
  type DevDecisionItem, type ReportRegressionResult, type TaskKbImpactItem, type WikiPageMeta, type TaskDesignSpec, type TaskDocsReminderResult,
} from '../api';
import { estimatePickerOptions, estimateScaleOf, formatEstimate } from './estimate-scale';
import { toast } from '@/components/ui/sonner';
import { partialLoad } from '@/lib/partial-load';
import { setTabTitle } from '../tab-title';
import TimeSpentCard from '../time/TimeSpentCard.vue';
import { canBeAssigned, pickerGroups, personLabel, isAgent, type Person } from '../lib/people';
import { sanitizeCommentHtml } from '../records/comment-html';
import { matchUsers, moveIndex, type MentionCandidate } from '../records/mention-suggest';
import RecordPageEditor from '../records/RecordPageEditor.vue';
import RecordLinks from '../records/RecordLinks.vue';
import DevTaskResults from './DevTaskResults.vue';
import { hasNoCode } from './prod-path';
import { isTaskReturnReason, taskReturnReasonLabel, type TaskResult } from '@avateam/shared';
import RecordPresence from '../records/RecordPresence.vue';
import { recordPageSource } from '../records/page-source';
import { recordUrl } from '../records/record-link';
import { FIELD_HINTS } from '../records/field-hints';
import { priorityColor } from './board-colors';
import { taskKey } from './board-git';
import { isDoneTarget } from './board-cards';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from './DevReturnReasonDialog.vue';
import { withReturnReasonPrompt } from '../records/return-reason-prompt';
import { responsibleIndex } from './task-responsible';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { slaTone } from './dev-tones';
import PersonAvatar from './PersonAvatar.vue';
import AssigneePicker from './AssigneePicker.vue';
import DevGitPanel from './DevGitPanel.vue';
import DevTaskMetaFields from './DevTaskMetaFields.vue';
import DevTaskDesignBox from './DevTaskDesignBox.vue';
import DevTaskDocsReminderBox from './DevTaskDocsReminderBox.vue';
import DevTaskReleaseField from './DevTaskReleaseField.vue';
import DevTaskResolutionFields from './DevTaskResolutionFields.vue';
import DevRegressionDialog from './DevRegressionDialog.vue';
import { resolutionLabel, statusForResolution, type TaskResolution } from './task-resolution';
import {
  evaluateSeveritySlaRisk,
  slaRiskTooltip,
} from './severity-sla';
import { boardFromHash, orderedPlacements, pickPlacement, placementTitle } from './record-placement';
import { consentHelp, moveWithReopenConsent } from './closed-placement';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from '../records/open-children-consent';
import { currentUser } from '../auth';
import { localDateInput } from './dev-dates';
import { createLatestGuard } from '../lib/latest';
// Цвет тега берём из справочника, с прежней раскладкой по имени как запасной.
import { tagStyle } from '../tags';
import {
  X, CheckCircle2, Circle, Link2, Plus, Paperclip, Loader2, Trash2, Eye, BookOpen, Bug, Ticket,
  CalendarDays, Users2 as UsersIcon, UserRound, Flag, Tag as TagIcon, Timer, LayoutGrid, Bot,
  ChevronDown, ChevronRight, ChevronUp, Coins, Maximize2, Minimize2, Download, Ellipsis, History, Info, Star,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuItem, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { t as tr, intlLocale } from '@/i18n';

const props = defineProps<{ recordId: number; expanded?: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-record', id: number): void;
  /** Развернуть панель во всю ширину и обратно. */
  (e: 'toggle-expand'): void;
  /**
   * Запись изменилась — доска рядом должна перечитать карточки.
   *
   * Панель обновляла себя и молчала: сменил приоритет — цвет полосы на доске
   * оставался прежним до нажатия «Обновить». Доска открыта тут же, рядом, и
   * расхождение видно сразу.
   */
  (e: 'updated', id: number): void;
}>();

type Rec = RecordFull & { actions: Array<Record<string, unknown>>; actionsMeta?: RecordActionsMeta };

const rec = ref<Rec | null>(null);
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const returnReasonBanner = computed<{ label: string; note: string | null } | null>(() => {
  const data = rec.value?.data as Record<string, unknown> | undefined;
  const raw = typeof data?.lastReturnReason === 'string' ? data.lastReturnReason : '';
  if (!isTaskReturnReason(raw)) return null;
  const note = typeof data?.lastReturnNote === 'string' && data.lastReturnNote.trim()
    ? data.lastReturnNote.trim()
    : null;
  return { label: taskReturnReasonLabel(raw), note };
});
const children = ref<Array<{
  id: number; title: string; statusName: string | null; statusActive: boolean | null;
  dueAt: string | null; assignees: { id: number; name: string }[];
}>>([]);
const files = ref<RecordAttachment[]>([]);
/** Журнал: кто перевёл статус, кто что поправил и когда. */
const history = ref<RecordHistoryEntry[]>([]);
/** Во что обошлась работа агентов по задаче: заходы, суммы, кто именно работал. */
const usage = ref<AgentUsageSummary | null>(null);
/** Открыт ввод ссылки на коммит (ссылку кладёт и агент, и человек). */
/**
 * Люди и агенты аккаунта — для назначения исполнителей прямо из карточки.
 * Группировкой и отбором действующих учёток занимается lib/people.ts.
 */
const staff = ref<Person[]>([]);
/** Доски и колонки — чтобы перенести задачу, не уходя в полную карточку. */
const allBoards = ref<Array<{
  id: number; name: string; projectName: string | null;
  estimateScale?: EstimateScale;
  columns: Array<{ id: number; name: string; stage: string; statusKey: string | null }>;
}>>([]);

/** Доски без карточки проекта собираются под этим именем — как в списке слева. */
const NO_PROJECT_LABEL = tr('Без проекта');
/** Открыт выбор нового постановщика (задачу передают другому владельцу). */
const changingAuthor = ref(false);
/** Описание: свёрнуто, пока читатель не раскроет или не начнёт править. */
const descBox = ref<HTMLElement | null>(null);
const descExpanded = ref(false);
const descOverflows = ref(false);
/** Выше этого описание уже не «поле карточки», а отдельный текст. */
const DESC_COLLAPSED_PX = 260;
let descResize: ResizeObserver | null = null;

/** Мерим фактическую высоту: длину текста в редакторе заранее не узнать. */
function measureDesc(): void {
  const el = descBox.value;
  descOverflows.value = el ? el.scrollHeight > DESC_COLLAPSED_PX + 32 : false;
}

/** Прокручиваемое тело карточки — по нему решаем, сжимать ли закреплённый верх. */
const scroller = ref<HTMLElement | null>(null);
/** Верх карточки сжат до одной строки (прокрутили ниже полей). */
const condensed = ref(false);
/** Ниже этого сдвига поля уже не видны — держим строку вместо них. */
const CONDENSE_AFTER_PX = 180;

function onScroll(): void {
  condensed.value = (scroller.value?.scrollTop ?? 0) > CONDENSE_AFTER_PX;
}

/**
 * Прокрутить панель к её блоку.
 *
 * Ярлыки «+ Связь», «+ Время» и «История» раньше открывали полную карточку —
 * другой экран с другим порядком полей. Всё это есть в самой панели ниже:
 * ведём туда, а не уводим.
 */
function scrollToBlock(name: 'links' | 'time' | 'feed' | 'files'): void {
  const el = scroller.value?.querySelector(`[data-block="${name}"]`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** Вернуться к полям: сжатая строка — кнопка, а не тупик. */
function scrollToTop(): void {
  scroller.value?.scrollTo({ top: 0, behavior: 'smooth' });
}
const newTag = ref('');
/** Учёт времени живёт в TimeSpentCard: он же грузит сводку и пишет часы. */
/** Привязка к «эпику»: поиск задачи по названию или номеру. */
const parentQuery = ref('');
const parentFound = ref<Array<{ id: number; title: string | null }>>([]);
const pickingParent = ref(false);
const linksOpen = ref(false);
const linksRevision = ref(0);
type PanelLink = Omit<RecordLink, 'kind'> & { kind: 'rel' | 'depends' | 'blocks' | 'duplicate' };
const taskLinks = ref<PanelLink[]>([]);
const taskDecisions = ref<DevDecisionItem[]>([]);
const taskKbImpacts = ref<TaskKbImpactItem[]>([]);
const taskKbCanManage = ref(false);
const kbPickerOpen = ref(false);
const kbCatalog = ref<Array<WikiPageMeta & { kbSpace: 'wiki' | 'helpdesk' }>>([]);
const kbCatalogLoaded = ref(false);
const kbCatalogLoading = ref(false);
const kbCatalogError = ref('');
const kbCatalogGuard = createLatestGuard();
const kbPickId = ref<number | null>(null);
const kbSaving = ref(false);

const kbPickerOptions = computed<Array<{ value: number | null; label: string }>>(() => {
  const tagged = new Set(taskKbImpacts.value.map((i) => i.wikiPageId));
  return [
    { value: null, label: tr('Выберите статью БЗ или вики…') },
    ...kbCatalog.value
      .filter((p) => p.kind === 'page' && !p.archivedAt && !tagged.has(p.id))
      .map((p) => ({
        value: p.id,
        label: `${p.kbSpace === 'helpdesk' ? tr('[БЗ] ') : tr('[Вики] ')}${p.title}`,
      })),
  ];
});

function isForbiddenError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'status' in err && (err as { status?: unknown }).status === 403;
}

async function loadKbCatalog(): Promise<void> {
  if (!api.boards?.wikiPages) return;
  const ticket = kbCatalogGuard.begin();
  kbCatalogLoading.value = true;
  kbCatalogError.value = '';
  try {
    const [wikiRes, hdRes] = await Promise.allSettled([
      api.boards.wikiPages('wiki'),
      api.boards.wikiPages('helpdesk'),
    ]);
    if (!kbCatalogGuard.isCurrent(ticket)) return;

    const wikiList = wikiRes.status === 'fulfilled' ? wikiRes.value : [];
    const hdList = hdRes.status === 'fulfilled' ? hdRes.value : [];
    const wikiForbidden = wikiRes.status === 'rejected' && isForbiddenError(wikiRes.reason);
    const hdForbidden = hdRes.status === 'rejected' && isForbiddenError(hdRes.reason);
    const hardErrors: unknown[] = [];
    if (wikiRes.status === 'rejected' && !wikiForbidden) hardErrors.push(wikiRes.reason);
    if (hdRes.status === 'rejected' && !hdForbidden) hardErrors.push(hdRes.reason);

    if (wikiRes.status === 'fulfilled' || hdRes.status === 'fulfilled') {
      kbCatalog.value = [
        ...hdList.map((p) => ({ ...p, kbSpace: 'helpdesk' as const })),
        ...wikiList.map((p) => ({ ...p, kbSpace: 'wiki' as const })),
      ];
    } else {
      kbCatalog.value = [];
    }

    if (hardErrors.length > 0 || (wikiForbidden && hdForbidden)) {
      const firstErr = hardErrors[0] ?? (wikiRes.status === 'rejected' ? wikiRes.reason : null);
      const detail = firstErr instanceof Error ? firstErr.message.trim() : '';
      const message = detail
        ? tr('Не удалось загрузить статьи вики и БЗ: {v0}', { v0: detail })
        : tr('Не удалось загрузить статьи вики и БЗ');
      kbCatalogError.value = message;
      kbCatalogLoaded.value = false;
      toast.error(message);
      return;
    }

    kbCatalogError.value = '';
    kbCatalogLoaded.value = true;
  } finally {
    if (kbCatalogGuard.isCurrent(ticket)) kbCatalogLoading.value = false;
  }
}

async function openKbPicker(): Promise<void> {
  kbPickerOpen.value = !kbPickerOpen.value;
  kbPickId.value = null;
  if (!kbPickerOpen.value) {
    kbCatalogGuard.invalidate();
    kbCatalogLoading.value = false;
    return;
  }
  if (kbCatalogLoaded.value || !api.boards?.wikiPages) return;
  await loadKbCatalog();
}

async function addKbImpact(): Promise<void> {
  if (!rec.value || kbPickId.value == null || kbSaving.value || !api.devPublications?.addTaskKbImpact) return;
  kbSaving.value = true;
  try {
    const res = await api.devPublications.addTaskKbImpact(rec.value.id, kbPickId.value);
    taskKbImpacts.value = res.items;
    taskKbCanManage.value = res.canManage;
    kbPickId.value = null;
    kbPickerOpen.value = false;
    toast.success(tr('Статья БЗ отмечена к обновлению после релиза'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось отметить статью БЗ'));
  } finally {
    kbSaving.value = false;
  }
}

async function removeKbImpact(wikiPageId: number): Promise<void> {
  if (!rec.value || kbSaving.value || !api.devPublications?.removeTaskKbImpact) return;
  kbSaving.value = true;
  try {
    const res = await api.devPublications.removeTaskKbImpact(rec.value.id, wikiPageId);
    taskKbImpacts.value = res.items;
    taskKbCanManage.value = res.canManage;
    toast.success(tr('Отметка статьи БЗ снята'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось снять отметку статьи БЗ'));
  } finally {
    kbSaving.value = false;
  }
}

const taskDesign = ref<TaskDesignSpec | null>(null);
const taskDocsReminder = ref<TaskDocsReminderResult | null>(null);

function warnPendingDocsOnClose(): void {
  const pending = (taskDocsReminder.value?.docsToUpdate ?? []).filter((d) => !d.updated);
  if (!pending.length) return;
  const preview = pending.slice(0, 3).map((d) => d.title).join(', ');
  const suffix = pending.length > 3 ? tr(' и ещё {v0}', { v0: pending.length - 3 }) : '';
  const msg = tr('Не забудьте обновить документацию: {v0}{v1}.', { v0: preview, v1: suffix });
  if (typeof toast.warning === 'function') toast.warning(msg);
  else if (typeof toast.info === 'function') toast.info(msg);
}

function warnUnapprovedDesignOnWork(): void {
  const warning = taskDesign.value?.warning;
  if (!warning) return;
  if (typeof toast.warning === 'function') toast.warning(warning.message);
  else if (typeof toast.info === 'function') toast.info(warning.message);
}
const openedDecision = ref<DevDecisionItem | null>(null);
const decisionDialogOpen = computed({
  get: () => openedDecision.value !== null,
  set: (v: boolean) => { if (!v) openedDecision.value = null; },
});
const waitingTicketCount = ref(0);
const regressionOpen = ref(false);
function onRegressionSubmitted(result: ReportRegressionResult): void {
  void load();
  emit('updated', props.recordId);
  if (result.mode === 'create_bug' && result.recordId !== rec.value?.id) {
    linksRevision.value += 1;
  }
}
const DECISION_STATUS_META = {
  active: { label: tr('Действует'), tone: 'success' as const },
  superseded: { label: tr('Заменено'), tone: 'warning' as const },
  revoked: { label: tr('Отменено'), tone: 'neutral' as const },
};
const dupQuery = ref('');
const dupResults = ref<SearchHit[]>([]);
const dupSaving = ref(false);

const PANEL_LINK_LABELS: Record<'rel' | 'depends' | 'blocks' | 'duplicate', string> = {
  rel: tr('Связана'),
  depends: tr('Зависит от'),
  blocks: tr('Блокирует'),
  duplicate: tr('Дубль'),
};
const PANEL_LINK_CLASSES: Record<'rel' | 'depends' | 'blocks' | 'duplicate', string> = {
  rel: 'border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300',
  depends: 'border-status-info-border bg-status-info-bg text-status-info-fg',
  blocks: 'border-status-danger-border bg-status-danger-bg text-status-danger-fg',
  duplicate: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200',
};
function panelLinkShownAbove(link: PanelLink): boolean {
  if (link.derivedAs === 'подзадача' || link.derivedAs === 'родитель') return true;
  return link.dir === 'out' && (link.derivedAs === 'проект' || link.derivedAs === 'контрагент');
}
function panelLinkLabel(link: PanelLink): string {
  if (link.derivedAs) return link.derivedAs;
  if (link.kind === 'blocks' && link.dir === 'in') return tr('Заблокирована');
  if (link.kind === 'depends' && link.dir === 'in') return tr('Блокирует');
  if (link.kind === 'duplicate' && link.dir === 'in') return tr('Есть дубль');
  return PANEL_LINK_LABELS[link.kind] ?? link.kind;
}
const visibleLinks = computed<PanelLink[]>(() => taskLinks.value.filter((l) => !panelLinkShownAbove(l)));

async function reloadTaskLinks(): Promise<void> {
  if (!rec.value || !api.recordLinks) return;
  try {
    taskLinks.value = (await api.recordLinks(rec.value.id)) as PanelLink[];
  } catch {
    // Тихо: ошибка загрузки связей не должна ломать панель.
  }
}

/** Форма связей добавила или удалила связь: счётчик и свёрнутый список не ждут перезагрузки. */
function onLinksChanged(links: unknown[]): void {
  taskLinks.value = links as PanelLink[];
  if (rec.value) emit('updated', rec.value.id);
}

async function removeTaskLink(link: PanelLink): Promise<void> {
  if (!rec.value || !api.deleteLink) return;
  const targetId = rec.value.id;
  try {
    const returned = (await api.deleteLink(link.id)) as PanelLink[];
    if (rec.value?.id !== targetId) return;
    // При удалении входящей связи ответ DELETE /api/links/:id содержит связи источника (fromId);
    // перечитываем связи текущей задачи, чтобы не подменить список чужими связями (#749).
    let next: PanelLink[];
    if (link.dir === 'in' || link.fromId !== targetId) {
      try {
        next = api.recordLinks
          ? ((await api.recordLinks(targetId)) as PanelLink[])
          : taskLinks.value.filter((l) => l.id !== link.id);
      } catch {
        next = taskLinks.value.filter((l) => l.id !== link.id);
      }
    } else {
      next = returned;
    }
    if (rec.value?.id !== targetId) return;
    taskLinks.value = next;
    linksRevision.value += 1;
    emit('updated', targetId);
    toast.success(tr('Связь удалена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось удалить связь'));
  }
}

const dupSearchGuard = createLatestGuard();
let dupTimer: ReturnType<typeof setTimeout> | null = null;

function resetDupSearch(): void {
  if (dupTimer != null) { clearTimeout(dupTimer); dupTimer = null; }
  dupSearchGuard.invalidate();
  dupResults.value = [];
}

function onDupInput(): void {
  if (dupTimer != null) { clearTimeout(dupTimer); dupTimer = null; }
  const ticket = dupSearchGuard.begin();
  const targetId = props.recordId;
  const q = dupQuery.value.trim();
  if (q.length < 2 || !api.search) { dupResults.value = []; return; }
  dupTimer = setTimeout(async () => {
    dupTimer = null;
    if (!dupSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
    try {
      const hits = await api.search(q);
      if (!dupSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
      dupResults.value = hits.filter((h) => h.id !== targetId).slice(0, 6);
    } catch {
      if (!dupSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
      dupResults.value = [];
    }
  }, 200);
}

async function addDuplicateLink(target: SearchHit): Promise<void> {
  if (!rec.value || dupSaving.value || !api.boards.addTaskLink) return;
  const targetId = rec.value.id;
  if (dupTimer != null) { clearTimeout(dupTimer); dupTimer = null; }
  dupSearchGuard.invalidate();
  dupSaving.value = true;
  try {
    const nextLinks = (await api.boards.addTaskLink(targetId, target.id, 'duplicate')) as PanelLink[];
    if (rec.value?.id !== targetId) return;
    taskLinks.value = nextLinks;
    dupQuery.value = '';
    resetDupSearch();
    linksRevision.value += 1;
    emit('updated', targetId);
    toast.success(tr('Связь «Дубль» добавлена'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось отметить дубль'));
  } finally {
    dupSaving.value = false;
  }
}

watch(linksOpen, (open, prev) => {
  if (!open) {
    dupQuery.value = '';
    resetDupSearch();
  }
  if (prev && !open && rec.value) {
    void reloadTaskLinks();
    emit('updated', rec.value.id);
  }
});
const deleting = ref(false);
const loading = ref(true);
/** Загрузка упала, а показать нечего: панель объясняет и даёт «Повторить». */
const loadError = ref('');
const savingTitle = ref(false);
/**
 * Билеты загрузки. Было (аудит QA 16.10.2026, H3): открыл A, сразу B — поздний
 * ответ по A (загрузка или опрос раз в 7 с) ложился в rec, на экране была A под
 * видом B, и правки уходили в A. Стало: ответ применяется, только если он по
 * последнему запросу и по той задаче, что открыта сейчас.
 */
const loadGuard = createLatestGuard();
const newSubtask = ref('');
const creatingSubtask = ref(false);
const comment = ref('');
/** Черновики комментариев изолированы по recordId, чтобы текст задачи A не переносился в B (#673). */
const commentDrafts = new Map<number, string>();
const sendingComment = ref(false);
const commentInput = ref<HTMLTextAreaElement | null>(null);
const mentionRange = ref<{ from: number; to: number; query: string } | null>(null);
const mentionIndex = ref(0);
const mentionOptions = computed(() => mentionRange.value
  ? matchUsers(staff.value.filter((u) => u.login), mentionRange.value.query)
  : []);

function updateMention(): void {
  const field = commentInput.value;
  const caret = field?.selectionStart ?? comment.value.length;
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(comment.value.slice(0, caret));
  mentionRange.value = match && field?.selectionStart === field?.selectionEnd
    ? { from: caret - match[1]!.length - 1, to: caret, query: match[1]! }
    : null;
  mentionIndex.value = 0;
}

async function pickMention(candidate: MentionCandidate): Promise<void> {
  const range = mentionRange.value;
  if (!range) return;
  const inserted = `${candidate.label} `;
  comment.value = comment.value.slice(0, range.from) + inserted + comment.value.slice(range.to);
  mentionRange.value = null;
  await nextTick();
  commentInput.value?.focus();
  commentInput.value?.setSelectionRange(range.from + inserted.length, range.from + inserted.length);
}

function onCommentKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  const options = mentionOptions.value;
  if (options.length) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      mentionIndex.value = moveIndex(mentionIndex.value, event.key === 'ArrowDown' ? 1 : -1, options.length);
      return;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      void pickMention(options[mentionIndex.value] ?? options[0]!);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      mentionRange.value = null;
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    void sendComment();
  }
}


const PRIORITIES = [
  { value: 1, label: tr('высокий') },
  { value: 2, label: tr('средний') },
  { value: 3, label: tr('низкий') },
  { value: null, label: tr('без приоритета') },
] as const;

const isDone = computed(() => rec.value?.statusKey === 'done');
const deadlineSource = computed(() => {
  const issue = rec.value?.data?._gitlabIssue as { deadline?: {
    date?: string | null; syncedDueAt?: string | null; conflict?: boolean; needsReview?: boolean;
  } } | undefined;
  if (!issue) return '';
  const state = issue.deadline;
  if (state?.needsReview) return tr('Сверьте срок с GitLab. Порядок изменений неизвестен');
  if (state?.conflict) return state.date
    ? tr('Срок из ERP. В GitLab указано {v0}', { v0: state.date }) : tr('Срок из ERP. В GitLab срок снят');
  const current = rec.value?.dueAt ? new Date(rec.value.dueAt).toISOString() : null;
  return state && state.syncedDueAt === current ? tr('Срок из GitLab') : tr('Срок из ERP');
});
const isClosed = computed(() => rec.value?.statusKey === 'done' || rec.value?.statusKey === 'cancelled');
const slaRisk = computed(() => {
  const r = rec.value;
  if (!r) return null;
  const data = (r.data ?? {}) as Record<string, unknown>;
  const deadlineAt = typeof data.slaDeadlineAt === 'string' && data.slaDeadlineAt.trim()
    ? data.slaDeadlineAt
    : (r.dueAt ?? null);
  const slaOutcome = typeof data.slaOutcome === 'string' ? data.slaOutcome : null;
  const result = evaluateSeveritySlaRisk({
    severity: data.severity,
    deadlineAt,
    createdAt: r.createdAt ?? null,
    isClosed: isClosed.value,
    slaOutcome,
  });
  if (result.level === 'none') return null;
  return {
    ...result,
    tone: slaTone(result.level),
    title: slaRiskTooltip(result, data.severity, deadlineAt),
  };
});
const releaseOptions = ref<string[]>([]);

/*
 * Права смотрящего на задачу (жучок №228) — с сервера (rights): наблюдатель
 * только читает, задачу меняют администратор, постановщик и исполнитель.
 * Недоступное панель прячет и говорит почему, а не отвечает тостом «нельзя».
 */
const rights = computed(() => rec.value?.rights ?? null);
const mayChange = computed(() => rights.value?.changeStatus !== false);
const mayEdit = computed(() => rights.value?.edit !== false);
const mayAddMembers = computed(() => rights.value?.addMembers !== false);
/** Подзадача — правка родителя (GitLab #129): наблюдателю и постороннему поля нет. */
const mayAddChild = computed(() => rights.value?.addChild !== false);
/** Файл, связь, время — дополняют запись: наблюдателю (только чтение) не предлагаем. */
const mayContribute = computed(() => rights.value?.comment !== false);
const readOnlyReason = computed(() => (mayChange.value ? null : rights.value?.readOnlyReason ?? null));
/** Снять человека: себя — всегда (кроме наблюдателя), других — постановщик или администратор. */
function mayRemoveMember(userId: number): boolean {
  if (rights.value?.removeOthers !== false) return true;
  return userId === currentUser.value?.id && rights.value?.comment !== false;
}
/** Корзина или «На удаление»: что-то из двух должно быть доступно, иначе кнопки нет. */
const mayDeleteOrMark = computed(() => rec.value?.canDelete !== false || rights.value?.requestDelete !== false);
const priority = computed(() => {
  const p = rec.value?.data?.['priority'];
  return p === 1 || p === 2 || p === 3 ? p : null;
});
const tags = computed<string[]>(() => {
  const t = rec.value?.data?.['tags'];
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : [];
});
const estimate = computed(() => {
  const e = Number(rec.value?.data?.['estimate']);
  return Number.isFinite(e) && e > 0 ? e : null;
});
// Описание правится тем же редактором, что и в полной карточке: раньше здесь
// был показ без правки, и текст, приехавший из Weeek, исправить было нельзя
// (баг-репорт №20). Источник документа один — страница записи.
const pageSource = computed(() => recordPageSource(props.recordId));

/**
 * Коммиты, которыми задачу двигали. Связь «задача ↔ код» должна кликаться, а
 * не теряться в тексте ленты.
 */
const git = ref<RecordGit | null>(null);
// Коммиты — из git_links (GitLab #163): адрес собран сервером из настройки
// репозитория, а не взят из записи. Новые — первыми.
/*
 * «Путь до прода» скрыт только там, где он заведомо пуст: проект задачи отмечен
 * «кода нет» и у самой задачи нет ни ветки, ни коммита, ни MR. Проект без
 * настройки и задача со связью с кодом показывают блок как раньше (GitLab #360).
 */
const showCodeBlock = computed(() => !(git.value?.projectCodeMode === 'none' && hasNoCode(git.value)));

const commits = computed<CommitRef[]>(() => (git.value?.commits ?? []).slice(0, 8));

/**
 * Кто исполнял задачу из агентов.
 *
 * Три источника, от точного к косвенному: отчёт агента о расходе токенов,
 * подпись соавтора в коммите и, наконец, автор действий в ленте с kind='agent'.
 * Коммиты подписаны человеком с его машины, поэтому по одной подписи судить
 * нельзя — иначе работа агента так и останется невидимой.
 */
const agentsWorked = computed<string[]>(() => {
  const names = new Set<string>();
  for (const a of usage.value?.byAgent ?? []) if (a.name) names.add(a.name);
  for (const c of commits.value) if (c.agent) names.add(c.agent);
  if (!names.size) {
    for (const a of rec.value?.actions ?? []) {
      if (a['authorKind'] === 'agent') {
        const n = String(a['authorName'] ?? '').trim();
        if (n) names.add(n);
      }
    }
  }
  return [...names];
});

/**
 * Расход по видам, каждый — своё поле карточки.
 *
 * Вход, выход и кэш стоят по-разному: выход дороже всего, кэш — в разы дешевле
 * свежего входа и в агентской работе занимает почти весь объём. Сложенные в одно
 * число они превращают цену задачи в бесполезно большую цифру, поэтому в карточке
 * они врозь, и у каждого своё пояснение.
 */
const tokenRows = computed(() => [
  { key: 'tokensIn', label: tr('Токены вход'), value: usage.value?.totalIn ?? 0 },
  { key: 'tokensOut', label: tr('Токены выход'), value: usage.value?.totalOut ?? 0 },
  { key: 'tokensCached', label: tr('Кэш'), value: usage.value?.totalCached ?? 0 },
]);

/*
 * Группа «Агент» свёрнута, пока агент над задачей не работал (GitLab #337).
 *
 * Было: «Исполнял агент» и три строки токенов стояли прочерками в каждой
 * задаче, которую делал человек, — четыре пустых поля между оценкой и описанием.
 * Стало: строка «не работал»; появились данные — группа раскрыта сама.
 * Почему выбор человека главнее: свернул заполненную или раскрыл пустую —
 * карточка не должна переигрывать это при каждом тихом обновлении.
 */
const totalUsageEntries = computed<number>(() =>
  usage.value?.totalEntries ?? usage.value?.entries.length ?? 0);

const agentHasData = computed(() =>
  agentsWorked.value.length > 0
  || totalUsageEntries.value > 0
  || tokenRows.value.some((row) => row.value > 0));
const agentOpenChoice = ref<boolean | null>(null);
const agentOpen = computed(() => agentOpenChoice.value ?? agentHasData.value);

/** Крупные числа читаются разрядами, иначе «1234567» глазом не берётся. */
function formatTokens(n: number): string {
  return n.toLocaleString(intlLocale());
}

/** Постановщик: имя, иначе логин. Пустое — значит автора у записи нет вовсе. */
const authorLabel = computed<string>(() => {
  const r = rec.value;
  return (r?.authorName ?? '').trim() || (r?.authorLogin ?? '').trim();
});
const comments = computed(() =>
  (rec.value?.actions ?? []).filter((a) => a['type'] === 'comment')
);

/**
 * Единая лента задачи: комментарии и журнал переходов вперемешку, по времени.
 *
 * Раньше в карточке были видны только комментарии, а «кто перевёл в работу и
 * когда» приходилось искать в полной карточке. Для последовательной работы
 * нужно обратное: вся история на одном экране и ничего не теряется.
 */
interface FeedItem {
  key: string;
  at: string;
  author: string;
  /** Текст комментария либо описание перехода. */
  text: string;
  /** Оформленный HTML комментария (включая вставленные скриншоты) из payload.html. */
  html?: string;
  isEvent: boolean;
  point?: string;
  agent: boolean;
}

function authorOfAction(c: Record<string, unknown>): string {
  const name = String(c['authorName'] ?? '').trim();
  if (name) return name;
  return String(c['authorLogin'] ?? '').trim() || tr('неизвестно');
}

const feed = computed<FeedItem[]>(() => {
  const items: FeedItem[] = [];

  for (const c of comments.value) {
    const rawHtml = (c['payload'] as { html?: unknown } | null)?.html;
    const html = !c['isDeleted'] && typeof rawHtml === 'string' && rawHtml.trim() ? rawHtml : undefined;
    items.push({
      key: `c${String(c['id'])}`,
      at: String(c['createdAt'] ?? ''),
      author: authorOfAction(c),
      text: String(c['text'] ?? ''),
      html,
      point: c['isDeleted'] ? '' : imagePointLabel(c['payload']),
      isEvent: false,
      agent: c['authorKind'] === 'agent',
    });
  }

  for (const h of history.value) {
    let text = '';
    if (h.kind === 'status') text = tr('перевёл статус: {v0} → {v1}', { v0: h.fromName ?? '—', v1: h.toName ?? '—' });
    else if (h.kind === 'move') text = tr('сменил тип записи: {v0} → {v1}', { v0: h.fromTypeKey ?? '—', v1: h.toTypeKey ?? '—' });
    // «назначен исполнитель: Пётр» — строка приходит готовой с сервера.
    else if (h.kind === 'assignee') text = (h.text ?? '').trim();
    else if (h.kind === 'field') {
      const names = (h.changes ?? []).map((ch) => ch.label || ch.key).join(', ');
      text = names ? tr('изменил поля: {v0}', { v0: names }) : tr('изменил поля');
    }
    // Остальное сервер присылает готовой строкой: переносы по доске, Корзина,
    // «На удаление», файлы, объединение. Лента их молча теряла (GitLab #105).
    else text = (h.text ?? '').trim();
    if (!text) continue;
    items.push({
      key: `h${h.id}`,
      at: h.createdAt,
      author: (h.authorName ?? '').trim() || tr('неизвестно'),
      text,
      isEvent: true,
      agent: false,
    });
  }

  /*
   * Свежее сверху.
   *
   * Лента росла вниз, и на задаче с полусотней записей последнее приходилось
   * искать прокруткой до конца — а именно оно и нужно: что произошло только
   * что. Решение владельца продукта от 11.09.2026.
   */
  return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
});

/**
 * Длинные реплики в ленте сворачиваются.
 *
 * Разбор от ИИ-агента — это экран текста: он выдавливает из карточки всё
 * остальное, и до следующего комментария нужно листать. Показываем начало,
 * остальное — по кнопке.
 */
const LONG_COMMENT_CHARS = 400;
/** Реплики, раскрытые читателем вручную. */
const expandedFeed = ref<ReadonlySet<string>>(new Set());
/** Реплики, свёрнутые читателем вручную (в том числе короткие). */
const collapsedFeed = ref<ReadonlySet<string>>(new Set());

/** Видимая длина: разметку в счёт не берём, иначе ссылка выглядит простынёй. */
function visibleLength(html: string): number {
  return html.replace(/<[^>]*>/g, '').length;
}

function isLongComment(f: FeedItem): boolean {
  return !f.isEvent && visibleLength(f.text) > LONG_COMMENT_CHARS;
}

/**
 * Свёрнута ли реплика. Ручное решение читателя главнее умолчания: длинную можно
 * оставить раскрытой, короткую — свернуть, чтобы она не мешала.
 */
function isCollapsed(f: FeedItem): boolean {
  if (f.isEvent) return false;
  if (expandedFeed.value.has(f.key)) return false;
  if (collapsedFeed.value.has(f.key)) return true;
  return isLongComment(f);
}

function toggleFeedItem(f: FeedItem): void {
  const wasCollapsed = isCollapsed(f);
  const expanded = new Set(expandedFeed.value);
  const collapsed = new Set(collapsedFeed.value);
  if (wasCollapsed) { expanded.add(f.key); collapsed.delete(f.key); }
  else { collapsed.add(f.key); expanded.delete(f.key); }
  expandedFeed.value = expanded;
  collapsedFeed.value = collapsed;
}

/** Подпись автора: имя, а если его нет — логин; «неизвестно» вместо пустоты. */
function authorOf(c: Record<string, unknown>): string {
  const name = String(c['authorName'] ?? '').trim();
  if (name) return name;
  const login = String(c['authorLogin'] ?? '').trim();
  return login || tr('неизвестно');
}

const isAgentAuthor = (c: Record<string, unknown>): boolean => c['authorKind'] === 'agent';

/**
 * Агент, который прямо сейчас разбирается с задачей. Признак ставит сам агент,
 * когда берёт поручение, и снимает своим первым ответом.
 */
/** Дольше этого разбор не живёт: значит, машина агента умолкла. */
const WORKING_STALE_MS = 20 * 60 * 1000;

const agentWorking = computed<{ name: string } | null>(() => {
  const w = rec.value?.data?.['_agentWorking'] as { userId?: number; since?: string } | undefined;
  if (!w?.userId) return null;
  // Признак снимает сам агент своим ответом. Если он молчит очень долго —
  // процесс убит или машину выключили: вечно крутящийся индикатор врёт.
  const since = w.since ? Date.parse(w.since) : NaN;
  if (Number.isFinite(since) && Date.now() - since > WORKING_STALE_MS) return null;
  // Имя берём из ленты: там уже есть подпись этого агента под «Взял в работу».
  const said = (rec.value?.actions ?? []).find((a) => a['authorId'] === w.userId);
  return { name: said ? authorOf(said) : tr('Агент') };
});

/**
 * Тихое обновление: те же данные, но без «загрузка…» и без гашения панели.
 * Нужно, чтобы ответ агента появлялся сам — раньше приходилось перезагружать
 * страницу целиком, и было непонятно, работает кто-то или нет.
 */
async function refresh(): Promise<void> {
  // Опрос не отменяет загрузку в полёте (peek, а не begin), но и не пишет
  // поверх, если после него открыли другую задачу или перечитали эту.
  const ticket = loadGuard.peek();
  const id = props.recordId;
  const fresh = (): boolean => loadGuard.isCurrent(ticket) && id === props.recordId;
  try {
    const r = (await api.record(id)) as Rec;
    if (!fresh()) return;
    rec.value = r;
    const hist = await api.recordChanges(id).catch(() => history.value);
    if (!fresh()) return;
    history.value = hist;
    const use = await api.recordTokens(id).catch(() => usage.value);
    if (!fresh()) return;
    usage.value = use;
    const g = await api.recordGit(id).catch(() => git.value);
    if (!fresh()) return;
    git.value = g;
    if (api.recordLinks) {
      const lnks = await api.recordLinks(id).catch(() => taskLinks.value);
      if (!fresh()) return;
      taskLinks.value = lnks as PanelLink[];
    }
  } catch {
    // Молча: это фоновое обновление, ошибку сети покажет следующее действие.
  }
}

const POLL_MS = 7000;
let poll: ReturnType<typeof setInterval> | null = null;

function stopPolling(): void {
  if (poll) { clearInterval(poll); poll = null; }
}

function startPolling(): void {
  stopPolling();
  poll = setInterval(() => {
    // Вкладка в фоне — не дёргаем сервер: смотреть всё равно некому.
    if (document.visibilityState === 'visible') void refresh();
  }, POLL_MS);
}

onBeforeUnmount(stopPolling);

async function load(): Promise<void> {
  const ticket = loadGuard.begin();
  const id = props.recordId;
  const fresh = (): boolean => loadGuard.isCurrent(ticket) && id === props.recordId;
  loading.value = true;
  loadError.value = '';
  // Без самой задачи панели нет — её ошибка уходит в catch ниже. Остальное
  // показываем тем, что пришло, но говорим, чего нет: пустые «Подзадачи» при
  // обрыве связи читались как «подзадач нет».
  const parts = partialLoad();
  try {
    const [r, ch, at, hist, use, g, lnks, decs, devStatus, kbRes] = await Promise.all([
      api.record(id),
      parts.part(api.recordChildren(id), [], tr('подзадачи')),
      parts.part(api.recordAttachments(id, true), [], tr('файлы')),
      parts.part(api.recordChanges(id), [], tr('история')),
      parts.part(api.recordTokens(id), null, tr('расход ИИ')),
      parts.part(api.recordGit(id), null, tr('разработка')),
      api.recordLinks ? parts.part(api.recordLinks(id), [], tr('связи')) : Promise.resolve([]),
      api.devDecisions?.list
        ? api.devDecisions.list({ recordId: id }).then((res) => res.items).catch(() => [] as DevDecisionItem[])
        : Promise.resolve([] as DevDecisionItem[]),
      typeof api.recordDevStatus === 'function'
        ? api.recordDevStatus(id).catch(() => null)
        : Promise.resolve(null),
      api.devPublications?.taskKbImpacts
        ? api.devPublications.taskKbImpacts(id).catch(() => ({ items: [] as TaskKbImpactItem[], canManage: false }))
        : Promise.resolve({ items: [] as TaskKbImpactItem[], canManage: false }),
    ]);
    if (!staff.value.length) staff.value = await parts.part(api.users(), [], tr('сотрудники'));
    if (!allBoards.value.length) {
      allBoards.value = (await parts.part(api.boards.list(), [], tr('доски'))) as typeof allBoards.value;
    }
    if (!releaseOptions.value.length && api.devReleases?.report) {
      api.devReleases.report()
        .then((rep) => { releaseOptions.value = rep.releases.map((x) => x.name); })
        .catch(() => {});
    }
    if (!fresh()) return;
    const partsMessage = parts.message();
    if (partsMessage) toast.error(partsMessage, { id: `dev-task-parts-${id}` });
    rec.value = r as Rec;
    children.value = ch as typeof children.value;
    files.value = at;
    history.value = hist;
    usage.value = use;
    git.value = g;
    taskLinks.value = lnks as PanelLink[];
    taskDecisions.value = decs;
    waitingTicketCount.value = devStatus?.waitingTicketCount ?? 0;
    taskKbImpacts.value = kbRes.items;
    taskKbCanManage.value = kbRes.canManage;
    // Вкладка называется задачей: с несколькими открытыми иначе не разобрать.
    setTabTitle(rec.value.title || `#${id}`);
  } catch (e) {
    if (!fresh()) return;
    const msg = e instanceof Error ? e.message : tr('Не удалось открыть задачу');
    // Задача на экране — хватит тоста; пустая панель объясняет сама (M9).
    if (rec.value?.id === id) toast.error(msg);
    else loadError.value = msg;
  } finally {
    if (fresh()) loading.value = false;
  }
}

/**
 * Отметить выполненной или вернуть в работу.
 *
 * Обратного хода не было вовсе: кружок у выполненной задачи ничего не делал, и
 * ошибочно закрытую задачу возвращали переносом карточки на доске — если она
 * вообще была на доске. Жучок №42.
 */
async function toggleDone(): Promise<void> {
  if (!rec.value) return;
  const id = rec.value.id;
  const back = isDone.value;
  try {
    if (!back && (!(await blockerDialog.value?.ask(id)) || id !== props.recordId)) return;
    // Открытые подзадачи — с вопросом «закрыть вместе / отменить» (жучок №226).
    const done = await withReturnReasonPrompt(
      (returnAnswer) => withOpenChildrenConsent(
        (closeChildren) => api.setStatus(
          id,
          back ? 'in_progress' : 'done',
          undefined,
          {
            ...(closeChildren ? { closeChildren } : {}),
            ...(back ? {} : { resolution: 'done' as const }),
            ...(returnAnswer ?? {}),
          },
        ),
        (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
      ),
      () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
    );
    if (!done) return;
    await load();
    emit('updated', id);
    toast.success(back ? tr('Задача снова в работе') : tr('Задача выполнена'));
    if (!back) warnPendingDocsOnClose();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : back ? tr('Не удалось вернуть в работу') : tr('Не удалось выполнить'));
  }
}

/** «Готово» из строки «Код на проде с …»: то же закрытие, что кружком у названия. */
const finishing = ref(false);
async function finishFromRelease(): Promise<void> {
  if (finishing.value || isClosed.value) return;
  finishing.value = true;
  try {
    await toggleDone();
  } finally {
    finishing.value = false;
  }
}

async function closeWithResolution(resolution: TaskResolution): Promise<void> {
  if (!rec.value) return;
  const id = rec.value.id;
  const targetStatus = statusForResolution(resolution);
  try {
    if (targetStatus === 'done' && (!(await blockerDialog.value?.ask(id)) || id !== props.recordId)) return;
    const ok = await withOpenChildrenConsent(
      (closeChildren) => api.setStatus(
        id,
        targetStatus,
        undefined,
        { ...(closeChildren ? { closeChildren } : {}), resolution },
      ),
      (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
    );
    if (!ok) return;
    await load();
    emit('updated', id);
    toast.success(tr('Задача закрыта: {v0}', { v0: resolutionLabel(resolution) }));
    if (targetStatus === 'done') warnPendingDocsOnClose();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось закрыть задачу'));
  }
}

async function setTaskResults(results: TaskResult[]): Promise<void> {
  if (!mayEdit.value) return;
  await patch({ results });
}

function openResultFile(attachmentId: number): void {
  const file = files.value.find((f) => f.id === attachmentId);
  if (file) void downloadFile(file);
}

async function setTaskResolution(resolution: TaskResolution): Promise<void> {
  if (!rec.value) return;
  await patch({ resolution });
}

async function setTaskRelease(field: 'foundInRelease' | 'fixedInRelease', value: string | null): Promise<void> {
  if (!rec.value) return;
  await patch({ [field]: value });
}

async function setTaskMetaField(field: 'severity' | 'component' | 'environment' | 'discipline', value: string | null): Promise<void> {
  if (!rec.value) return;
  await patch({ [field]: value });
}

/**
 * Сохранить поля записи. data — значения полей метамодели (приоритет, теги),
 * root — колонки самой записи (срок, старт): у них разные места в запросе.
 */
async function patch(data: Record<string, unknown>, root: Record<string, unknown> = {}): Promise<void> {
  if (!rec.value) return;
  try {
    const body: Record<string, unknown> = { ...root };
    if (Object.keys(data).length) body.data = { ...(rec.value.data ?? {}), ...data };
    const id = rec.value.id;
    await api.updateRecord(id, body);
    await load();
    emit('updated', id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить'));
  }
}

/*
 * Название сохраняется по уходу из поля.
 *
 * Было (аудит QA 16.10.2026, H4): ошибку не ловили — вызов из @blur её глотал,
 * тоста не было, а в поле оставался несохранённый текст, неотличимый от
 * сохранённого. Стёртое название так и оставалось пустым на экране. Стало:
 * ошибка — тост и возврат прежнего текста; пустое — тоже возврат.
 */
async function saveTitle(e: Event): Promise<void> {
  const el = e.target as HTMLElement;
  const current = rec.value;
  if (!current) return;
  const title = el.innerText.trim();
  if (!title) { el.innerText = current.title ?? ''; return; }
  if (title === current.title) return;
  savingTitle.value = true;
  try {
    await api.updateRecord(current.id, { title });
    if (rec.value?.id === current.id) rec.value = { ...rec.value, title };
    emit('updated', current.id);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : tr('Не удалось сохранить название'));
    // Возвращаем то, что на сервере. Задачу успели сменить — поле уже чужое.
    if (rec.value?.id === current.id) el.innerText = rec.value.title ?? '';
  } finally {
    savingTitle.value = false;
  }
}

/**
 * Передать задачу другому постановщику. Раньше поле было только для чтения, и
 * переданная задача навсегда оставалась «чужой»: правку постановщика делали в
 * базе руками. Сервер разрешает это администратору и самому постановщику.
 */
async function setAuthor(userId: number): Promise<void> {
  if (!rec.value || !userId) { changingAuthor.value = false; return; }
  changingAuthor.value = false;
  try {
    const id = rec.value.id;
    await api.updateRecord(id, { authorId: userId });
    await load();
    emit('updated', id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сменить постановщика'));
  }
}

/** Назначить исполнителя. Ошибку показываем: без исполнителя задача не живёт. */
async function addAssignee(userId: number): Promise<void> {
  if (!rec.value) return;
  try {
    const id = rec.value.id;
    await api.addAssignee(id, userId);
    await load();
    emit('updated', id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось назначить'));
  }
}

async function removeAssignee(userId: number): Promise<void> {
  if (!rec.value) return;
  try {
    const id = rec.value.id;
    await api.removeAssignee(id, userId);
    await load();
    emit('updated', id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось снять исполнителя'));
  }
}

/**
 * Щелчок по человеку в списке: назначить или снять.
 *
 * Список при этом не закрывается — назначить двоих раньше значило открыть его
 * дважды (жучки №59 и №63).
 */
async function toggleAssignee(userId: number): Promise<void> {
  const on = rec.value?.assignees.some((a) => a.id === userId) ?? false;
  await (on ? removeAssignee(userId) : addAssignee(userId));
}

/** Кого отметить галочкой в списке. */
const assigneeIds = computed<number[]>(() => rec.value?.assignees.map((a) => a.id) ?? []);
/**
 * Отвечающий — первый исполнитель по порядку назначения (GitLab #337).
 * Номером строки, а не id: один человек бывает в списке дважды (исполнитель и
 * наблюдатель), и сверка по id пометила бы обе его строки.
 */
const responsible = computed<number>(() => responsibleIndex(rec.value?.assignees ?? []));

/** Свободные теги: разработчик заводит их на ходу, а не через справочник. */
async function addTag(): Promise<void> {
  const t = newTag.value.trim();
  if (!t || !rec.value) return;
  if (tags.value.includes(t)) { newTag.value = ''; return; }
  newTag.value = '';
  await patch({ tags: [...tags.value, t] });
}

async function removeTag(t: string): Promise<void> {
  await patch({ tags: tags.value.filter((x) => x !== t) });
}

/** Оценка в очках: пусто — снять оценку. */
async function setEstimatePoints(v: number | null): Promise<void> {
  if (!rec.value) return;
  const id = rec.value.id;
  try {
    await api.boards.setEstimate(id, v);
    await load();
    emit('updated', id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить оценку'));
  }
}

async function setEstimateValue(raw: string): Promise<void> {
  if (!rec.value) return;
  const v = raw.trim() === '' ? null : Number(raw);
  if (v !== null && (!Number.isFinite(v) || v < 0)) { toast.error(tr('Оценка — целое число очков')); return; }
  await setEstimatePoints(v);
}

/*
 * Доска, с которой открыли карточку, — из адреса (#view=dev&board=<id>).
 *
 * Адрес меняет «Разработка» при выборе доски (writeHash шлёт
 * avateam:navigation), поэтому слушаем событие, а не читаем один раз.
 */
const contextBoardId = ref<number | null>(boardFromHash());
function syncContextBoard(): void { contextBoardId.value = boardFromHash(); }
window.addEventListener('avateam:navigation', syncContextBoard);
window.addEventListener('hashchange', syncContextBoard);
onBeforeUnmount(() => {
  window.removeEventListener('avateam:navigation', syncContextBoard);
  window.removeEventListener('hashchange', syncContextBoard);
});

/*
 * Какое размещение показывать: задача лежит на нескольких досках, и
 * открытая с доски X карточка обязана показывать X, а не первичную доску
 * (жучок №79). Без доски в адресе — первичное, как раньше.
 */
const placement = computed(() => pickPlacement(rec.value?.locations ?? [], contextBoardId.value));
/*
 * Все размещения задачи, главное первым (GitLab #337). Раньше карточка
 * показывала одно, остальные прятались под «ещё на N досках».
 */
const allPlacements = computed(() => orderedPlacements(rec.value?.locations ?? []));
/**
 * Пояснение «Что произойдёт» у доски раскрыто. Было открыто всегда и занимало
 * четыре строки у каждой задачи; текст тот же, но по кнопке ⓘ. Кнопка, а не
 * наведение: с клавиатуры и на сенсорном экране подсказка должна открываться.
 */
const placementHelpOpen = ref(false);

/** Где лежит задача: доска и колонка. Перенос — тот же, что перетаскиванием. */
const currentColumnId = computed<number | null>(() => {
  if (placement.value.current) return placement.value.current.columnId;
  // Сервер без списка размещений (старый ответ) — первичное из записи.
  const loc = rec.value?.columnId;
  return typeof loc === 'number' ? loc : null;
});

const moving = ref(false);
async function moveTo(columnId: string): Promise<void> {
  if (!rec.value || !columnId || moving.value) return;
  const id = rec.value.id;
  moving.value = true;
  try {
    const target = allBoards.value.flatMap((b) => b.columns).find((c) => c.id === Number(columnId));
    if (target && isDoneTarget(target) && target.id !== currentColumnId.value
      && (!(await blockerDialog.value?.ask(id, target.name)) || id !== props.recordId)) return;
    // Закрытую задачу перенос на другую доску не переоткрывает молча: сервер
    // спрашивает (closed_task), человек подтверждает (жучки №148, №158).
    const from = placedBoard.value?.id;
    // Колонка «Готово» при открытых подзадачах — тоже с вопросом (жучок №226).
    let reasonProvided = true;
    const moved = await withOpenChildrenConsent(
      (closeChildren) => moveWithReopenConsent(
        async (opts) => {
          const res = await withReturnReasonPrompt(
            (returnAnswer) => api.boards.move(
              id,
              Number(columnId),
              undefined,
              from,
              { ...opts, ...(closeChildren ? { closeChildren } : {}), ...(returnAnswer ?? {}) },
            ),
            () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
          );
          if (res === undefined) reasonProvided = false;
        },
        (message, kind) => confirmAction(message, consentHelp(kind)),
      ),
      (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
    );
    if (!moved || !reasonProvided) return;
    pickedProject.value = null;
    await load();
    emit('updated', id);
    toast.success(tr('Задача перенесена'));
    if (target && (target.stage === 'active' || target.stage === 'review')) {
      warnUnapprovedDesignOnWork();
    }
    if (target && isDoneTarget(target)) {
      warnPendingDocsOnClose();
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось перенести'));
  } finally {
    moving.value = false;
  }
}

/*
 * Место задачи выбирается по шагам: проект → доска → колонка.
 *
 * Был один список: доски аккаунта группами, внутри — колонки. Досок под сотню,
 * и человек искал свою прокруткой, а понять из «Разработка (Версия 1.6.0) ▸ В
 * работе», к какому проекту это относится, было нельзя (жучок №58).
 *
 * Проект отбирает доступные доски; выбор доски сразу сохраняет перенос в её
 * первую колонку. Начальное значение берётся из фактического размещения.
 */
const pickedProject = ref<string | null>(null);

/** Проекты, у которых есть доски. Порядок — как в списке слева: по алфавиту. */
const boardProjects = computed<string[]>(() => {
  const names = new Set(allBoards.value.map((b) => b.projectName ?? NO_PROJECT_LABEL));
  return [...names].sort((a, b) => a.localeCompare(b, intlLocale()));
});

const boardsOfProject = computed(() =>
  allBoards.value.filter((b) => (b.projectName ?? NO_PROJECT_LABEL) === currentProject.value)
);

const columnsOfBoard = computed(() =>
  allBoards.value.find((b) => b.id === currentBoardId.value)?.columns ?? []
);

/** Доска, где карточка лежит сейчас, — от неё пляшут оба списка. */
const placedBoard = computed(() =>
  allBoards.value.find((b) => b.columns.some((c) => c.id === currentColumnId.value)) ?? null
);
/** Шкала оценки текущей доски (число / Фибоначчи / XS–XL, GitLab #156). */
const boardEstimateScale = computed<EstimateScale>(() => estimateScaleOf(placedBoard.value?.estimateScale));
const estimateOptions = computed(() => estimatePickerOptions(boardEstimateScale.value));

/*
 * Какой проект показать в первом шаге.
 *
 * Порядок важен: выбор человека → проект доски, где задача лежит → проект
 * самой записи → первый в списке. Последняя ступень раньше была второй, и в
 * поле пустой задачи стоял случайный проект — тот, что первым по алфавиту:
 * «изначально там проект 100 ЛЕТ стоит» (жучок №69). Проект записи знает
 * правду даже тогда, когда на доску её ещё не клали.
 */
const currentProject = computed<string>(() =>
  pickedProject.value
  ?? placedBoard.value?.projectName
  ?? (rec.value?.projectName?.trim() || null)
  ?? (placedBoard.value ? NO_PROJECT_LABEL : boardProjects.value[0] ?? NO_PROJECT_LABEL)
);

const currentBoardId = computed<number | null>(() => {
  if (placedBoard.value && (placedBoard.value.projectName ?? NO_PROJECT_LABEL) === currentProject.value) {
    return placedBoard.value.id;
  }
  return null;
});

function pickProject(name: string): void {
  pickedProject.value = name;
}

async function pickBoard(id: string): Promise<void> {
  const board = allBoards.value.find((b) => b.id === Number(id));
  const column = board?.columns[0];
  if (!column) { toast.error(tr('На доске нет колонок — некуда перенести задачу')); return; }
  await moveTo(String(column.id));
}

async function setStart(e: Event): Promise<void> {
  const v = (e.target as HTMLInputElement).value;
  await patch({}, { startAt: v ? new Date(`${v}T09:00:00`).toISOString() : null });
}

async function setPriority(v: number | null): Promise<void> {
  await patch({ priority: v });
}

/**
 * Кандидаты в исполнители: агенты отдельной группой и первыми.
 *
 * Задачи «Разработки» решают агенты, а в плоском списке по id они стояли
 * последними за восемнадцатью людьми и ничем не отличались от них.
 */
function subtaskCandidates(current?: number) {
  return pickerGroups(staff.value, { selected: current == null ? [] : [current] });
}

/** Агент ли назначенный: у фишки исполнителя вместо инициалов значок. */
const kindOf = (id: number | null | undefined): 'person' | 'agent' => (id != null && isAgentId(id) ? 'agent' : 'person');
function isAgentId(id: number): boolean {
  const person = staff.value.find((u) => u.id === id);
  return person != null && isAgent(person);
}

async function setDue(e: Event): Promise<void> {
  const v = (e.target as HTMLInputElement).value;
  await patch({}, { dueAt: v ? new Date(`${v}T18:00:00`).toISOString() : null });
}

/**
 * Исполнитель и срок подзадачи — прямо в списке.
 *
 * У подзадач эпика исполнители разные: backend делает один, frontend другой.
 * Раньше ради этого приходилось открывать каждую подзадачу отдельно, а
 * выполнение засчитывалось всем сразу (жалобы №27 и №29).
 */
async function setSubAssignee(sub: { id: number; assignees: { id: number }[] }, userId: number): Promise<void> {
  try {
    // Сначала новый, потом прежние: последнего исполнителя задачи сервер не
    // снимает — исполнитель обязателен (жучок №229).
    if (userId && !sub.assignees.some((a) => a.id === userId)) await api.addAssignee(sub.id, userId);
    for (const a of sub.assignees) if (a.id !== userId) await api.removeAssignee(sub.id, a.id);
    children.value = await api.recordChildren(props.recordId);
    emit('updated', sub.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось назначить исполнителя подзадачи'));
  }
}

async function setSubDue(subId: number, value: string): Promise<void> {
  try {
    await api.updateRecord(subId, { dueAt: value ? new Date(`${value}T18:00:00`).toISOString() : null });
    children.value = await api.recordChildren(props.recordId);
    emit('updated', subId);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось поставить срок подзадаче'));
  }
}

/**
 * Привязать задачу к родителю или отвязать.
 *
 * Поле было в схеме, но не применялось: запрос проходил, а связь не менялась.
 * Полезно, когда задачи завели порознь, а потом оказалось, что это один эпик.
 */
/**
 * Переместить задачу в Корзину.
 *
 * Раньше удаления не было вовсе: крестик на доске лишь снимает карточку с
 * доски, а сама задача остаётся и найти её негде. Спрашиваем подтверждение и
 * предупреждаем про подзадачи: удаление родителя не удаляет их.
 */
/*
 * Без права удаления задач — «На удаление» вместо отказа сервера (решение
 * владельца 18.10.2026, жучки №163, №172): пометка видна в карточке и в
 * фильтре «На удаление», удаляет тот, у кого право есть.
 */
async function toggleDeletionRequest(): Promise<void> {
  if (!rec.value || deleting.value) return;
  const on = !rec.value.deleteRequestedAt;
  if (on && !(await confirmAction(tr('Поставить задачу «{v0}» на удаление?', { v0: rec.value.title }), {
    effect: tr('Задача получит пометку «На удаление»: видно, кто и когда попросил. Удалит её тот, у кого есть право удаления.'),
    scope: tr('Только эта задача.'), undo: tr('Пометку можно снять той же кнопкой.'),
  }))) return;
  deleting.value = true;
  try {
    const fresh = on ? await api.requestDeletion(rec.value.id) : await api.cancelDeletionRequest(rec.value.id);
    rec.value = { ...rec.value, ...fresh } as Rec;
    toast.success(on ? tr('Задача поставлена на удаление') : tr('Пометка «На удаление» снята'));
    emit('updated', rec.value.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось изменить пометку'));
  } finally {
    deleting.value = false;
  }
}

async function removeRecord(): Promise<void> {
  if (!rec.value || deleting.value) return;
  if (rec.value.canDelete === false) { await toggleDeletionRequest(); return; }
  const kids = children.value.length;
  const warn = kids
    ? tr('\n\nУ задачи {v0} подзадач. Они останутся в системе.', { v0: kids })
    : '';
  if (!(await confirmAction(tr('Удалить задачу «{v0}»?{v1}', { v0: rec.value.title, v1: warn }), RECORD_DELETE_HELP))) return;
  deleting.value = true;
  try {
    await api.deleteRecord(rec.value.id);
    toast.success(tr('Задача удалена'));
    /*
     * Доске говорим об удалении тем же сигналом, что и о правке.
     *
     * Панель закрывалась молча, и карточка удалённой задачи оставалась на доске
     * до «Обновить»: щелчок по ней отдавал 404 «запись не найдена», хотя
     * удаление прошло (жучок №54).
     */
    emit('updated', rec.value.id);
    emit('close');
  } catch (e) {
    const msg = e instanceof Error ? e.message : tr('Не удалось удалить задачу');
    // Отказ по правам объясняем: «недостаточно прав» без продолжения выглядит
    // как поломка, хотя это настройка — и человек не знает, к кому идти.
    if (/прав/i.test(msg)) {
      toast.error(tr('Удаление задач отключено в правах'), {
        description: tr('Включает владелец: Настройки → Типы объектов → Задача → Права → Удаление.'),
      });
    } else {
      toast.error(msg);
    }
  } finally {
    deleting.value = false;
  }
}

const parentSearchGuard = createLatestGuard();

function resetParentSearch(): void {
  parentSearchGuard.invalidate();
  parentFound.value = [];
}

async function searchParent(): Promise<void> {
  const ticket = parentSearchGuard.begin();
  const targetId = props.recordId;
  const q = parentQuery.value.trim();
  if (q.length < 2) { parentFound.value = []; return; }
  try {
    const res = await api.searchRecords({
      objectTypeKey: 'task', limit: 8, page: 1,
      filter: { logic: 'OR', items: [{ field: 'title', op: 'contains', value: q }] },
    });
    if (!parentSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
    parentFound.value = res.data
      .filter((r) => r.id !== targetId)
      .map((r) => ({ id: r.id, title: r.title }));
  } catch {
    if (!parentSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
    parentFound.value = [];
  }
}

async function setParent(parentId: number | null): Promise<void> {
  try {
    await api.updateRecord(props.recordId, { parentId });
    pickingParent.value = false;
    parentQuery.value = '';
    resetParentSearch();
    await load();
    emit('updated', props.recordId);
    toast.success(parentId ? tr('Задача привязана') : tr('Задача отвязана'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось изменить связь'));
  }
}

/**
 * Выгрузить задачу файлом.
 *
 * Скачиваем через fetch, а не ссылкой: маршрут требует токен, и обычный переход
 * отдал бы 401 — ровно та же грабля, что со вложениями в описании.
 */
const exporting = ref(false);

/*
 * Шапка карточки (GitLab #337): присутствие и история посещений.
 *
 * Строка «Сейчас смотрите только вы · История посещений» занимала отдельный
 * ряд под шапкой. Теперь присутствие — аватарами в самой шапке, а историю
 * открывает меню «…». Условие показа прежнее: только сотрудникам и только
 * когда загружена именно открытая задача.
 */
const presence = ref<{ openHistory?: () => void } | null>(null);
const presenceShown = computed(() =>
  rec.value?.id === props.recordId && !!currentUser.value && currentUser.value.isStaff !== false);
function openVisits(): void {
  // Меню закрывается и возвращает фокус на свою кнопку; окно открываем следом,
  // иначе фокус уходит из только что открытого окна.
  setTimeout(() => presence.value?.openHistory?.(), 0);
}
/** Подпись пункта удаления — те же три случая, что были у кнопки-корзины. */
const deleteLabel = computed(() => {
  if (rec.value?.canDelete !== false) return tr('Удалить задачу');
  return rec.value?.deleteRequestedAt ? tr('Снять пометку «На удаление»') : tr('Поставить на удаление');
});

async function exportTask(format: 'json' | 'zip'): Promise<void> {
  if (!rec.value || exporting.value) return;
  exporting.value = true;
  try {
    const { blob, filename } = await api.exportRecord(rec.value.id, format);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || tr('задача-{v0}.{v1}', { v0: rec.value.id, v1: format });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось выгрузить задачу'));
  } finally {
    exporting.value = false;
  }
}

async function addSubtask(): Promise<void> {
  const title = newSubtask.value.trim();
  if (!title || !rec.value || creatingSubtask.value) return;
  const parentId = rec.value.id;
  const columnId = currentColumnId.value;
  creatingSubtask.value = true;
  try {
    /*
     * Подзадача наследует правила «Разработки», а не общие.
     *
     * Создавалась без метки _dev, и сервер требовал исполнителя и срок — как у
     * обычной задачи. На доске исполнителя назначают на планировании, поэтому
     * у родителя его часто нет: подзадача просто не создавалась, а человек
     * видел «У задачи должен быть исполнитель» и не понимал, при чём тут он.
     */
    const assignee = rec.value.assignees.find((a) => a.role === 'assignee'
      && staff.value.some((u) => u.id === a.id && u.status === 'active' && canBeAssigned(u)));
    const created = await api.createRecord({
      objectTypeKey: 'task', title, parentId,
      assigneeIds: assignee ? [assignee.id] : [], data: { _dev: true },
      dueAt: rec.value.dueAt,
    });
    newSubtask.value = '';
    /*
     * Подзадача встаёт туда же, где стоит родитель: «Если делать подзадачу у
     * задачи, то автоматом подставлять Проект — Доску родителя» (жучок №60).
     * Раньше она оставалась вне досок, и человек искал её, чтобы положить
     * руками, — а на доске её не было, потому что размещение не наследуется.
     *
     * Не получилось — не беда: задача создана, а место человек выберет сам.
     */
    if (columnId != null) {
      await api.boards.move(created.id, columnId).catch(() => {
        toast.info(tr('Подзадача создана, но на доску не встала — положите её вручную'));
      });
    }
    if (props.recordId === parentId) await load();
    emit('updated', parentId);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось создать подзадачу'));
  } finally {
    creatingSubtask.value = false;
  }
}

async function toggleSubtask(sub: { id: number; statusActive: boolean | null }): Promise<void> {
  if (sub.statusActive === false) return;
  try {
    if (!(await blockerDialog.value?.ask(sub.id))) return;
    const done = await withOpenChildrenConsent(
      (closeChildren) => api.setStatus(sub.id, 'done', undefined, closeChildren ? { closeChildren } : {}),
      (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
    );
    if (!done) return;
    await load();
    emit('updated', props.recordId);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось завершить подзадачу'));
  }
}

/**
 * Картинки, вставленные в комментарий из буфера.
 *
 * Поле ввода — обычное текстовое, картинку в него не положить. Поэтому
 * после подтверждения обработанного снимка держим его рядом плашкой:
 * человек видит, что снимок принят, и отправляет его вместе с текстом.
 */
const AttachmentPreviewDialog = defineAsyncComponent(() => import('../records/AttachmentPreviewDialog.vue'));
const preview = ref<RecordAttachment | null>(null);
const { markup, finishMarkup, prepareFile } = useImageMarkup();
const pendingImages = ref<Array<{ url: string; previewUrl: string; name: string }>>([]);
const uploadingImage = ref(false);
const commentImageBlobs = ref<Record<string, string>>({});
const loadingCommentImages = new Set<string>();
let commentBlobGeneration = 0;

function revokePendingImages(): void {
  for (const img of pendingImages.value) {
    if (img.previewUrl.startsWith('blob:')) URL.revokeObjectURL(img.previewUrl);
  }
  pendingImages.value = [];
}

function revokeCommentImageBlobs(): void {
  commentBlobGeneration++;
  loadingCommentImages.clear();
  for (const url of Object.values(commentImageBlobs.value)) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
  commentImageBlobs.value = {};
}

async function hydrateCommentImages(): Promise<void> {
  const urls = new Set<string>();
  for (const item of feed.value) {
    if (!item.html) continue;
    for (const url of commentImageUrls(item.html)) {
      if (!commentImageBlobs.value[url] && !loadingCommentImages.has(url)) urls.add(url);
    }
  }
  if (!urls.size) return;
  const gen = commentBlobGeneration;
  for (const url of urls) {
    loadingCommentImages.add(url);
    void (async () => {
      try {
        const key = fileKeyFromUrl(url);
        let blob: Blob | null = null;
        if (key && typeof api.fileBlob === 'function') {
          blob = await api.fileBlob(key);
        } else if (typeof api.internalFileBlob === 'function') {
          blob = (await api.internalFileBlob(url)).blob;
        }
        if (!blob) return;
        const objectUrl = URL.createObjectURL(blob);
        if (gen !== commentBlobGeneration) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        commentImageBlobs.value = { ...commentImageBlobs.value, [url]: objectUrl };
      } catch {
        // Недоступную картинку не зацикливаем повторными запросами.
      } finally {
        loadingCommentImages.delete(url);
      }
    })();
  }
}

watch(feed, () => { void hydrateCommentImages(); }, { immediate: true });

async function onCommentPaste(e: ClipboardEvent): Promise<void> {
  if (!mayContribute.value) return;
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length || !rec.value) return;
  e.preventDefault();
  if (uploadingImage.value || markup.value) return;
  const recordId = rec.value.id;
  uploadingImage.value = true;
  try {
    for (const picked of files) {
      const file = await prepareFile(picked);
      if (recordId !== props.recordId) return;
      if (!file) continue;
      const up = await api.uploadRecordImage(recordId, file);
      if (recordId !== props.recordId) return;
      const previewUrl = URL.createObjectURL(file);
      pendingImages.value = [...pendingImages.value, { url: up.url, previewUrl, name: up.filename || tr('скриншот') }];
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : tr('Не удалось загрузить картинку'));
  } finally {
    uploadingImage.value = false;
  }
}

function dropPending(url: string): void {
  const dropped = pendingImages.value.find((i) => i.url === url);
  if (dropped?.previewUrl.startsWith('blob:')) URL.revokeObjectURL(dropped.previewUrl);
  pendingImages.value = pendingImages.value.filter((i) => i.url !== url);
}

async function sendComment(): Promise<void> {
  if (!mayContribute.value) return;
  const text = comment.value.trim();
  if (uploadingImage.value || sendingComment.value || (!text && !pendingImages.value.length) || !rec.value) return;
  const targetId = rec.value.id;
  const sentImages = [...pendingImages.value];
  sendingComment.value = true;
  try {
    // Разметку шлём отдельным полем: очистку на сервере проходит именно она,
    // а текст остаётся простым — по нему ищут и его шлют в уведомления.
    if (sentImages.length) {
      await api.addComment(targetId, text || tr('Картинка'), {
        html: buildCommentHtmlWithImages(text, sentImages),
      });
      if (targetId === props.recordId) {
        // Переносим уже созданные blob-превью в кэш ленты, чтобы картинка появилась сразу без лишнего запроса.
        const nextBlobs = { ...commentImageBlobs.value };
        for (const img of sentImages) {
          if (!nextBlobs[img.url] && img.previewUrl.startsWith('blob:')) {
            nextBlobs[img.url] = img.previewUrl;
          } else if (img.previewUrl.startsWith('blob:')) {
            URL.revokeObjectURL(img.previewUrl);
          }
        }
        commentImageBlobs.value = nextBlobs;
        pendingImages.value = [];
      }
    } else {
      await api.addComment(targetId, text);
    }
    commentDrafts.delete(targetId);
    if (targetId === props.recordId) {
      comment.value = '';
      mentionRange.value = null;
      await load();
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось отправить'));
  } finally {
    sendingComment.value = false;
  }
}

function copyLink(): void {
  if (!rec.value) return;
  const url = recordUrl(rec.value.id);
  if (!navigator.clipboard?.writeText) {
    toast.error(tr('Не удалось скопировать — ссылка: {v0}', { v0: url }));
    return;
  }
  void navigator.clipboard.writeText(url)
    .then(() => toast.success(tr('Ссылка скопирована')))
    .catch(() => toast.error(tr('Не удалось скопировать — ссылка: {v0}', { v0: url })));
}

function fmtDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' }) : '';
}

/** В журнале важен час: два перехода за день иначе неразличимы. */
function fmtDateTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString(intlLocale(), {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Комментарии приходят разметкой (ссылки на коммиты, скриншоты в payload.html) — чистим и подменяем <img> на blob. */
function commentHtml(item: Pick<FeedItem, 'text' | 'html'>): string {
  if (item.html) {
    const rendered = renderDevCommentHtml(item.html, commentImageBlobs.value);
    if (rendered.trim()) return rendered;
  }
  return sanitizeCommentHtml(item.text ?? '');
}

/**
 * Значение поля даты — по местному календарю. Было toISOString() (UTC): срок
 * 00:00–03:00 по Москве показывался предыдущим днём (аудит QA 16.10.2026, M14).
 */
function dateInput(iso: string | null): string {
  return localDateInput(iso);
}

const doneSubs = computed(() => children.value.filter((c) => c.statusActive === false).length);

const subtaskInput = ref<HTMLInputElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const uploading = ref(false);

async function onFilesPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const picked = [...(input.files ?? [])];
  input.value = '';
  if (picked.length === 0 || !rec.value || !mayContribute.value || uploading.value || markup.value) return;
  const recordId = rec.value.id;
  uploading.value = true;
  try {
    let count = 0;
    for (const pickedFile of picked) {
      const file = await prepareFile(pickedFile);
      if (recordId !== props.recordId) return;
      if (!file) continue;
      await api.uploadRecordAttachment(recordId, file);
      if (recordId !== props.recordId) return;
      count++;
    }
    if (!count) return;
    toast.success(count === 1 ? tr('Файл прикреплён') : tr('Файлов прикреплено: {v0}', { v0: count }));
    const updated = await api.recordAttachments(recordId, true);
    if (recordId === props.recordId) files.value = updated;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : tr('Не удалось загрузить файл'));
  } finally {
    uploading.value = false;
  }
}

const deletingFileId = ref<number | null>(null);
const attachmentViewer = computed(() =>
  currentUser.value ? { id: currentUser.value.id, role: currentUser.value.role } : null,
);

async function deleteFile(f: RecordAttachment): Promise<void> {
  if (!rec.value || deletingFileId.value != null) return;
  if (!(await confirmAction(tr('Удалить файл «{v0}»?', { v0: f.filename }), {
    effect: tr('Файл исчезнет из списка и перестанет скачиваться.'),
    scope: tr('Только эта запись.'),
    undo: tr('Восстановить нельзя — приложите файл заново.'),
  }))) return;
  deletingFileId.value = f.id;
  try {
    await api.deleteRecordAttachment(rec.value.id, f.id, f.version);
    files.value = files.value.filter((x) => x.id !== f.id);
    if (preview.value?.id === f.id) preview.value = null;
    toast.success(tr('Файл удалён'));
  } catch (err) {
    toast.error(err instanceof Error ? err.message : tr('Не удалось удалить файл'));
  } finally {
    deletingFileId.value = null;
  }
}

async function downloadFile(f: RecordAttachment): Promise<void> {
  try {
    const blob = await api.downloadAttachment(f.id, f.version);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = f.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : tr('Не удалось скачать файл'));
  }
}
function focusSubtask(): void {
  subtaskInput.value?.focus();
  subtaskInput.value?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

watch(() => props.recordId, (id, prev) => {
  finishMarkup();
  preview.value = null;
  revokePendingImages();
  revokeCommentImageBlobs();
  linksOpen.value = false;
  placementHelpOpen.value = false;
  agentOpenChoice.value = null;
  pickedProject.value = null;
  mentionRange.value = null;
  mentionIndex.value = 0;
  dupQuery.value = '';
  resetDupSearch();
  parentQuery.value = '';
  pickingParent.value = false;
  resetParentSearch();
  // Прежняя задача не должна стоять на экране под видом новой, пока та едет:
  // правки ушли бы в неё (H3). Черновик комментария храним отдельно для каждой задачи (#673).
  if (prev !== undefined && id !== prev) {
    if (comment.value) commentDrafts.set(prev, comment.value);
    else commentDrafts.delete(prev);
    comment.value = commentDrafts.get(id) ?? '';
    newSubtask.value = '';
    newTag.value = '';
    changingAuthor.value = false;
    rec.value = null;
    children.value = [];
    files.value = [];
    history.value = [];
    usage.value = null;
    git.value = null;
    taskLinks.value = [];
    taskDecisions.value = [];
    taskKbImpacts.value = [];
    taskKbCanManage.value = false;
    kbPickerOpen.value = false;
    kbPickId.value = null;
    kbCatalogError.value = '';
    kbCatalogGuard.invalidate();
    kbCatalogLoading.value = false;
    taskDesign.value = null;
    taskDocsReminder.value = null;
    openedDecision.value = null;
    waitingTicketCount.value = 0;
    regressionOpen.value = false;
    expandedFeed.value = new Set();
    collapsedFeed.value = new Set();
  }
  void load();
  if (id != null) startPolling();
  // Другая задача — другое описание: раскрытие прошлого к ней не относится.
  descExpanded.value = false;
  descOverflows.value = false;
}, { immediate: true });

// Высота описания меняется, пока редактор грузит страницу и пока её правят, —
// следим за ней, а не меряем один раз при открытии.
watch(descBox, (el) => {
  descResize?.disconnect();
  descResize = null;
  if (!el) return;
  descResize = new ResizeObserver(measureDesc);
  for (const child of Array.from(el.children)) descResize.observe(child);
  measureDesc();
});

onBeforeUnmount(() => {
  descResize?.disconnect();
  descResize = null;
  resetDupSearch();
  resetParentSearch();
  kbCatalogGuard.invalidate();
  commentDrafts.clear();
  revokePendingImages();
  revokeCommentImageBlobs();
});
</script>

<template>
  <div class="flex h-full min-h-0 flex-col bg-card">
    <DevBlockedMoveDialog ref="blockerDialog" :key="recordId" />
    <DevReturnReasonDialog ref="returnReasonDialog" :key="`rr-${recordId}`" />
    <!-- шапка -->
    <header class="@container relative z-10 shrink-0 border-b border-border bg-card shadow-xs">
    <div data-test="task-header-bar" class="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2 text-sm @2xl:flex-nowrap @2xl:px-4">
      <!-- В шапке — ключ задачи ERP, тот же, что пишут в ветке, коммите и MR.
           Раньше здесь стоял номер из Weeek (data._weeekId): им давно не
           пользуются, а «#4423» в коммите привязал бы код к чужой записи с
           id 4423 — у этой задачи ключ AVA-54251. -->
      <span
        v-if="rec"
        data-test="task-key"
        class="shrink-0 whitespace-nowrap rounded border border-border/60 bg-muted/60 px-1.5 py-px text-xs tabular-nums text-muted-foreground"
        :title="tr('Ключ задачи — его пишут в имени ветки, сообщении коммита и заголовке MR')"
      >{{ taskKey(rec.id, git?.projectTaskKey) }}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="size-6 shrink-0 rounded text-muted-foreground hover:bg-muted [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :title="tr('Скопировать ссылку')"
        :aria-label="tr('Скопировать ссылку')"
        @click="copyLink"
      >
        <Link2 class="size-3.5" />
      </Button>
      <!-- Пометка «На удаление» раньше читалась по красной корзине в шапке.
           Корзина ушла в меню «…», а пометка обязана остаться на виду. -->
      <span
        v-if="rec?.deleteRequestedAt"
        data-test="delete-mark"
        class="shrink-0 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-px text-xs text-destructive"
        :title="tr('Задача помечена на удаление. Снять пометку или удалить — в меню «…»')"
      >{{ tr('На удалении') }}</span>
      <Button
        v-if="rec"
        type="button"
        variant="secondary"
        size="xs"
        data-test="header-links-pill"
        class="h-auto min-h-6 shrink-0 gap-1 rounded-full border-border/70 bg-muted/50 px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground motion-safe:active:translate-y-0"
        :title="visibleLinks.length ? tr('Перейти к связям ({v0})', { v0: visibleLinks.length }) : tr('Перейти к связям')"
        @click="scrollToBlock('links')"
      > {{ tr('Связи:') }} {{ visibleLinks.length }}
      </Button>
      <!-- На телефоне без точки: с ней метка шире и выталкивает «Закрыть» за край экрана. -->
      <DevTag v-if="slaRisk" small class="shrink-0 max-md:[&>span:first-child]:hidden" :tone="slaRisk.tone" data-test="sla-risk-badge" :title="slaRisk.title">{{ slaRisk.label }}</DevTag>
      <span class="hidden @2xl:block @2xl:flex-1"></span>
      <!-- В узкой карточке (телефон или сжатая панель < 42rem) «кто смотрит» переходит
           на отдельную нижнюю строку шапки, чтобы аватары не налезали на кнопки и не
           сталкивали блок действий на вторую строку (GitLab #409). -->
      <RecordPresence
        v-if="presenceShown && rec"
        ref="presence"
        :key="rec.id"
        :record-id="rec.id"
        compact
        class="order-last w-full min-w-0 overflow-hidden border-t border-border/50 pt-1.5 @2xl:order-none @2xl:w-auto @2xl:max-w-56 @2xl:shrink @2xl:border-t-0 @2xl:pt-0"
      />
      <div data-test="header-actions" class="ml-auto flex shrink-0 items-center gap-1 @2xl:ml-0">
        <!-- Разворот — это та же карточка во всю ширину, а не другой экран.
             Прежде кнопка подменяла панель полной карточкой: другой порядок
             полей, другие вкладки — человек терял из виду то, на что смотрел. -->
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          :title="expanded ? tr('Свернуть до панели') : tr('Развернуть во всю ширину')"
          :aria-label="expanded ? tr('Свернуть до панели') : tr('Развернуть во всю ширину')"
          @click="emit('toggle-expand')"
        >
          <Minimize2 v-if="expanded" class="size-4" />
          <Maximize2 v-else class="size-4" />
        </Button>
        <!-- Редкие действия — в одном меню (GitLab #337): история, выгрузка,
             ссылка, удаление. Раньше каждое занимало своё место в шапке.
             Права и подтверждения те же: пункты зовут прежние функции. -->
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-test="more-menu"
              class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              :title="tr('Ещё: история, выгрузка, ссылка, удаление')"
              :aria-label="tr('Ещё действия с задачей')"
            >
              <Loader2 v-if="exporting || deleting" class="size-4 animate-spin" />
              <Ellipsis v-else class="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-72">
            <DropdownMenuItem v-if="presenceShown" data-test="menu-visits" @click="openVisits">
              <History class="size-4 text-muted-foreground" /> {{ tr('История посещений') }} </DropdownMenuItem>
            <DropdownMenuItem data-test="menu-changes" @click="scrollToBlock('feed')">
              <History class="size-4 text-muted-foreground" /> {{ tr('История изменений') }} </DropdownMenuItem>
            <DropdownMenuSeparator />
            <!-- Выгрузка задачи наружу: JSON — сама задача с лентой и описанием,
                 архив — то же плюс файлы (жучок №53). -->
            <DropdownMenuLabel class="text-xs font-normal uppercase tracking-wide text-muted-foreground"> {{ tr('Выгрузить задачу') }} </DropdownMenuLabel>
            <DropdownMenuItem data-test="menu-export-json" :disabled="exporting" @click="exportTask('json')">
              <Download class="size-4 text-muted-foreground" /> {{ tr('JSON — поля, описание, лента') }} </DropdownMenuItem>
            <DropdownMenuItem data-test="menu-export-zip" :disabled="exporting" @click="exportTask('zip')">
              <Download class="size-4 text-muted-foreground" /> {{ tr('Архив — то же и файлы') }}{{ files.length ? ` (${files.length})` : '' }}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-test="menu-copy-link" @click="copyLink">
              <Link2 class="size-4 text-muted-foreground" /> {{ tr('Скопировать ссылку') }} </DropdownMenuItem>
            <!-- Удаление задачи: раньше был только крестик на доске, который снимает
                 карточку с доски, а сама задача оставалась — и найти её было негде. -->
            <template v-if="mayDeleteOrMark">
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-test="menu-delete"
                class="text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive"
                :disabled="deleting"
                @click="removeRecord"
              >
                <Trash2 class="size-4" /> {{ deleteLabel }}
              </DropdownMenuItem>
            </template>
          </DropdownMenuContent>
        </DropdownMenu>
        <!-- Соседние кнопки подписаны, а закрытие было безымянным: с клавиатуры
             и для чтения с экрана это «кнопка» без смысла. -->
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="shrink-0 rounded-md text-muted-foreground hover:bg-muted"
          :title="tr('Закрыть задачу')"
          :aria-label="tr('Закрыть задачу')"
          @click="emit('close')"
        >
          <X class="size-4" />
        </Button>
      </div>
    </div>

    <!--
      Докрутив до ленты, человек всё равно должен видеть, чья это задача, кто
      исполнитель и когда срок: раньше шапка с полями уезжала вверх, и за этими
      сведениями приходилось возвращаться прокруткой. Строка живёт НАД областью
      прокрутки — иначе её перекрывает липкая панель редактора описания.
    -->
    <div
      v-if="rec && condensed"
      class="flex items-center gap-2 border-t border-border/60 bg-card px-4 py-1.5"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="group/done size-6 shrink-0 rounded-full hover:bg-transparent disabled:pointer-events-auto [&_svg:not(.v5b-glass-icon)]:size-5"
        :title="!mayChange ? (readOnlyReason ?? tr('Менять задачу вам нельзя')) : isDone ? tr('Выполнена — щёлкните, чтобы вернуть в работу') : tr('Отметить выполненной')"
        :aria-label="isDone ? tr('Вернуть в работу') : tr('Отметить выполненной')"
        :disabled="!mayChange"
        @click="toggleDone"
      >
        <CheckCircle2 v-if="isDone" class="size-5 text-status-success-fg" />
        <Circle v-else class="size-5 text-muted-foreground group-enabled/done:group-hover/done:text-status-success-fg" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto min-w-0 flex-1 justify-start rounded-sm px-0 py-0 text-left text-sm font-semibold hover:bg-transparent motion-safe:active:translate-y-0"
        :class="isDone ? 'text-muted-foreground line-through' : ''"
        :title="tr('Показать поля задачи')"
        @click="scrollToTop"
      ><span class="truncate">{{ rec.title }}</span></Button>
      <!-- Родитель: из подзадачи без него не видно, частью чего она является. -->
      <Button
        v-if="rec.parentId"
        type="button"
        variant="secondary"
        size="xs"
        class="h-auto min-h-6 max-w-[10rem] shrink-0 justify-start rounded border-transparent bg-muted px-1.5 py-0.5 font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0"
        :title="tr('Родитель: {v0}', { v0: rec.parentTitle ?? '#' + rec.parentId })"
        @click="emit('open-record', rec.parentId)"
      ><span class="truncate">{{ rec.parentTitle ?? ('#' + rec.parentId) }}</span></Button>
      <PersonAvatar
        v-if="authorLabel" :name="authorLabel" :kind="kindOf(rec.authorId)" class="size-6 text-xs" :title="tr('Постановщик: {v0}', { v0: authorLabel })"
      />
      <PersonAvatar
        v-for="(a, i) in rec.assignees" :key="`${a.id}-${a.role}`" :name="a.name" :kind="kindOf(a.id)"
        class="size-6 text-xs" :class="i === responsible ? 'ring-2 ring-[var(--tone-warning-border)]' : ''"
        :title="i === responsible ? tr('Отвечает: {v0}', { v0: a.name }) : tr('Исполнитель: {v0}', { v0: a.name })"
      />
      <span v-if="rec.dueAt" class="shrink-0 text-xs tabular-nums text-muted-foreground">
        {{ fmtDate(rec.dueAt) }}
      </span>
    </div>
    </header>

    <div v-if="loading && !rec" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ tr('Открываем…') }} </div>

    <!-- Загрузка упала: пустая панель выглядела зависшей (аудит QA, M9). -->
    <div v-else-if="!rec && loadError" role="alert" class="m-5 flex flex-col items-start gap-2 text-sm">
      <p class="text-destructive">{{ loadError }}</p>
      <Button
        type="button"
        variant="outline"
        size="xs"
        class="rounded-md"
        @click="load()"
      > {{ tr('Повторить') }} </Button>
    </div>

    <div
      v-else-if="rec"
      ref="scroller"
      class="min-h-0 flex-1 overflow-y-auto px-5 pb-6"
      @scroll.passive="onScroll"
    >
      <!-- На очень широком экране развёрнутая карточка не растягивается до
           краёв: строка описания в 2800 px не читается. Держим ширину, при
           которой текст умещается в привычную колонку. -->
      <div :class="expanded ? 'mx-auto w-full max-w-[100rem]' : ''" data-test="card-frame">
      <div class="pt-3">
      <!-- Выполнить + регрессия / ожидающие обращения + дата -->
      <div class="mb-2 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="h-auto min-h-7 gap-1.5 rounded-full px-3 py-1 text-sm font-normal shadow-none disabled:pointer-events-auto"
          :class="isDone
            ? 'border-status-success-border bg-status-success-bg text-status-success-fg hover:border-status-success-border hover:bg-status-success-bg'
            : 'border-border bg-transparent text-muted-foreground hover:border-status-success-border hover:bg-transparent hover:text-status-success-fg'"
          :title="!mayChange ? (readOnlyReason ?? tr('Менять задачу вам нельзя')) : isDone ? tr('Вернуть в работу') : tr('Отметить выполненной')"
          :disabled="!mayChange"
          @click="toggleDone"
        >
          <CheckCircle2 v-if="isDone" class="size-4" />
          <Circle v-else class="size-4" />
          {{ isDone ? tr('Выполнена · вернуть в работу') : tr('Выполнить') }}
        </Button>
        <Button
          v-if="isClosed && (mayChange || mayContribute)"
          type="button"
          variant="destructive-soft"
          size="xs"
          data-test="task-report-regression"
          class="h-auto min-h-7 gap-1.5 rounded-full border-status-danger-border bg-status-danger-bg px-3 py-1 text-status-danger-fg hover:bg-status-danger-bg hover:opacity-90 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :title="tr('Зафиксировать поломку в релизе: завести баг или переоткрыть задачу')"
          @click="regressionOpen = true"
        >
          <Bug class="size-3.5 shrink-0" aria-hidden="true" /> {{ tr('Сломалось в релизе') }} </Button>
        <span
          v-if="waitingTicketCount > 0"
          data-test="task-waiting-tickets-badge"
          class="inline-flex min-h-6 items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-bg px-2.5 py-0.5 text-xs font-medium text-status-warning-fg"
          :title="tr('Открытых обращений клиентов, ожидающих исправления этой задачи: {v0}', { v0: waitingTicketCount })"
        >
          <Ticket class="size-3.5 shrink-0" aria-hidden="true" /> {{ tr('Ждут обращений:') }} {{ waitingTicketCount }}
        </span>
        <span class="flex-1"></span>
        <span class="text-right text-xs text-muted-foreground">
          {{ fmtDate(rec.createdAt) }}
        </span>
      </div>

      <!-- Путь к родителю: из подзадачи видно, частью чего она является, и к
           родителю возвращаются одним щелчком (жучок №240). -->
      <nav v-if="rec.parentId" :aria-label="tr('Родительская задача')" class="mb-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
        <Button
          type="button"
          variant="link"
          size="xs"
          data-test="parent-crumb"
          class="h-auto min-h-6 min-w-0 max-w-full justify-start p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
          :title="rec.parentTitle ?? ('#' + rec.parentId)"
          @click="emit('open-record', rec.parentId)"
        >
          <span class="truncate">{{ rec.parentTitle ?? ('#' + rec.parentId) }}</span>
        </Button>
        <span aria-hidden="true">›</span>
        <span class="shrink-0">{{ tr('подзадача') }}</span>
      </nav>

      <!-- заголовок -->
      <h2
        class="mb-3 text-xl font-semibold leading-snug outline-none"
        :class="isDone ? 'text-muted-foreground line-through' : ''"
        :contenteditable="mayEdit ? 'true' : 'false'"
        spellcheck="false"
        @blur="saveTitle"
        @keydown.enter.prevent="($event.target as HTMLElement).blur()"
      >{{ rec.title }}</h2>
      <!-- Почему нельзя менять — вместо молчаливых отказов тостом (жучок №228). -->
      <p v-if="readOnlyReason" class="mb-3 rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground" role="status"> {{ tr('Только просмотр.') }} {{ readOnlyReason }}
      </p>
      <div
        v-if="returnReasonBanner"
        data-test="return-reason-banner"
        role="status"
        class="mb-3 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning-fg"
      >
        <span class="font-medium">{{ tr('Возврат с проверки:') }} {{ returnReasonBanner.label }}</span>
        <span v-if="returnReasonBanner.note"> — {{ returnReasonBanner.note }}</span>
      </div>

      <!-- ряд действий-якорей, как в Weeek -->
      <div class="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Button v-if="mayAddChild" type="button" variant="ghost" size="xs" class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0" @click="focusSubtask">{{ tr('+ Подзадача') }}</Button>
        <Button v-if="mayContribute" type="button" variant="ghost" size="xs" class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0" @click="fileInput?.click()">
          {{ files.length ? tr('Файлы · {v0}', { v0: files.length }) : tr('+ Файл') }}
        </Button>
        <Button v-if="mayContribute" type="button" variant="ghost" size="xs" class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0" data-test="links-anchor" @click="scrollToBlock('links')">
          {{ visibleLinks.length ? tr('Связи · {v0}', { v0: visibleLinks.length }) : tr('+ Связь') }}
        </Button>
        <Button v-if="mayContribute" type="button" variant="ghost" size="xs" class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0" @click="scrollToBlock('time')">{{ tr('+ Время') }}</Button>
        <Button type="button" variant="ghost" size="xs" class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground motion-safe:active:translate-y-0" @click="scrollToBlock('feed')">{{ tr('История') }}</Button>
      </div>

      </div>

      <!--
        Развёрнутая во всю ширину карточка — две колонки (GitLab #337):
        содержание слева, свойства справа. В разметке свойства идут первыми —
        в узкой панели это и есть порядок чтения; в две колонки их переставляет
        сетка, а не второй шаблон, чтобы два вида не разошлись.
      -->
      <div
        data-test="card-body"
        :class="expanded ? 'lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(24rem,32rem)] lg:items-start lg:gap-x-6' : ''"
      >
      <div data-col="props" class="min-w-0" :class="expanded ? 'lg:col-start-2 lg:row-start-1' : ''">
      <!-- поля колонкой -->
      <div class="space-y-2 border-b border-border pb-3 text-sm">
        <!-- Постановщик: по правилам он обязателен у каждой задачи, а в карточке
             его не было — «кто это придумал» приходилось выяснять на словах. -->
        <div class="flex items-center gap-3">
          <span class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground" :title="tr(FIELD_HINTS.authorChange!)">
            <UserRound class="size-3.5" /> {{ tr('Постановщик') }} </span>
          <span class="flex min-w-0 flex-wrap items-center gap-1.5">
            <template v-if="!changingAuthor">
              <span v-if="authorLabel" class="inline-flex items-center gap-1.5">
                <PersonAvatar :name="authorLabel" :kind="kindOf(rec.authorId)" class="size-6 text-xs" />
                {{ authorLabel }}
              </span>
              <span v-else class="text-muted-foreground">{{ tr('неизвестен') }}</span>
              <!-- Передать задачу: сервер пустит администратора и самого
                   постановщика, остальным ответит отказом с объяснением. -->
              <Button
                type="button"
                variant="outline"
                size="xs"
                class="h-auto min-h-6 rounded-full border-dashed bg-transparent px-2 py-0.5 font-normal text-muted-foreground shadow-none hover:text-foreground motion-safe:active:translate-y-0"
                :title="tr('Передать задачу другому постановщику')"
                @click="changingAuthor = true"
              >{{ tr('сменить') }}</Button>
            </template>
            <template v-else>
              <Select @update:model-value="(val) => { const n = Number(val); if (n > 0) void setAuthor(n); }">
                <SelectTrigger class="h-7 w-auto min-w-40 px-2 py-0 text-xs" :aria-label="tr('Новый постановщик')">
                  <SelectValue :placeholder="tr('— выберите —')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup
                    v-for="g in pickerGroups(staff, { exclude: rec!.authorId ? [rec!.authorId] : [], includeNonAssignable: true })"
                    :key="g.key"
                  >
                    <SelectLabel class="text-xs font-normal text-muted-foreground">{{ g.label }}</SelectLabel>
                    <SelectItem v-for="u in g.people" :key="u.id" :value="String(u.id)">{{ personLabel(u) }}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground"
                @click="changingAuthor = false"
              >{{ tr('отмена') }}</Button>
            </template>
          </span>
        </div>

        <!-- Родитель: без него из подзадачи не видно, частью чего она является -->
        <div class="flex items-start gap-3">
          <span class="flex w-36 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground" :title="tr(FIELD_HINTS.parent!)">
            <Link2 class="size-3.5" /> {{ tr('Родитель') }} </span>
          <span class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-sm">
            <template v-if="rec.parentId">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 min-w-0 max-w-full justify-start p-0 text-left text-sm font-normal text-primary"
                @click="emit('open-record', rec.parentId)"
              ><span class="truncate">{{ rec.parentTitle ?? ('#' + rec.parentId) }}</span></Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                @click="setParent(null)"
              >{{ tr('отвязать') }}</Button>
            </template>
            <template v-else-if="!pickingParent">
              <span class="text-muted-foreground">—</span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground"
                @click="pickingParent = true"
              >{{ tr('привязать') }}</Button>
            </template>
            <template v-else>
              <input
                v-model="parentQuery"
                class="h-7 w-48 rounded border border-control bg-background px-1.5 py-0.5 text-xs outline-none"
                :placeholder="tr('Название задачи…')"
                @input="searchParent"
              />
              <span v-if="parentFound.length" class="flex flex-wrap gap-1">
                <Button
                  v-for="f in parentFound"
                  :key="f.id"
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-auto min-h-6 max-w-56 justify-start rounded border-border bg-transparent px-1.5 py-0.5 font-normal shadow-none hover:bg-muted motion-safe:active:translate-y-0"
                  @click="setParent(f.id)"
                ><span class="truncate">#{{ f.id }} {{ f.title }}</span></Button>
              </span>
            </template>
          </span>
        </div>

        <div class="flex items-start gap-3">
          <span class="flex w-36 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground" :title="tr(FIELD_HINTS.assignees!)">
            <UsersIcon class="size-3.5" /> {{ tr('Исполнители') }} </span>
          <span class="flex flex-wrap items-center gap-1.5">
            <span
              v-for="(a, i) in rec.assignees"
              :key="`${a.id}-${a.role}`"
              class="inline-flex min-h-7 items-center gap-1.5 rounded-full bg-muted py-0.5 pl-0.5 pr-1 text-xs"
              :class="i === responsible ? 'ring-1 ring-[var(--tone-warning-border)]' : ''"
              :data-responsible="i === responsible ? 'true' : undefined"
              :title="i === responsible ? tr('Отвечает за задачу: назначен первым. Чтобы отвечал другой, снимите этого исполнителя — отвечающим станет следующий по очереди') : undefined"
            >
              <!-- У агента вместо инициалов значок: в ленте и на доске должно
                   быть видно с одного взгляда, человек это или агент. -->
              <PersonAvatar :name="a.name" :kind="kindOf(a.id)" class="size-6 text-xs" :title="isAgentId(a.id) ? tr('Агент') : undefined" />
              <span class="pr-1">{{ a.name.trim() }}</span>
              <!-- Первый исполнитель отвечает (GitLab #337). Словом, а не только
                   звёздочкой и обводкой: цвет и значок без подписи не читаются. -->
              <span v-if="i === responsible" class="inline-flex items-center gap-0.5 pr-0.5 text-[var(--tone-warning-fg)]" data-test="responsible-mark">
                <Star class="size-3" aria-hidden="true" /> {{ tr('отвечает') }} </span>
              <Button
                v-if="mayRemoveMember(a.id)"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive motion-safe:active:translate-y-0"
                :title="tr('Снять с задачи')"
                :aria-label="tr('Снять исполнителя {v0}', { v0: a.name.trim() })"
                @click="removeAssignee(a.id)"
              >×</Button>
            </span>
            <span v-if="rec.assignees.length === 0" class="text-muted-foreground">{{ tr('не назначены') }}</span>

            <!-- Назначение прямо здесь: show-selected=false исключает дубль-чип
                 рядом со списком исполнителей, сохраняя мультивыбор в меню. -->
            <AssigneePicker
              v-if="mayAddMembers"
              :people="staff"
              :selected="assigneeIds"
              :show-selected="false"
              :placeholder="tr('+ исполнитель')"
              :aria-label="tr('Изменить исполнителей')"
              data-test="assignee-picker-trigger"
              @toggle="toggleAssignee"
            />
          </span>
        </div>

        <div class="flex items-center gap-3">
          <span class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground" :title="tr(FIELD_HINTS.due!)">
            <CalendarDays class="size-3.5" /> {{ tr('Срок') }} </span>
          <!-- Значения переносятся: в узкой панели и в правой колонке развёрнутой
               карточки поле «старт» уезжало за край и обрезалось. -->
          <span class="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <input
              type="date"
              class="rounded border border-transparent bg-transparent px-1 py-0.5 text-sm hover:border-border"
              :aria-label="tr('Срок')"
              :value="dateInput(rec.dueAt)"
              @change="setDue"
            />
            <span v-if="deadlineSource" data-test="deadline-source" class="text-xs text-muted-foreground">{{ deadlineSource }}</span>
            <span class="inline-flex items-center gap-3">
              <span class="text-xs text-muted-foreground">{{ tr('старт') }}</span>
              <input
                type="date"
                class="rounded border border-transparent bg-transparent px-1 py-0.5 text-sm hover:border-border"
                :aria-label="tr('Старт')"
                :value="dateInput(rec.startAt)"
                @change="setStart"
              />
            </span>
          </span>
        </div>

        <div class="flex items-start gap-3" data-test="placement-row">
          <!--
            Поле подписано «Доска и колонка», а не «Проекты».
            Оно выбирает, на какой доске и в какой колонке лежит карточка;
            слово «Проекты» заставляло искать в нём проект записи — и пустое
            значение читалось как «проект не заполнен». Жучок №48.
            У задачи на нескольких досках подпись — «Доски · N» (GitLab #337).
          -->
          <span class="flex w-36 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground" :title="tr(FIELD_HINTS.board!)">
            <LayoutGrid class="size-3.5" /> {{ allPlacements.length > 1 ? tr('Доски · {v0}', { v0: allPlacements.length }) : tr('Доска и колонка') }}
          </span>
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <div class="flex min-w-0 items-start gap-1">
              <!-- Три шага вместо одного длинного списка: проект → доска → колонка
                   (жучок №58). Выбор доски сразу сохраняет перенос. -->
              <span class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                <DevSelect
                  class="h-7 w-auto min-w-0 max-w-44 border-transparent bg-transparent px-1.5" data-test="placement-project" :aria-label="tr('Проект')"
                  :options="boardProjects.map((p) => ({ value: p, label: p }))" :model-value="currentProject" :disabled="moving"
                  @update:model-value="pickProject"
                />
                <span class="text-muted-foreground">›</span>
                <DevSelect
                  class="h-7 w-auto min-w-0 max-w-48 border-transparent bg-transparent px-1.5" data-test="placement-board" :aria-label="tr('Доска')"
                  :options="[{ value: '', label: tr('— доска —') }, ...boardsOfProject.map((b) => ({ value: String(b.id), label: b.name }))]"
                  :model-value="String(currentBoardId ?? '')" :disabled="moving" @update:model-value="pickBoard"
                />
                <span class="text-muted-foreground">›</span>
                <DevSelect
                  class="h-7 w-auto min-w-0 max-w-40 border-transparent bg-transparent px-1.5" data-test="placement-column" :aria-label="tr('Колонка')"
                  :options="[{ value: '', label: tr('— не на доске —') }, ...columnsOfBoard.map((c) => ({ value: String(c.id), label: c.name }))]"
                  :model-value="columnsOfBoard.some((c) => c.id === currentColumnId) ? String(currentColumnId) : ''" :disabled="moving"
                  @update:model-value="moveTo"
                />
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-test="placement-help-toggle"
                class="mt-0.5 size-6 shrink-0 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="tr('Что произойдёт при переносе на другую доску или колонку')"
                :aria-label="tr('Что произойдёт при переносе на другую доску или колонку')"
                :aria-expanded="placementHelpOpen"
                aria-controls="task-placement-help"
                @click="placementHelpOpen = !placementHelpOpen"
              >
                <Info class="size-3.5" />
              </Button>
            </div>
            <ActionHelp
              v-if="placementHelpOpen"
              id="task-placement-help"
              data-test="placement-help"
              :effect="tr('Выбор доски сразу переносит задачу в её первую колонку. Затем можно выбрать другую колонку.')"
              :scope="tr('Размещение на открытой доске, а без неё — главное; статус изменится по правилам выбранной колонки, если размещение главное. Проект в списке помогает найти нужную доску.')"
              :undo="tr('Выберите прежнюю доску и колонку. Переход должен быть разрешён правилами статусов.')"
            />
            <!-- Все размещения задачи: поля выше правят одно (открытую доску или
                 главное), а видеть нужно все — иначе «доска не та» читается как
                 ошибка (жучок №79), а про релизную доску не знаешь вовсе. -->
            <ul v-if="allPlacements.length > 1" class="space-y-0.5 text-xs text-muted-foreground" data-test="placements">
              <li
                v-for="l in allPlacements"
                :key="l.boardId"
                class="flex min-w-0 flex-wrap items-center gap-x-1"
                :class="l === placement.current ? 'text-foreground' : ''"
                :title="placementTitle(l)"
              >
                <Star v-if="l.isPrimary" class="size-3 shrink-0 text-[var(--tone-warning-fg)]" aria-hidden="true" />
                <span v-else class="size-3 shrink-0" aria-hidden="true"></span>
                <span class="min-w-0 max-w-full truncate">{{ placementTitle(l) }}</span>
                <span v-if="l.isPrimary" class="shrink-0 rounded bg-muted px-1 text-xs" :title="tr('Главное размещение: его колонка управляет статусом задачи')">{{ tr('главное') }}</span>
                <span v-if="l === placement.current" class="shrink-0 text-xs text-muted-foreground" :title="tr('Это размещение меняют поля выше')">{{ tr('в полях выше') }}</span>
              </li>
            </ul>
          </div>
        </div>
        <div class="flex items-center gap-3">
          <span class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground" :title="tr(FIELD_HINTS.priority!)">
            <Flag class="size-3.5" /> {{ tr('Приоритет') }} </span>
          <span class="flex min-w-0 flex-wrap items-center gap-1">
            <Button
              v-for="p in PRIORITIES"
              :key="String(p.value)"
              type="button"
              variant="secondary"
              size="xs"
              class="h-auto min-h-6 rounded-full border-transparent px-2.5 py-0.5 text-xs motion-safe:active:translate-y-0"
              :class="priority === p.value
                ? 'text-white hover:opacity-90'
                : 'bg-muted text-muted-foreground hover:border-transparent hover:text-foreground'"
              :style="priority === p.value && p.value !== null
                ? { backgroundColor: priorityColor(p.value) ?? undefined }
                : priority === p.value ? { backgroundColor: 'var(--muted-foreground)' } : {}"
              @click="setPriority(p.value)"
            >{{ p.label }}</Button>
          </span>
        </div>

        <div class="flex items-start gap-3">
          <span class="flex w-36 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground" :title="tr(FIELD_HINTS.tags!)">
            <TagIcon class="size-3.5" /> {{ tr('Теги') }} </span>
          <span class="flex flex-wrap items-center gap-1">
            <span
              v-for="t in tags"
              :key="t"
              class="inline-flex min-h-6 items-center gap-0.5 rounded pl-1.5 pr-0.5 text-xs font-medium"
              :style="tagStyle(t)"
            >
              <span>{{ t }}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 rounded text-inherit opacity-70 hover:bg-transparent hover:opacity-100 motion-safe:active:translate-y-0"
                :title="tr('Убрать тег')"
                :aria-label="tr('Убрать тег {v0}', { v0: t })"
                @click="removeTag(t)"
              >×</Button>
            </span>
            <input
              v-model="newTag"
              class="h-6 w-28 rounded border border-dashed border-control bg-transparent px-1.5 py-0.5 text-xs outline-none focus:border-primary"
              :placeholder="tr('+ тег')"
              @keydown.enter.prevent="addTag"
              @blur="addTag"
            />
          </span>
        </div>

        <div class="flex items-center gap-3" data-test="estimate-row">
          <span class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground" :title="tr(FIELD_HINTS.estimate!)">
            <Timer class="size-3.5" /> {{ tr('Оценка') }} </span>
          <template v-if="boardEstimateScale === 'number'">
            <input
              type="number"
              min="0"
              class="w-20 rounded border border-transparent bg-transparent px-1 py-0.5 text-sm hover:border-border"
              placeholder="—"
              :value="estimate ?? ''"
              @keydown.enter.prevent="setEstimateValue(($event.target as HTMLInputElement).value)"
              @blur="setEstimateValue(($event.target as HTMLInputElement).value)"
            />
            <span class="text-xs text-muted-foreground">{{ tr('очков') }}</span>
          </template>
          <span v-else class="flex flex-wrap items-center gap-1" data-test="estimate-picker">
            <Button
              v-for="opt in estimateOptions"
              :key="opt.points"
              type="button"
              :variant="estimate === opt.points ? 'default' : 'secondary'"
              size="xs"
              :aria-pressed="estimate === opt.points"
              data-test="estimate-option"
              :data-points="opt.points"
              class="h-auto min-h-6 min-w-6 rounded-full px-2 py-0.5 text-xs motion-safe:active:translate-y-0"
              :class="estimate === opt.points
                ? ''
                : 'border-transparent bg-muted text-muted-foreground hover:text-foreground'"
              :title="tr('{v0} ({v1} оч.)', { v0: opt.label, v1: opt.points })"
              @click="setEstimatePoints(estimate === opt.points ? null : opt.points)"
            >{{ opt.label }}</Button>
            <span
              v-if="estimate != null && !estimateOptions.some((o) => o.points === estimate)"
              class="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
              :title="tr('Текущая оценка: {v0} оч.', { v0: estimate })"
            >{{ formatEstimate(estimate, boardEstimateScale) }}</span>
            <Button
              v-if="estimate != null"
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 rounded-full text-xs text-muted-foreground hover:bg-muted hover:text-foreground motion-safe:active:translate-y-0"
              :title="tr('Снять оценку')"
              :aria-label="tr('Снять оценку')"
              @click="setEstimatePoints(null)"
            >×</Button>
          </span>
        </div>

        <!-- Серьёзность, компонент и окружение (GitLab #331) -->
        <DevTaskMetaFields
          v-if="rec"
          :record-id="rec.id"
          :severity="rec.data?.['severity']"
          :component="rec.data?.['component']"
          :environment="rec.data?.['environment']"
          :discipline="rec.data?.['discipline']"
          :may-edit="mayEdit"
          @set-meta="setTaskMetaField"
        />

        <DevTaskReleaseField v-if="rec" :record-id="rec.id" @changed="load()" />

        <div v-if="taskDecisions.length" class="flex items-start gap-3" data-test="task-decisions-row">
          <span class="flex w-36 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground" :title="tr('Привязанные архитектурные и продуктовые решения (ADR)')">
            <BookOpen class="size-3.5" /> {{ tr('Решения (ADR)') }} </span>
          <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <Button
              v-for="d in taskDecisions"
              :key="d.id"
              type="button"
              variant="outline"
              size="xs"
              :data-test="`task-decision-chip-${d.id}`"
              class="h-auto min-h-6 max-w-full justify-start gap-1.5 rounded-full bg-muted/40 px-2.5 py-0.5 text-xs shadow-none hover:border-primary hover:bg-muted/40 hover:text-primary motion-safe:active:translate-y-0"
              :title="tr('Открыть ADR-{v0}: {v1}', { v0: d.number, v1: d.title })"
              @click="openedDecision = d"
            >
              <span class="shrink-0 font-semibold tabular-nums">ADR-{{ d.number }}</span>
              <span class="truncate">{{ d.title }}</span>
            </Button>
          </div>
        </div>

        <!-- Затронутые статьи вики / базы знаний (GitLab #419) -->
        <div v-if="taskKbImpacts.length || (taskKbCanManage && mayEdit)" class="flex items-start gap-3" data-test="task-kb-impacts-row">
          <span class="flex w-36 shrink-0 items-center gap-1.5 pt-0.5 text-muted-foreground" :title="tr('Статьи вики и базы знаний, которые нужно обновить после релиза')">
            <BookOpen class="size-3.5" /> {{ tr('Статьи БЗ') }} </span>
          <div class="flex min-w-0 flex-1 flex-col gap-1.5">
            <div class="flex flex-wrap items-center gap-1.5">
              <span
                v-for="kb in taskKbImpacts"
                :key="kb.wikiPageId"
                :data-test="`task-kb-chip-${kb.wikiPageId}`"
                class="inline-flex min-h-6 max-w-full items-center gap-1 rounded-full border border-control bg-muted/40 pl-2.5 pr-1 text-xs font-medium text-foreground"
              >
                <span class="truncate" :title="kb.title">{{ kb.title }}</span>
                <Button
                  v-if="taskKbCanManage && mayEdit"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-6 shrink-0 rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
                  :aria-label="tr('Снять отметку статьи «{v0}»', { v0: kb.title })"
                  :disabled="kbSaving"
                  @click="removeKbImpact(kb.wikiPageId)"
                >
                  <X class="size-3" aria-hidden="true" />
                </Button>
              </span>
              <Button
                v-if="taskKbCanManage && mayEdit"
                type="button"
                variant="outline"
                size="xs"
                class="h-auto min-h-6 gap-1 rounded-full border-dashed bg-transparent px-2.5 py-0.5 font-normal text-muted-foreground shadow-none hover:text-foreground motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
                data-test="task-kb-add-toggle"
                @click="openKbPicker"
              >
                <Plus class="size-3" aria-hidden="true" /> {{ kbPickerOpen ? tr('Скрыть') : tr('Отметить статью') }}
              </Button>
            </div>
            <div v-if="kbPickerOpen" class="flex flex-wrap items-center gap-1.5" data-test="task-kb-picker">
              <DevSelect
                v-model="kbPickId"
                :options="kbPickerOptions"
                :aria-label="tr('Статья вики или базы знаний')"
                class="min-w-48 flex-1"
                data-test="task-kb-select"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                :disabled="kbSaving || kbCatalogLoading || kbPickId == null"
                data-test="task-kb-submit"
                @click="addKbImpact"
              > {{ tr('Добавить') }} </Button>
            </div>
            <div
              v-if="kbPickerOpen && kbCatalogError"
              role="alert"
              data-test="task-kb-error"
              class="flex flex-wrap items-center gap-2 text-xs text-destructive"
            >
              <span>{{ kbCatalogError }}</span>
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto p-0 text-xs"
                :disabled="kbCatalogLoading"
                data-test="task-kb-retry"
                @click="loadKbCatalog"
              >{{ tr('Повторить') }}</Button>
            </div>
          </div>
        </div>

        <!-- Итог закрытия и релизы «Найдено в / Исправлено в» (GitLab #332) -->
        <DevTaskResolutionFields
          v-if="rec"
          :record-id="rec.id"
          :is-closed="isClosed"
          :resolution="rec.data?.['resolution']"
          :found-in-release="rec.data?.['foundInRelease']"
          :fixed-in-release="rec.data?.['fixedInRelease']"
          :release-options="releaseOptions"
          :may-change="mayChange"
          :may-edit="mayEdit"
          @set-resolution="setTaskResolution"
          @close-with-resolution="closeWithResolution"
          @set-release="setTaskRelease"
        />
      </div>

      <!-- Связи — сразу под полями (GitLab #337): раньше блок стоял после файлов,
           и чтобы узнать, что задачу что-то блокирует, карточку прокручивали до конца. -->
      <div data-block="links" class="border-b border-border py-3">
        <div class="flex items-center gap-2 text-sm font-medium"> {{ tr('Связи') }} <span v-if="visibleLinks.length" class="text-xs text-muted-foreground">{{ visibleLinks.length }}</span>
          <span class="flex-1"></span>
          <!-- Раньше кнопка включала выбор родителя — у задачи с родителем она
               не делала ничего видимого (жучок №239). Теперь открывает связи. -->
          <Button
            v-if="mayContribute"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground"
            :aria-expanded="linksOpen"
            @click="linksOpen = !linksOpen"
          >
            {{ linksOpen ? tr('Свернуть') : tr('+ Добавить связь') }}
          </Button>
        </div>
        <!-- Существующие связи видны сразу в панели без лишнего клика (GitLab #155). -->
        <div v-if="!linksOpen && visibleLinks.length" class="mt-2 space-y-1.5" data-test="panel-links-list">
          <div
            v-for="link in visibleLinks"
            :key="link.id"
            class="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-xs"
          >
            <span
              class="shrink-0 rounded border px-1.5 py-px text-xs"
              :class="link.derivedAs ? 'border-primary/30 text-primary' : PANEL_LINK_CLASSES[link.kind]"
            >{{ panelLinkLabel(link) }}</span>
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto min-h-6 min-w-0 flex-1 justify-start p-0 text-left text-xs font-medium text-foreground hover:text-foreground"
              :title="tr('Открыть #{v0}', { v0: link.otherId })"
              @click="emit('open-record', link.otherId)"
            ><span class="truncate">#{{ link.otherId }} {{ link.otherTitle }}</span></Button>
            <!-- Статус связанной задачи — меткой: «блокирует» выполненная или
                 ещё открытая, видно без перехода в неё. -->
            <span
              v-if="link.otherStatusName"
              data-test="panel-link-status"
              class="shrink-0 rounded border px-1.5 py-px text-xs"
              :class="link.otherStatusKey === 'done'
                ? 'border-status-success-border bg-status-success-bg text-status-success-fg'
                : 'border-border/70 bg-muted/50 text-muted-foreground'"
              :title="tr('Статус связанной задачи: {v0}', { v0: link.otherStatusName })"
            >{{ link.otherStatusName }}</span>
            <Button
              v-if="mayContribute && !link.derivedAs"
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded text-muted-foreground opacity-70 hover:bg-destructive/10 hover:text-destructive hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :title="tr('Удалить связь')"
              :aria-label="tr('Удалить связь')"
              @click="removeTaskLink(link)"
            >
              <Trash2 class="size-3.5" />
            </Button>
          </div>
        </div>
        <template v-if="linksOpen && rec">
          <RecordLinks class="mt-2" :record-id="rec.id" :revision="linksRevision" @changed="onLinksChanged" />
          <div v-if="mayContribute" class="mt-2 rounded-md border border-border/70 p-2.5 text-xs" data-test="duplicate-link-box">
            <div class="mb-1.5 font-medium text-muted-foreground">{{ tr('Отметить как дубль другой задачи') }}</div>
            <div class="relative">
              <input
                v-model="dupQuery"
                type="text"
                class="h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none focus:border-primary"
                :placeholder="tr('Найти оригинал по названию…')"
                @input="onDupInput"
              />
              <div
                v-if="dupResults.length"
                class="mt-1 max-h-40 overflow-y-auto rounded-md border bg-popover p-1 shadow-sm"
              >
                <Button
                  v-for="hit in dupResults"
                  :key="hit.id"
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="h-auto min-h-7 w-full justify-start gap-2 rounded px-2 py-1 text-left font-normal hover:bg-muted motion-safe:active:translate-y-0 focus-visible:focus-ring-inset"
                  :disabled="dupSaving"
                  @click="addDuplicateLink(hit)"
                >
                  <span class="min-w-0 flex-1 truncate">#{{ hit.id }} {{ hit.title }}</span>
                  <span class="shrink-0 text-xs text-muted-foreground">{{ tr('дубль →') }}</span>
                </Button>
              </div>
            </div>
          </div>
        </template>
      </div>

      <!-- Путь дизайна («ждёт макет» + Figma + согласование, #430) и напоминание о документации (#434). -->
      <DevTaskDesignBox
        v-if="rec"
        :record-id="rec.id"
        :may-edit="mayEdit"
        @open-record="emit('open-record', $event)"
        @loaded="taskDesign = $event"
      />
      <DevTaskDocsReminderBox
        v-if="rec"
        :record-id="rec.id"
        :is-closed="isClosed"
        :may-edit="mayEdit"
        @loaded="taskDocsReminder = $event"
      />

      <!-- Путь до прода: ключ, ветка, «+ коммит» и цепочка ветка → MR → конвейер →
           окружения одной секцией (GitLab #166, #337) — где сейчас код, видно
           без захода в GitLab. -->
      <!-- Результат задачи без кода: ссылка или файл (GitLab #360). У проекта
           без кода блок стоит на месте «Пути до прода». -->
      <DevTaskResults
        v-if="rec"
        :results="rec.data?.['results']"
        :files="files"
        :may-edit="mayEdit"
        :instead-of-code="!showCodeBlock"
        @set-results="setTaskResults"
        @open-file="openResultFile"
      />

      <DevGitPanel
        v-if="rec && showCodeBlock"
        :record-id="rec.id"
        :title="rec.title"
        :git="git"
        :can-change="mayChange"
        :closed="isClosed"
        :closing="finishing"
        @update:git="git = $event"
        @finish="finishFromRelease"
      />

      <!-- Агент: свёрнут, пока агент над задачей не работал (GitLab #337).
           Данные и подсказки те же, что были строками среди полей. -->
      <section class="border-b border-border py-3 text-sm" data-block="agent">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-test="agent-toggle"
          class="h-auto min-h-6 w-full justify-start gap-2 rounded-md px-0 py-0 text-left text-sm font-normal hover:bg-transparent motion-safe:active:translate-y-0"
          :aria-expanded="agentOpen"
          aria-controls="task-agent-body"
          @click="agentOpenChoice = !agentOpen"
        >
          <Bot class="size-4 shrink-0 text-muted-foreground" />
          <span class="font-medium">{{ tr('Агент') }}</span>
          <span v-if="!agentHasData" class="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-test="agent-empty"> {{ tr('не работал — токены, кэш и расход появятся, когда агент возьмёт задачу') }} </span>
          <!-- Свёрнутая заполненная группа говорит, кто работал; раскрытая — нет:
               имена там уже есть строкой «Исполнял агент». -->
          <span v-else class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{ agentOpen ? '' : agentsWorked.join(', ') }}</span>
          <ChevronDown v-if="agentOpen" class="size-4 shrink-0 text-muted-foreground" />
          <ChevronRight v-else class="size-4 shrink-0 text-muted-foreground" />
        </Button>
        <div v-if="agentOpen" id="task-agent-body" class="mt-2 space-y-2" data-test="agent-body">
          <!-- Кто из агентов исполнял: коммит подписан человеком с его машины,
               и без этой строки работа агента в карточке не видна вовсе. -->
          <div class="flex items-center gap-3">
            <span class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground" :title="tr(FIELD_HINTS.agent!)">
              <Bot class="size-3.5" /> {{ tr('Исполнял агент') }} </span>
            <span v-if="agentsWorked.length" class="flex flex-wrap items-center gap-1">
              <span
                v-for="name in agentsWorked" :key="name"
                class="rounded bg-[var(--color-ai-subtle)] px-1.5 py-0.5 text-xs text-[var(--color-ai-text)]"
              >{{ name }}</span>
            </span>
            <span v-else class="text-sm text-muted-foreground">—</span>
          </div>

          <!-- Токены: вторая половина цены работы. Минуты показывают, сколько это
               заняло, токены — во что обошлось. Три отдельных поля, а не одно:
               вход, выход и кэш стоят по-разному, и сложенные вместе они дают
               число, по которому ничего не решишь. -->
          <div
            v-for="row in tokenRows" :key="row.key"
            class="flex items-center gap-3"
          >
            <span
              class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
              :title="FIELD_HINTS[row.key] ? tr(FIELD_HINTS[row.key]!) : undefined"
            >
              <Coins class="size-3.5" /> {{ row.label }}
            </span>
            <span v-if="usage" class="text-sm tabular-nums" :title="FIELD_HINTS[row.key] ? tr(FIELD_HINTS[row.key]!) : undefined">
              {{ row.value > 0 ? formatTokens(row.value) : '—' }}
            </span>
            <span
              v-else class="text-sm text-muted-foreground"
              :title="FIELD_HINTS[row.key] ? tr(FIELD_HINTS[row.key]!) : undefined"
            >— <span class="text-xs">{{ tr('агент не отчитался') }}</span></span>
            <span
              v-if="row.key === 'tokensOut' && totalUsageEntries > 0"
              class="text-xs text-muted-foreground"
            >{{ tr('заходов') }} {{ totalUsageEntries }}</span>
          </div>
          <!-- Заходы агентов: во что обошлась работа, если её было несколько. -->
          <div v-if="(usage?.entries.length ?? 0) > 1" class="pt-1" data-test="agent-usage">
            <div class="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
              <Coins class="size-4 text-muted-foreground" /> {{ tr('Расход агентов') }} <span class="text-xs font-normal text-muted-foreground">{{ totalUsageEntries > usage!.entries.length ? `${usage!.entries.length} / ${totalUsageEntries}` : totalUsageEntries }}</span>
            </div>
            <ul class="space-y-1">
              <li v-for="u in usage!.entries" :key="u.id" class="flex items-baseline gap-2 text-sm">
                <span class="shrink-0 text-xs text-muted-foreground">{{ fmtDateTime(u.createdAt) }}</span>
                <span class="shrink-0 font-medium">{{ u.agentName }}</span>
                <span class="shrink-0 tabular-nums">{{ formatTokens(u.tokensIn + u.tokensOut + u.tokensCached) }}</span>
                <span v-if="u.model" class="shrink-0 text-xs text-muted-foreground">{{ u.model }}</span>
                <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{ u.note }}</span>
              </li>
            </ul>
          </div>
        </div>
      </section>
      </div>

      <div data-col="content" class="min-w-0" :class="expanded ? 'lg:col-start-1 lg:row-start-1' : ''">
      <!-- описание -->
      <!-- Описание: тот же редактор, что и в полной карточке, но плотным видом
           и свёрнутое, если оно длинное: разбор на два экрана отодвигал ленту
           так, что до неё приходилось долго крутить. Клик внутрь раскрывает —
           править вслепую в обрезанном поле нельзя. -->
      <div class="border-b border-border py-3">
        <div class="mb-1.5 flex items-center gap-2 text-sm font-medium"> {{ tr('Описание') }} <span class="flex-1"></span>
          <Button
            v-if="descOverflows && !expanded"
            type="button"
            variant="link"
            size="xs"
            class="h-auto min-h-6 p-0 text-xs font-normal text-primary"
            @click="descExpanded = !descExpanded"
          >{{ descExpanded ? tr('Свернуть') : tr('Показать полностью') }}</Button>
        </div>
        <!-- Развёрнутая карточка — это и есть просьба «покажи целиком»:
             обрезать в ней описание незачем. В панели обрезаем, иначе разбор на
             два экрана отодвигает ленту так, что до неё приходится долго крутить. -->
        <div
          ref="descBox"
          :class="descOverflows && !descExpanded && !expanded ? 'feed-clamp desc-clamp' : ''"
          @focusin="descExpanded = true"
        >
          <RecordPageEditor :source="pageSource" :readonly="!mayEdit" compact @open-record="(id) => emit('open-record', id)" />
        </div>
      </div>

      <!-- подзадачи -->
      <div class="border-b border-border py-3">
        <div class="mb-1.5 flex items-center gap-2 text-sm font-medium"> {{ tr('Подзадачи') }} <span v-if="children.length" class="text-xs tabular-nums text-muted-foreground">{{ doneSubs }}/{{ children.length }}</span>
        </div>
        <div
          v-for="sub in children"
          :key="sub.id"
          class="flex items-center gap-2 py-1 text-sm"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="group/done size-6 shrink-0 rounded-full hover:bg-muted/60"
            :aria-label="sub.statusActive === false ? tr('Вернуть подзадачу в работу') : tr('Завершить подзадачу')"
            @click="toggleSubtask(sub)"
          >
            <CheckCircle2 v-if="sub.statusActive === false" class="size-4 text-status-success-fg" />
            <Circle v-else class="size-4 text-muted-foreground group-hover/done:text-status-success-fg" />
          </Button>
          <span
            class="min-w-0 flex-1 cursor-pointer truncate hover:underline"
            :class="sub.statusActive === false ? 'text-muted-foreground line-through' : ''"
            role="link"
            tabindex="0"
            @keydown.enter.prevent="emit('open-record', sub.id)"
            @click="emit('open-record', sub.id)"
          >{{ sub.title }}</span>

          <!-- Исполнитель и срок подзадачи ставятся здесь: открывать каждую незачем -->
          <Select
            :model-value="sub.assignees[0]?.id != null ? String(sub.assignees[0].id) : '__none__'"
            @update:model-value="(val) => void setSubAssignee(sub, val === '__none__' ? 0 : Number(val))"
          >
            <SelectTrigger
              class="h-7 w-auto min-w-28 max-w-44 shrink-0 border-transparent bg-transparent px-1.5 py-0 text-xs text-muted-foreground shadow-none hover:border-border"
              :title="sub.assignees.length ? sub.assignees.map((a) => a.name).join(', ') : tr('Исполнитель не назначен')"
              :aria-label="tr('Исполнитель подзадачи')"
            >
              <SelectValue :placeholder="tr('— кто —')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">{{ tr('— кто —') }}</SelectItem>
              <SelectGroup v-for="g in subtaskCandidates(sub.assignees[0]?.id)" :key="g.key">
                <SelectLabel class="text-xs font-normal text-muted-foreground">{{ g.label }}</SelectLabel>
                <SelectItem v-for="u in g.people" :key="u.id" :value="String(u.id)">{{ personLabel(u) }}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <input
            type="date"
            class="shrink-0 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-muted-foreground hover:border-border"
            :value="dateInput(sub.dueAt)"
            :title="tr('Срок подзадачи')"
            @change="setSubDue(sub.id, ($event.target as HTMLInputElement).value)"
          />
        </div>
        <div v-if="mayAddChild" class="mt-1 flex items-center gap-2">
          <Plus class="size-3.5 text-muted-foreground" />
          <input
            ref="subtaskInput"
            v-model="newSubtask"
            :readonly="creatingSubtask"
            class="min-w-0 flex-1 bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground"
            :placeholder="tr('Новая задача…')"
            @keydown.enter.prevent="addSubtask"
          />
        </div>
      </div>

      <!-- Затраченное время: под подзадачами, как в Weeek. Блок общий с полной
           карточкой (time/TimeSpentCard.vue) — одно умение, одна реализация. -->
      <div data-block="time" class="[&_button]:min-h-6">
        <TimeSpentCard :record-id="recordId" :people="staff" :can-log="rights?.logTime !== false" dense />
      </div>

      <ImageMarkupDialog v-if="markup" v-bind="markup" @finish="finishMarkup" />
      <AttachmentPreviewDialog v-if="preview" :attachment="preview" :record-id="recordId" @close="preview = null"
        @download="downloadFile" @commented="refresh" @revised="preview = null; load()" />
      <!-- файлы -->
      <div data-block="files" class="border-b border-border py-3">
        <div class="mb-2 flex items-center gap-2 text-sm font-medium">
          <Paperclip class="size-3.5" /> {{ tr('Файлы') }} <span v-if="files.length" class="text-xs text-muted-foreground">{{ files.length }}</span>
          <span class="flex-1"></span>
          <Loader2 v-if="uploading" class="size-3.5 animate-spin text-muted-foreground" />
          <Button
            v-if="mayContribute"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-6 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground"
            @click="fileInput?.click()"
          > {{ tr('Прикрепить файлы') }} </Button>
          <input v-if="mayContribute" ref="fileInput" type="file" multiple class="hidden" @change="onFilesPicked" />
        </div>
        <ul v-if="files.length" class="flex flex-col gap-1.5" data-test="task-files-list">
          <li
            v-for="f in files"
            :key="`${recordId}:${f.id}:${f.version ?? 1}`"
            :data-test="`task-file-${f.id}`"
            class="flex items-center gap-2.5 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 transition-colors hover:bg-muted/40"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="h-auto w-auto shrink-0 overflow-hidden rounded-md border-0 p-0 hover:bg-transparent motion-safe:active:translate-y-0"
              :title="f.hasContent && previewKind(f) ? tr('Просмотреть {v0}', { v0: f.filename }) : tr('Скачать {v0}', { v0: f.filename })"
              :aria-label="f.hasContent && previewKind(f) ? tr('Просмотреть {v0}', { v0: f.filename }) : tr('Скачать {v0}', { v0: f.filename })"
              @click="f.hasContent && previewKind(f) ? (preview = f) : downloadFile(f)"
            >
              <AttachmentThumbnail :attachment="f" class="!size-10" />
            </Button>
            <div class="min-w-0 flex-1">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 max-w-full justify-start p-0 text-left text-sm font-medium text-foreground hover:text-foreground"
                :title="tr('Скачать {v0}', { v0: f.filename })"
                @click="downloadFile(f)"
              ><span class="truncate">{{ f.filename }}</span></Button>
              <p class="text-xs text-muted-foreground" data-test="task-file-size">
                {{ formatBytes(f.size) }}
              </p>
            </div>
            <Button
              v-if="f.hasContent && previewKind(f)"
              type="button"
              variant="ghost"
              size="icon-xs"
              data-test="task-file-preview"
              class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              :title="tr('Просмотр')"
              :aria-label="tr('Предпросмотр файла')"
              @click="preview = f"
            >
              <Eye class="size-4" />
            </Button>
            <Button
              v-if="f.hasContent"
              type="button"
              variant="ghost"
              size="icon-xs"
              data-test="task-file-download"
              class="shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              :title="tr('Скачать {v0}', { v0: f.filename })"
              :aria-label="tr('Скачать файл')"
              @click="downloadFile(f)"
            >
              <Download class="size-4" />
            </Button>
            <Button
              v-if="canManageAttachment(f, attachmentViewer)"
              type="button"
              variant="ghost"
              size="icon-xs"
              data-test="task-file-delete"
              class="shrink-0 rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-auto"
              :disabled="deletingFileId === f.id"
              :title="tr('Удалить файл')"
              :aria-label="tr('Удалить файл {v0}', { v0: f.filename })"
              @click="deleteFile(f)"
            >
              <Trash2 class="size-4" />
            </Button>
          </li>
        </ul>
      </div>

      <!-- лента: комментарии и журнал переходов вместе -->
      <div data-block="feed" class="py-3">
        <div class="mb-1.5 text-sm font-medium"> {{ tr('Лента') }} <span v-if="feed.length" class="text-xs text-muted-foreground">{{ feed.length }}</span>
        </div>

        <!-- Событие журнала — не чьи-то слова, а факт: строкой, без пузыря и
             аватара, чтобы реплики людей были видны с первого взгляда. -->
        <div
          v-for="f in feed"
          :key="f.key"
          class="mb-2.5 text-sm"
        >
          <div v-if="f.isEvent" class="flex flex-wrap items-baseline gap-1.5 pl-8 text-xs text-muted-foreground">
            <span class="font-medium text-foreground/70">{{ f.author }}</span>
            <span>{{ f.text }}</span>
            <span>· {{ fmtDateTime(f.at) }}</span>
          </div>

          <div v-else class="flex gap-2">
            <PersonAvatar :name="f.author" class="mt-0.5 size-6 text-xs" :title="f.author" />
            <div class="min-w-0 flex-1 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
              <div class="flex items-center gap-1.5">
                <!-- Имя весомее текста реплики: раньше они шли одним шрифтом, и
                     кто что сказал, приходилось выяснять по смыслу. -->
                <span class="text-[13px] font-semibold text-foreground">{{ f.author }}</span>
                <span
                  v-if="f.agent"
                  class="rounded border border-border px-1 text-xs leading-4 text-muted-foreground"
                  :title="tr('Действие программного агента, а не человека')"
                >{{ tr('агент') }}</span>
                <span class="text-xs text-muted-foreground">{{ fmtDateTime(f.at) }}</span>
                <span class="flex-1"></span>
                <!-- Свернуть можно любую реплику, не только длинную: решает читатель. -->
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="-mr-1 size-6 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="isCollapsed(f) ? tr('Развернуть') : tr('Свернуть')"
                  :aria-label="isCollapsed(f) ? tr('Развернуть комментарий') : tr('Свернуть комментарий')"
                  @click="toggleFeedItem(f)"
                >
                  <ChevronDown v-if="isCollapsed(f)" class="size-3.5" />
                  <ChevronUp v-else class="size-3.5" />
                </Button>
              </div>
              <p v-if="f.point" class="mt-1 text-xs text-muted-foreground">{{ f.point }}</p>
              <div
                class="wiki-desc mt-0.5 whitespace-pre-wrap"
                :class="isCollapsed(f) ? 'feed-clamp' : ''"
                v-html="commentHtml(f)"
              ></div>
              <Button
                v-if="isCollapsed(f) || isLongComment(f)"
                type="button"
                variant="link"
                size="xs"
                class="mt-0.5 h-auto min-h-6 p-0 text-xs font-normal text-primary"
                @click="toggleFeedItem(f)"
              >{{ isCollapsed(f) ? tr('Показать полностью') : tr('Свернуть') }}</Button>
            </div>
          </div>
        </div>
        <p v-if="feed.length === 0" class="mb-2 text-sm text-muted-foreground">{{ tr('Пока ничего не происходило') }}</p>

        <p v-if="!mayContribute" class="text-xs text-muted-foreground">{{ readOnlyReason ?? tr('Комментировать эту запись вам нельзя') }}</p>
        <template v-else>
        <!-- Вставленные из буфера снимки: превью через локальный blob objectURL без 401 -->
        <div v-if="pendingImages.length || uploadingImage" class="mb-2 flex flex-wrap items-center gap-2">
          <span v-if="uploadingImage" class="text-xs text-muted-foreground">{{ tr('Загружаю картинку…') }}</span>
          <span
            v-for="img in pendingImages"
            :key="img.url"
            data-test="pending-comment-image"
            class="inline-flex min-h-7 items-center gap-1.5 rounded border border-border bg-muted pl-1 pr-0.5 text-xs"
          >
            <img :src="img.previewUrl" :alt="img.name" class="size-6 rounded object-cover" />
            <span class="max-w-44 truncate">{{ img.name }}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded text-muted-foreground hover:bg-background hover:text-foreground motion-safe:active:translate-y-0"
              :aria-label="tr('Убрать картинку')"
              @click="dropPending(img.url)"
            >×</Button>
          </span>
        </div>

        <div class="flex items-end gap-2 pb-3">
          <div class="relative min-w-0 flex-1">
          <ul v-if="mentionOptions.length" role="listbox" :aria-label="tr('Упомянуть пользователя')"
            class="absolute bottom-full z-50 mb-1 max-h-56 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-md">
            <li v-for="(candidate, index) in mentionOptions" :key="candidate.id" role="presentation">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                role="option"
                :aria-selected="index === mentionIndex"
                class="h-auto w-full justify-start gap-2 rounded-sm px-2 py-1.5 text-left text-sm font-normal motion-safe:active:translate-y-0 focus-visible:focus-ring-inset"
                :class="index === mentionIndex ? 'bg-accent text-accent-foreground hover:bg-accent' : 'hover:bg-accent/60'"
                @mousedown.prevent="pickMention(candidate)"
                @click="pickMention(candidate)"
              >
                <span>{{ candidate.label }}</span><span class="truncate text-muted-foreground">{{ candidate.hint }}</span>
              </Button>
            </li>
          </ul>
          <textarea
            ref="commentInput"
            v-model="comment"
            rows="2"
            class="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
            :placeholder="tr('Комментарий… @ — упомянуть, картинку можно вставить из буфера')"
            :aria-label="tr('Комментарий')"
            @paste="onCommentPaste"
            @input="updateMention"
            @click="updateMention"
            @keyup.left="updateMention"
            @keyup.right="updateMention"
            @blur="mentionRange = null"
            @keydown="onCommentKeydown"
          ></textarea>
          </div>
          <Button
            type="button"
            variant="default"
            size="sm"
            class="shrink-0 rounded-md"
            :disabled="sendingComment || (!comment.trim() && !pendingImages.length)"
            @click="sendComment"
          >{{ tr('Отправить') }}</Button>
        </div>
        </template>
      </div>
      </div>
      </div>
      </div>
    </div>

    <Dialog v-model:open="decisionDialogOpen">
      <DialogContent v-if="openedDecision" class="sm:max-w-lg" data-test="task-decision-dialog">
        <DialogHeader>
          <DialogTitle class="flex flex-wrap items-center gap-2">
            <span class="rounded border border-border bg-muted px-1.5 py-0.5 text-xs font-semibold tabular-nums">
              ADR-{{ openedDecision.number }}
            </span>
            <span class="break-words">{{ openedDecision.title }}</span>
            <DevTag small :tone="DECISION_STATUS_META[openedDecision.status].tone">
              {{ DECISION_STATUS_META[openedDecision.status].label }}
            </DevTag>
          </DialogTitle>
        </DialogHeader>
        <div class="grid gap-3 text-sm">
          <p class="text-xs text-muted-foreground">
            {{ openedDecision.projectName }}
            <template v-if="openedDecision.decidedByName"> · {{ openedDecision.decidedByName }}</template>
            · {{ fmtDate(openedDecision.decidedAt) }}
            <template v-if="openedDecision.release"> {{ tr('· Релиз:') }} {{ openedDecision.release.version ?? openedDecision.release.name }}</template>
          </p>
          <p v-if="openedDecision.supersededBy" class="text-xs text-status-warning-fg"> {{ tr('Заменено на ADR-') }}{{ openedDecision.supersededBy.number }}: {{ openedDecision.supersededBy.title }}
          </p>
          <div v-if="openedDecision.decision" class="rounded-md border border-border bg-muted/20 px-3 py-2">
            <p class="text-xs font-medium text-muted-foreground">{{ tr('Решение') }}</p>
            <p class="mt-1 whitespace-pre-line break-words text-sm text-foreground">{{ openedDecision.decision }}</p>
          </div>
          <div v-if="openedDecision.rationale" class="rounded-md border border-border bg-muted/20 px-3 py-2">
            <p class="text-xs font-medium text-muted-foreground">{{ tr('Обоснование') }}</p>
            <p class="mt-1 whitespace-pre-line break-words text-sm text-foreground">{{ openedDecision.rationale }}</p>
          </div>
          <div v-if="openedDecision.records.length" class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs text-muted-foreground">{{ tr('Связанные задачи:') }}</span>
            <Button
              v-for="r in openedDecision.records"
              :key="r.id"
              type="button"
              variant="outline"
              size="xs"
              class="h-auto min-h-6 max-w-full whitespace-normal rounded-full border-border bg-transparent px-2 py-0.5 text-left text-xs font-normal text-foreground shadow-none hover:border-primary hover:bg-transparent hover:text-primary motion-safe:active:translate-y-0"
              @click="openedDecision = null; emit('open-record', r.id)"
            >{{ r.key }} {{ r.title }}</Button>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="default" @click="openedDecision = null">{{ tr('Закрыть') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <DevRegressionDialog
      v-if="rec && isClosed"
      v-model:open="regressionOpen"
      :record-id="rec.id"
      :task-title="rec.title"
      :project-id="rec.projectId"
      @submitted="onRegressionSubmitted"
    />
  </div>
</template>

<style scoped>
/* Свёрнутая длинная реплика: видно начало, низ уходит в фон карточки —
   так понятно, что текст продолжается, и кнопка «Показать полностью» не
   выглядит случайной. */
.feed-clamp {
  position: relative;
  max-height: 4.5rem;
  overflow: hidden;
}
.feed-clamp::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: 1.75rem;
  background: linear-gradient(to top, var(--card), transparent);
}
/* Описание сворачивается заметно выше реплики: это всё-таки текст задачи. */
.desc-clamp { max-height: 16rem; }

.wiki-desc :deep(p) { margin: 0.25rem 0; }
.wiki-desc :deep(ul) { list-style: disc; padding-left: 1.3rem; }
.wiki-desc :deep(ol) { list-style: decimal; padding-left: 1.3rem; }
.wiki-desc :deep(a) { color: var(--primary); text-decoration: underline; }
.wiki-desc :deep(img) { max-width: 100%; border-radius: 0.375rem; }
</style>
