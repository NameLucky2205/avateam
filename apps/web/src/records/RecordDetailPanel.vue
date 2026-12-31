<script setup lang="ts">
import { useVisiblePolling } from '../composables/useVisiblePolling';
import { useResizableWidth } from '../composables/useResizableWidth';
import { contactReach, isPlaceholderName } from './contact-name';
import { CLOSE_WITH_DEBT_HELP, confirmAction, RECORD_DELETE_HELP } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { dependentsScope } from './dependents-text';
import { closeDebtWarning, contractDates, contractDayAt, DATE_RANGE_FIELDS, dateRangeProblem, decimalOrNull, isTaskReturnReason, isValidTimezone, taskReturnReasonLabel } from '@avateam/shared';
import { workflowApi } from '@/documents/api';
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, unref, watch } from 'vue';
import { createLatestGuard, type LatestGuard } from '@/lib/latest';
import { compositeDraftKey, createCompositeSaveQueue } from './composite-save-queue';
import { req } from '../http';
import {
  api, type ButtonRow, type FieldRow, type ObjectType, type ObjectTypeTransition, type ContactHistory, type TimeSummary, type SearchHit,
  type AgentUsageSummary, type CommitRef, type RecordGit, type RecordListItem, type RecordDevStatusResult, type CustomerDeliverySummary,
} from '../api';
import { checkStatusTransition, forbiddenTransitionMessage } from './status-transitions';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar } from '@/components/ui/toolbar';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { authorBadge, decorations } from '../holidays/state';
import HolidayProgress from '../holidays/HolidayProgress.vue';
import HolidayLoader from '../holidays/HolidayLoader.vue';
import { Progress } from '@/components/ui/progress';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/sonner';
import { partialLoad } from '@/lib/partial-load';
import {
  AlertTriangle, ArrowDownLeft, ArrowRightLeft, ArrowUpRight, Code2, Loader2, Package, Plus, X, Clock, Play, Square, Trash2, ListChecks, AtSign, Copy, CopyPlus, Mail, Pin, Link2, MessageSquare, SlidersHorizontal, Network, FileText, History, Database, Paperclip, BarChart3, Activity, Building2, UserRound, Lock, Send, ChevronDown, ChevronUp, Pencil, ExternalLink, Printer, SmilePlus, ListPlus, CheckCircle2, MoreHorizontal, CalendarClock, Reply, NotebookPen, Download, BookOpen, Wallet,
} from '@/components/icons';
import { recordUrl } from './record-link';
import { switchCardTo } from './related-record';
import { boardNumberTitle } from '../dev/board-cards';
import { contractTermIssue } from './list-model';
import {
  type FullRecord, type RecordAction, type FeedViewer, type MentionUser,
  actionMark, isMergeNote, mergedFromId, channelMeta, isSystemAction, systemActionText, isComment, isEmailAction, emailActionMeta, mailBodyForFeed, initials,
  formatDateTime, formatDate, toDateInput, dateOnlyInputValue, dateFieldInputValue, isValidDateInput,
  toDateTimeInput, dateTimeInputToIso,
  fieldOptions, coerceFieldValue, numberInputAttrs, numberInputValue, numberBoundsError,
  reactionsOf, mentionSegments, QUICK_REACTIONS,
  isPinned, buildThreads, inboundSenderName, visibleComments, liveCommentCount,
} from './record-detail';
import ContactFeed from './ContactFeed.vue';
import QuickContactForm from './QuickContactForm.vue';
import CallButton from '../channels/CallButton.vue';
import CallSummary from '../channels/CallSummary.vue';
import CommentItem from './CommentItem.vue';
import CommentComposer from './CommentComposer.vue';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { draftKeyOf, escClosesCard } from './comment-draft';
import { isProjectProgressField, projectProgressLabel, type ProjectProgress } from './project-progress';
import ClientReplyBox from './ClientReplyBox.vue';
import { useReplyDraft } from './use-reply-draft';
import TicketQueueBar from './TicketQueueBar.vue';
import { DEADLINE_TONE, isTicketSlaPaused, ticketDeadline, ticketSupportLine, type TicketSupportLine } from './ticket-list';
import { solidBadgeColors } from './status-contrast';
import ActionFiles from './ActionFiles.vue';
import { deliveryBadge } from './delivery';
import { clientReplyChannel } from './client-reply';
import { quickContactOf } from './ticket-contact';
import { formatMoney, intlLocale, t as tr } from '@/i18n';
// Страница записи тянет за собой таблицы и перетаскивание блоков — грузим её
// отдельным куском, когда человек открыл соответствующий раздел.
const RecordPageEditor = defineAsyncComponent(() => import('./RecordPageEditor.vue'));
const CompanyOverview = defineAsyncComponent(() => import('../crm/CompanyOverview.vue'));
const PersonOverview = defineAsyncComponent(() => import('../crm/PersonOverview.vue'));
const DealNextAction = defineAsyncComponent(() => import('../crm/DealNextAction.vue'));
const MeetingOutcomesSection = defineAsyncComponent(() => import('../dev/MeetingOutcomesSection.vue'));
const CollectionPanel = defineAsyncComponent(() => import('../crm/CollectionPanel.vue'));
const TicketKnowledgeDrawer = defineAsyncComponent(() => import('./TicketKnowledgeDrawer.vue'));
const TaskRecurrenceEditor = defineAsyncComponent(() => import('../tasks/TaskRecurrenceEditor.vue'));
import { recordPageSource } from './page-source';
import { removeRecent } from '../recent';
import { FIELD_HINTS } from './field-hints';
import TimeSpentCard from '../time/TimeSpentCard.vue';
import { formatMinutes } from '../time/duration';
import { personLabel, type Person } from '../lib/people';
import PersonPickMenu from './PersonPickMenu.vue';
import TaskFromTemplate from './TaskFromTemplate.vue';
import RecordRefPicker from './RecordRefPicker.vue';
import { addRecent } from '../recent';
import { setTabTitle } from '../tab-title';
import { currentUser } from '../auth';
import { recordInboxAddress } from './record-inbox';
import {
  isCompositeType, compositeSubfields, emptyCompositeValue, formatCalc, formatComposite,
  formatMoneyFieldValue, moneyFieldCurrencySymbol,
  type CompositeSubfieldUi,
} from './composite-fields';
import RecordFilesTab from './RecordFilesTab.vue';
import AddToCalendarDialog from './AddToCalendarDialog.vue';
import { closedParentNote, defaultSubtaskDue, type ChildStatus } from './subtasks';
import { closeOpenChildrenFirst } from './close-children';
import { CLOSE_WITH_CHILDREN_HELP } from './open-children-consent';
import { useTaskTransition } from './task-transition';
import DevBlockedMoveDialog from '../dev/DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from '../dev/DevReturnReasonDialog.vue';
import { isReturnReasonRequiredError, type ReturnReasonAnswer } from './return-reason-prompt';
import { confirmBlockedClose, isCompletingStatus } from '../dev/board-cards';
import DadataSuggest from './DadataSuggest.vue';
import DataTagEditor from './DataTagEditor.vue';
import RecordLinks from './RecordLinks.vue';
import ProjectDocuments from '../dev/ProjectDocuments.vue';
import { readHash, writeHash } from './view-hash';
import RecordDocuments from './RecordDocuments.vue';
const DocumentsPanel = defineAsyncComponent(() => import('../documents/templates/DocumentsPanel.vue'));
// Типовой договор (NDA, партнёрский) по ИНН: окно грузится по нажатию кнопки.
const ContractCreateDialog = defineAsyncComponent(() => import('../contracts/ContractCreateDialog.vue'));
import RecordHistory from './RecordHistory.vue';
import RecordPresence from './RecordPresence.vue';
import { markRecordPresenceDeleted } from './record-presence-api';
import CompanyGraph from './CompanyGraph.vue';
import { partyFormErrors } from './party-form';
import { isRedundantDateTwin } from './date-twins';
import { shownInCard } from './field-visibility';
import { observerExclude, observersOf } from './observers';
import { pickableStatuses } from './status-pick';

// Тело карточки записи как встраиваемая панель (без модальной Sheet-обёртки).
// embedded=true — когда панель рендерится внутри модального RecordDetailSheet
// (там своя кнопка закрытия), тогда собственный крестик панели скрыт.
const props = defineProps<{ recordId: number | null; embedded?: boolean }>();
const emit = defineEmits<{
  (e: 'updated'): void;
  (e: 'close'): void;
  /** Переход по упоминанию записи в комментарии — открывает её карточку. */
  (e: 'open-record', recordId: number): void;
  /** Переход к письму в разделе «Почта» (с ответом или без). */
  (e: 'open-mail', payload: { messageId: number; reply: boolean }): void;
}>();

/**
 * Ширина правой панели свойств (Статус, Исполнитель, Срок…). Была жёстко
 * 288 px — длинные значения обрезались. Тянется за левый край, запоминается.
 */
const propsPanel = useResizableWidth({ key: 'avateam:recordProps:width', min: 240, max: 560, fallback: 320 }, 'left');

const record = ref<FullRecord | null>(null);
const monitoredContract = computed(() => {
  const r = record.value;
  return r?.objectTypeKey === 'contract' && r.data?.auto_lifecycle === true
    && ['active', 'signed', 'expired'].includes(r.statusKey ?? '') ? r : null;
});
const contractZone = ref<string | null>(null);
watch(() => monitoredContract.value?.id, async (id, _, cleanup) => {
  contractZone.value = null;
  if (id == null) return;
  let current = true;
  cleanup(() => { current = false; });
  try {
    const { organizationTimeZone } = await api.calendar.preferences();
    if (current) contractZone.value = organizationTimeZone && isValidTimezone(organizationTimeZone) ? organizationTimeZone : '';
  } catch {
    if (current) contractZone.value = '';
  }
});
const contractTermWarning = computed(() => {
  const r = monitoredContract.value;
  if (!r) return record.value ? contractTermIssue(record.value) : null;
  const zone = contractZone.value;
  if (zone === null) return null;
  if (!zone) return 'unavailable';
  const dates = contractDates(r.data ?? {}, r.dueAt, r.startAt, zone);
  if (dates.review) return dates.review;
  if (r.statusKey !== 'active') return null;
  if (!dates.end) return 'missing';
  return dates.end < contractDayAt(new Date(), zone)! ? 'expired' : null;
});
/** Почему карточка пуста: удалённая запись, нет прав, сеть. */
const loadError = ref<string | null>(null);

/** Постановщик: имя, иначе логин. Пусто — автора у записи нет вовсе. */
const authorLabel = computed<string>(() => {
  const r = record.value as (typeof record.value & { authorName?: string | null; authorLogin?: string | null }) | null;
  return (r?.authorName ?? '').trim() || (r?.authorLogin ?? '').trim();
});
const meta = ref<ObjectType | null>(null);
const buttons = ref<ButtonRow[]>([]);
const users = ref<Person[]>([]);
const history = ref<ContactHistory | null>(null);
// Объявлен здесь, а не в блоке «учёт времени»: его сбрасывает immediate-watch
// смены записи, и объявление ниже watch падало бы TDZ-ошибкой при открытии.
const timeSummary = ref<TimeSummary | null>(null);

const titleDraft = ref('');
const narrowScreen = useMediaQuery('(max-width: 767px)');
/** На экранах >= 1536px (2xl) панель БЗ стоит рядом с композером; ниже — перекрывает его оверлеем (C3A-2). */
const kbDockedViewport = useMediaQuery('(min-width: 1536px)');
// «Детали» (раздел «Поля»): фильтр по названию поля, как «Фильтр по полю» в Planfix.
const fieldFilter = ref('');
function matchesFieldFilter(label: string): boolean {
  const q = fieldFilter.value.trim().toLowerCase();
  return q === '' || label.toLowerCase().includes(q);
}
const feedFilter = ref<'all' | 'comments'>('comments');
/** Письма, раскрытые читателем: длинные показываем началом (см. mailBodyForFeed). */
const expandedMail = ref<Set<number>>(new Set());
/** Ниже этой длины письмо и так помещается — кнопку не показываем. */
const MAIL_CLAMP_CHARS = 420;

function toggleMail(id: number): void {
  const next = new Set(expandedMail.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  expandedMail.value = next;
}

const sending = ref(false);

// ── состояние ленты комментариев ──
const composerRef = ref<InstanceType<typeof CommentComposer> | null>(null);
const mobileComposerExpanded = ref(false);
const showMobileComposerCollapsed = computed(() =>
  narrowScreen.value && !mobileComposerExpanded.value && !replyTo.value && !sending.value,
);
function expandMobileComposer(): void {
  mobileComposerExpanded.value = true;
  void nextTick(() => {
    if (replyChannel.value && ticketComposerTab.value === 'reply') {
      const box = clientReplyRef.value as ({ focus?: () => void; $el?: HTMLElement | null } | null);
      if (typeof box?.focus === 'function') box.focus();
      else box?.$el?.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus();
    } else composerRef.value?.focus();
  });
}
function collapseMobileComposer(): void {
  mobileComposerExpanded.value = false;
}
const replyTo = ref<RecordAction | null>(null);
const isTicket = computed(() => record.value?.objectTypeKey === 'ticket');
/** На обращениях вторичные мета-блоки шапки свёрнуты по умолчанию (TEAM-005). */
const ticketDetailsOpen = ref(false);
/** Встроенная боковая панель Базы знаний для обращений без ухода с тикета (TEAM-005, GitLab #308). */
const kbDrawerOpen = ref(false);
const helpdeskKbCanRead = ref(false);
let helpdeskKbAccessSeq = 0;

async function loadHelpdeskKbAccess(): Promise<void> {
  if (!isTicket.value || currentUser.value?.isStaff === false || typeof api.helpdeskKnowledge?.access !== 'function') {
    helpdeskKbAccessSeq += 1;
    helpdeskKbCanRead.value = false;
    kbDrawerOpen.value = false;
    return;
  }
  const seq = ++helpdeskKbAccessSeq;
  try {
    const access = await api.helpdeskKnowledge.access();
    if (seq !== helpdeskKbAccessSeq) return;
    helpdeskKbCanRead.value = access?.canRead === true;
    if (!helpdeskKbCanRead.value) kbDrawerOpen.value = false;
  } catch {
    if (seq === helpdeskKbAccessSeq) {
      helpdeskKbCanRead.value = false;
      kbDrawerOpen.value = false;
    }
  }
}

/** Последнее сообщение клиента (не скрытая заметка) для автоподбора статей БЗ. */
const ticketLastClientMessage = computed<string | null>(() => {
  if (!isTicket.value) return null;
  const list = record.value?.actions ?? [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const a = list[i];
    if (a && !a.isHidden && a.direction === 'in' && a.text?.trim()) {
      return a.text.trim();
    }
  }
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const a = list[i];
    if (a && !a.isHidden && a.type === 'comment' && a.text?.trim()) {
      return a.text.trim();
    }
  }
  return null;
});
/** На обращениях с каналом ответа клиенту — единый переключаемый нижний композер. */
const ticketComposerTab = ref<'reply' | 'note'>('reply');
/** Статус связанных задач разработки и версия исправления для обращения (GitLab #417). */
const ticketDevStatus = ref<RecordDevStatusResult | null>(null);
let ticketDevStatusSeq = 0;
async function loadTicketDevStatus(id: number): Promise<void> {
  if (typeof api.recordDevStatus !== 'function') {
    ticketDevStatus.value = null;
    return;
  }
  const seq = ++ticketDevStatusSeq;
  try {
    const res = await api.recordDevStatus(id);
    if (seq === ticketDevStatusSeq) ticketDevStatus.value = res;
  } catch {
    if (seq === ticketDevStatusSeq) ticketDevStatus.value = null;
  }
}
watch(
  [() => record.value?.id, isTicket, () => currentUser.value?.id],
  ([id, ticket]) => {
    if (ticket && id != null) {
      void loadTicketDevStatus(id);
      void loadHelpdeskKbAccess();
    } else {
      ticketDevStatusSeq += 1;
      ticketDevStatus.value = null;
      helpdeskKbAccessSeq += 1;
      helpdeskKbCanRead.value = false;
      kbDrawerOpen.value = false;
    }
  },
  { immediate: true },
);
function ticketDevStageLabel(stage: string | null, columnName: string | null): string | null {
  if (stage === 'prod') return tr('Прод');
  if (stage === 'preprod') return tr('Предпрод');
  if (stage === 'test') return tr('Тест');
  return columnName;
}
watch(() => record.value?.id, () => {
  ticketComposerTab.value = 'reply';
  ticketDetailsOpen.value = false;
  escalateDialogOpen.value = false;
});
watch(isTicket, (ticket) => {
  if (!ticket) {
    kbDrawerOpen.value = false;
    escalateDialogOpen.value = false;
  }
});

// ── Линия ТП (1-я / 2-я) и эскалация обращения в Разработку → Разбор ──
const currentSupportLine = computed<TicketSupportLine>(() => ticketSupportLine(record.value?.data));
const supportLineLabel = computed(() => (currentSupportLine.value === 'l2' ? tr('2-я линия') : tr('1-я линия')));
const nextSupportLine = computed<TicketSupportLine>(() => (currentSupportLine.value === 'l2' ? 'l1' : 'l2'));
const canOperateTicket = computed(() => isTicket.value && currentUser.value?.isStaff !== false && mayChange.value);

const lineTransferBusy = ref(false);
async function transferSupportLine(): Promise<void> {
  const current = record.value;
  if (!current || !canOperateTicket.value || lineTransferBusy.value) return;
  const targetLine = nextSupportLine.value;
  lineTransferBusy.value = true;
  try {
    const res = await api.setTicketSupportLine(current.id, { line: targetLine });
    const appliedLine = res?.supportLine ?? targetLine;
    if (record.value && record.value.id === current.id) {
      record.value = {
        ...record.value,
        data: { ...(record.value.data ?? {}), support_line: appliedLine },
      };
    }
    toast.success(appliedLine === 'l2' ? tr('Обращение переведено на 2-ю линию') : tr('Обращение переведено на 1-ю линию'));
    await reload();
    void loadTicketDevStatus(current.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось перевести обращение на другую линию'));
  } finally {
    lineTransferBusy.value = false;
  }
}

type EscalateSeverity = 'p0' | 'p1' | 'p2' | 'p3';
const ESCALATE_SEVERITIES: ReadonlyArray<{ value: EscalateSeverity; label: string }> = [
  { value: 'p0', label: tr('P0 — Критический') },
  { value: 'p1', label: tr('P1 — Высокий') },
  { value: 'p2', label: tr('P2 — Средний') },
  { value: 'p3', label: tr('P3 — Низкий') },
];
const ESCALATE_NO_PROJECT = '__none__';

const escalateDialogOpen = ref(false);
const escalateBusy = ref(false);
const escalateTitle = ref('');
const escalateProjectId = ref<string>(ESCALATE_NO_PROJECT);
const escalateSeverity = ref<EscalateSeverity>('p2');
const escalateSummary = ref('');
const escalatePauseSla = ref(true);
const escalateProjects = ref<Array<{ id: number; title: string }>>([]);
const escalateProjectsLoaded = ref(false);
const escalateProjectsLoading = ref(false);

async function loadEscalateProjects(): Promise<void> {
  if (escalateProjectsLoaded.value || escalateProjectsLoading.value) return;
  escalateProjectsLoading.value = true;
  const allowed = currentUser.value?.sections;
  const hasDev = !Array.isArray(allowed) || allowed.includes('dev');
  try {
    if (hasDev && api.devProjects?.overview) {
      const overview = await api.devProjects.overview();
      escalateProjects.value = (overview.projects ?? [])
        .filter((p) => !p.finished)
        .map((p) => ({ id: p.id, title: p.title }));
      escalateProjectsLoaded.value = true;
      return;
    }
    if (api.recordsLookup) {
      const rows = await api.recordsLookup('project');
      escalateProjects.value = rows.map((p) => ({ id: p.id, title: p.title ?? `#${p.id}` }));
      escalateProjectsLoaded.value = true;
    }
  } catch {
    try {
      if (api.recordsLookup) {
        const rows = await api.recordsLookup('project');
        escalateProjects.value = rows.map((p) => ({ id: p.id, title: p.title ?? `#${p.id}` }));
        escalateProjectsLoaded.value = true;
      }
    } catch {
      // Без списка проектов можно передать в Разбор без явного projectId.
    }
  } finally {
    escalateProjectsLoading.value = false;
  }
}

function openEscalateDialog(): void {
  const current = record.value;
  if (!current || !canOperateTicket.value) return;
  escalateTitle.value = (current.title ?? '').trim();
  escalateProjectId.value = current.projectId != null ? String(current.projectId) : ESCALATE_NO_PROJECT;
  escalateSeverity.value = 'p2';
  escalateSummary.value = '';
  escalatePauseSla.value = true;
  escalateDialogOpen.value = true;
  void loadEscalateProjects();
}

function onEscalateOpenChange(open: boolean): void {
  if (escalateBusy.value) return;
  escalateDialogOpen.value = open;
}

async function submitEscalateToDev(): Promise<void> {
  const current = record.value;
  const title = escalateTitle.value.trim();
  if (!current || !title || escalateBusy.value) return;
  const projectId = escalateProjectId.value === ESCALATE_NO_PROJECT
    ? null
    : (Number(escalateProjectId.value) || null);
  escalateBusy.value = true;
  try {
    const res = await api.escalateTicketToDev(current.id, {
      projectId,
      title,
      severity: escalateSeverity.value,
      summary: escalateSummary.value.trim() || undefined,
      pauseTicketSla: escalatePauseSla.value,
    });
    const taskId = res.taskId;
    escalateDialogOpen.value = false;
    toast.success(tr('Задача #{v0} создана в Разработке → Разбор', { v0: taskId }), {
      action: {
        label: tr('Открыть #{v0}', { v0: taskId }),
        onClick: () => { void openFromGraph(taskId); },
      },
    });
    await reload();
    void loadTicketDevStatus(current.id);
  } catch (e) {
    const err = e as { status?: number; code?: string; taskId?: number; message?: string };
    const existingTaskId = typeof err?.taskId === 'number' && Number.isSafeInteger(err.taskId) && err.taskId > 0
      ? err.taskId
      : (() => {
          const match = /#(\d+)/.exec(err?.message ?? '');
          return match ? Number(match[1]) : null;
        })();
    if (err?.status === 409 && err?.code === 'already_escalated' && existingTaskId) {
      escalateDialogOpen.value = false;
      toast.warning(err.message || tr('Обращение уже передано в разработку: задача #{v0}', { v0: existingTaskId }), {
        action: {
          label: tr('Открыть #{v0}', { v0: existingTaskId }),
          onClick: () => { void openFromGraph(existingTaskId); },
        },
      });
      await reload();
    } else {
      toast.error(e instanceof Error ? e.message : tr('Не удалось передать обращение в разработку'));
    }
  } finally {
    escalateBusy.value = false;
  }
}

async function insertKnowledgeIntoComposer(payload: { id: number; title: string; text: string; mode?: 'link' | 'quote' }): Promise<void> {
  const targetId = record.value?.id;
  if (targetId == null) return;
  const isLink = payload.mode === 'link';
  const body = payload.text.trim();
  const snippet = isLink
    ? (body ? `${payload.title}: ${body}` : payload.title)
    : (body ? `${payload.title}\n${body}` : payload.title);
  // Никогда не отправляем ответ автоматически — только вставляем в черновик оператора.
  if (!clientReplyRef.value && !composerRef.value && activeTab.value !== 'feed') {
    if (hasUnsavedPageChanges() && !(await confirmLeavePageEditor())) return;
    if (record.value?.id !== targetId || shownId.value !== targetId) return;
    activeTab.value = 'feed';
    await nextTick();
    if (record.value?.id !== targetId || shownId.value !== targetId) return;
  }
  if (narrowScreen.value) {
    mobileComposerExpanded.value = true;
    await nextTick();
    if (record.value?.id !== targetId || shownId.value !== targetId) return;
  }
  let inserted = false;
  if (replyChannel.value && ticketComposerTab.value === 'reply' && clientReplyRef.value) {
    clientReplyRef.value.insertText(snippet);
    inserted = true;
  } else if (composerRef.value) {
    composerRef.value.insertText(snippet);
    composerRef.value.focus();
    inserted = true;
  } else if (replyChannel.value && clientReplyRef.value) {
    clientReplyRef.value.insertText(snippet);
    inserted = true;
  }
  if (!inserted) {
    toast.error(tr('Нет доступного поля ответа'));
    return;
  }
  if (!kbDockedViewport.value) kbDrawerOpen.value = false;
  toast.success(
    isLink
      ? tr('Ссылка на статью «{v0}» вставлена в черновик', { v0: payload.title })
      : tr('Цитата из статьи «{v0}» вставлена в черновик', { v0: payload.title }),
  );
}

/*
 * Закрыть карточку — крестиком или Esc.
 *
 * Было (GitLab #88): × закрывал без вопроса и терял набранный комментарий, а
 * Esc не делал ничего ни на /record/, ни в боковой панели. Теперь черновик
 * хранится по записи (comment-draft.ts) и вернётся при следующем открытии —
 * об этом и говорим, вместо вопроса «закрыть?». Встроенная в модальное окно
 * карточка Esc не ловит: его закрывает само окно.
 */
function notifyAndDiscardDraftFiles(targetRecordId?: number): boolean {
  const hasDraftFiles = Boolean(composerRef.value?.hasDraftFiles?.());
  if (!hasDraftFiles) return false;
  const hasDraftText = Boolean(composerRef.value?.hasDraftText?.() || clientReplyRef.value?.hasDraft?.());
  toast.warning(tr('Текст черновика сохранён (вложения потребуется прикрепить повторно)'), {
    description: hasDraftText
      ? tr('Текст вернётся в поле ввода, когда откроете эту запись снова.')
      : tr('Прикреплённые файлы не сохраняются в черновике — добавьте их перед отправкой.'),
  });
  composerRef.value?.discardDraftFiles?.(targetRecordId ?? record.value?.id);
  return true;
}

function completeClose(): void {
  const hadDraftFiles = notifyAndDiscardDraftFiles();
  const hasDraftText = Boolean(composerRef.value?.hasDraftText?.() || clientReplyRef.value?.hasDraft?.());
  if (!hadDraftFiles && (hasDraftText || composerRef.value?.hasDraft?.())) {
    toast.info(tr('Черновик сохранён'), {
      description: tr('Он вернётся в поле ввода, когда откроете эту запись снова.'),
    });
  }
  emit('close');
}

function requestClose(): void {
  if (hasUnsavedPageChanges()) {
    void confirmLeavePageEditor().then((ok) => {
      if (ok) completeClose();
    });
    return;
  }
  completeClose();
}

function onPanelKeydown(e: KeyboardEvent): void {
  if (props.embedded || !record.value || !escClosesCard(e)) return;
  e.preventDefault();
  requestClose();
}
onMounted(() => window.addEventListener('keydown', onPanelKeydown));
onUnmounted(() => {
  window.removeEventListener('keydown', onPanelKeydown);
  shownId.value = null;
  clearInlineSaved();
  dealsSumGuard.invalidate();
  olderActionsGuard.invalidate();
  recordSessionGuard.invalidate();
});

// Текущий пользователь как зритель ленты (id + роль) — для прав edit/delete/pin.
const feedViewer = computed<FeedViewer | null>(() => {
  const u = currentUser.value;
  return u ? { id: u.id, role: u.role } : null;
});

// Пользователи для @автодополнения: /api/users отдаёт login (в api.ts не типизирован),
// поэтому берём поле защитно через локальный тип MentionUser.
const mentionUsers = computed<MentionUser[]>(() =>
  users.value
    .map((u) => {
      const login = (u as { login?: unknown }).login;
      return { id: u.id, name: u.name, login: typeof login === 'string' ? login : '' };
    })
    .filter((u) => u.login !== ''),
);

const userById = computed(() => {
  const m = new Map<number, string>();
  for (const u of users.value) m.set(u.id, u.name);
  return m;
});

function authorName(id: number | null): string {
  if (id == null) return tr('Система');
  return userById.value.get(id) ?? tr('Система');
}

// ── меню названия (как стрелка у звезды в Planfix) ──
async function copyToClipboard(text: string, ok: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast.success(ok); }
  catch { toast.error(tr('Не удалось скопировать')); }
}
function recordTitleText(): string {
  return record.value ? (record.value.title || `#${record.value.id}`) : '';
}
// Скопировать прямую ссылку на запись (permalink, как /task/<id> в Planfix).
function copyRecordLink(): void {
  if (record.value) void copyToClipboard(recordUrl(record.value.id), tr('Ссылка на запись скопирована'));
}
function copyRecordTitle(): void {
  if (record.value) void copyToClipboard(recordTitleText(), tr('Название скопировано'));
}
function copyTitleAndLink(): void {
  if (record.value) void copyToClipboard(`${recordTitleText()} — ${recordUrl(record.value.id)}`, tr('Название и ссылка скопированы'));
}
function openRecordInNewTab(): void {
  if (record.value) window.open(recordUrl(record.value.id), '_blank', 'noopener');
}
/** Номер письма, стоящего за записью ленты. null — письма нет (старая запись). */
function mailIdOf(a: RecordAction): number | null {
  const raw = (a.payload as { messageId?: unknown } | null)?.messageId;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/*
 * Перейти к письму в почте — если оно ещё существует.
 *
 * Часть писем в лентах ссылается на записи, которых в почте уже нет (папка
 * очищена, письмо удалено): кнопка вела в никуда и молчала. Проверяем перед
 * переходом и, если письма нет, говорим об этом и убираем кнопки — текст письма
 * остаётся в ленте, теряется только переход.
 */
const missingMail = ref<Set<number>>(new Set());

async function openMail(a: RecordAction, reply: boolean): Promise<void> {
  const id = mailIdOf(a);
  if (id == null) return;
  try {
    await api.mail.get(id);
  } catch {
    missingMail.value = new Set(missingMail.value).add(id);
    toast.error(tr('Письмо удалено из почты'), { description: tr('Его текст остался в ленте записи.') });
    return;
  }
  emit('open-mail', { messageId: id, reply });
}

/** Показывать ли кнопки перехода к письму (скрываем те, что уже не открылись). */
function mailReachable(a: RecordAction): boolean {
  const id = mailIdOf(a);
  return id != null && !missingMail.value.has(id);
}

/** Открыть запись, упомянутую в комментарии. Наверх — там живёт навигация. */
function openMentionedRecord(recordId: number): void {
  emit('open-record', recordId);
}

function focusTitle(): void {
  document.getElementById('record-title-input')?.focus();
}

const isContact = computed(() => ['contact','counterparty'].includes(record.value?.objectTypeKey ?? ''));
const isCounterparty = computed(() => record.value?.objectTypeKey === 'counterparty');
const partyFilling = ref(false);
/*
 * Общение договора и сделки (GitLab #292): письма, сообщения и звонки, привязанные
 * к записи правилом или вручную. Читаем при открытии вкладки — карточку это не
 * тормозит, а данные всегда свежие.
 */
const isLinkTarget = computed(() => ['contract', 'deal'].includes(record.value?.objectTypeKey ?? ''));
const talkFeed = ref<ContactHistory | null>(null);
const talkError = ref<string | null>(null);
async function loadTalk(): Promise<void> {
  const id = record.value?.id;
  if (id == null || !isLinkTarget.value) return;
  talkError.value = null;
  try {
    const { items } = await api.recordCommunications(id);
    if (record.value?.id === id) talkFeed.value = { records: [], actions: items, items };
  } catch (e) {
    if (record.value?.id === id) talkError.value = e instanceof Error ? e.message : tr('Не удалось загрузить общение');
  }
}
const partySnapshot = computed(() => record.value?.data?._dadata);
const employees = computed(() => (history.value?.records ?? []).filter(r => r.objectTypeKey === 'contact'));

/*
 * Подсказки DaData (реквизиты контрагента).
 *
 * Показываем поиск, только если у сервера есть ключ: кнопка, которая всегда
 * отвечает «не настроено», хуже её отсутствия. Спрашиваем один раз на карточку.
 */
const dadataOn = ref(false);

watch(isContact, async (contact) => {
  if (!contact || dadataOn.value) return;
  try { dadataOn.value = (await api.dadataConfigured()).configured; } catch { dadataOn.value = false; }
}, { immediate: true });

/** Сохранить сразу несколько полей одним запросом: это одно действие человека. */
async function saveFields(values: Record<string, unknown>, what: string): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  const filled = Object.fromEntries(
    Object.entries(values).filter(([, v]) => v != null && v !== ''),
  );
  if (!Object.keys(filled).length) return;
  try {
    const updated = await api.updateRecord(targetId, { data: filled });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    toast.success(what);
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

/**
 * Выбрана организация: заполняем реквизиты.
 *
 * Название записи не трогаем намеренно: контакт мог быть заведён как человек
 * («Иванов, снабжение») и переименовывать его за спиной нельзя. Краткое имя
 * ложится в поле «Организация», полное — в «Полное наименование».
 */
async function onPickParty(raw: Record<string, unknown>): Promise<void> {
  if (!record.value || partyFilling.value || typeof raw.inn !== 'string') return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  partyFilling.value = true;
  try {
    const updated = await api.enrichParty(targetId,raw.inn,typeof raw.kpp === 'string' && raw.kpp ? raw.kpp : undefined, typeof raw.ogrn === 'string' && raw.ogrn ? raw.ogrn : undefined);
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    toast.success(tr('Получены полные данные DaData. Заполнены пустые поля.'));
  } catch(e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
  finally { partyFilling.value = false; }
}

function downloadPartyData(): void {
  if (!partySnapshot.value || !record.value) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(partySnapshot.value,null,2)],{type:'application/json'}));
  const link = document.createElement('a');link.href=url;link.download=`counterparty-${record.value.id}-dadata.json`;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function onPickAddress(raw: Record<string, unknown>): void {
  void saveFields({ legal_address: raw.value }, tr('Адрес подставлен'));
}

function onPickBank(raw: Record<string, unknown>): void {
  void saveFields({
    bank_name: raw.value,
    bank_bik: raw.bic,
    bank_corr: raw.correspondentAccount,
  }, tr('Реквизиты банка подставлены'));
}

/*
 * Сколько сделок у контрагента и на какую сумму.
 *
 * Цифра считалась на сервере (/api/contacts/:id/deals-sum), но выводилась
 * только в виджете, убранном из карточки: главный показатель контрагента не
 * было видно нигде.
 */
const dealsSum = ref<{ count: number; sum: number | null } | null>(null);
const dealsSumGuard = createLatestGuard();

watch([() => record.value?.id, isContact], async ([id, contact]) => {
  const ticket = dealsSumGuard.begin();
  dealsSum.value = null;
  if (!contact || typeof id !== 'number') return;
  try {
    const sum = await api.contactDealsSum(id);
    if (dealsSumGuard.isCurrent(ticket) && record.value?.id === id && shownId.value === id) {
      dealsSum.value = sum;
    }
  } catch {
    if (dealsSumGuard.isCurrent(ticket)) dealsSum.value = null;
  }
}, { immediate: true });

/*
 * Выбор контрагента прямо в карточке.
 *
 * Связь с контрагентом — то, ради чего заводят сделку и договор, но поставить
 * её было негде: в карточке связь показывалась только для чтения, в диалоге
 * создания поля не было вовсе.
 */
const counterpartyPicking = ref(false);
const counterpartyQuery = ref('');
const counterpartyHits = ref<Array<Pick<SearchHit, 'id' | 'title'>>>([]);
const counterpartyCard = ref<FullRecord | null>(null);
const counterpartyCardError = ref(false);
let counterpartyCardSeq = 0;
const customerDeliverySummary = ref<CustomerDeliverySummary | null>(null);
let customerDeliverySeq = 0;
const isDeliveryTargetRecord = computed(() =>
  ['counterparty', 'contract'].includes(record.value?.objectTypeKey ?? ''),
);
const showCounterpartySummary = computed(() => ['deal', 'contract', 'counterparty'].includes(record.value?.objectTypeKey ?? ''));
const summaryParty = computed(() => isCounterparty.value ? record.value : counterpartyCard.value);
const summaryPartyId = computed(() => isCounterparty.value ? record.value?.id : record.value?.counterpartyId);
const counterpartyData = computed(() => (summaryParty.value?.data ?? {}) as Record<string, unknown>);
function partyText(key: string): string {
  const value = counterpartyData.value[key];
  return typeof value === 'string' ? value.trim() : '';
}

const PARTY_FIELDS = [
  { key: 'phone', label: tr('Телефон') },
  { key: 'email', label: 'Email' },
  { key: 'legal_name', label: tr('Полное наименование') },
  { key: 'inn', label: tr('ИНН') },
  { key: 'kpp', label: tr('КПП') },
  { key: 'ogrn', label: tr('ОГРН / ОГРНИП') },
  { key: 'ceo', label: tr('Руководитель') },
  { key: 'ceo_post', label: tr('Должность руководителя') },
  { key: 'signer', label: tr('Подписант (в лице кого)') },
  { key: 'legal_address', label: tr('Юридический адрес') },
  { key: 'bank_name', label: tr('Банк') },
  { key: 'bank_bik', label: tr('БИК') },
  { key: 'bank_account', label: tr('Расчётный счёт') },
  { key: 'bank_corr', label: tr('Корр. счёт') },
] as const;
type PartyDraft = Record<(typeof PARTY_FIELDS)[number]['key'] | 'title' | 'kind', string>;
// i18n-ignore: канонические значения поля kind для API и <SelectItem value="..."> (#773)
const PARTY_KIND_COMPANY = 'Компания';
// i18n-ignore: канонические значения поля kind для API и <SelectItem value="..."> (#773)
const PARTY_KIND_IP = 'ИП';
function emptyPartyDraft(): PartyDraft {
  return { title: '', kind: PARTY_KIND_COMPANY, phone: '', email: '', legal_name: '', inn: '', kpp: '', ogrn: '', ceo: '', ceo_post: '', signer: '', legal_address: '', bank_name: '', bank_bik: '', bank_account: '', bank_corr: '' };
}
const partyDialogOpen = ref(false);
const partySaving = ref(false);
const canManageCounterparty = computed(() => ['owner', 'admin', 'member'].includes(currentUser.value?.role ?? ''));
const partyEditingId = ref<number | null>(null);
const partyFormOwnerId = ref<number | null>(null);
const partyDraft = ref<PartyDraft>(emptyPartyDraft());
const partyOriginal = ref<PartyDraft>(emptyPartyDraft());
/** Ошибки полей формы по-русски до отправки — те же правила, что у сервера (жучок №118). */
const partyErrors = computed<Record<string, string>>(() => partyFormErrors(
  partyDraft.value, partyEditingId.value == null ? null : partyOriginal.value, PARTY_FIELDS.map((field) => field.key),
));
const partyDuplicateHits = ref<Array<Pick<RecordListItem, 'id' | 'title' | 'data'>>>([]);
const partyDuplicateBusy = ref(false);
const partyDuplicateError = ref(false);
const partyDuplicateAcknowledged = ref(false);
const partyDuplicateRetry = ref(0);
let partyDuplicateSeq = 0;
let partyDuplicateTimer: ReturnType<typeof setTimeout> | null = null;

watch([partyDialogOpen, partyEditingId, () => partyDraft.value.inn, partyDuplicateRetry], ([open, editingId, rawInn]) => {
  const seq = ++partyDuplicateSeq;
  if (partyDuplicateTimer) clearTimeout(partyDuplicateTimer);
  partyDuplicateHits.value = [];
  partyDuplicateBusy.value = false;
  partyDuplicateError.value = false;
  partyDuplicateAcknowledged.value = false;
  const inn = rawInn.trim();
  if (!open || editingId != null || !/^(?:\d{10}|\d{12})$/.test(inn)) return;
  partyDuplicateBusy.value = true;
  partyDuplicateTimer = setTimeout(async () => {
    try {
      const result = await api.searchRecords({
        objectTypeKey: 'counterparty', limit: 8,
        filter: { logic: 'AND', items: [{ field: 'data.inn', op: 'eq', value: inn }] },
      });
      if (seq === partyDuplicateSeq) partyDuplicateHits.value = result.data;
    } catch {
      if (seq === partyDuplicateSeq) partyDuplicateError.value = true;
    } finally {
      if (seq === partyDuplicateSeq) partyDuplicateBusy.value = false;
    }
  }, 300);
});

onUnmounted(() => {
  if (partyDuplicateTimer) clearTimeout(partyDuplicateTimer);
  partyDuplicateSeq++;
});

const slaNow = ref(new Date());
watch(() => record.value?.id, () => { slaNow.value = new Date(); });

/**
 * Открытое обращение подтягивает новые сообщения клиента само. Перерисовываем
 * только когда в ленте правда что-то появилось или сменился статус — иначе
 * карточка мигала бы и сбивала набираемый ответ.
 */
async function pollTicket(): Promise<void> {
  slaNow.value = new Date();
  const cur = record.value;
  if (!cur) return;
  // Гасим намеренно: это фоновый опрос раз в 20 с. Сбой одного круга не
  // повод для тоста каждые 20 секунд — на экране остаётся последнее
  // известное, следующий круг повторит запрос.
  const fresh = await api.record(cur.id).catch(() => null);
  if (!fresh || record.value?.id !== cur.id) return;
  const changed = fresh.actionsMeta?.total !== cur.actionsMeta?.total || fresh.statusId !== cur.statusId
    || JSON.stringify(fresh.assignees) !== JSON.stringify(cur.assignees);
  if (changed) await loadRecord(cur.id);
  else if (fresh.slaDeadlineAt !== cur.slaDeadlineAt || fresh.slaWarningAt !== cur.slaWarningAt) {
    record.value = { ...record.value, slaDeadlineAt: fresh.slaDeadlineAt, slaWarningAt: fresh.slaWarningAt };
  }
}
useVisiblePolling(pollTicket, 20_000, () => record.value?.objectTypeKey === 'ticket');

async function useExistingParty(id: number): Promise<void> {
  const owner = record.value;
  if (!owner || isCounterparty.value || partySaving.value || partyFormOwnerId.value !== owner.id) return;
  const sessionTicket = recordSessionGuard.peek();
  partySaving.value = true;
  try {
    const updated = await api.updateRecord(owner.id, { counterpartyId: id });
    if (!isActiveRecord(owner.id, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    partyDialogOpen.value = false;
    toast.success(tr('Существующий контрагент привязан'));
  } catch (error) {
    if (isActiveRecord(owner.id, sessionTicket)) toast.error((error as Error).message);
  }
  finally { partySaving.value = false; }
}

async function openPartyForm(mode: 'create' | 'edit'): Promise<void> {
  const owner = record.value;
  if (!owner) return;
  if (mode === 'create') {
    partyEditingId.value = null;
    partyFormOwnerId.value = owner.id;
    partyDraft.value = emptyPartyDraft();
    partyOriginal.value = emptyPartyDraft();
    partyDialogOpen.value = true;
    return;
  }
  const id = summaryPartyId.value;
  if (id == null) return;
  try {
    const party = summaryParty.value ?? await api.record(id);
    if (record.value?.id !== owner.id || summaryPartyId.value !== id) return;
    if (!isCounterparty.value) counterpartyCard.value = party;
    const draft = emptyPartyDraft();
    draft.title = party.title ?? '';
    for (const field of PARTY_FIELDS) {
      const value = party.data?.[field.key];
      draft[field.key] = typeof value === 'string' ? value : '';
    }
    const kind = party.data?.kind;
    draft.kind = kind === PARTY_KIND_IP ? PARTY_KIND_IP : PARTY_KIND_COMPANY;
    partyEditingId.value = id;
    partyFormOwnerId.value = owner.id;
    partyDraft.value = draft;
    partyOriginal.value = { ...draft };
    partyDialogOpen.value = true;
  } catch (error) { toast.error((error as Error).message); }
}

async function savePartyForm(): Promise<void> {
  const owner = record.value;
  if (!owner || partyFormOwnerId.value !== owner.id || partySaving.value) return;
  const sessionTicket = recordSessionGuard.peek();
  const draft = Object.fromEntries(Object.entries(partyDraft.value).map(([key, value]) => [key, value.trim()])) as PartyDraft;
  if (!draft.title) { toast.error(tr('Укажите название контрагента')); return; }
  const fieldError = Object.values(partyErrors.value)[0];
  if (fieldError) { toast.error(fieldError); return; }
  if (partyEditingId.value == null && (partyDuplicateBusy.value || partyDuplicateError.value || (partyDuplicateHits.value.length && !partyDuplicateAcknowledged.value))) {
    toast.error(tr('Проверьте совпадение по ИНН перед созданием'));
    return;
  }
  partySaving.value = true;
  try {
    if (partyEditingId.value != null) {
      const data = Object.fromEntries(
        [...PARTY_FIELDS.map((field) => field.key), 'kind']
          .filter((key) => draft[key as keyof PartyDraft] !== partyOriginal.value[key as keyof PartyDraft])
          .map((key) => [key, draft[key as keyof PartyDraft]]),
      );
      const titleChanged = draft.title !== partyOriginal.value.title;
      if (titleChanged || Object.keys(data).length) {
        const updated = await api.updateRecord(partyEditingId.value, {
          ...(titleChanged ? { title: draft.title } : {}),
          ...(Object.keys(data).length ? { data } : {}),
        });
        if (!isActiveRecord(owner.id, sessionTicket)) { emit('updated'); return; }
        if (isCounterparty.value) applyRecord(updated);
        else {
          counterpartyCard.value = updated;
          const refreshed = await api.record(owner.id);
          if (isActiveRecord(owner.id, sessionTicket)) applyRecord(refreshed);
        }
        toast.success(tr('Реквизиты контрагента сохранены'));
      }
    } else {
      const data = Object.fromEntries(
        [...PARTY_FIELDS.map((field) => field.key), 'kind']
          .filter((key) => draft[key as keyof PartyDraft])
          .map((key) => [key, draft[key as keyof PartyDraft]]),
      );
      const created = await api.createRecord({ objectTypeKey: 'counterparty', title: draft.title, data });
      try {
        const linked = await api.updateRecord(owner.id, { counterpartyId: created.id });
        if (!isActiveRecord(owner.id, sessionTicket)) { emit('updated'); return; }
        applyRecord(linked);
      } catch (error) {
        if (isActiveRecord(owner.id, sessionTicket)) {
          toast.error(tr('Контрагент #{v0} создан, но не привязан: {v1}', { v0: created.id, v1: (error as Error).message }));
          partyDialogOpen.value = false;
        }
        return;
      }
      toast.success(tr('Контрагент создан и привязан'));
    }
    partyDialogOpen.value = false;
    emit('updated');
  } catch (error) {
    if (isActiveRecord(owner.id, sessionTicket)) toast.error((error as Error).message);
  }
  finally { partySaving.value = false; }
}

// Поля реквизитов живут в карточке организации. Подгружаем их отдельно и
// отсекаем старый ответ, если пользователь успел открыть другую сделку.
watch([() => record.value?.id, () => record.value?.counterpartyId], async ([id, partyId]) => {
  const seq = ++counterpartyCardSeq;
  counterpartyCard.value = null;
  counterpartyCardError.value = false;
  if (!id || !partyId || isCounterparty.value || !showCounterpartySummary.value) return;
  try {
    const party = await api.record(partyId);
    if (seq === counterpartyCardSeq) counterpartyCard.value = party;
  } catch {
    if (seq === counterpartyCardSeq) counterpartyCardError.value = true;
  }
}, { immediate: true });

// Поставки релизов и обещания заказчику (GitLab #418) для карточек контрагента и договора.
watch([() => record.value?.id, () => record.value?.objectTypeKey], async ([id, objKey]) => {
  const seq = ++customerDeliverySeq;
  customerDeliverySummary.value = null;
  if (!id || !['counterparty', 'contract'].includes(objKey ?? '')) return;
  if (currentUser.value?.isStaff === false || !api.devDeliveries?.byCustomer) return;
  try {
    const summary = await api.devDeliveries.byCustomer(id);
    if (seq === customerDeliverySeq) customerDeliverySummary.value = summary;
  } catch {
    if (seq === customerDeliverySeq) customerDeliverySummary.value = null;
  }
}, { immediate: true });

const hasCustomerDeliveriesOrPromises = computed(() => {
  const s = customerDeliverySummary.value;
  return Boolean(s && (s.installedVersions.length > 0 || s.deliveries.length > 0 || s.promises.length > 0));
});
const slippingCustomerPromises = computed(() =>
  (customerDeliverySummary.value?.promises ?? []).filter((p) => p.atRisk || p.missed),
);

function pickCounterparty(): void {
  switchTab('links', () => { counterpartyPicking.value = true; });
}
let counterpartySeq = 0;
let counterpartyTimer: ReturnType<typeof setTimeout> | null = null;

watch(counterpartyQuery, (q) => {
  const seq = ++counterpartySeq;
  if (counterpartyTimer) clearTimeout(counterpartyTimer);
  counterpartyTimer = setTimeout(async () => {
    const term = q.trim();
    if (term.length < 2) { counterpartyHits.value = []; return; }
    try {
      const hits = await api.searchRecords({objectTypeKey:'counterparty',limit:8,filter:{logic:'OR',items:['title','data.inn','data.legal_name'].map(field=>({field,op:'contains',value:term}))}});
      if (seq === counterpartySeq) counterpartyHits.value = hits.data.filter(h => h.id !== record.value?.id);
    } catch { if (seq === counterpartySeq) counterpartyHits.value = []; }
  }, 300);
});

async function setCounterparty(id: number | null): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const updated = await api.updateRecord(targetId, { counterpartyId: id });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    counterpartyPicking.value = false;
    counterpartyQuery.value = '';
    counterpartyHits.value = [];
    toast.success(id == null ? tr('Контрагент снят') : tr('Контрагент назначен'));
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

/*
 * Проект записи. Во «Связях» стояло «Проект —» без кнопки, в редактировании
 * поля не было: задачу нельзя было привязать к проекту (жучок №107).
 */
const projectPicking = ref(false);
const projectQuery = ref('');
const projectHits = ref<Array<Pick<SearchHit, 'id' | 'title'>>>([]);
let projectSeq = 0;
let projectTimer: ReturnType<typeof setTimeout> | null = null;
const PROJECT_SEARCH_DELAY_MS = 300;
const PROJECT_HITS_LIMIT = 8;

watch(projectQuery, (q) => {
  const seq = ++projectSeq;
  if (projectTimer) clearTimeout(projectTimer);
  projectTimer = setTimeout(async () => {
    const term = q.trim();
    if (term.length < 2) { projectHits.value = []; return; }
    try {
      const hits = await api.searchRecords({ objectTypeKey: 'project', limit: PROJECT_HITS_LIMIT,
        filter: { logic: 'AND', items: [{ field: 'title', op: 'contains', value: term }] } });
      if (seq === projectSeq) projectHits.value = hits.data.filter(h => h.id !== record.value?.id);
    } catch { if (seq === projectSeq) projectHits.value = []; }
  }, PROJECT_SEARCH_DELAY_MS);
});

async function setProject(id: number | null): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const updated = await api.updateRecord(targetId, { projectId: id });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    projectPicking.value = false;
    projectQuery.value = '';
    projectHits.value = [];
    toast.success(id == null ? tr('Проект снят') : tr('Проект назначен'));
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

/** Номер задачи на доске (перенесён из Weeek); null — своего номера нет. */
const boardSeq = computed<number | null>(() => {
  const raw = (record.value as { seq?: number | null } | null)?.seq;
  return typeof raw === 'number' && raw > 0 ? raw : null;
});

/** Приоритет задачи из data.priority (1 — высокий, 3 — низкий). */
const PRIORITY_LABELS: Record<number, string> = { 1: tr('Высокий'), 2: tr('Средний'), 3: tr('Низкий') };
/** Приоритет есть у задач и у записей, где он уже проставлен (доска пишет data.priority). */
const hasPriority = computed(() => record.value?.objectTypeKey === 'task'
  || (record.value?.data as Record<string, unknown> | undefined)?.priority != null);
const priorityValue = computed(() => {
  const p = Number((record.value?.data as Record<string, unknown> | undefined)?.priority);
  return PRIORITY_LABELS[p] ? String(p) : 'none';
});
async function setPriority(value: unknown): Promise<void> {
  if (!record.value || typeof value !== 'string' || value === priorityValue.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const updated = await api.updateRecord(targetId, { data: { priority: value === 'none' ? null : Number(value) } });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    showInlineSaved();
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}
const priorityLabel = computed<string | null>(() => {
  const p = Number((record.value?.data as Record<string, unknown> | undefined)?.priority);
  return PRIORITY_LABELS[p] ?? null;
});

/**
 * Связь «задача ↔ код» и цена работы агента.
 *
 * Коммиты — git_links (вебхук GitLab, «+ коммит», агент; #163); расход токенов агент пишет сам
 * (log_tokens). Раньше в карточке было видно «агент сделал», но не видно чем и
 * во что это обошлось: ссылка тонула в ленте, а цены не было вовсе.
 */
const git = ref<RecordGit | null>(null);
const commits = computed<CommitRef[]>(() => (git.value?.commits ?? []).slice(0, 8));

const usage = ref<AgentUsageSummary | null>(null);
/**
 * Расход по видам — тремя полями, как в панели «Разработки».
 *
 * Вход, выход и кэш стоят по-разному: выход дороже всего, кэш дешевле свежего
 * входа в разы и занимает почти весь объём. Одно общее число ни о чём не говорит.
 */
const tokenRows = computed(() => [
  { key: 'tokensIn', label: tr('Токены вход'), value: usage.value?.totalIn ?? 0 },
  { key: 'tokensOut', label: tr('Токены выход'), value: usage.value?.totalOut ?? 0 },
  { key: 'tokensCached', label: tr('Кэш'), value: usage.value?.totalCached ?? 0 },
]);
const hasUsage = computed<boolean>(() => tokenRows.value.some((r) => r.value > 0));

/** Кто исполнял: отчёт о токенах точнее подписи коммита, она — точнее ленты. */
const agentsWorked = computed<string[]>(() => {
  const names = new Set<string>();
  for (const a of usage.value?.byAgent ?? []) if (a.name) names.add(a.name);
  for (const c of commits.value) if (c.agent) names.add(c.agent);
  return [...names];
});

const slaDeadline = computed(() => record.value?.slaDeadlineAt || null);
const ticketSla = computed(() => record.value ? ticketDeadline(record.value, slaNow.value) : null);
const slaOverdue = computed(() => record.value?.objectTypeKey !== 'ticket'
  && !!slaDeadline.value && Date.parse(slaDeadline.value) < Date.now());

/** Юрлицо персоны: по нему делаем ссылку в поле «Организация». */
const companyId = computed<number | null>(() => {
  const raw = record.value?.counterpartyId;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
});

// ── виртуальный почтовый адрес записи ──
// typeKey берём из record.objectTypeKey (FullRecord = RecordRow & { objectTypeKey: string }).
const inboxAddress = computed<string | null>(() => {
  const rec = record.value;
  if (!rec) return null;
  return recordInboxAddress(rec.objectTypeKey, rec.id);
});

async function copyInboxAddress(): Promise<void> {
  const addr = inboxAddress.value;
  if (!addr) return;
  try {
    await navigator.clipboard.writeText(addr);
    toast.success(tr('Адрес скопирован'));
  } catch {
    toast.error(tr('Не удалось скопировать адрес'));
  }
}

/** «Все действия» без удалённых комментариев, на которые никто не ответил. */
const visibleActionsAll = computed<RecordAction[]>(() => {
  const shown = new Set(commentActions.value.map((a) => a.id));
  return (record.value?.actions ?? []).filter((a) => !isComment(a) || shown.has(a.id));
});
const visibleActions = computed<RecordAction[]>(() =>
  feedFilter.value === 'comments' ? commentActions.value : visibleActionsAll.value);

// ── разбор ленты для рендера ──
// Комментарии (type='comment') рендерим через CommentItem: отдельно закреплённые,
// остальные — тредами (верхний уровень + ответы). Прочие действия (системные,
// email, омниканал) показываем в общем потоке как раньше.
const commentActions = computed<RecordAction[]>(() =>
  visibleComments((record.value?.actions ?? []).filter(isComment)),
);
/** Цифра «Комментарии · N»: удалённые не считаются (жучок №116, п. 6). */
const commentCount = computed<number>(() => liveCommentCount(commentActions.value));

// Закреплённые комментарии (включая ответы) — отдельной секцией сверху.
const pinnedComments = computed<RecordAction[]>(() => commentActions.value.filter(isPinned));

/*
 * Треды из НЕзакреплённых комментариев (закреплённые показаны отдельно выше).
 *
 * Свежее сверху: лента росла вниз, и последнее — то, ради чего карточку и
 * открывают, — оказывалось в самом низу за прокруткой. Внутри треда ответы
 * остаются по порядку разговора: ответ ниже реплики, на которую отвечают.
 * Решение владельца продукта от 11.09.2026.
 */
const threads = computed(() =>
  buildThreads(commentActions.value.filter((a) => !isPinned(a))).reverse()
);

/** Следы объединения («присоединил запись #…») — и в режиме «Комментарии» (GitLab #90). */
const mergeNotes = computed<RecordAction[]>(() =>
  (record.value?.actions ?? []).filter(isMergeNote).reverse(),
);

// Не-комментарии в общем потоке (системные/email/звонки/прочее) — тем же
// порядком, что и комментарии: свежее сверху.
const otherActions = computed<RecordAction[]>(() =>
  (record.value?.actions ?? []).filter((a) => !isComment(a)).reverse(),
);

/**
 * Логин → имя для @упоминаний в ленте.
 *
 * В тексте комментария упоминание хранится логином — так его разбирает сервер.
 * Показывать логин человеку незачем: «@dev-bot проанализируй» понятно тому, кто
 * помнит логины, и загадка для остальных.
 */
const peopleByLogin = computed<ReadonlyMap<string, string>>(() => {
  const map = new Map<string, string>();
  for (const u of users.value) {
    const login = (u as { login?: string }).login;
    const name = (u as { name?: string }).name;
    if (login && name) map.set(login.toLowerCase(), name);
  }
  return map;
});

/**
 * Кто написал. Имя с сервера важнее справочника пользователей: у перенесённой
 * переписки автор не имеет учётки, и по authorId выходил владелец аккаунта —
 * вся история компании читалась как написанная одним человеком.
 */
function authorOf(action: RecordAction): string {
  return action.authorName?.trim() || authorName(action.authorId);
}

/** Подпись действия в ленте: клиент — по имени из сообщения, сотрудник — как раньше. */
function actionAuthor(action: RecordAction): string {
  return inboundSenderName(action) ?? authorOf(action);
}

/**
 * Человеческие имена статусов и полей для служебных строк ленты.
 *
 * Старые записи хранят в payload только числовой id статуса, новые — ещё и ключ;
 * ищем по обоим, иначе история сообщала бы «сменил статус» без самого статуса.
 */
const systemNaming = computed(() => ({
  status: (id: number | null, key: string | null): string | null => {
    const list = meta.value?.statuses ?? [];
    return list.find((s) => (id != null && s.id === id) || (key != null && s.key === key))?.name ?? null;
  },
  field: (key: string): string => (meta.value?.fields ?? []).find((f) => f.key === key)?.name ?? key,
}));

// ── загрузка ──
/**
 * Загрузка карточки.
 *
 * Раньше шесть запросов выполнялись друг за другом, и каждый ждал предыдущий.
 * Кроме самой записи ни один из них от других не зависит, поэтому они идут
 * разом: было шесть последовательных ожиданий, стало два.
 *
 * Номер записи сверяется после каждого ожидания: пока грузилась одна карточка,
 * человек мог открыть другую, и запоздавший ответ подменил бы её содержимое.
 */
/**
 * Какая запись сейчас показана в карточке.
 *
 * Раньше устаревшие ответы отсекались сравнением с props.recordId, и переход
 * внутри карточки — по ссылке на проект или на родителя — не срабатывал вовсе:
 * ответ приходил, но отбрасывался, потому что prop всё ещё указывал на прежнюю
 * запись. Сравниваем с тем, что карточка сама собиралась показать.
 */
const shownId = ref<number | null>(null);
/** Счётчик поколения открытой записи: отсекает поздние ответы мутаций (#671). */
const recordSessionGuard = createLatestGuard();
const fieldSaveGuards = new Map<string, LatestGuard>();

function fieldGuardFor(recordId: number, fieldKey: string): LatestGuard {
  const key = `${recordId}:${fieldKey}`;
  let guard = fieldSaveGuards.get(key);
  if (!guard) {
    guard = createLatestGuard();
    fieldSaveGuards.set(key, guard);
  }
  return guard;
}

function isActiveRecord(targetId: number, sessionTicket?: number): boolean {
  return shownId.value === targetId
    && record.value?.id === targetId
    && (sessionTicket === undefined || recordSessionGuard.isCurrent(sessionTicket));
}

async function loadRecord(id: number): Promise<void> {
  shownId.value = id;
  recordSessionGuard.begin();
  olderActionsGuard.invalidate();
  loadingOlder.value = false;
  loadError.value = null;
  try {
    /*
     * Всё, что зависит только от номера записи, спрашиваем сразу — вместе с
     * самой записью, а не после неё.
     *
     * Карточка собиралась двумя волнами: сначала запись, потом ещё шесть
     * запросов. На боевом это два полных круга до сервера, и «полная карточка»
     * открывалась три секунды, хотя сервер отвечает за десятые доли. От записи
     * зависит только метамодель (её ключ) и история контакта — они и остаются
     * во второй волне, а она чаще всего пустая: метамодель уже в памяти.
     */
    // Без самой записи карточки нет (её ошибка — в catch ниже); остальное
    // рисуем тем, что пришло, но говорим, чего нет: пустые кнопки, время и
    // история при обрыве связи читались как «ничего не было».
    const parts = partialLoad();
    const buttonsP = parts.part(api.recordButtons(id), [] as typeof buttons.value, tr('кнопки действий'));
    const timeP = parts.part(api.recordTime(id), null, tr('учёт времени'));
    const usageP = parts.part(api.recordTokens(id), null, tr('расход ИИ'));
    const usersP = users.value.length ? Promise.resolve(users.value) : parts.part(api.users(), [], tr('сотрудники'));
    const gitP = parts.part(api.recordGit(id), null, tr('разработка'));


    const rec = await api.record(id);
    if (shownId.value !== id) return;   // успели открыть другую запись — ответ устарел

    record.value = rec;
    // Вкладка называется записью, а не системой: см. tab-title.ts.
    setTabTitle(rec.title || `#${rec.id}`);
    pickFeedFilter();
    titleDraft.value = titleDraftOf(rec);
    addRecent({ id: rec.id, title: rec.title, typeKey: rec.objectTypeKey, typeName: rec.objectTypeName });

    const needMeta = !meta.value || meta.value.key !== rec.objectTypeKey;
    const needTransitions = transitionsTypeKey.value !== rec.objectTypeKey;
    const [nextMeta, nextTransitions, nextButtons, nextUsers, nextHistory, nextTime, nextUsage, nextGit] = await Promise.all([
      // Не загрузилась метамодель другого типа — без полей, а не с полями
      // прежнего: контрагент показывался с «Суммой сделки» и «Вероятностью»
      // (жучок №198).
      needMeta
        ? parts.part(api.objectType(rec.objectTypeKey), meta.value?.key === rec.objectTypeKey ? meta.value : null, tr('поля карточки'))
        : Promise.resolve(meta.value),
      needTransitions && typeof api.objectTypeTransitions === 'function'
        ? api.objectTypeTransitions(rec.objectTypeKey)
            .then((res) => (Array.isArray(res?.transitions) ? res.transitions : []))
            .catch(() => [])
        : Promise.resolve(needTransitions ? [] : statusTransitions.value),
      buttonsP,
      usersP,
      ['contact','counterparty'].includes(rec.objectTypeKey) ? parts.part(api.contactHistory(id), null, tr('история контакта')) : Promise.resolve(null),
      timeP,
      usageP,
      gitP,
    ]);
    if (shownId.value !== id) return;
    const partsMessage = parts.message();
    if (partsMessage) toast.error(partsMessage, { id: `record-parts-${id}` });
    usage.value = nextUsage;
    git.value = nextGit;

    meta.value = nextMeta ?? null;
    statusTransitions.value = nextTransitions;
    transitionsTypeKey.value = rec.objectTypeKey;
    buttons.value = nextButtons;
    users.value = nextUsers;
    history.value = nextHistory;
    timeSummary.value = nextTime;
  } catch (e) {
    // Запись могли удалить, а ссылка на неё осталась в письме или в чате.
    // Молча оставлять пустую область нельзя: человек упирается в белый экран
    // без выхода. Показываем причину и даём вернуться.
    if (shownId.value === id) loadError.value = (e as Error).message || tr('Запись не найдена');
    // Записи больше нет — вычёркиваем её из «Недавно просмотренных», иначе она
    // останется там навсегда и будет открывать экран «Запись не найдена».
    if (/не найдена|404/i.test((e as Error).message ?? '')) removeRecent(id);
    toast.error((e as Error).message);
  }
}

// ── догрузка более ранней ленты (карточки с тысячами комментариев) ──
const loadingOlder = ref(false);
const olderActionsGuard = createLatestGuard();
async function loadOlderActions(): Promise<void> {
  const rec = record.value;
  if (!rec || loadingOlder.value) return;
  const targetId = rec.id;
  const cursor = rec.actionsMeta?.oldestId;
  if (cursor == null) return;
  const ticket = olderActionsGuard.begin();
  loadingOlder.value = true;
  try {
    const page = await api.recordActions(targetId, cursor);
    if (!olderActionsGuard.isCurrent(ticket) || record.value?.id !== targetId || shownId.value !== targetId) return;
    const current = record.value;
    const existingIds = new Set(current.actions.map((a) => a.id));
    const seenOlder = new Set<number>();
    const older = (page.actions as RecordAction[]).filter((a) => {
      if (existingIds.has(a.id) || seenOlder.has(a.id)) return false;
      seenOlder.add(a.id);
      return true;
    });
    const total = current.actionsMeta?.total ?? older.length + current.actions.length;
    const loaded = Math.min(total, (current.actionsMeta?.loaded ?? current.actions.length) + older.length);
    record.value = {
      ...current,
      actions: [...older, ...current.actions],
      actionsMeta: {
        total,
        loaded,
        hasMore: page.hasMore,
        oldestId: page.oldestId ?? cursor,
      },
    };
  } catch (e) {
    if (olderActionsGuard.isCurrent(ticket) && record.value?.id === targetId && shownId.value === targetId) {
      toast.error((e as Error).message);
    }
  } finally {
    if (olderActionsGuard.isCurrent(ticket)) loadingOlder.value = false;
  }
}

watch(() => props.recordId, async (id, prevId) => {
  recordSessionGuard.begin();
  olderActionsGuard.invalidate();
  loadingOlder.value = false;
  if (prevId != null && id !== prevId) {
    notifyAndDiscardDraftFiles(prevId);
  }
  if (id == null) { shownId.value = null; record.value = null; return; }
  // Сбрасываем прежнюю запись сразу: иначе на экране полторы секунды висят
  // данные предыдущей карточки, и их принимают за данные открытой.
  record.value = null;
  history.value = null;
  talkFeed.value = null;
  timeSummary.value = null;
  buttons.value = [];
  await loadRecord(id);
}, { immediate: true });

/**
 * Счётчик правок, сделанных из карточки. «История», «Структура» и «Связи»
 * грузились один раз при открытии вкладки: созданная подзадача и смена статуса
 * появлялись в них только после переключения вкладок (жучок №124).
 */
const revision = ref(0);

/*
 * Прогресс проекта по задачам (GitLab #29; с 21.10.2026 — единственный, ручное
 * поле выведено из употребления): перечитываем при открытии проекта и после
 * правок из карточки — закрытая подзадача меняет долю сразу.
 */
const projectProgress = ref<ProjectProgress | null>(null);
watch(() => [record.value?.id, record.value?.objectTypeKey, revision.value] as const, async ([id, typeKey], prev) => {
  if (id !== prev?.[0]) projectProgress.value = null;
  if (id == null || typeKey !== 'project') return;
  try {
    const next = await api.projectProgress(id);
    if (record.value?.id === id) projectProgress.value = next;
  } catch {
    // Не посчитали — прочерк (projectProgressLabel), а не выдуманный 0 %.
    if (record.value?.id === id) projectProgress.value = null;
  }
});


/**
 * Применить запись из ответа мутации.
 *
 * Сервер на изменение отвечает той же карточкой целиком (updateRecord, setStatus
 * и остальные заканчиваются на getRecord), поэтому перезапрашивать её ещё раз
 * незачем: это был второй круг из шести запросов после каждой мелкой правки —
 * поставил галочку в чек-листе, а карточка перезагрузилась вся.
 */
function applyRecord(next: unknown): boolean {
  const rec = next as FullRecord | null;
  if (!rec || typeof rec !== 'object' || !('id' in rec)) return false;
  if (shownId.value !== rec.id || record.value?.id !== rec.id) {
    // Поздний ответ мутации по уже закрытой/переключённой записи (#671):
    // список записей обновим, но открытую карточку чужой записью не затираем.
    emit('updated');
    return false;
  }
  const prev = record.value;
  record.value = rec;
  titleDraft.value = titleDraftOf(rec);
  revision.value++;
  if (buttonsDependOnChange(prev, rec)) void refreshButtons(rec.id);
  emit('updated');
  return true;
}

/*
 * Кнопки «Действия» зависят от записи: условия показа смотрят на статус,
 * название и поля (GET /records/:id/buttons). Список брался один раз при
 * открытии: после «В работу» кнопка «В работу» оставалась, после «Завершить» —
 * «Завершить | В работу», до F5 (жучки №188 и №116, п. 3).
 */
function buttonsDependOnChange(prev: FullRecord | null, next: FullRecord): boolean {
  if (!prev || prev.id !== next.id) return true;
  return prev.statusKey !== next.statusKey || prev.title !== next.title
    || JSON.stringify(prev.data ?? null) !== JSON.stringify(next.data ?? null);
}

let buttonsSeq = 0;
async function refreshButtons(id: number): Promise<void> {
  const seq = ++buttonsSeq;
  try {
    const next = await api.recordButtons(id);
    if (seq === buttonsSeq && shownId.value === id && record.value?.id === id) buttons.value = next;
  } catch {
    // Прежние кнопки остаются: сервер всё равно проверит переход при нажатии.
  }
}

async function reload(): Promise<void> {
  if (record.value) {
    const id = record.value.id;
    await Promise.all([loadRecord(id), loadChildren(id)]);
    revision.value++;
  }
  emit('updated');
}

// Открыть другую запись из графа структуры — переключаем карточку на неё
// (дочерние вкладки, завязанные на record.id, перезагрузятся). Карточка
// остаётся открытой. Адрес должен вести на открытую запись: иначе обновление
// страницы вернёт прежнюю, а ссылка «поделиться» укажет не туда, — поэтому
// наверх сообщаем ДО загрузки, а не после (жучок №212, switchCardTo).
async function openFromGraph(id: number): Promise<void> {
  if (!record.value || id === record.value.id) return;
  if (hasUnsavedPageChanges() && !(await confirmLeavePageEditor())) return;
  if (!record.value || id === record.value.id) return;
  notifyAndDiscardDraftFiles(record.value.id);
  await switchTo(id);
}

/** Переключить карточку на запись id: адрес — сразу, данные — следом. */
function switchTo(id: number): Promise<void> {
  return switchCardTo(id, {
    notify: (rid) => emit('open-record', rid),
    settle: () => nextTick(),
    switchedByParent: () => props.recordId === id || shownId.value === id,
    load: loadRecord,
  });
}

// ── шапка: заголовок, статус, кнопки записи ──
/*
 * У контакта с именем-заглушкой из мессенджера («🧟», «.») поле названия
 * пустое и просит ФИО: заглушку не выдаём за имя (жучок №199). Пустое поле
 * не сохраняется — заглушка остаётся, пока человек не впишет имя.
 */
function titleDraftOf(rec: { objectTypeKey: string; title: string | null }): string {
  return rec.objectTypeKey === 'contact' && isPlaceholderName(rec.title) ? '' : (rec.title ?? '');
}
const titlePlaceholder = computed(() =>
  record.value?.objectTypeKey === 'contact' && isPlaceholderName(record.value.title)
    ? tr('Имя не указано — впишите ФИО')
    : tr('Название записи'));

async function saveTitle(): Promise<void> {
  const t = titleDraft.value.trim();
  if (!mayEdit.value || !record.value || t === record.value.title) return;
  if (!t && titleDraftOf(record.value) === '') return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const updated = await api.updateRecord(targetId, { title: t });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    if (applyRecord(updated)) showInlineSaved();
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

const beginTransition = useTaskTransition((id) => record.value?.id === id && shownId.value === id);
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const recordReturnBanner = computed<{ label: string; note: string | null } | null>(() => {
  const data = record.value?.data as Record<string, unknown> | undefined;
  const raw = typeof data?.lastReturnReason === 'string' ? data.lastReturnReason : '';
  if (!isTask.value || !isTaskReturnReason(raw)) return null;
  const note = typeof data?.lastReturnNote === 'string' && data.lastReturnNote.trim()
    ? data.lastReturnNote.trim()
    : null;
  return { label: taskReturnReasonLabel(raw), note };
});
/**
 * Завершение задачи с открытым блокером — тем же вопросом, что на доске
 * «Разработки»: раньше общая карточка закрывала такую задачу молча.
 */
async function confirmOpenBlocker(key: string): Promise<boolean> {
  const rec = record.value;
  if (!rec || rec.objectTypeKey !== 'task') return true;
  if (!isCompletingStatus((meta.value?.statuses ?? []).find((st) => st.key === key))) return true;
  return confirmBlockedClose(blockerDialog.value, rec.id);
}
async function runButton(b: ButtonRow): Promise<void> {
  if (!record.value) return;
  const id = record.value.id;
  const transition = beginTransition(id);
  try {
    const next = await runTransition(transition, b.targetStatusKey, (closeChildren, comment, returnAnswer) =>
      api.runButton(id, b.id, {
        ...(closeChildren ? { closeChildren } : {}),
        ...(comment ? { comment } : {}),
        ...(returnAnswer ?? {}),
      }));
    if (!next) return;
    applyRecord(next);
    if (isTask.value) void loadChildren(id);
    toast.success(tr('Кнопка «{v0}» выполнена', { v0: b.label }));
  } catch (e) {
    if (!transition.current()) return;
    toast.error((e as Error).message);
    // Успешные шаги кнопки могли уже изменить карточку.
    await reload();
  }
}

/**
 * Закрытие сделки или договора с неоплаченными счетами — только осознанно.
 * Деньги считает документооборот; не ответил (нет доступа, сеть) — не мешаем
 * смене статуса: предупреждение полезно, но не должно блокировать работу.
 */
async function confirmCloseWithDebt(key: string): Promise<boolean> {
  const kind = record.value?.objectTypeKey;
  if (!record.value || (kind !== 'deal' && kind !== 'contract') || !isFinalStatusKey(key)) return true;
  const detail = await workflowApi.detail(record.value.id).catch(() => null);
  const warning = detail ? closeDebtWarning(detail.record) : null;
  return !warning || (await confirmAction(warning, CLOSE_WITH_DEBT_HELP));
}

/**
 * Смена статуса. У перехода может стоять флаг «требуется комментарий» — тогда
 * сервер отвечает отказом, а ввести комментарий было негде, и переход
 * оказывался заблокирован из интерфейса. Спрашиваем и повторяем.
 */
async function runTransition<T>(
  transition: ReturnType<typeof beginTransition>,
  key: string | null,
  send: (closeChildren?: boolean, comment?: string, returnAnswer?: ReturnReasonAnswer) => Promise<T>,
): Promise<T | undefined> {
  if (key && (!(await confirmCloseWithDebt(key)) || !transition.current()
    || !(await confirmOpenBlocker(key)) || !transition.current() || !(await confirmOpenChildren(key)))) return;
  let comment: string | undefined;
  let returnAnswer: ReturnReasonAnswer | undefined;
  return transition.run(async (closeChildren) => {
    const attempt = async (): Promise<T | undefined> => {
      try {
        return await send(closeChildren, comment, returnAnswer);
      } catch (e) {
        if (isReturnReasonRequiredError(e) && !returnAnswer && transition.current()) {
          const picked = await returnReasonDialog.value?.ask();
          if (!transition.current() || !picked) return;
          returnAnswer = picked;
          return attempt();
        }
        if (!key || !transition.current() || comment || !/требуется комментарий/i.test((e as Error).message)) throw e;
        const text = await openPromptDialog({
          title: tr('Комментарий к переходу'),
          message: tr('Этот переход требует комментарий. Он будет записан в ленту.'),
          placeholder: tr('Введите комментарий…'),
          multiline: true,
          required: true,
          confirmLabel: tr('Перевести'),
        });
        if (!transition.current()) return;
        if (!text?.trim()) { toast.error(tr('Переход отменён: комментарий обязателен')); return; }
        comment = text.trim();
        return attempt();
      }
    };
    return attempt();
  }, askToCloseChildren);
}

const statusTransitions = ref<ObjectTypeTransition[]>([]);
const transitionsTypeKey = ref<string | null>(null);

function statusTransitionCheck(targetKey: string) {
  const rec = record.value;
  if (!rec || rec.statusKey === targetKey) return { allowed: true, requireComment: false } as const;
  return checkStatusTransition(statusTransitions.value, rec.statusKey, targetKey);
}

async function changeStatus(key: unknown, finish = false): Promise<void> {
  if (typeof key !== 'string' || !record.value || key === record.value.statusKey) return;
  const trCheck = statusTransitionCheck(key);
  if (!trCheck.allowed) {
    const fromLabel = record.value.statusName
      ?? (meta.value?.statuses ?? []).find((s) => s.key === record.value?.statusKey)?.name
      ?? record.value.statusKey
      ?? '—';
    const toLabel = (meta.value?.statuses ?? []).find((s) => s.key === key)?.name ?? key;
    toast.error(forbiddenTransitionMessage(fromLabel, toLabel, trCheck.reason));
    return;
  }
  const id = record.value.id;
  const transition = beginTransition(id);
  try {
    const next = await runTransition(transition, key, (closeChildren, comment, returnAnswer) =>
      api.setStatus(id, key, comment, returnAnswer ? { closeChildren, ...returnAnswer } : { closeChildren }));
    if (!next) return;
    if (finish) {
      toast.success(tr('Статус: {v0}', { v0: next.statusName ?? key }));
      await reload();
    } else {
      applyRecord(next);
      if (isTask.value && isFinalStatusKey(key)) void loadChildren(id);
      toast.success(tr('Статус обновлён'));
    }
  } catch (e) { toast.error(e instanceof Error ? e.message : tr('Не удалось изменить статус')); }
}

// ── Move-It = Change-It: сменить тип записи ──
const allTypes = ref<{ key: string; name: string }[]>([]);
const showMove = ref(false);
async function openMove(): Promise<void> {
  if (!allTypes.value.length) {
    try { allTypes.value = await api.objectTypes(); } catch (e) { toast.error((e as Error).message); return; }
  }
  showMove.value = !showMove.value;
}
async function moveType(targetKey: unknown): Promise<void> {
  if (typeof targetKey !== 'string' || !targetKey || !record.value || targetKey === record.value.objectTypeKey) return;
  const t = allTypes.value.find((x) => x.key === targetKey);
  if (!(await confirmAction(tr('Переместить запись в тип «{v0}»? Статус сопоставится по ключу, calc-поля пересчитаются.', { v0: t?.name ?? targetKey }), {'effect': tr('У записи изменится тип, статус сопоставится, вычисляемые поля пересчитаются.'), 'scope': tr('Выбранная запись и доступные в новом типе поля и действия.'), 'undo': tr('Тип можно сменить обратно; проверьте значения полей и статус вручную.')}))) return;
  try {
    await api.moveRecord(record.value.id, targetKey);
    showMove.value = false;
    await reload();
    toast.success(tr('Запись перемещена'));
    emit('updated');
  } catch (e) { toast.error((e as Error).message); }
}

/*
 * Удаление записи — по праву удаления типа (record.canDelete с сервера).
 *
 * Было (жучки №163, №172): кнопку «Удалить» видели owner и admin, а сервер
 * проверял право удаления типа — у admin без него «Удалить» падало с
 * «Недостаточно прав на удаление записи». Решение владельца 18.10.2026: «можно
 * поставить на удаление, удалить нельзя». Без права — «Поставить на удаление»:
 * запись помечается, удаляет её тот, у кого право есть (фильтр «На удаление»).
 */
const canDelete = computed(() => record.value?.canDelete === true);
/*
 * Права смотрящего на запись (жучок №228): их считает сервер (rights). Чего
 * нельзя — того карточка не показывает, а над карточкой объясняет почему;
 * раньше наблюдатель видел все кнопки и получал «только чтение» тостом.
 * Без rights (старый ответ) — прежнее поведение: решает сервер при нажатии.
 */
const rights = computed(() => record.value?.rights ?? null);
const mayChange = computed(() => rights.value?.changeStatus !== false);
const mayEdit = computed(() => rights.value?.edit !== false);
const mayComment = computed(() => rights.value?.comment !== false);
/** Подзадача пишет в ленту родителя — наблюдателю и постороннему кнопки нет (GitLab #129). */
const mayAddChild = computed(() => rights.value?.addChild !== false);
const mayAddMembers = computed(() => rights.value?.addMembers !== false);
/** Снять человека: себя — всегда, других — постановщик или администратор. */
function mayRemoveMember(userId: number): boolean {
  if (rights.value?.removeOthers !== false) return true;
  return userId === currentUser.value?.id && rights.value?.comment !== false;
}
const readOnlyReason = computed(() => rights.value?.readOnlyReason ?? null);
/** Пометку ставит и снимает тот, кто правит запись; права проверяет сервер. */
const canMarkDeletion = computed(() =>
  rights.value ? rights.value.requestDelete : currentUser.value?.isStaff !== false);
const deleteRequested = computed(() => Boolean(record.value?.deleteRequestedAt));
const deleteRequestLabel = computed(() => {
  const r = record.value;
  if (!r?.deleteRequestedAt) return '';
  const who = r.deleteRequestedByName ? `${r.deleteRequestedByName}, ` : '';
  return `${who}${formatDateTime(r.deleteRequestedAt)}`;
});
const markingDeletion = ref(false);
/*
 * «Затронет» — с тем, что ссылается на запись (GitLab #103): у контрагента —
 * сделки и контакты, у родителя — подзадачи. Было «Только эта запись» для всех.
 */
async function deletionScope(id: number): Promise<string> {
  try { return dependentsScope(await api.recordDependents(id), false); }
  catch { return dependentsScope(null, true); }
}
async function toggleDeletionRequest(on: boolean): Promise<void> {
  const rec = record.value;
  if (!rec || markingDeletion.value) return;
  const targetId = rec.id;
  const sessionTicket = recordSessionGuard.peek();
  markingDeletion.value = true;
  const scope = on ? await deletionScope(targetId) : '';
  markingDeletion.value = false;
  if (!isActiveRecord(targetId, sessionTicket)) return;
  if (on && !(await confirmAction(tr('Поставить «{v0}» на удаление?', { v0: rec.title || `#${rec.id}` }), {
    effect: tr('Запись получит пометку «На удаление» и исчезнет из рабочих списков, воронки, отчётов и напоминаний. Она останется доступна по прямой ссылке и в фильтре «На удаление», пока её не удалит тот, у кого есть право удаления.'),
    scope,
    undo: tr('Пометку можно снять кнопкой «Снять пометку».'),
  }, { destructive: true, confirmLabel: tr('Поставить на удаление') }))) return;
  if (!isActiveRecord(targetId, sessionTicket)) return;
  markingDeletion.value = true;
  try {
    const updated = await (on ? api.requestDeletion(targetId) : api.cancelDeletionRequest(targetId));
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    toast.success(on ? tr('Запись поставлена на удаление') : tr('Пометка «На удаление» снята'));
    emit('updated');
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
  finally { markingDeletion.value = false; }
}
const deleting = ref(false);
async function deleteRecord(): Promise<void> {
  if (!record.value || deleting.value) return;
  // Запись фиксируем до запроса связей: пока он идёт, карточку могут
  // переключить на другую — спросили бы про одну, а удалили бы другую.
  const rec = record.value;
  const title = rec.title || `#${rec.id}`;
  deleting.value = true;
  const scope = await deletionScope(rec.id);
  deleting.value = false;
  if (record.value?.id !== rec.id || !(await confirmAction(tr('Удалить запись «{v0}»?', { v0: title }), {
    ...RECORD_DELETE_HELP,
    effect: tr('Запись исчезнет из рабочих списков и досок и попадёт в Корзину. Подзадачи вместе с ней не удаляются.'),
    scope,
  }, { destructive: true, confirmLabel: tr('Удалить') }))) return;
  deleting.value = true;
  try {
    await api.deleteRecord(rec.id);
    markRecordPresenceDeleted(rec.id);
    emit('close');
    emit('updated');
    toast.success(tr('Запись удалена'));
  } catch (e) {
    // 403 (нет прав) / 404 (не видна) приходят как Error с текстом сервера.
    toast.error((e as Error).message);
  } finally {
    deleting.value = false;
  }
}

// ── дублирование записи (бэк гейтит can-create; member без прав → 403) ──
// После создания копии переключаем карточку на неё in-place (как openFromGraph)
// и переводим на неё адрес: было — на экране «Запись #60735», а в адресной
// строке /record/60730, и обновление страницы или ссылка открывали оригинал —
// легко начать править не ту запись (жучок №162).
const cloning = ref(false);
async function cloneRecord(): Promise<void> {
  if (!record.value || cloning.value) return;
  cloning.value = true;
  try {
    const copy = await api.cloneRecord(record.value.id);
    toast.success(tr('Создана копия #{v0}', { v0: copy.id }));
    emit('updated');
    await switchTo(copy.id);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    cloning.value = false;
  }
}

// ── поля (инлайн-правка) ──
function fieldValue(key: string): unknown {
  return (record.value?.data as Record<string, unknown> | undefined)?.[key];
}

/*
 * Поля сохраняются сразу, при выходе из поля. В режиме «Редактировать» об этом
 * нигде не говорилось и не было ни «Сохранить», ни «Отмена» (жучок №87):
 * сверху вкладки — пояснение, «Отменить последнее» и «Готово».
 */
const lastFieldChange = ref<{ field: FieldRow; prev: unknown } | null>(null);
/** Ошибки валидации / сервера у полей вкладки «Детали»: видны рядом с полем, а не только во всплывающем тосте (GitLab #100). */
const fieldErrors = ref<Record<string, string>>({});

function setFieldError(key: string, message: string): void {
  fieldErrors.value = { ...fieldErrors.value, [key]: message };
}

function clearFieldError(key: string): void {
  const pair = DATE_RANGE_FIELDS.find(([startKey, endKey]) => key === startKey || key === endKey);
  const keysToClear = pair ? [pair[0], pair[1]] : [key];
  if (!keysToClear.some((k) => k in fieldErrors.value)) return;
  const next = { ...fieldErrors.value };
  for (const k of keysToClear) delete next[k];
  fieldErrors.value = next;
}

const inlineSavedVisible = ref(false);
let inlineSavedTimer: ReturnType<typeof setTimeout> | null = null;
function clearInlineSaved(): void {
  if (inlineSavedTimer) { clearTimeout(inlineSavedTimer); inlineSavedTimer = null; }
  inlineSavedVisible.value = false;
}
function showInlineSaved(): void {
  inlineSavedVisible.value = true;
  if (inlineSavedTimer) clearTimeout(inlineSavedTimer);
  inlineSavedTimer = setTimeout(() => {
    inlineSavedVisible.value = false;
    inlineSavedTimer = null;
  }, 2000);
}

/*
 * input — поле ввода, из которого пришло значение. При отказе (границы, ошибка
 * периода дат, ошибка сервера) возвращаем в него сохранённое значение и
 * показываем ошибку прямо под полем + тостом, чтобы откат никогда не был
 * молчаливым (жучок №205, GitLab #100).
 */
function isFieldPermissionReadOnly(key: string): boolean {
  return record.value?.readOnlyFieldKeys?.includes(key) ?? false;
}
function isFieldReadOnly(key: string): boolean {
  return !mayEdit.value || isFieldPermissionReadOnly(key);
}

async function saveField(f: FieldRow, raw: unknown, input?: HTMLInputElement | HTMLTextAreaElement): Promise<void> {
  if (!record.value || isFieldReadOnly(f.key)) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  const value = coerceFieldValue(f, raw);
  const prev = fieldValue(f.key);
  const numeric = f.type === 'number' || f.type === 'money';
  const dateField = f.type === 'date' || f.type === 'datetime';
  const restoreInput = (): void => {
    if (!input) return;
    if (numeric) input.value = numberInputValue(prev);
    else if (dateField) input.value = toDateInput(typeof prev === 'string' ? prev : null);
    else input.value = prev == null ? '' : String(prev);
  };
  const boundsError = numberBoundsError(f, value);
  if (boundsError) {
    setFieldError(f.key, boundsError);
    toast.error(boundsError);
    restoreInput();
    return;
  }
  const touchesDateRange = DATE_RANGE_FIELDS.some(([startKey, endKey]) => f.key === startKey || f.key === endKey);
  if (touchesDateRange) {
    const rangeProblem = dateRangeProblem(
      meta.value?.fields ?? [],
      { ...(record.value.data ?? {}), [f.key]: value },
    );
    if (rangeProblem) {
      setFieldError(f.key, rangeProblem.message);
      toast.error(rangeProblem.message);
      restoreInput();
      return;
    }
  }
  const fieldGuard = fieldGuardFor(targetId, f.key);
  const saveTicket = fieldGuard.begin();
  try {
    const updated = await api.updateRecord(targetId, { data: { [f.key]: value } });
    if (!fieldGuard.isCurrent(saveTicket) || !isActiveRecord(targetId, sessionTicket)) {
      emit('updated');
      return;
    }
    if (!applyRecord(updated)) return;
    clearFieldError(f.key);
    lastFieldChange.value = { field: f, prev: prev ?? null };
    showInlineSaved();
  } catch (e) {
    if (!fieldGuard.isCurrent(saveTicket) || !isActiveRecord(targetId, sessionTicket)) return;
    const message = (e as Error).message || tr('Поле «{v0}» не сохранено', { v0: f.name });
    setFieldError(f.key, message);
    toast.error(message);
    restoreInput();
  }
}
async function undoLastFieldChange(): Promise<void> {
  const change = lastFieldChange.value;
  if (!record.value || !change) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  const fieldGuard = fieldGuardFor(targetId, change.field.key);
  const saveTicket = fieldGuard.begin();
  try {
    const updated = await api.updateRecord(targetId, { data: { [change.field.key]: change.prev } });
    if (!fieldGuard.isCurrent(saveTicket) || !isActiveRecord(targetId, sessionTicket)) {
      emit('updated');
      return;
    }
    if (!applyRecord(updated)) return;
    clearFieldError(change.field.key);
    lastFieldChange.value = null;
    toast.success(tr('Поле «{v0}» возвращено', { v0: change.field.name }));
  } catch (e) {
    if (fieldGuard.isCurrent(saveTicket) && isActiveRecord(targetId, sessionTicket)) {
      toast.error((e as Error).message);
    }
  }
}
watch(() => record.value?.id, () => {
  lastFieldChange.value = null;
  fieldErrors.value = {};
  clearInlineSaved();
});

function onFieldInputChange(f: FieldRow, e: Event): void {
  const input = e.target as HTMLInputElement | HTMLTextAreaElement;
  void saveField(f, input.value, input);
}
function onFieldDateChange(f: FieldRow, e: Event): void {
  const input = e.target as HTMLInputElement;
  const raw = input.value.trim();
  // При ручном вводе года Chrome шлёт change с промежуточными значениями
  // («0002-12-31», «0026-12-31») и пустой строкой при стирании сегмента (GitLab #100).
  // Сохраняем только полную валидную дату 1900–2100; очистку подтверждаем на blur.
  if (!raw || !isValidDateInput(raw)) return;
  const prev = fieldValue(f.key);
  const prevStr = toDateInput(typeof prev === 'string' ? prev : null);
  if (raw === prevStr) return;
  void saveField(f, dateFieldInputValue(f.type, raw), input);
}
function onFieldDateBlur(f: FieldRow, e: Event): void {
  const input = e.target as HTMLInputElement;
  const raw = input.value.trim();
  const prev = fieldValue(f.key);
  const prevStr = toDateInput(typeof prev === 'string' ? prev : null);
  if (!raw) {
    if (input.validity?.badInput) {
      input.value = prevStr;
      return;
    }
    if (prevStr !== '') void saveField(f, null, input);
    return;
  }
  if (!isValidDateInput(raw)) {
    input.value = prevStr;
    return;
  }
  if (raw !== prevStr) {
    void saveField(f, dateFieldInputValue(f.type, raw), input);
  }
}
function onFieldCheckbox(f: FieldRow, v: boolean | 'indeterminate'): void {
  void saveField(f, v === true);
}
function onFieldSelect(f: FieldRow, v: unknown): void {
  void saveField(f, v);
}

// ── calc-поля (read-only) ──
// Значение вычисляется бэком и хранится в record.data; здесь только показываем.
function calcDisplay(f: FieldRow): string {
  const output = typeof f.options?.output === 'string' ? (f.options.output as string) : undefined;
  return formatCalc(fieldValue(f.key), output);
}

// Краткое read-only значение поля для сводки под лентой (Planfix-стиль главной карточки).
function fieldText(f: FieldRow): string {
  if (f.type === 'calc') return calcDisplay(f);
  const v = fieldValue(f.key);
  if (v === null || v === undefined || v === '') return '—';
  if (f.type === 'employee') return employeeName(f) ?? String(v);
  if (REF_FIELD_TYPES[f.type] && typeof v === 'number') return `#${v}`;
  if (f.type === 'checkbox') return v ? tr('Да') : tr('Нет');
  if (Array.isArray(v)) return v.length ? v.map((x) => String(x)).join(', ') : '—';
  /*
   * Деньги и числа — теми же разрядами, что в списке.
   *
   * Шапка карточки печатала сумму договора как есть: «1500000» против
   * «1 500 000 ₽» в списке. Одно и то же значение выглядело двумя разными
   * числами на соседних экранах.
   */
  const n = f.type === 'money' || f.type === 'number' ? decimalOrNull(v) : null;
  if (f.type === 'money' && n !== null) return formatMoneyFieldValue(n, f.options);
  if (f.type === 'number' && n !== null) return n.toLocaleString(intlLocale());
  /*
   * Даты — по-человечески, а не сырой ISO.
   *
   * «Ожидаемое закрытие» показывалось как «2026-09-30T00:00:00.000Z»: строку из
   * базы печатали как есть. Читать её человеку неудобно, а часовой пояс в конце
   * ещё и вводит в заблуждение.
   */
  if (f.type === 'date' || f.type === 'datetime') {
    const d = new Date(String(v));
    if (!Number.isNaN(d.getTime())) {
      return f.type === 'date' ? formatDate(d.toISOString()) : formatDateTime(d.toISOString());
    }
  }
  return String(v);
}

/** Поля-ссылки на запись и тип записей, среди которых их выбирают. */
const REF_FIELD_TYPES: Readonly<Record<string, string>> = { contact: 'contact', task: 'task', project: 'project' };

/** Номер записи в поле-ссылке; всё прочее (текст из импорта) — как пусто. */
function refValue(f: FieldRow): number | null {
  const v = fieldValue(f.key);
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null;
}

/**
 * Имя сотрудника в поле типа «Сотрудник». Значение — id учётки; строку,
 * оставшуюся от импорта, показываем как есть, чтобы её было видно и можно
 * было заменить выбором.
 */
function employeeName(f: FieldRow): string | null {
  const v = fieldValue(f.key);
  if (v == null || v === '') return null;
  if (typeof v !== 'number') return String(v);
  const person = users.value.find((u) => u.id === v);
  return person ? personLabel(person) : tr('Сотрудник #{v0}', { v0: v });
}

/*
 * Реквизиты юрлица в типе «Контакт» остались от Planfix: у 3 250 контактов
 * ИНН не заполнен ни разу, а карточка человека показывала пустые ИНН, КПП,
 * БИК, банк (жучок №84). У контакта такие поля видны, только если заполнены;
 * реквизиты живут в карточке его организации.
 */
const CONTACT_LEGAL_KEYS = new Set(['inn', 'kpp', 'ogrn', 'legal_name', 'legal_address', 'ceo', 'party_status',
  'bank_bik', 'bank_name', 'bank_account', 'bank_corr']);
function hiddenEmptyLegal(f: FieldRow): boolean {
  if (record.value?.objectTypeKey !== 'contact' || !CONTACT_LEGAL_KEYS.has(f.key)) return false;
  const v = fieldValue(f.key);
  return v == null || v === '';
}
/**
 * Поля карточки без пустых реквизитов юрлица у контакта и без пустых скрытых
 * полей типа: «Приоритет(спр)» и «Важность» рядом с настоящим «Приоритетом»
 * сбивали с толку (жучок №113, field-visibility.ts).
 */
const cardFields = computed<FieldRow[]>(() =>
  (meta.value?.fields ?? []).filter((f) => !hiddenEmptyLegal(f) && shownInCard(f, fieldValue(f.key))
    // Бывший ручной «Прогресс, %»: его место занимает расчёт по задачам, даже
    // если описание типа пришло без пометки retired (0212 ещё не применена).
    && !isProjectProgressField(record.value?.objectTypeKey, f.key)));
/** Ключи полей-дат — история показывает их значения днём, без времени (GitLab #101). */
const dateFieldKeys = computed(() => (meta.value?.fields ?? []).filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => f.key));

// Поля для сводки под лентой: все кастомные, кроме составных (их показываем в «Деталях»)
// и дат-двойников системных «Старт/Срок», когда они пусты или совпадают (жучки №153, №154).
const summaryFields = computed<FieldRow[]>(() =>
  cardFields.value.filter((f) => !isCompositeType(f.type) && !(record.value && isRedundantDateTwin(f, record.value))),
);

/**
 * У контакта из мессенджера имя бывает одним символом или эмодзи («🧟», «~»):
 * карточка показывала только его (жучок №84). Тогда под именем — телефон или
 * почта, по ним человека и узнают.
 */
const contactIdentity = computed<string>(() => {
  const r = record.value;
  if (r?.objectTypeKey !== 'contact' || !isPlaceholderName(r.title)) return '';
  const nick = (r.title ?? '').trim();
  const reach = contactReach(r.data as Record<string, unknown> | null);
  return [nick ? tr('ник в мессенджере «{v0}»', { v0: nick }) : '', reach].filter(Boolean).join(' · ') || tr('имя не указано');
});

// ── composite-поля (адрес/валюта/телефон/email/ФИО) ──
// Локальные черновики составных полей на время последовательной очереди PATCH (#670):
// быстрый ввод двух подполей подряд сливается поверх актуального черновика, а не
// устаревшего record.data, и отправляется по очереди без затирания первого подполя.
const compositeDrafts = ref<Readonly<Record<string, Record<string, unknown>>>>({});
const compositeQueue = createCompositeSaveQueue({
  save: (recordId, fieldKey, value) => api.updateRecord(recordId, { data: { [fieldKey]: value } }),
  onDraftChange: (key, draft) => {
    if (draft) {
      compositeDrafts.value = { ...compositeDrafts.value, [key]: draft };
    } else if (key in compositeDrafts.value) {
      const next = { ...compositeDrafts.value };
      delete next[key];
      compositeDrafts.value = next;
    }
  },
  onSettled: (recordId, _fieldKey, updated) => {
    if (isActiveRecord(recordId) && applyRecord(updated)) showInlineSaved();
    else emit('updated');
  },
  onError: (recordId, _fieldKey, error) => {
    if (isActiveRecord(recordId)) {
      clearInlineSaved();
      toast.error((error as Error).message);
    }
  },
});

// Текущее значение составного поля как объект подполей (черновик очереди или сохранённое).
function compositeValue(f: FieldRow): Record<string, unknown> {
  const rec = record.value;
  if (rec) {
    const draft = compositeDrafts.value[compositeDraftKey(rec.id, f.key)];
    if (draft) return draft;
  }
  const v = fieldValue(f.key);
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  return emptyCompositeValue(f.type, f.options) as Record<string, unknown>;
}

function compositeSubValue(f: FieldRow, sub: CompositeSubfieldUi): string {
  const raw = compositeValue(f)[sub.key];
  if (raw == null) return '';
  return typeof raw === 'number' ? String(raw) : String(raw);
}

// Сохранение одного подполя: иммутабельно сливаем в черновик и ставим в очередь PATCH.
async function saveCompositeSub(f: FieldRow, sub: CompositeSubfieldUi, raw: string): Promise<void> {
  const rec = record.value;
  if (!rec || isFieldReadOnly(f.key)) return;
  const trimmed = raw.trim();
  const parsed = sub.kind === 'number'
    ? (trimmed === '' ? undefined : Number(trimmed))
    : (trimmed === '' ? undefined : trimmed);
  await compositeQueue.enqueue(rec.id, f.key, compositeValue(f), { [sub.key]: parsed });
}

function onCompositeSubChange(f: FieldRow, sub: CompositeSubfieldUi, e: Event): void {
  void saveCompositeSub(f, sub, (e.target as HTMLInputElement).value);
}

// ── даты (правая панель) ──
async function saveDue(v: string, input?: HTMLInputElement): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  const prev = toDateInput(record.value.dueAt);
  try {
    const updated = await api.updateRecord(targetId, { dueAt: dateOnlyInputValue(v) });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    if (applyRecord(updated)) showInlineSaved();
  } catch (e) {
    if (!isActiveRecord(targetId, sessionTicket)) return;
    toast.error((e as Error).message);
    if (input) input.value = prev;
  }
}
async function saveStart(v: string, input?: HTMLInputElement): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  const prev = toDateInput(record.value.startAt);
  try {
    const updated = await api.updateRecord(targetId, { startAt: dateOnlyInputValue(v) });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    if (applyRecord(updated)) showInlineSaved();
  } catch (e) {
    if (!isActiveRecord(targetId, sessionTicket)) return;
    toast.error((e as Error).message);
    if (input) input.value = prev;
  }
}
function onRecordDateChange(kind: 'due' | 'start', e: Event): void {
  if (!record.value) return;
  const input = e.target as HTMLInputElement;
  const raw = input.value.trim();
  if (!raw || !isValidDateInput(raw)) return;
  const prev = toDateInput(kind === 'due' ? record.value.dueAt : record.value.startAt);
  if (raw === prev) return;
  void (kind === 'due' ? saveDue(raw, input) : saveStart(raw, input));
}
function onRecordDateBlur(kind: 'due' | 'start', e: Event): void {
  if (!record.value) return;
  const input = e.target as HTMLInputElement;
  const raw = input.value.trim();
  const prev = toDateInput(kind === 'due' ? record.value.dueAt : record.value.startAt);
  if (!raw) {
    if (input.validity?.badInput) {
      input.value = prev;
      return;
    }
    if (prev !== '') void (kind === 'due' ? saveDue('', input) : saveStart('', input));
    return;
  }
  if (!isValidDateInput(raw)) {
    input.value = prev;
    return;
  }
  if (raw !== prev) {
    void (kind === 'due' ? saveDue(raw, input) : saveStart(raw, input));
  }
}

// ── напоминание по времени (record.data.reminderAt) ──
// Время хранится в data.reminderAt (ISO). Поле фронта — datetime-local в локальном
// времени. При изменении сбрасываем reminderFiredAt в null, чтобы новое время сработало.
const reminderInput = computed<string>(() => {
  const iso = (record.value?.data as Record<string, unknown> | undefined)?.reminderAt;
  return toDateTimeInput(typeof iso === 'string' ? iso : null);
});

async function saveReminder(v: string): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  const reminderAt = dateTimeInputToIso(v);
  try {
    const updated = await api.updateRecord(targetId, { data: { reminderAt, reminderFiredAt: null } });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
    toast.success(reminderAt ? tr('Напоминание установлено') : tr('Напоминание убрано'));
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

async function clearReminder(): Promise<void> {
  await saveReminder('');
}

// ── повтор задачи (record.data.recurrence) ──
const isTask = computed(() => record.value?.objectTypeKey === 'task');
/** Обращение из мессенджера: можно ответить клиенту туда же, через бота. */
const replyChannel = computed(() => {
  const row = record.value;
  if (!row || currentUser.value?.isStaff === false) return null;
  if (row.objectTypeKey !== 'ticket') return clientReplyChannel(row.data as Record<string, unknown>);
  const contact = quickContactOf(row, currentUser.value);
  return contact?.kind === 'reply' ? contact.channel : null;
});

// ── исполнители ──
const assigneesMain = computed(() => (record.value?.assignees ?? []).filter((a) => a.role === 'assignee'));
/** Вид договора — то, чем договор назван в списке (жучок №90). */
const contractKindLabel = computed(() => {
  const r = record.value;
  const kind = r?.objectTypeKey === 'contract' && typeof r.data?.kind === 'string' ? r.data.kind.trim() : '';
  return kind && kind !== (r?.title ?? '').trim() ? kind : '';
});
/**
 * Обращение для полосы очереди: сколько ждёт и «Взять в работу». Внешней
 * учётке (клиенту с кабинетом) очередь не показываем — брать могут сотрудники.
 */
const clientReplyRef = ref<InstanceType<typeof ClientReplyBox> | null>(null);
const queueTicket = computed(() => {
  const r = record.value;
  if (!r || r.objectTypeKey !== 'ticket' || currentUser.value?.isStaff === false) return null;
  return {
    id: r.id, objectTypeKey: r.objectTypeKey, statusKey: r.statusKey ?? null, createdAt: r.createdAt,
    takenAt: r.takenAt ?? null, takenBy: r.takenBy ?? null, takenByName: r.takenByName ?? null,
    assignees: assigneesMain.value.map((a) => ({ id: a.id, name: a.name })),
    legacy: r.data?._planfixId != null,
    slaNotifiedAt: r.slaNotifiedAt ?? null, slaEscalateAt: r.slaEscalateAt ?? null, slaEscalatedAt: r.slaEscalatedAt ?? null,
    slaPaused: isTicketSlaPaused(r),
  };
});

async function addAssignee(userId: number): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const next = await api.addAssignee(targetId, userId, 'assignee');
    if (isActiveRecord(targetId, sessionTicket) && record.value) {
      record.value = { ...record.value, assignees: next };
      toast.success(tr('Исполнитель добавлен'));
    }
    emit('updated');
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}
async function removeAssignee(userId: number): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const next = await api.removeAssignee(targetId, userId, 'assignee');
    if (isActiveRecord(targetId, sessionTicket) && record.value) {
      record.value = { ...record.value, assignees: next };
      toast.success(tr('Исполнитель удалён'));
    }
    emit('updated');
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

// ── наблюдатели ──
/*
 * Наблюдатель видит запись, получает уведомления о статусе и комментариях и
 * ничего в ней не меняет. Поставить его было негде — имена писали в поле
 * «Пользователи» (жучок №113, предложение №182). Себя и тех, кто уже на
 * записи, не предлагаем: сервер откажет (record-roles.ts).
 */
const observers = computed(() => observersOf(record.value?.assignees ?? []));
const observerPickExclude = computed(() => observerExclude(record.value?.assignees ?? [], currentUser.value?.id));
const OBSERVER_HINT = tr('Наблюдатель видит запись и получает уведомления о смене статуса и новых комментариях, но менять её не может.');
async function addObserver(userId: number): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const next = await api.addAssignee(targetId, userId, 'auditor');
    if (isActiveRecord(targetId, sessionTicket) && record.value) {
      record.value = { ...record.value, assignees: next };
      toast.success(tr('Наблюдатель добавлен'));
    }
    emit('updated');
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}
async function removeObserver(userId: number): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const next = await api.removeAssignee(targetId, userId, 'auditor');
    if (isActiveRecord(targetId, sessionTicket) && record.value) {
      record.value = { ...record.value, assignees: next };
      toast.success(tr('Наблюдатель убран'));
    }
    emit('updated');
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

// ── комментарий + ИИ-черновик ──
/** Обновляет ленту записи из ответа comment-мутации (без полного reload). */
function applyActions(
  targetId: number,
  next: { actions: unknown[]; actionsMeta?: FullRecord['actionsMeta'] },
): boolean {
  if (record.value?.id !== targetId || shownId.value !== targetId) return false;
  record.value = {
    ...record.value,
    actions: next.actions as RecordAction[],
    actionsMeta: next.actionsMeta ?? record.value.actionsMeta,
  };
  // Упоминание записи в комментарии заводит связь — «Связям» и «Структуре» перечитаться.
  revision.value++;
  emit('updated');
  return true;
}

function startReply(action: RecordAction): void {
  replyTo.value = action;
  ticketComposerTab.value = 'note';
  mobileComposerExpanded.value = true;
  void nextTick(() => composerRef.value?.focus());
}
function cancelReply(): void {
  replyTo.value = null;
}

async function sendComment(payload: { text: string; html: string; isHidden: boolean; attachmentIds: number[] }): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  sending.value = true;
  try {
    const res = await api.addComment(targetId, payload.text, {
      parentActionId: replyTo.value?.id ?? null,
      isHidden: payload.isHidden,
      html: payload.html,
      attachmentIds: payload.attachmentIds,
    });
    if (!applyActions(targetId, res)) return;
    composerRef.value?.sent();
    replyTo.value = null;
    if (narrowScreen.value) mobileComposerExpanded.value = false;
    toast.success(tr('Комментарий добавлен'));
  } catch (e) {
    if (record.value?.id === targetId && shownId.value === targetId) toast.error((e as Error).message);
  }
  finally { sending.value = false; }
}

const editingCommentIds = ref<Set<number>>(new Set());

async function editComment(payload: { actionId: number; text: string; html: string }): Promise<void> {
  if (!record.value || editingCommentIds.value.has(payload.actionId)) return;
  const targetId = record.value.id;
  const next = new Set(editingCommentIds.value);
  next.add(payload.actionId);
  editingCommentIds.value = next;
  try {
    const res = await api.editComment(payload.actionId, payload.text, payload.html);
    if (!applyActions(targetId, res)) return;
    toast.success(tr('Комментарий изменён'));
  } catch (e) {
    if (record.value?.id === targetId && shownId.value === targetId) toast.error((e as Error).message);
  } finally {
    if (editingCommentIds.value.has(payload.actionId)) {
      const cleaned = new Set(editingCommentIds.value);
      cleaned.delete(payload.actionId);
      editingCommentIds.value = cleaned;
    }
  }
}

async function deleteComment(actionId: number): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  // Удаление срабатывало с первого нажатия, без вопроса (жучок №189).
  if (!(await confirmAction(tr('Удалить комментарий?'), {
    effect: tr('Текст комментария исчезнет из ленты. Если на него уже ответили, на его месте останется пометка «Комментарий удалён».'),
    scope: tr('Только этот комментарий; ответы на него остаются.'),
    undo: tr('Восстановить комментарий нельзя — напишите его заново.'),
  }, { destructive: true, confirmLabel: tr('Удалить') }))) return;
  if (record.value?.id !== targetId || shownId.value !== targetId) return;
  try {
    const res = await api.deleteComment(actionId);
    if (!applyActions(targetId, res)) return;
    toast.success(tr('Комментарий удалён'));
  } catch (e) {
    if (record.value?.id === targetId && shownId.value === targetId) toast.error((e as Error).message);
  }
}

async function pinComment(payload: { actionId: number; pinned: boolean }): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  try {
    const res = await api.pinComment(payload.actionId, payload.pinned);
    if (!applyActions(targetId, res)) return;
    toast.success(payload.pinned ? tr('Комментарий закреплён') : tr('Комментарий откреплён'));
  } catch (e) {
    if (record.value?.id === targetId && shownId.value === targetId) toast.error((e as Error).message);
  }
}

const { busy: aiBusy, generate: generateAiDraft } = useReplyDraft(
  () => props.recordId === record.value?.id ? record.value.id : null,
  () => replyChannel.value ? clientReplyRef.value : composerRef.value,
  () => Boolean(replyChannel.value),
  (id) => api.aiDraft(id),
);
function aiDraft(): void {
  if (replyChannel.value) ticketComposerTab.value = 'reply';
  mobileComposerExpanded.value = true;
  void generateAiDraft();
}

// ── реакции на действия ленты (payload.reactions) ──
const myUserId = computed(() => currentUser.value?.id ?? null);

function feedReactions(a: RecordAction) {
  return reactionsOf(a);
}
function reactedByMe(users: number[]): boolean {
  return myUserId.value != null && users.includes(myUserId.value);
}

async function react(a: RecordAction, emoji: string): Promise<void> {
  const targetId = record.value?.id;
  if (targetId == null) return;
  const sessionTicket = recordSessionGuard.peek();
  try {
    const { reactions } = await api.reactToAction(a.id, emoji);
    // Локально обновляем payload действия (иммутабельно), без полного reload.
    if (isActiveRecord(targetId, sessionTicket) && record.value) {
      record.value = {
        ...record.value,
        actions: record.value.actions.map((x) =>
          x.id === a.id ? { ...x, payload: { ...(x.payload ?? {}), reactions } } : x
        ),
      };
    }
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
}

/** Адаптер реакции из CommentItem (событие { action, emoji }). */
function onCommentReact(payload: { action: RecordAction; emoji: string }): void {
  void react(payload.action, payload.emoji);
}

// ── чек-лист (record.data.checklist) ──
interface ChecklistItem { text: string; done: boolean }

const checklist = computed<ChecklistItem[]>(() => {
  const raw = (record.value?.data as Record<string, unknown> | undefined)?.checklist;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({ text: String(x.text ?? ''), done: x.done === true }));
});
const checklistDone = computed(() => checklist.value.filter((i) => i.done).length);
const checklistTotal = computed(() => checklist.value.length);
const checklistPercent = computed(() =>
  checklistTotal.value ? Math.round((checklistDone.value / checklistTotal.value) * 100) : 0
);

const checklistDraft = ref('');
const checklistSaving = ref(false);

/** Сохраняет новый массив чек-листа (иммутабельно) и перезагружает запись. */
async function saveChecklist(next: ChecklistItem[]): Promise<void> {
  if (!record.value) return;
  const targetId = record.value.id;
  const sessionTicket = recordSessionGuard.peek();
  checklistSaving.value = true;
  try {
    const updated = await api.updateRecord(targetId, { data: { checklist: next } });
    if (!isActiveRecord(targetId, sessionTicket)) { emit('updated'); return; }
    applyRecord(updated);
  } catch (e) {
    if (isActiveRecord(targetId, sessionTicket)) toast.error((e as Error).message);
  }
  finally { checklistSaving.value = false; }
}

async function addChecklistItem(): Promise<void> {
  const text = checklistDraft.value.trim();
  if (!text) return;
  await saveChecklist([...checklist.value, { text, done: false }]);
  checklistDraft.value = '';
}
async function toggleChecklistItem(index: number, done: boolean): Promise<void> {
  await saveChecklist(checklist.value.map((it, i) => (i === index ? { ...it, done } : it)));
}
async function removeChecklistItem(index: number): Promise<void> {
  await saveChecklist(checklist.value.filter((_, i) => i !== index));
}

/*
 * Правка текста пункта на месте.
 *
 * Текст пункта не редактировался вовсе: опечатку исправляли удалением и
 * созданием заново, и отметка о выполнении терялась (жучок №179). Щелчок по
 * тексту открывает поле; Enter или уход из поля сохраняет, Esc — отмена.
 */
const editingItem = ref<number | null>(null);
const itemDraft = ref('');

function startItemEdit(index: number): void {
  if (checklistSaving.value) return;
  editingItem.value = index;
  itemDraft.value = checklist.value[index]?.text ?? '';
  void nextTick(() => (document.getElementById(`checklist-edit-${index}`) as HTMLInputElement | null)?.focus());
}

function cancelItemEdit(): void {
  editingItem.value = null;
  itemDraft.value = '';
}

async function saveItemEdit(index: number): Promise<void> {
  if (editingItem.value !== index) return;
  const text = itemDraft.value.trim();
  const prev = checklist.value[index]?.text ?? '';
  cancelItemEdit();
  if (!text || text === prev) return;
  await saveChecklist(checklist.value.map((it, i) => (i === index ? { ...it, text } : it)));
}
watch(() => record.value?.id, cancelItemEdit);

/**
 * Файл приложили, переименовали или удалили: строка об этом уже в ленте
 * записи (жучок №176) — перечитываем запись, чтобы лента и «История» её
 * показали, не дожидаясь обновления страницы.
 */
async function onFilesChanged(): Promise<void> {
  const id = record.value?.id;
  if (id == null) return;
  try {
    const fresh = await api.record(id);
    if (record.value?.id === id) applyRecord(fresh);
  } catch (e) { toast.error((e as Error).message); }
}

// ── учёт времени ──
// Ввод, таймер и журнал живут в общем блоке time/TimeSpentCard.vue — том же,
// что в панели «Разработки». Здесь остаётся только итог: он показан в шапке
// раздела «Сводка», и его обновляет событие changed.
function onTimeChanged(totalMinutes: number): void {
  timeSummary.value = timeSummary.value
    ? { ...timeSummary.value, totalMinutes }
    : { entries: [], byUser: [], totalMinutes };
}

// ── разделы карточки: правый вертикальный цветной рейл (как в Planfix) ──
// Активная секция управляется рейлом иконок справа (v-model на Tabs).
// Выбранный раздел живёт в адресе: после обновления страницы человек должен
// остаться там, где был, а не возвращаться в ленту.
// «Виджеты» убраны по решению владельца; старый hash не должен открывать
// карточку на несуществующей вкладке.
const KNOWN_SECTION_TABS: ReadonlySet<string> = new Set([
  'feed', 'crm-overview', 'fields', 'page', 'checklist', 'links', 'structure',
  'documents', 'changes', 'data', 'time', 'files', 'history', 'collections', 'talk',
]);
const savedTab = readHash('tab');
const activeTab = ref(savedTab && KNOWN_SECTION_TABS.has(savedTab) ? savedTab : 'feed');
interface PageEditorApi {
  saveNow: () => Promise<boolean>;
  abandonUnsaved?: () => void;
  hasPendingChanges?: () => boolean;
  dirty?: boolean;
  saving?: boolean;
}
const pageEditorRef = ref<PageEditorApi | null>(null);
let leavingPageEditor = false;

function hasUnsavedPageChanges(): boolean {
  const editor = pageEditorRef.value;
  if (activeTab.value !== 'page' || !editor) return false;
  return typeof editor.hasPendingChanges === 'function'
    ? editor.hasPendingChanges()
    : Boolean(unref(editor.dirty)) || Boolean(unref(editor.saving));
}

// Защита от молчаливой потери текста при уходе со вкладки «Описание» (#721, #690):
// сначала дожидаемся/повторяем сохранение, а при ошибке спрашиваем подтверждение.
async function confirmLeavePageEditor(): Promise<boolean> {
  const editor = pageEditorRef.value;
  if (!hasUnsavedPageChanges() || !editor) return true;
  if (leavingPageEditor) return false;
  leavingPageEditor = true;
  try {
    const saved = await editor.saveNow();
    if (saved) return true;
    const confirmed = await confirmAction(
      tr('Уйти со страницы без сохранения?'),
      {
        effect: tr('Несохранённые изменения в описании будут потеряны.'),
        scope: tr('Только несохранённый текст описания текущей записи.'),
        undo: tr('Нажмите «Отмена», чтобы остаться в редакторе и повторить сохранение.'),
      },
      { confirmLabel: tr('Уйти без сохранения'), destructive: true },
    );
    if (confirmed) editor.abandonUnsaved?.();
    return confirmed;
  } finally {
    leavingPageEditor = false;
  }
}

function switchTab(next: string, onSwitched?: () => void): void {
  if (next === activeTab.value) {
    onSwitched?.();
    return;
  }
  if (hasUnsavedPageChanges()) {
    void confirmLeavePageEditor().then((ok) => {
      if (!ok) return;
      activeTab.value = next;
      onSwitched?.();
    });
    return;
  }
  activeTab.value = next;
  onSwitched?.();
}

function onTabUpdate(value: string | number): void {
  switchTab(String(value));
}

const panelRootRef = ref<HTMLElement | null>(null);
const headerRef = ref<HTMLElement | null>(null);
/** Что показывает вкладка «Документы»: null — ещё грузится, false — показывать нечего. */
const docsAvailability = ref<{ docx: boolean | null; print: boolean | null }>({ docx: null, print: null });
/*
 * «Создать договор» — типовой договор из карточки контрагента или сделки.
 * Кнопку видит сотрудник; точное право проверяет сервер при открытии окна
 * (не дёргаем /contracts/form на каждую открытую карточку).
 */
const typicalContractOpen = ref(false);
const typicalContractUsed = ref(false);
const typicalContract = computed(() => {
  const rec = record.value;
  if (!rec || currentUser.value == null || currentUser.value.isStaff === false) return null;
  const innOf = (data: Record<string, unknown> | undefined): string | null => (typeof data?.inn === 'string' && data.inn.trim() ? data.inn.trim() : null);
  if (rec.objectTypeKey === 'counterparty') {
    return { counterpartyId: rec.id, counterpartyTitle: rec.title, counterpartyInn: innOf(rec.data as Record<string, unknown>), dealId: null };
  }
  if (rec.objectTypeKey === 'deal') {
    return {
      counterpartyId: rec.counterpartyId ?? null, counterpartyTitle: rec.counterpartyName ?? null,
      counterpartyInn: innOf(counterpartyCard.value?.data as Record<string, unknown> | undefined), dealId: rec.id,
    };
  }
  return null;
});
function openTypicalContract(): void { typicalContractUsed.value = true; typicalContractOpen.value = true; }
watch(() => record.value?.id, () => { docsAvailability.value = { docx: null, print: null }; });
watch(activeTab, (v) => writeHash('tab', v || null));
watch([activeTab, () => record.value?.id], ([tab]) => { if (tab === 'talk') void loadTalk(); }, { immediate: true });

// Взыскание в карточке контрагента: список связанных сделок и договоров, для которых
// работает CollectionPanel (CRM «Продажи», TEAM-028).
interface CounterpartyCollectionCase {
  id: number;
  title: string;
  objectTypeKey: 'deal' | 'contract';
  statusName: string | null;
}
const counterpartyCollectionCases = ref<CounterpartyCollectionCase[]>([]);
const counterpartyCollectionLoading = ref(false);
const counterpartyCollectionError = ref('');
let counterpartyCollectionSeq = 0;

async function loadCounterpartyCollectionCases(): Promise<void> {
  const rec = record.value;
  if (!rec || !isCounterparty.value) return;
  const seq = ++counterpartyCollectionSeq;
  counterpartyCollectionLoading.value = true;
  counterpartyCollectionError.value = '';
  try {
    const overview = await req<{
      records: Array<{ id: number; title: string; objectTypeKey: string; statusName: string | null }>;
    }>(`/api/crm/companies/${rec.id}/overview`);
    if (seq !== counterpartyCollectionSeq) return;
    counterpartyCollectionCases.value = overview.records
      .filter((r): r is CounterpartyCollectionCase => r.objectTypeKey === 'deal' || r.objectTypeKey === 'contract');
  } catch (e) {
    if (seq !== counterpartyCollectionSeq) return;
    counterpartyCollectionError.value = e instanceof Error ? e.message : tr('Не удалось загрузить сделки и договоры контрагента');
  } finally {
    if (seq === counterpartyCollectionSeq) counterpartyCollectionLoading.value = false;
  }
}
watch(() => record.value?.id, () => {
  counterpartyCollectionSeq++;
  counterpartyCollectionCases.value = [];
  counterpartyCollectionError.value = '';
  counterpartyCollectionLoading.value = false;
});
watch([activeTab, () => record.value?.id, isCounterparty], ([tab, _id, party]) => {
  if (tab === 'collections' && party) void loadCounterpartyCollectionCases();
}, { immediate: true });

const sectionTabs = computed(() => {
  const all = [
    { value: 'feed', label: tr('Лента'), hint: tr('Комментарии и история переписки'), icon: MessageSquare, color: '#3b82f6' },
    { value: 'crm-overview', label: isCounterparty.value ? tr('Обзор 360°') : tr('Карточка человека'), hint: tr('Сведения о клиенте и связанные записи'), icon: isCounterparty.value ? Building2 : UserRound, color: '#0e7490', contactOnly: true },
    { value: 'fields', label: tr('Поля'), hint: tr('Свойства записи: статус, исполнители, сроки, поля'), icon: SlidersHorizontal, color: '#8b5cf6' },
    { value: 'page', label: tr('Описание'), hint: tr('Страница записи: техзадание, порядок работ, условия'), icon: NotebookPen, color: '#6366f1' },
    { value: 'checklist', label: tr('Чек-лист'), hint: tr('Пункты задачи с отметками о выполнении'), icon: ListChecks, color: '#15803d', taskOnly: true },
    { value: 'links', label: tr('Связи'), hint: tr('Родитель, подзадачи и связанные записи'), icon: Link2, color: '#ef4444' },
    { value: 'structure', label: tr('Структура'), hint: tr('Схема связей вокруг записи'), icon: Network, color: '#c2410c' },
    { value: 'documents', label: tr('Документы'), hint: tr('Печатные формы по шаблонам'), icon: FileText, color: 'var(--color-info-icon)' },
    { value: 'changes', label: tr('История'), hint: tr('Кто и что менял в записи'), icon: History, color: '#a855f7' },
    { value: 'data', label: tr('Данные'), hint: tr('Таблицы данных, привязанные к записи'), icon: Database, color: '#0f766e' },
    { value: 'time', label: tr('Время'), hint: tr('Учёт затраченного времени'), icon: Clock, color: '#a16207' },
    { value: 'files', label: record.value?.objectTypeKey === 'contract' ? tr('Файлы договора') : tr('Файлы'), hint: tr('Вложенные файлы и документы'), icon: Paperclip, color: '#ec4899' },
    { value: 'history', label: tr('Общение'), hint: tr('Письма, сообщения и звонки всей команды по контрагенту и его контактам'), icon: Activity, color: '#0e7490', contactOnly: true },
  ];
  const collections = showCounterpartySummary.value
    ? [{ value: 'collections', label: tr('Взыскание'), hint: tr('Этапы взыскания и списание задолженности по счетам'), icon: Wallet, color: 'var(--color-warning-icon)' }]
    : [];
  // Общение, привязанное к договору или сделке (GitLab #292).
  const talk = isLinkTarget.value
    ? [{ value: 'talk', label: tr('Общение'), hint: tr('Письма, сообщения и звонки, привязанные к этой записи'), icon: Activity, color: '#0e7490' }]
    : [];
  return [...all.filter((t) => (!t.taskOnly || isTask.value) && (!t.contactOnly || isContact.value)), ...collections, ...talk];
});

// Не допускаем «утекшую» вкладку другого типа (например tab=history из Контакта
// на Обращении — W3-P1-01): как только запись загружена, activeTab обязан быть
// в её sectionTabs, иначе откатываемся к первой доступной вкладке.
watch([sectionTabs, () => props.recordId, () => record.value?.id], ([tabs]) => {
  if (!record.value) return;
  if (!tabs.some((t) => t.value === activeTab.value)) {
    activeTab.value = tabs[0]?.value ?? 'feed';
  }
}, { immediate: true });

// Сбрасываем прокрутку при смене вкладки/записи, чтобы верхняя полоса присутствия
// не подрезалась смещением контейнера (P3-02).
watch([activeTab, () => record.value?.id], () => {
  void nextTick(() => {
    const root = panelRootRef.value;
    if (!root) return;
    root.scrollTop = 0;
    if (headerRef.value) headerRef.value.scrollTop = 0;
    let parent = root.parentElement;
    while (parent && parent !== document.body) {
      if (parent.scrollTop > 0) parent.scrollTop = 0;
      parent = parent.parentElement;
    }
    for (const el of root.querySelectorAll<HTMLElement>('[role="tabpanel"]')) {
      el.scrollTop = 0;
    }
  });
});

// ── быстрые действия (тулбар сверху, как зелёный ряд в Planfix) ──
function addCommentAction(): void {
  switchTab('feed', () => {
    ticketComposerTab.value = 'note';
    mobileComposerExpanded.value = true;
    void nextTick(() => composerRef.value?.focus());
  });
}
const creatingChild = ref(false);
const finishing = ref(false);
const children = ref<Array<ChildStatus & { statusName: string | null }>>([]);

/** Подзадачи записи — по ним работают «удалить со всеми» и счётчик в меню. */
let childrenRequest = 0;
async function loadChildren(id: number): Promise<void> {
  if (shownId.value !== id || record.value?.id !== id) return;
  const seq = ++childrenRequest;
  const current = () => seq === childrenRequest && shownId.value === id && record.value?.id === id;
  try {
    const items = await api.recordChildren(id);
    if (current()) children.value = items;
  } catch {
    if (current()) children.value = [];
  }
}
watch(shownId, () => { childrenRequest++; children.value = []; });
// Внутри карточки можно перейти на связанную запись без изменения props.recordId.
watch(() => record.value?.id, (id) => {
  if (id != null) void loadChildren(id);
});

/**
 * Закрытая задача с открытыми подзадачами — пометка над списком подзадач.
 * Такие остались на боевом с прежних времён (12, #53754…): закрывать хвосты
 * за людей не стали, карточка просто говорит о них (жучок №128).
 */
const closedParentWarning = computed<string | null>(() => {
  const key = record.value?.statusKey;
  const st = key ? (meta.value?.statuses ?? []).find((x) => x.key === key) : undefined;
  return closedParentNote(st ? st.active : null, children.value);
});

/** Контакты контрагента для выбора подписанта в шаблонах договоров (DocumentsPanel). */
const partyContacts = ref<Array<{ id: number; title: string }>>([]);
let partyContactsSeq = 0;
watch(
  [() => record.value?.id, () => record.value?.counterpartyId, isCounterparty, activeTab],
  async ([recId, partyId, isParty, tab]) => {
    const seq = ++partyContactsSeq;
    if (isParty || !recId || !partyId) {
      partyContacts.value = [];
      return;
    }
    if (tab !== 'documents') return;
    if (typeof api.contactHistory !== 'function') {
      partyContacts.value = [];
      return;
    }
    try {
      const res = await api.contactHistory(partyId);
      if (seq !== partyContactsSeq) return;
      partyContacts.value = (res?.records ?? [])
        .filter((r) => r.objectTypeKey === 'contact')
        .map((c) => ({ id: c.id, title: c.title }));
    } catch {
      if (seq === partyContactsSeq) partyContacts.value = [];
    }
  },
  { immediate: true },
);
const documentsContacts = computed<Array<{ id: number; title: string }>>(() =>
  isCounterparty.value
    ? employees.value.map((c) => ({ id: c.id, title: c.title }))
    : partyContacts.value,
);

/** Завершающий статус типа: неактивный (закрытый), неархивный и разрешённый графом переходов. */
const finalStatus = computed(() => {
  const candidates = pickableStatuses(meta.value?.statuses ?? [])
    .filter((st) => !st.active && statusTransitionCheck(st.key).allowed);
  return candidates.find((st) => st.outcome !== 'lost' && st.key !== 'lost') ?? candidates[0] ?? null;
});

const childrenQuestion = ref<{ message: string; resolve: (ok: boolean) => void } | null>(null);
const childrenList = ref<HTMLElement | null>(null);
function askToCloseChildren(message: string): Promise<boolean> {
  if (childrenQuestion.value) return Promise.resolve(false);
  return new Promise((resolve) => { childrenQuestion.value = { message, resolve }; });
}
function answerChildrenQuestion(ok: boolean): void {
  const question = childrenQuestion.value;
  childrenQuestion.value = null;
  question?.resolve(ok);
}
function showChildren(): void {
  answerChildrenQuestion(false);
  switchTab('links', () => {
    void nextTick(() => childrenList.value?.focus());
  });
}
watch([shownId, () => currentUser.value?.id], () => answerChildrenQuestion(false));
onUnmounted(() => answerChildrenQuestion(false));

/** Для задач решение принимает сервер при смене статуса родителя. */
async function confirmOpenChildren(targetKey: string): Promise<boolean> {
  const rec = record.value;
  if (!rec || rec.objectTypeKey === 'task' || !isFinalStatusKey(targetKey)) return true;
  const ok = await closeOpenChildrenFirst(rec, targetKey);
  await loadChildren(rec.id);
  return ok;
}

/**
 * Есть ли среди настроенных кнопок та же «Завершить».
 *
 * Кнопки записи настраиваются администратором и рисуются строкой выше. Если там
 * уже есть переход в конечный статус, встроенная кнопка становится вторым таким
 * же действием рядом — человек видит две «Завершить» и гадает, чем они разные.
 */
const finishButtonConfigured = computed<boolean>(() => {
  const key = finalStatus.value?.key;
  return !!key && buttons.value.some((b) => b.targetStatusKey === key && !b.inMenu);
});
/** Статус с этим ключом завершающий (неактивный). */
function isFinalStatusKey(key: string): boolean {
  return (meta.value?.statuses ?? []).some((st) => st.key === key && !st.active);
}
const isFinished = computed(() => {
  const key = record.value?.statusKey;
  const st = (meta.value?.statuses ?? []).find((x) => x.key === key);
  return st ? !st.active : false;
});

/**
 * Удалить запись вместе с подзадачами. Список подзадач берём с сервера, а не
 * угадываем: удалять по предположению — верный способ снести лишнее.
 */
async function deleteWithChildren(): Promise<void> {
  const rec = record.value;
  if (!rec || !children.value.length) return;
  const n = children.value.length;
  if (!(await confirmAction(
    tr('Удалить «{v0}» и подзадач: {v1}?', { v0: rec.title, v1: n }),
    { ...RECORD_DELETE_HELP, scope: tr('Выбранная запись и перечисленные подзадачи. Восстанавливать их нужно отдельно.') },
    { destructive: true, confirmLabel: tr('Удалить') },
  ))) return;
  try {
    const ids = [...children.value.map((c) => c.id), rec.id];
    const res = await api.recordsBatch({ delete: ids });
    const succeededIds = new Set<number>();
    for (const r of res.results) {
      if (r.ok && r.id != null) {
        succeededIds.add(r.id);
        markRecordPresenceDeleted(r.id);
      }
    }
    const failedCount = res.failed ?? res.results.filter((r) => !r.ok).length;
    const firstError = res.results.find((r) => !r.ok && r.error)?.error;
    if (failedCount > 0) {
      if (succeededIds.size > 0) {
        toast.warning(tr('Удалено записей: {v0}, не удалось: {v1}', { v0: succeededIds.size, v1: failedCount }), {
          description: firstError,
        });
      } else {
        toast.error(firstError || tr('Не удалось удалить записи ({v0})', { v0: failedCount }));
      }
    } else {
      toast.success(tr('Удалено записей: {v0}', { v0: succeededIds.size || ids.length }));
    }
    if (succeededIds.size > 0) emit('updated');
    if (succeededIds.has(rec.id)) {
      emit('close');
    } else if (record.value?.id === rec.id) {
      await loadChildren(rec.id);
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось удалить'));
  }
}

// ── объединение записей: выбор цели поиском, а не вводом номера ──
const mergeOpen = ref(false);
const mergeQuery = ref('');
const mergeHits = ref<SearchHit[]>([]);
const mergeSearching = ref(false);
const merging = ref(false);
let mergeTimer: ReturnType<typeof setTimeout> | null = null;

watch(mergeQuery, (q) => {
  if (mergeTimer) clearTimeout(mergeTimer);
  mergeTimer = setTimeout(() => void searchMergeTarget(q), 300);
});

async function searchMergeTarget(q: string): Promise<void> {
  const term = q.trim();
  if (term.length < 2) { mergeHits.value = []; return; }
  mergeSearching.value = true;
  try {
    const hits = await api.search(term);
    // Саму себя как цель предлагать нельзя — и записи другого типа тоже:
    // задачу можно было слить в контакт и потерять её насовсем.
    const sameType = record.value?.objectTypeKey;
    mergeHits.value = hits
      .filter((h) => h.id !== record.value?.id && (!sameType || h.objectTypeKey === sameType))
      .slice(0, 12);
  } catch {
    mergeHits.value = [];
  } finally {
    mergeSearching.value = false;
  }
}

function openMerge(): void {
  mergeQuery.value = '';
  mergeHits.value = [];
  mergeOpen.value = true;
}

/**
 * Объединить с выбранной записью: лента, вложения, подзадачи и исполнители
 * переезжают туда, текущая запись удаляется. Отменить нельзя, поэтому
 * подтверждаем с названием цели, а не с номером.
 */
async function mergeInto(target: SearchHit): Promise<void> {
  const rec = record.value;
  if (!rec) return;
  if (!(await confirmAction(tr('Объединить «{v0}» с «{v1}»?', { v0: rec.title, v1: target.title }), {
    effect: canDelete.value
      ? tr('Лента, вложения, подзадачи и исполнители перейдут в целевую запись; текущая будет удалена.')
      : tr('Лента, вложения, подзадачи и исполнители перейдут в целевую запись; текущая останется и получит пометку «На удаление».'),
    scope: tr('Две выбранные записи и их связи.'), undo: tr('Автоматически разделить записи обратно нельзя.'),
  }, { destructive: true, confirmLabel: tr('Объединить') }))) return;
  merging.value = true;
  try {
    const res = await api.mergeRecord(rec.id, target.id);
    if (res.source === 'delete_requested') {
      toast.success(tr('Объединено, перенесено действий: {v0}', { v0: res.movedActions }), {
        description: tr('Эта запись поставлена на удаление — удалит её тот, у кого есть право удаления.'),
      });
    } else {
      markRecordPresenceDeleted(rec.id);
      toast.success(tr('Объединено, перенесено действий: {v0}', { v0: res.movedActions }));
    }
    mergeOpen.value = false;
    emit('updated');
    emit('close');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось объединить'));
  } finally {
    merging.value = false;
  }
}

/** «Добавить в календарь»: диалог с датой вместо окна браузера (жучок №173). */
const calendarOpen = ref(false);

/** Перевести запись в завершающий статус. */
async function finishRecord(): Promise<void> {
  const target = finalStatus.value;
  if (!target || finishing.value) return;
  finishing.value = true;
  try {
    await changeStatus(target.key, true);
  } finally {
    finishing.value = false;
  }
}

/** Создать подзадачу — дочернюю запись того же типа. */
/**
 * Подзадача — всегда задача.
 *
 * Раньше тип брался у родителя, и «Подзадача» в карточке проекта заводила
 * ещё один проект, а в карточке контакта — контакт. В разделе «Задача» такие
 * записи не появлялись вовсе и в отчёты по задачам не попадали.
 *
 * Исполнитель и срок задаём сразу: у задачи они обязательны по правилам
 * предметной области, а спрашивать их в одном окошке с названием некуда —
 * ставим разумное умолчание, поправить можно в карточке.
 */
/*
 * Название подзадачи спрашиваем в самой карточке, а не окном браузера.
 *
 * window.prompt останавливает страницу целиком: пока окно открыто, не видно ни
 * названия родителя, ни ленты, а на сенсорном экране оно ещё и выглядит чужим.
 * Плюс его блокируют браузеры при нескольких подряд.
 */
const addingSubtask = ref(false);
const newSubtaskTitle = ref('');
const subtaskInput = ref<HTMLInputElement | null>(null);

function startSubtask(): void {
  addingSubtask.value = true;
  void nextTick(() => subtaskInput.value?.focus());
}

function cancelSubtask(): void {
  addingSubtask.value = false;
  newSubtaskTitle.value = '';
}

async function addSubtask(): Promise<void> {
  const rec = record.value;
  // Повторный клик, пока подзадача создаётся, — не вторая подзадача (GitLab #112).
  if (!rec || creatingChild.value) return;
  const title = newSubtaskTitle.value;
  if (!title.trim()) { cancelSubtask(); return; }
  const me = currentUser.value?.id;
  if (!me) { toast.error(tr('Не удалось определить исполнителя')); return; }
  const due = defaultSubtaskDue(rec.dueAt);
  creatingChild.value = true;
  try {
    await api.createRecord({
      objectTypeKey: 'task',
      title: title.trim(),
      teamId: rec.teamId,
      parentId: rec.id,
      // Подзадача проекта принадлежит этому проекту: без projectId она не
      // попадала ни в задачи проекта, ни в его фильтры — только в «родителя».
      projectId: rec.objectTypeKey === 'project' ? rec.id : rec.projectId,
      assigneeIds: [me],
      dueAt: due.toISOString(),
      data: {},
    });
    toast.success(tr('Подзадача создана'));
    cancelSubtask();
    await reload();
    emit('updated');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось создать подзадачу'));
  } finally {
    creatingChild.value = false;
  }
}

// «Редактировать» → открыть раздел «Детали» (там правятся статус/исполнители/даты/поля).
function editRecord(): void {
  switchTab('fields');
}
/**
 * Выгрузить страницу записи файлом. Содержимое берём с сервера, а не из
 * редактора: выгружать надо сохранённое, а не то, что человек набрал секунду
 * назад и ещё не сохранил.
 */
async function exportPage(format: 'md' | 'html'): Promise<void> {
  if (!record.value) return;
  try {
    const page = await api.recordPage(record.value.id);
    if (!page.content.trim()) {
      toast.info(tr('Страница пуста — выгружать нечего'));
      return;
    }
    const title = record.value.title || tr('Запись {v0}', { v0: record.value.id });
    const { pageToMarkdown, pageToHtmlFile, downloadFile } = await import('./page-export');
    if (format === 'md') {
      downloadFile(`${title}.md`, pageToMarkdown(page.content, title), 'text/markdown');
    } else {
      downloadFile(`${title}.html`, pageToHtmlFile(page.content, title), 'text/html');
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось выгрузить страницу'));
  }
}

const printing = ref(false);
let printGeneration = 0;
function cancelPrint(): void {
  printGeneration++;
  printing.value = false;
}
watch(() => record.value?.id, cancelPrint);
onUnmounted(cancelPrint);

async function printRecord(): Promise<void> {
  const rec = record.value;
  if (!rec || printing.value) return;

  const generation = printGeneration;
  const current = () => generation === printGeneration && record.value?.id === rec.id;
  const taskMode = isTask.value;
  printing.value = true;
  try {
    const { taskPrintContent, taskPrintFields, printTask } = await import('./task-print');
    if (!current()) return;
    const content = await taskPrintContent(rec, api, current);
    if (!content || !current()) return;
    if (meta.value?.key !== rec.objectTypeKey) {
      throw new Error(taskMode ? tr('Поля задачи ещё не загружены') : tr('Поля записи ещё не загружены'));
    }
    const custom = cardFields.value.filter((f) => !isRedundantDateTwin(f, rec));
    const formatPrintField = (f: FieldRow): string => {
      if (isCompositeType(f.type)) return formatComposite(f.type, fieldValue(f.key), f.options);
      const formatted = fieldText(f);
      return formatted === '—' ? '' : formatted;
    };
    printTask({
      id: rec.id,
      title: rec.title,
      ...(taskMode ? {} : {
        typeName: rec.objectTypeName || tr('Запись'),
        includeChecklist: false,
        showEmptyDescription: false,
      }),
      ...content,
      checklist: taskMode ? checklist.value : [],
      authorOf,
      people: peopleByLogin.value,
      fields: [
        [tr('Статус'), rec.statusName], [tr('Приоритет'), priorityLabel.value],
        [tr('Проект'), rec.projectId != null ? rec.projectName ?? '#' + rec.projectId : null],
        [tr('Родитель'), rec.parentId != null ? rec.parentTitle ?? '#' + rec.parentId : null],
        [tr('Контрагент'), rec.counterpartyId != null ? rec.counterpartyName ?? '#' + rec.counterpartyId : null],
        [tr('Постановщик'), authorLabel.value],
        [tr('Исполнители'), assigneesMain.value.map((a) => a.name).join(', ')],
        [tr('Наблюдатели'), observers.value.map((a) => a.name).join(', ')],
        [tr('Команда'), rec.teamName], [tr('Старт'), formatDate(rec.startAt)], [tr('Срок'), formatDate(rec.dueAt)],
        ...taskPrintFields(custom, formatPrintField),
      ],
    });
  } catch (e) {
    if (current()) {
      toast.error(e instanceof Error
        ? e.message
        : (taskMode ? tr('Не удалось подготовить задачу к печати') : tr('Не удалось подготовить запись к печати')));
    }
  } finally {
    if (generation === printGeneration) printing.value = false;
  }
}

/**
 * Какую вкладку ленты показать после загрузки записи.
 *
 * По умолчанию открыты «Комментарии», но у контакта их обычно нет — вся история
 * это переписка. Пустая лента при семи письмах внутри выглядит как потеря
 * данных, поэтому при отсутствии комментариев показываем все действия.
 */
// Сколько всего записей в ленте — цифра на вкладке. Без неё пустые
// «Комментарии» выглядят как пустая карточка, хотя переписка рядом есть.
const allActionsCount = computed<number>(() => visibleActionsAll.value.length);
const feedFilterOptions = computed<readonly SegmentedOption<'all' | 'comments'>[]>(() => [
  { value: 'all', label: tr('Все действия'), badge: allActionsCount.value || undefined },
  { value: 'comments', label: tr('Комментарии'), badge: commentCount.value || undefined },
]);

function pickFeedFilter(): void {
  const all = record.value?.actions ?? [];
  // В обращении из мессенджера главное — переписка с клиентом, а она не
  // комментарии: на «Комментариях» и входящие, и наши ответы были бы скрыты.
  if (replyChannel.value || (commentActions.value.length === 0 && all.length > 0)) feedFilter.value = 'all';
}

// сбрасываем состояние ответа, активную секцию и фильтр ленты при смене записи
// (таймер за собой убирает сам блок времени)
// Смена записи возвращает в ленту, но при первом открытии уважаем адрес.
let tabRestored = false;
watch(() => props.recordId, () => {
  replyTo.value = null;
  mobileComposerExpanded.value = false;
  feedFilter.value = 'comments';   // выбор уточняется после загрузки, см. pickFeedFilter
  if (tabRestored) activeTab.value = 'feed';
  tabRestored = true;
});

</script>

<template>
  <!-- Запись не открылась: причина и выход, а не пустая область -->
  <div v-if="!record && loadError" class="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-card p-8 text-center">
    <p class="text-sm font-medium text-foreground">{{ tr('Запись не открылась') }}</p>
    <p class="max-w-md text-sm text-muted-foreground">{{ loadError }}</p>
    <Button type="button" variant="outline" size="sm" @click="emit('close')">{{ tr('Вернуться к списку') }}</Button>
  </div>

  <!-- Запись ещё грузится: скелетон шапки и полей, а не белое поле на
       несколько секунд (жучок №95). -->
  <div v-else-if="!record && recordId != null" class="flex h-full min-h-0 flex-col gap-4 bg-card p-5" role="status" :aria-label="tr('Загружаем запись')">
    <HolidayLoader v-if="decorations" v-bind="decorations" class="size-7" />
    <div class="h-4 w-24 animate-pulse rounded bg-skeleton" />
    <div class="h-7 w-2/3 animate-pulse rounded bg-skeleton" />
    <div class="flex gap-2"><div class="h-8 w-28 animate-pulse rounded bg-skeleton" /><div class="h-8 w-28 animate-pulse rounded bg-skeleton" /></div>
    <div v-for="n in 5" :key="n" class="h-10 animate-pulse rounded bg-skeleton" />
  </div>

  <div v-else-if="record" ref="panelRootRef" class="flex h-full min-h-0 flex-col bg-card max-md:overflow-y-auto">
      <!-- ── Шапка ── -->
      <div
        ref="headerRef"
        class="flex shrink-0 flex-col border-b max-md:p-3"
        :class="isTicket ? 'gap-1.5 px-4 py-2.5' : 'gap-2 p-5'"
      >
        <h2 class="sr-only">{{ tr('Запись #') }}{{ record.id }}</h2>
        <RecordPresence v-if="record.id === recordId && currentUser && currentUser.isStaff !== false" :key="record.id" :record-id="record.id" />
        <div class="flex items-start gap-2">
          <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
            <!-- Номер, под которым задачу знают на доске, и номер записи рядом —
                 оба подписаны словами: «внутр.» не объясняло, что #54288 — это
                 номер в «Задачах», в поиске и в ссылке (жучок №150). -->
            <span class="text-xs font-medium text-muted-foreground" :title="boardNumberTitle(boardSeq, record.id)">
              <template v-if="boardSeq">{{ tr('на доске #') }}{{ boardSeq }} <span class="opacity-60">{{ tr('· запись #') }}{{ record.id }}</span></template>
              <template v-else>#{{ record.id }}</template>
            </span>
            <Badge variant="outline" class="font-normal text-muted-foreground">{{ record.objectTypeName }}</Badge>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-6 px-1.5 font-normal text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              @click="openMove"
            >{{ tr('сменить тип') }}</Button>
            <Select
              v-if="showMove"
              @update:model-value="moveType($event)"
            >
              <SelectTrigger class="h-7 w-auto min-w-36 text-xs" :aria-label="tr('Выбрать новый тип записи')">
                <SelectValue :placeholder="tr('— выберите тип —')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem
                  v-for="t in allTypes.filter((x) => x.key !== record?.objectTypeKey)"
                  :key="t.key"
                  :value="t.key"
                >{{ t.name }}</SelectItem>
              </SelectContent>
            </Select>
            <Transition
              enter-active-class="transition-opacity motion-enter"
              leave-active-class="transition-opacity motion-exit"
              enter-from-class="opacity-0"
              leave-to-class="opacity-0"
            >
              <span
                v-if="inlineSavedVisible"
                data-test="inline-saved-badge"
                role="status"
                aria-live="polite"
                class="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--tone-success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--tone-success-fg)]"
              ><CheckCircle2 class="size-3" /> {{ tr('Сохранено') }}</span>
            </Transition>
            <div class="ml-auto flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="shrink-0 px-2 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="tr('Скопировать ссылку на запись')"
                @click="copyRecordLink"
              ><Link2 class="size-3.5" /> {{ tr('Ссылка') }}</Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="shrink-0 px-2 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :disabled="cloning"
                :title="tr('Создать копию записи')"
                @click="cloneRecord"
              ><CopyPlus class="size-3.5" /> {{ tr('Дублировать') }}</Button>
              <Button
                v-if="canDelete"
                type="button"
                variant="ghost"
                size="xs"
                class="shrink-0 px-2 text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :disabled="deleting"
                @click="deleteRecord"
              ><Trash2 class="size-3.5" /> {{ tr('Удалить') }}</Button>
              <Button
                v-else-if="canMarkDeletion && !deleteRequested"
                type="button"
                variant="ghost"
                size="xs"
                class="shrink-0 px-2 text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :disabled="markingDeletion"
                :title="tr('Удалить запись вы не вправе: пометка покажет тем, кто вправе, что её нужно удалить')"
                @click="toggleDeletionRequest(true)"
              ><Trash2 class="size-3.5" /> {{ tr('На удаление') }}</Button>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-test="record-close-btn"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :aria-label="tr('Закрыть карточку')"
            :title="tr('Закрыть карточку (Esc)')"
            @click="requestClose"
          ><X class="size-4" /></Button>
        </div>
        <div class="flex items-center gap-1">
          <textarea
            v-if="isTask && narrowScreen" id="record-title-input" v-model="titleDraft" :readonly="!mayEdit"
            :aria-label="tr('Название задачи')" :placeholder="titlePlaceholder"
            class="field-sizing-content min-w-0 flex-1 resize-none rounded-md bg-transparent py-1 text-base font-semibold focus-visible:focus-ring"
            rows="2" @blur="saveTitle" @keydown.enter.prevent="($event.target as HTMLTextAreaElement).blur()"
          />
          <Input
            v-else
            id="record-title-input"
            v-model="titleDraft"
            :readonly="!mayEdit"
            :title="titleDraft || undefined"
            class="min-w-0 flex-1 overflow-hidden text-ellipsis border-0 px-0 text-lg font-semibold shadow-none focus:text-clip focus-visible:ring-0"
            :placeholder="titlePlaceholder"
            @blur="saveTitle"
            @keyup.enter="saveTitle"
          />
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="shrink-0 text-muted-foreground hover:text-foreground"
                :title="tr('Действия с записью')"
                :aria-label="tr('Действия с записью')"
              ><ChevronDown class="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-64">
              <DropdownMenuItem v-if="mayEdit" @select="focusTitle">
                <Pencil class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Редактировать название') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem @select="copyRecordTitle">
                <Copy class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Копировать название') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem @select="copyTitleAndLink">
                <CopyPlus class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Копировать название и ссылку') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem v-if="inboxAddress" @select="copyInboxAddress">
                <AtSign class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Копировать e-mail записи') }}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="openRecordInNewTab">
                <ExternalLink class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Открыть в новой вкладке') }}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <p v-if="contactIdentity" class="-mt-1 truncate text-xs text-muted-foreground">{{ contactIdentity }}</p>
        <!-- Почему нельзя менять — вместо кнопок, которые молча отклонялись тостом (жучок №228). -->
        <p
          v-if="readOnlyReason && !mayChange"
          class="rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
          role="status"
        >{{ tr('Только просмотр.') }} {{ readOnlyReason }}</p>
        <p v-if="contractKindLabel" class="-mt-1 truncate text-xs text-muted-foreground" :title="tr('Вид договора: {v0}', { v0: contractKindLabel })">{{ contractKindLabel }}</p>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
          <!-- Статус описывает запись, кнопки выполняют действия. Одинаковая
               геометрия и явные подписи не дают принять их за два статуса. -->
          <!-- У справочников без статусов (контакт) серая плашка «—» ничего не говорила. -->
          <div v-if="(meta?.statuses ?? []).length || record.statusName" class="flex items-center gap-2">
            <span class="text-xs text-muted-foreground">{{ tr('Статус') }}</span>
            <Badge
              class="h-8 min-w-28 border-transparent px-3 py-0 text-xs font-medium"
              :style="solidBadgeColors(record.statusColor)"
              :title="tr('Текущий статус: {v0}', { v0: record.statusName || tr('не задан') })"
            >{{ record.statusName || '—' }}</Badge>
          </div>
          <div v-if="(buttons.length && mayChange) || (isTicket && !ticketDetailsOpen && finalStatus && !isFinished && !finishButtonConfigured && mayChange)" class="flex flex-wrap items-center gap-2">
            <span class="text-xs text-muted-foreground">{{ tr('Действия') }}</span>
            <Button
              v-for="b in buttons" :key="b.id"
              type="button"
              variant="default"
              size="sm"
              class="h-8 min-w-28 px-3 py-0 text-xs font-medium shadow-none hover:brightness-95"
              :style="solidBadgeColors(b.color)"
              :title="b.targetStatusKey ? tr('Изменить статус: {v0}', { v0: b.label }) : tr('Выполнить действие: {v0}', { v0: b.label })"
              @click="runButton(b)"
            >{{ b.label }}</Button>
            <Button
              v-if="isTicket && !ticketDetailsOpen && finalStatus && !isFinished && !finishButtonConfigured && mayChange"
              type="button"
              size="sm"
              variant="outline"
              class="h-8"
              :disabled="finishing"
              :title="tr('Перевести в статус «{v0}»', { v0: finalStatus.name })"
              @click="finishRecord"
            ><CheckCircle2 class="size-4" /> {{ tr('Завершить') }}</Button>
          </div>
        </div>
        <div v-if="record.objectTypeKey === 'contract'" class="flex flex-wrap gap-3 text-xs">
          <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="switchTab('feed')">{{ tr('Комментарии ·') }} {{ commentCount }}</Button>
          <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="switchTab('files')">{{ tr('Файлы договора') }}</Button>
        </div>
        <!-- Пометка «На удаление»: кто и когда попросил; снять может тот, кто правит запись. -->
        <Banner
          v-if="deleteRequested"
          tone="danger"
          class="items-center py-2"
        >
          <span class="font-medium">{{ tr('На удаление.') }}</span> {{ tr('Попросил(а)') }} {{ deleteRequestLabel }}.
          <template v-if="!canDelete"> {{ tr('Удалит тот, у кого есть право удаления.') }}</template>
          <template #actions>
            <Button v-if="canDelete" type="button" size="xs" variant="destructive-soft" class="px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="deleting" @click="deleteRecord">
              <Trash2 class="size-3.5" /> {{ tr('Удалить') }} </Button>
            <Button v-if="canMarkDeletion" type="button" size="xs" variant="ghost" class="px-2" :disabled="markingDeletion" @click="toggleDeletionRequest(false)"> {{ tr('Снять пометку') }} </Button>
          </template>
        </Banner>
        <Banner
          v-if="recordReturnBanner"
          tone="warning"
          data-test="return-reason-banner"
          class="py-2"
        >
          <span class="font-medium">{{ tr('Возврат с проверки:') }} {{ recordReturnBanner.label }}</span>
          <span v-if="recordReturnBanner.note"> — {{ recordReturnBanner.note }}</span>
        </Banner>
        <Banner
          v-if="contractTermWarning"
          tone="warning"
          class="py-2"
        >
          <template v-if="contractTermWarning === 'unavailable'">{{ tr('Не удалось загрузить часовой пояс организации для сверки дат. Откройте карточку повторно.') }}</template>
          <template v-else-if="contractTermWarning === 'expired' || contractTermWarning === 'missing'">
            <template v-if="contractTermWarning === 'expired'">{{ tr('Дата окончания договора прошла, хотя статус остаётся «Действующий». Проверьте продление или завершите договор.') }}</template>
            <template v-else>{{ tr('У действующего договора не указана дата окончания. Проверьте условия договора и заполните срок, если он предусмотрен.') }}</template> {{ tr('Эти условия нужно уточнить до подключения автоматического выставления документов.') }} </template>
          <template v-else>
            <template v-if="contractTermWarning === 'conflict'">{{ tr('«Окончание» и «Срок» указывают на разные дни в часовом поясе организации.') }}</template>
            <template v-else-if="contractTermWarning === 'reversed'">{{ tr('Начало договора позже окончания.') }}</template>
            <template v-else>{{ tr('В договоре есть некорректная дата.') }}</template> {{ tr('Сверьте даты с договором. До исправления автоматическая смена статуса и напоминания о продлении приостановлены.') }} </template>
        </Banner>
        <div v-if="showCounterpartySummary" class="rounded-lg border border-border bg-muted/20 px-3 py-2 text-sm">
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span class="text-xs font-medium text-muted-foreground">{{ isCounterparty ? tr('Реквизиты контрагента') : tr('Контрагент и реквизиты') }}</span>
            <div class="flex flex-wrap gap-x-3 gap-y-1">
              <Button v-if="summaryPartyId != null && !isCounterparty" type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="openFromGraph(summaryPartyId)">{{ tr('Открыть карточку ↗') }}</Button>
              <Button v-if="summaryPartyId != null && canManageCounterparty" type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="openPartyForm('edit')">{{ tr('Изменить реквизиты') }}</Button>
              <Button v-if="!isCounterparty && canManageCounterparty" type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="pickCounterparty">{{ summaryPartyId != null ? tr('Сменить') : tr('Найти контрагента') }}</Button>
              <Button v-if="!isCounterparty && canManageCounterparty" type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="openPartyForm('create')">{{ tr('Создать контрагента') }}</Button>
            </div>
          </div>
          <template v-if="summaryPartyId != null">
            <Button v-if="!isCounterparty" type="button" variant="link" size="sm" class="mt-1 h-6 max-w-full justify-start px-0 text-left text-sm" @click="openFromGraph(summaryPartyId)"><span class="truncate">{{ record.counterpartyName || `#${summaryPartyId}` }}</span></Button>
            <p v-if="partyText('legal_name') && partyText('legal_name') !== (isCounterparty ? record.title : record.counterpartyName)" class="truncate text-xs text-muted-foreground" :title="partyText('legal_name')">{{ partyText('legal_name') }}</p>
            <div v-if="summaryParty" class="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
              <span v-if="partyText('inn')">{{ tr('ИНН') }} {{ partyText('inn') }}</span>
              <span v-if="partyText('kpp')">{{ tr('КПП') }} {{ partyText('kpp') }}</span>
              <span v-if="partyText('ogrn')">{{ tr('ОГРН') }} {{ partyText('ogrn') }}</span>
              <span v-if="partyText('legal_address') || partyText('address')" class="min-w-0 truncate" :title="partyText('legal_address') || partyText('address')">{{ partyText('legal_address') || partyText('address') }}</span>
              <a v-if="partyText('phone')" class="inline-flex min-h-6 items-center text-primary hover:underline" :href="`tel:${partyText('phone')}`">{{ partyText('phone') }}</a>
              <CallButton v-if="partyText('phone')" :record-id="record.id" :phone="partyText('phone')" compact />
              <a v-if="partyText('email')" class="inline-flex min-h-6 items-center text-primary hover:underline" :href="`mailto:${partyText('email')}`">{{ partyText('email') }}</a>
              <span v-if="!partyText('inn')" class="text-status-warning-fg">{{ tr('ИНН не заполнен — проверьте карточку') }}</span>
            </div>
            <p v-if="counterpartyCardError" class="mt-1 text-xs text-destructive">{{ tr('Не удалось загрузить реквизиты. Откройте карточку контрагента.') }}</p>
          </template>
          <p v-else class="mt-1 text-xs text-muted-foreground">{{ tr('Связь не указана — найдите или создайте контрагента.') }}</p>
          <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-border/60 pt-2 text-xs">
            <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="switchTab('feed', () => { feedFilter = 'all'; })">{{ tr('Все действия') }}</Button>
            <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="switchTab('changes')">{{ tr('История изменений') }}</Button>
            <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="switchTab('documents')">{{ tr('Документы') }}</Button>
            <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" data-test="crm-collections-link" @click="switchTab('collections')">{{ tr('Взыскание') }}</Button>
          </div>
        </div>
        <!-- Установленная версия продукта и обещания заказчику (GitLab #418) -->
        <div
          v-if="isDeliveryTargetRecord && hasCustomerDeliveriesOrPromises && customerDeliverySummary"
          class="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs"
          data-test="crm-deliveries-banner"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <Package class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> {{ tr('Версия у заказчика и обещания') }} </span>
            <span
              v-if="customerDeliverySummary.stats.maxVersionsBehind > 0"
              class="rounded-full border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-xs font-medium text-status-warning-fg"
              data-test="crm-deliveries-lag"
            > {{ tr('Отстаёт на') }} {{ customerDeliverySummary.stats.maxVersionsBehind }} {{ tr('верс.') }} </span>
            <span
              v-else-if="customerDeliverySummary.installedVersions.length > 0"
              class="rounded-full border border-status-success-border bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-fg"
            > {{ tr('Актуальная версия') }} </span>
          </div>
          <div v-if="customerDeliverySummary.installedVersions.length" class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            <span v-for="inst in customerDeliverySummary.installedVersions" :key="inst.id">
              <strong class="font-medium text-foreground">{{ inst.versionLabel }}</strong>
              ({{ inst.environment }}) · {{ inst.projectName }}
            </span>
          </div>
          <div v-if="slippingCustomerPromises.length" class="mt-1.5 space-y-1">
            <p
              v-for="pr in slippingCustomerPromises.slice(0, 3)"
              :key="pr.id"
              class="flex items-center gap-1.5 rounded border px-2 py-1"
              :class="pr.missed
                ? 'border-status-danger-border bg-status-danger-bg text-status-danger-fg'
                : 'border-status-warning-border bg-status-warning-bg text-status-warning-fg'"
              data-test="crm-deliveries-slip-item"
            >
              <AlertTriangle class="size-3.5 shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate font-medium">{{ pr.title }}</span>
              <span v-if="pr.slipReason" class="shrink-0">{{ pr.slipReason }}</span>
            </p>
          </div>
          <p v-else-if="customerDeliverySummary.stats.openPromises > 0" class="mt-1 text-muted-foreground"> {{ tr('Открытых обещаний:') }} {{ customerDeliverySummary.stats.openPromises }} {{ tr('(рисков срыва нет).') }} </p>
        </div>
        <!-- быстрые действия (как зелёный тулбар в Planfix); для обращений сворачиваются с мета-блоком -->
        <Toolbar
          v-if="!isTicket || ticketDetailsOpen"
          variant="plain"
          :aria-label="tr('Быстрые действия с записью')"
          class="gap-1.5 pt-0.5"
        >
          <!-- Набор зависит от открытого раздела: в «Описании» комментарий и
               подзадача не к месту, там нужны выгрузка и печать. -->
          <template v-if="activeTab === 'page'">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button type="button" size="sm" variant="outline"><Download class="size-4" /> {{ tr('Выгрузить') }}</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem @select="exportPage('md')">Markdown (.md)</DropdownMenuItem>
                <DropdownMenuItem @select="exportPage('html')">{{ tr('Веб-страница (.html)') }}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </template>
          <template v-else>
            <Button v-if="mayComment" type="button" size="sm" variant="outline" @click="addCommentAction"><MessageSquare class="size-4" /> {{ tr('Комментарий') }}</Button>
            <template v-if="mayAddChild">
              <template v-if="addingSubtask">
                <input
                  ref="subtaskInput"
                  v-model="newSubtaskTitle"
                  type="text"
                  :placeholder="tr('Название подзадачи')"
                  class="h-8 w-56 rounded-md border border-border bg-background px-2 text-sm outline-none focus:border-primary"
                  :disabled="creatingChild"
                  @keydown.enter.prevent="addSubtask"
                  @keydown.esc.prevent="cancelSubtask"
                />
                <Button type="button" variant="default" size="sm" :disabled="creatingChild || !newSubtaskTitle.trim()" @click="addSubtask"> {{ tr('Создать') }} </Button>
                <Button type="button" size="sm" variant="ghost" :disabled="creatingChild" @click="cancelSubtask"> {{ tr('Отмена') }} </Button>
              </template>
              <Button v-else type="button" size="sm" variant="outline" :disabled="creatingChild" @click="startSubtask">
                <ListPlus class="size-4" /> {{ tr('Подзадача') }} </Button>
              <TaskFromTemplate
                v-if="isLinkTarget && record.id === shownId && !addingSubtask && rights?.edit && rights.addChild
                  && currentUser && currentUser.isStaff !== false && (record.projectId == null || record.projectName != null)"
                :key="record.id" :parent-id="record.id" :project-id="record.projectId" :people="users"
                @created="reload"
              />
            </template>
          </template>
          <Button v-if="mayEdit" type="button" size="sm" variant="outline" @click="editRecord"><Pencil class="size-4" /> {{ tr('Редактировать') }}</Button>
          <!-- «Завершить» встроенное показываем только тогда, когда такого
               перехода нет среди настроенных кнопок: иначе рядом стояли две
               кнопки, делающие ровно одно и то же. -->
          <Button
            v-if="finalStatus && !isFinished && !finishButtonConfigured && mayChange"
            type="button"
            size="sm"
            variant="outline"
            :disabled="finishing"
            :title="tr('Перевести в статус «{v0}»', { v0: finalStatus.name })"
            @click="finishRecord"
          ><CheckCircle2 class="size-4" /> {{ tr('Завершить') }}</Button>
          <Button type="button" size="sm" variant="outline" :disabled="printing" @click="printRecord"><Printer class="size-4" /> {{ printing ? tr('Готовим к печати…') : tr('Напечатать') }}</Button>

          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button type="button" size="icon-sm" variant="outline" :title="tr('Ещё действия')" :aria-label="tr('Ещё действия')"><MoreHorizontal class="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" class="w-60">
              <DropdownMenuItem @select="openMerge">
                <Network class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Объединить с записью…') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem @select="calendarOpen = true">
                <CalendarClock class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Добавить в календарь…') }}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem @select="cloneRecord">
                <CopyPlus class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Сделать копию') }}</span>
              </DropdownMenuItem>
              <DropdownMenuItem :disabled="printing" @select="printRecord">
                <Printer class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Напечатать') }}</span>
              </DropdownMenuItem>
              <template v-if="!canDelete && canMarkDeletion">
                <DropdownMenuSeparator />
                <DropdownMenuItem v-if="!deleteRequested" @select="toggleDeletionRequest(true)">
                  <Trash2 class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Поставить на удаление') }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem v-else @select="toggleDeletionRequest(false)">
                  <Trash2 class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Снять пометку «На удаление»') }}</span>
                </DropdownMenuItem>
              </template>
              <template v-if="canDelete">
                <DropdownMenuSeparator />
                <DropdownMenuItem @select="deleteRecord">
                  <Trash2 class="size-4 text-muted-foreground" /> <span class="flex-1">{{ tr('Удалить') }}</span>
                </DropdownMenuItem>
                <DropdownMenuItem v-if="children.length" @select="deleteWithChildren">
                  <Trash2 class="size-4 text-destructive" />
                  <span class="flex-1 text-destructive">{{ tr('Удалить с подзадачами (') }}{{ children.length }})</span>
                </DropdownMenuItem>
              </template>
            </DropdownMenuContent>
          </DropdownMenu>
        </Toolbar>
      </div>

    <AddToCalendarDialog v-model:open="calendarOpen" :record-id="record.id" :title="record.title" />

    <DevBlockedMoveDialog v-if="isTask" ref="blockerDialog" :key="record.id" />
    <DevReturnReasonDialog v-if="isTask" ref="returnReasonDialog" :key="`rr-${record.id}`" />

    <Dialog :open="!!childrenQuestion" @update:open="(open) => { if (!open) answerChildrenQuestion(false); }">
      <DialogContent v-if="childrenQuestion" class="max-w-md" :description="childrenQuestion.message">
        <DialogHeader><DialogTitle>{{ tr('Завершить задачу и подзадачи?') }}</DialogTitle></DialogHeader>
        <p class="whitespace-pre-line break-words text-sm">{{ childrenQuestion.message }}</p>
        <p class="text-sm text-muted-foreground">{{ tr(CLOSE_WITH_CHILDREN_HELP.effect) }} {{ tr(CLOSE_WITH_CHILDREN_HELP.undo) }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="default" @click="answerChildrenQuestion(false)">{{ tr('Отмена') }}</Button>
          <Button v-if="children.length" type="button" variant="outline" size="default" @click="showChildren">{{ tr('К подзадачам') }}</Button>
          <Button type="button" variant="default" size="default" @click="answerChildrenQuestion(true)">{{ tr('Закрыть все') }}</Button>
        </div>
      </DialogContent>
    </Dialog>

    <!-- Выбор записи для объединения: ищем по названию, номер знать не нужно. -->
    <Dialog v-model:open="mergeOpen">
      <DialogContent class="max-w-lg">
        <DialogHeader><DialogTitle>{{ tr('Объединить с записью') }}</DialogTitle></DialogHeader>
        <p class="text-xs text-muted-foreground"> {{ tr('Лента, вложения, подзадачи и исполнители переедут в выбранную запись, а текущая') }} {{ canDelete ? tr('будет удалена в Корзину.') : tr('останется с пометкой «На удаление»: удалять записи этого типа вы не вправе.') }}
        </p>
        <Input v-model="mergeQuery" :placeholder="tr('Найти запись по названию…')" class="h-9" autofocus />
        <div class="max-h-72 min-h-24 overflow-y-auto rounded-md border border-border">
          <p v-if="mergeSearching" class="px-3 py-6 text-center text-sm text-muted-foreground">{{ tr('Ищем…') }}</p>
          <p v-else-if="mergeQuery.trim().length < 2" class="px-3 py-6 text-center text-sm text-muted-foreground"> {{ tr('Введите хотя бы два символа') }} </p>
          <p v-else-if="!mergeHits.length" class="px-3 py-6 text-center text-sm text-muted-foreground"> {{ tr('Ничего не найдено') }} </p>
          <Button
            v-for="h in mergeHits" :key="h.id"
            type="button"
            variant="ghost"
            size="sm"
            class="h-auto w-full justify-start gap-2 rounded-none border-0 border-b border-border/60 px-3 py-2 text-left font-normal"
            :disabled="merging"
            @click="mergeInto(h)"
          >
            <span class="shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-xs tabular-nums">#{{ h.id }}</span>
            <span class="min-w-0 flex-1 truncate text-sm">{{ h.title }}</span>
            <span class="shrink-0 text-xs text-muted-foreground">{{ h.objectTypeName }}</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="partyDialogOpen">
      <DialogContent class="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader class="shrink-0">
          <DialogTitle>{{ partyEditingId == null ? tr('Создать контрагента') : tr('Изменить реквизиты контрагента') }}</DialogTitle>
        </DialogHeader>
        <p class="shrink-0 text-xs text-muted-foreground">
          <template v-if="partyEditingId != null">{{ tr('Изменения будут видны во всех связанных записях. Прежние значения останутся в истории карточки.') }}</template>
          <template v-else>{{ tr('Новый контрагент появится в справочнике и будет привязан к этой записи.') }} {{ record.counterpartyId != null ? tr('Прежний контрагент сохранится в справочнике; связь можно вернуть через «Сменить».') : tr('Связь можно позже изменить.') }}</template>
        </p>
        <!-- novalidate: ошибки показываем свои, по-русски, а не подсказку браузера. -->
        <form class="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden" novalidate @submit.prevent="savePartyForm">
          <div class="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="flex flex-col gap-1 text-xs font-medium sm:col-span-2"> {{ tr('Название в справочнике *') }} <Input v-model="partyDraft.title" maxlength="500" :placeholder="tr('ООО «Ромашка»')" autofocus />
            </label>
            <div class="flex flex-col gap-1 text-xs font-medium">
              <span>{{ tr('Тип контрагента') }}</span>
              <Select v-model="partyDraft.kind">
                <SelectTrigger class="h-9" :aria-label="tr('Тип контрагента')"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Компания">{{ tr('Компания') }}</SelectItem>
                  <SelectItem value="ИП">{{ tr('ИП') }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label
              v-for="field in PARTY_FIELDS" :key="field.key"
              class="flex flex-col gap-1 text-xs font-medium"
              :class="['legal_name', 'legal_address', 'signer'].includes(field.key) ? 'sm:col-span-2' : ''"
            >
              {{ field.label }}
              <Input
                v-model="partyDraft[field.key]"
                :type="field.key === 'phone' ? 'tel' : 'text'"
                :inputmode="field.key === 'email' ? 'email' : undefined"
                :placeholder="field.label"
                :aria-invalid="partyErrors[field.key] ? 'true' : undefined"
              />
              <span v-if="partyErrors[field.key]" class="font-normal text-destructive" role="alert">{{ partyErrors[field.key] }}</span>
            </label>
          </div>
          <div v-if="partyEditingId == null && /^(?:\d{10}|\d{12})$/.test(partyDraft.inn.trim())" class="rounded-md border border-border bg-muted/30 p-3 text-xs">
            <p v-if="partyDuplicateBusy" class="text-muted-foreground">{{ tr('Проверяем ИНН по справочнику…') }}</p>
            <div v-else-if="partyDuplicateError" class="flex items-center gap-2 text-destructive"> {{ tr('Не удалось проверить ИНН на совпадения.') }} <Button type="button" variant="link" size="xs" class="h-auto p-0 text-destructive underline" @click="partyDuplicateRetry++">{{ tr('Повторить') }}</Button>
            </div>
            <template v-else-if="partyDuplicateHits.length">
              <p class="font-medium">{{ tr('С таким ИНН уже есть контрагент:') }}</p>
              <div v-for="hit in partyDuplicateHits" :key="hit.id" class="mt-1 flex items-center justify-between gap-2">
                <span class="min-w-0">
                  <span class="block truncate">{{ hit.title }} · #{{ hit.id }}</span>
                  <span v-if="typeof hit.data.kpp === 'string' || typeof hit.data.legal_name === 'string'" class="block truncate text-muted-foreground">
                    <template v-if="typeof hit.data.kpp === 'string'">{{ tr('КПП') }} {{ hit.data.kpp }}</template>
                    <template v-if="typeof hit.data.legal_name === 'string'"> · {{ hit.data.legal_name }}</template>
                  </span>
                </span>
                <Button type="button" variant="link" size="xs" class="h-auto shrink-0 p-0 font-normal" :disabled="partySaving" @click="useExistingParty(hit.id)">{{ tr('Выбрать') }}</Button>
              </div>
              <label class="mt-3 flex items-start gap-2 text-muted-foreground">
                <input v-model="partyDuplicateAcknowledged" type="checkbox" class="mt-0.5" /> {{ tr('Это отдельный контрагент или филиал — создать новую карточку с тем же ИНН') }} </label>
            </template>
            <p v-else class="text-muted-foreground">{{ tr('Совпадений по ИНН нет.') }}</p>
          </div>
          </div>
          <div class="flex shrink-0 justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="outline" size="default" :disabled="partySaving" @click="partyDialogOpen = false">{{ tr('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="partySaving || !partyDraft.title.trim() || Object.keys(partyErrors).length > 0 || (partyEditingId == null && (partyDuplicateBusy || partyDuplicateError || (partyDuplicateHits.length > 0 && !partyDuplicateAcknowledged)))">{{ partySaving ? tr('Сохраняем…') : partyEditingId == null ? tr('Создать и привязать') : tr('Сохранить') }}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Диалог эскалации обращения в Разработку → Разбор -->
    <Dialog :open="escalateDialogOpen" @update:open="onEscalateOpenChange">
      <DialogContent
        v-if="escalateDialogOpen"
        class="sm:max-w-lg"
        :description="tr('Передать обращение в Разработку → Разбор')"
        data-test="ticket-escalate-dialog"
      >
        <DialogHeader>
          <DialogTitle class="flex items-center gap-2">
            <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Code2 class="size-4" />
            </span> {{ tr('Передать в разработку') }} </DialogTitle>
        </DialogHeader>
        <p class="text-sm text-muted-foreground"> {{ tr('Создаст отдельную задачу в разделе «Разработка → Разбор» и свяжет её с этим обращением.') }} </p>
        <form class="flex flex-col gap-3.5" @submit.prevent="submitEscalateToDev">
          <div class="space-y-1.5">
            <Label for="esc-title" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Название задачи') }} </Label>
            <Input
              id="esc-title"
              v-model="escalateTitle"
              :disabled="escalateBusy"
              :placeholder="tr('Краткое название дефекта или доработки')"
              data-test="escalate-title"
            />
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <div class="space-y-1.5">
              <Label for="esc-project" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Проект разработки') }} </Label>
              <Select v-model="escalateProjectId" :disabled="escalateBusy">
                <SelectTrigger id="esc-project" class="h-9 w-full min-w-0" :aria-label="tr('Проект разработки')" data-test="escalate-project">
                  <SelectValue :placeholder="tr('Без проекта')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="ESCALATE_NO_PROJECT">{{ tr('Без проекта (по умолчанию)') }}</SelectItem>
                  <SelectItem v-for="p in escalateProjects" :key="p.id" :value="String(p.id)">{{ p.title }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div class="space-y-1.5">
              <Label for="esc-severity" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Критичность') }} </Label>
              <Select
                :model-value="escalateSeverity"
                :disabled="escalateBusy"
                @update:model-value="escalateSeverity = ($event as EscalateSeverity)"
              >
                <SelectTrigger id="esc-severity" class="h-9 w-full min-w-0" :aria-label="tr('Критичность')" data-test="escalate-severity">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="sev in ESCALATE_SEVERITIES" :key="sev.value" :value="sev.value">{{ sev.label }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div class="space-y-1.5">
            <Label for="esc-summary" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Описание для разработки') }} </Label>
            <Textarea
              id="esc-summary"
              v-model="escalateSummary"
              :disabled="escalateBusy"
              class="min-h-[88px]"
              :placeholder="tr('Шаги воспроизведения, ожидаемый и фактический результат, влияние на клиента…')"
              data-test="escalate-summary"
            />
          </div>
          <label class="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg border border-border px-3 py-2 transition-colors hover:bg-row-hover">
            <Checkbox
              :disabled="escalateBusy"
              :model-value="escalatePauseSla"
              :aria-label="tr('Приостановить SLA обращения (Ждёт клиента)')"
              data-test="escalate-pause-sla"
              @update:model-value="escalatePauseSla = $event === true"
            />
            <span class="text-sm text-foreground">{{ tr('Приостановить SLA обращения (Ждёт клиента)') }}</span>
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" size="default" :disabled="escalateBusy" @click="escalateDialogOpen = false"> {{ tr('Отмена') }} </Button>
            <Button type="submit" variant="default" size="default" :disabled="escalateBusy || !escalateTitle.trim()" data-test="escalate-submit">
              <Loader2 v-if="escalateBusy" class="size-4 animate-spin" />
              <Code2 v-else class="size-4" />
              {{ escalateBusy ? tr('Отправляем…') : tr('Передать в разработку') }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

      <!-- ── Тело: главная колонка + инфо-панель + правый цветной рейл разделов (Planfix) ── -->
      <Tabs :model-value="activeTab" orientation="vertical" class="flex min-h-0 flex-1 max-md:flex-none max-md:overflow-visible" @update:model-value="onTabUpdate">
        <!-- main + панель свойств: в ряд на ≥md, стопкой на узких экранах (доступ к редактированию и на телефоне) -->
        <div class="relative flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
        <!-- Главная колонка -->
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">

            <!-- Лента -->
            <TabsContent value="feed" class="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden max-md:flex-none max-md:overflow-visible">
              <!-- очередь обращения: сколько ждёт и «Взять в работу» — над лентой, не уезжает при прокрутке -->
              <TicketQueueBar v-if="queueTicket" :ticket="queueTicket" :user-id="currentUser?.id ?? null" :can-take="mayChange && mayAddMembers" :support-line="currentSupportLine" @taken="reload" @spam="reload" />
              <div class="flex shrink-0 items-center px-5 pt-3 max-md:px-3">
                <SegmentedControl
                  v-model="feedFilter"
                  :options="feedFilterOptions"
                  mode="radio"
                  size="xs"
                  :aria-label="tr('Фильтр ленты')"
                />
              </div>

              <div class="flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
                <DealNextAction
                  v-if="record.objectTypeKey === 'deal'"
                  :key="record.id"
                  :record-id="record.id"
                  :data="record.data"
                  :may-edit="mayEdit"
                  :visible-field-keys="meta?.fields.map(field => field.key) ?? []"
                  :read-only-field-keys="record.readOnlyFieldKeys ?? []"
                  :status-since="record.statusSince"
                  :active="meta?.statuses.find(s => s.id === record?.statusId)?.active !== false"
                  class="mb-4"
                  @changed="reload"
                />
                <MeetingOutcomesSection
                  v-if="record.objectTypeKey === 'meeting'"
                  :key="`meeting-${record.id}`"
                  :meeting-id="record.id"
                  :users="users"
                  class="mb-4"
                  @open-record="openFromGraph"
                  @changed="reload"
                />
                <!-- Компактная 1-строчная сводка обращения (TEAM-005): вторичные поля, договор и SLA
                     свёрнуты по умолчанию, чтобы переписка сразу открывалась выше сгиба. -->
                <div
                  v-if="isTicket"
                  class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border/80 bg-muted/30 px-3 py-1.5 text-xs"
                  data-test="ticket-meta-summary"
                >
                  <span
                    class="inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-xs font-medium"
                    :class="currentSupportLine === 'l2'
                      ? 'border-primary/30 bg-primary/10 text-primary'
                      : 'border-border bg-surface-card text-foreground'"
                    data-test="ticket-support-line-badge"
                  >{{ supportLineLabel }}</span>
                  <span v-if="record.contactId != null" class="min-w-0 truncate">
                    <span class="text-muted-foreground">{{ tr('Клиент:') }} </span>
                    <Button type="button" variant="link" size="xs" class="h-6 px-0" @click="openFromGraph(record.contactId)">{{ record.contactName ?? ('#' + record.contactId) }}</Button>
                  </span>
                  <span v-if="record.counterpartyId != null" class="min-w-0 truncate">
                    <span class="text-muted-foreground">{{ tr('Организация:') }} </span>
                    <Button type="button" variant="link" size="xs" class="h-6 px-0 font-normal" @click="openFromGraph(record.counterpartyId)">{{ record.counterpartyName ?? ('#' + record.counterpartyId) }}</Button>
                  </span>
                  <span class="min-w-0 truncate">
                    <span class="text-muted-foreground">{{ tr('Исполнитель:') }} </span>
                    <span class="text-foreground">{{ assigneesMain.length ? assigneesMain.map((a) => a.name).join(', ') : '—' }}</span>
                  </span>
                  <span
                    v-if="isTicketSlaPaused(record)"
                    class="inline-flex shrink-0 items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                    data-test="ticket-sla-paused"
                  >{{ tr('SLA на паузе') }}</span>
                  <span v-else-if="slaDeadline" class="shrink-0" :class="slaOverdue ? 'font-medium text-destructive' : ''">
                    <span class="text-muted-foreground">{{ tr('Ответить до:') }} </span>
                    {{ formatDateTime(slaDeadline) }}
                    <span v-if="ticketSla" :class="DEADLINE_TONE[ticketSla.tone]"> · {{ ticketSla.text }}</span>
                    <span v-else-if="slaOverdue"> {{ tr('· просрочено') }}</span>
                  </span>
                  <div class="ml-auto flex flex-wrap items-center gap-1.5">
                    <Button
                      v-if="canOperateTicket && !isFinished"
                      type="button"
                      variant="outline"
                      size="xs"
                      class="shrink-0 gap-1 px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                      :disabled="lineTransferBusy"
                      data-test="ticket-transfer-line"
                      @click="transferSupportLine"
                    >
                      <ArrowRightLeft class="size-3.5 text-muted-foreground" />
                      {{ lineTransferBusy ? tr('Переводим…') : (nextSupportLine === 'l2' ? tr('На 2-ю линию') : tr('На 1-ю линию')) }}
                    </Button>
                    <Button
                      v-if="canOperateTicket"
                      type="button"
                      variant="secondary"
                      size="xs"
                      class="shrink-0 gap-1 border-primary/30 bg-primary/10 px-2 text-primary hover:bg-primary/15 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                      :disabled="escalateBusy"
                      data-test="ticket-escalate-dev"
                      @click="openEscalateDialog"
                    >
                      <Code2 class="size-3.5" /> {{ tr('В разработку') }} </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      class="shrink-0 gap-1 px-2 text-primary hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3.5"
                      :aria-expanded="ticketDetailsOpen"
                      data-test="ticket-details-toggle"
                      @click="ticketDetailsOpen = !ticketDetailsOpen"
                    >
                      {{ ticketDetailsOpen ? tr('Скрыть детали') : tr('Детали') }}
                      <ChevronUp v-if="ticketDetailsOpen" class="size-3.5" />
                      <ChevronDown v-else class="size-3.5" />
                    </Button>
                  </div>
                </div>
                <!-- Статус связанной задачи разработки и версия исправления (GitLab #417) -->
                <div
                  v-if="isTicket && ticketDevStatus && ticketDevStatus.tasks.length > 0"
                  class="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-card px-3 py-2 text-xs"
                  data-test="ticket-dev-status"
                >
                  <span class="inline-flex shrink-0 items-center gap-1 font-medium text-muted-foreground">
                    <Code2 class="size-3.5" aria-hidden="true" /> {{ tr('Разработка:') }} </span>
                  <div
                    v-for="dt in ticketDevStatus.tasks"
                    :key="dt.id"
                    class="flex flex-wrap items-center gap-1.5"
                    :data-test="`ticket-dev-task-${dt.id}`"
                  >
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      class="h-6 gap-1 px-0"
                      :title="dt.title"
                      @click="openFromGraph(dt.id)"
                    >
                      <span class="font-mono">{{ dt.key }}</span>
                      <span class="max-w-48 truncate">{{ dt.title }}</span>
                    </Button>
                    <span
                      class="inline-flex min-h-6 items-center rounded-md border border-border bg-muted/60 px-2 py-0.5 text-xs text-foreground"
                      :data-test="`ticket-dev-stage-${dt.id}`"
                    >
                      {{ dt.statusName ?? dt.statusKey ?? tr('В очереди') }}<template v-if="ticketDevStageLabel(dt.stage, dt.columnName)"> · {{ ticketDevStageLabel(dt.stage, dt.columnName) }}</template>
                    </span>
                    <span
                      v-if="dt.fixedInVersion"
                      class="inline-flex min-h-6 items-center gap-1 rounded-md border border-status-success-border bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-fg"
                      data-test="ticket-fixed-in-version"
                    >
                      <CheckCircle2 class="size-3.5 shrink-0" aria-hidden="true" /> {{ tr('Исправлено в версии') }} {{ dt.fixedInVersion }}
                    </span>
                    <span
                      v-else-if="dt.targetVersion"
                      class="inline-flex min-h-6 items-center rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground"
                      data-test="ticket-target-version"
                    > {{ tr('План:') }} {{ dt.targetVersion }}
                    </span>
                  </div>
                </div>
                <div
                  v-if="isTicket && !ticketDetailsOpen && record.counterpartyId == null && record.data?.needsCompany === true"
                  class="mb-3 rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-fg"
                > {{ tr('Организация клиента не указана — уровень SLA «Базовый». Укажите её здесь — она запишется клиенту и перейдёт во все его открытые обращения.') }} <QuickContactForm v-if="record.contactId != null" class="mt-2 text-foreground" :contact-id="record.contactId" :contact-title="record.contactName ?? null" @saved="reload" />
                </div>
                <!-- сводка деталей СВЕРХУ (как главная карточка Planfix): два столбца + поля записи -->
                <div v-if="!isTicket || ticketDetailsOpen" class="mb-5 grid grid-cols-1 gap-x-8 border-b pb-3 text-sm sm:grid-cols-2" data-test="record-meta-grid">
                  <!-- Обращение: клиент — человек, «Контрагент» — его организация (0131) -->
                  <div v-if="record.objectTypeKey === 'ticket' && record.contactId != null" class="border-b border-border/60 py-2 sm:col-span-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Клиент') }}</div>
                    <Button type="button" variant="link" size="sm" class="mt-0.5 h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.contactId)">{{ record.contactName ?? ('#' + record.contactId) }}</Button>
                  </div>
                  <!-- Только когда приём сам пометил «нужно юрлицо» (needsCompany): без
                       флага плашка висела на всех 19 616 обращениях из Planfix
                       (аудит 16.10.2026), где уровень SLA так не считался. -->
                  <div
                    v-if="record.objectTypeKey === 'ticket' && record.counterpartyId == null && record.data?.needsCompany === true"
                    class="rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-fg sm:col-span-2"
                  > {{ tr('Организация клиента не указана — уровень SLA «Базовый». Укажите её здесь — она запишется клиенту и перейдёт во все его открытые обращения.') }} <QuickContactForm v-if="record.contactId != null" class="mt-2 text-foreground" :contact-id="record.contactId" :contact-title="record.contactName ?? null" @saved="reload" />
                  </div>
                  <div v-if="record.counterpartyId != null" class="border-b border-border/60 py-2 sm:col-span-2">
                    <div class="text-xs text-muted-foreground">{{ record.objectTypeKey === 'ticket' ? tr('Организация') : tr('Контрагент') }}</div>
                    <Button type="button" variant="link" size="sm" class="mt-0.5 h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.counterpartyId)">{{ record.counterpartyName ?? ('#' + record.counterpartyId) }}</Button>
                  </div>
                  <div v-if="record.projectId != null" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Проект') }}</div>
                    <Button type="button" variant="link" size="sm" class="mt-0.5 h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.projectId)">{{ record.projectName ?? ('#' + record.projectId) }}</Button>
                  </div>
                  <div v-if="record.parentId != null" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Родитель') }}</div>
                    <Button type="button" variant="link" size="sm" class="mt-0.5 h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.parentId)">{{ record.parentTitle ?? ('#' + record.parentId) }}</Button>
                  </div>
                  <!-- Постановщик: обязателен по правилам, но в карточке его не
                       было — «кто это придумал» выяснялось на словах. -->
                  <div class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground" :title="tr(FIELD_HINTS.author!)">{{ tr('Постановщик') }}</div>
                    <div class="mt-0.5">{{ authorLabel || '—' }}</div>
                  </div>
                  <div class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Исполнители') }}</div>
                    <div class="mt-0.5 flex flex-wrap gap-x-2 gap-y-1">
                      <span v-for="a in assigneesMain" :key="a.id" class="text-primary">{{ a.name }}</span>
                      <span v-if="!assigneesMain.length" class="text-muted-foreground">—</span>
                    </div>
                  </div>
                  <div v-if="observers.length" class="border-b border-border/60 py-2" :title="OBSERVER_HINT">
                    <div class="text-xs text-muted-foreground">{{ tr('Наблюдатели') }}</div>
                    <div class="mt-0.5 flex flex-wrap gap-x-2 gap-y-1">
                      <span v-for="a in observers" :key="a.id">{{ a.name }}</span>
                    </div>
                  </div>
                  <div v-if="record.startAt" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Старт') }}</div>
                    <div class="mt-0.5">{{ formatDate(record.startAt) }}</div>
                  </div>
                  <div v-if="record.dueAt" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Срок') }}</div>
                    <div class="mt-0.5">{{ formatDate(record.dueAt) }}</div>
                  </div>
                  <div v-if="isTicket" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Линия ТП') }}</div>
                    <div class="mt-0.5">{{ supportLineLabel }}</div>
                  </div>
                  <div v-if="record.teamName" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Команда') }}</div>
                    <div class="mt-0.5">{{ record.teamName }}</div>
                  </div>
                  <!-- Срок SLA: до какого времени надо ответить в текущем статусе.
                       Дедлайн считался по лимиту статуса, но в карточке не
                       показывался — в обращении стоял только «Уровень SLA —». -->
                  <div v-if="isTicketSlaPaused(record) || slaDeadline" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Ответить до') }}</div>
                    <div v-if="isTicketSlaPaused(record)" class="mt-0.5 text-muted-foreground"> {{ tr('SLA на паузе') }}<template v-if="slaDeadline"> {{ tr('(прежний срок:') }} {{ formatDateTime(slaDeadline) }})</template>
                    </div>
                    <div v-else-if="slaDeadline" class="mt-0.5" :class="slaOverdue ? 'font-medium text-destructive' : ''">
                      {{ formatDateTime(slaDeadline) }}
                      <span v-if="ticketSla" :class="DEADLINE_TONE[ticketSla.tone]"> · {{ ticketSla.text }}</span>
                      <span v-else-if="slaOverdue"> {{ tr('— просрочено') }}</span>
                    </div>
                  </div>
                  <!-- Приоритет задачи: панель доски пишет его в data.priority,
                       и в полной карточке он не показывался вовсе. -->
                  <div v-if="priorityLabel" class="border-b border-border/60 py-2" :title="tr(FIELD_HINTS.priority!)">
                    <div class="text-xs text-muted-foreground">{{ tr('Приоритет') }}</div>
                    <div class="mt-0.5">{{ priorityLabel }}</div>
                  </div>
                  <!-- Код: ссылка на коммит должна быть в самой задаче и
                       кликаться. Кладёт вебхук GitLab, агент через link_commit
                       или человек руками — в панели «Разработки» тем же полем. -->
                  <div v-if="commits.length" class="border-b border-border/60 py-2" :title="tr(FIELD_HINTS.commits!)">
                    <div class="text-xs text-muted-foreground">{{ tr('Код') }}</div>
                    <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <a
                        v-for="c in commits" :key="c.sha"
                        :href="c.url ?? undefined" target="_blank" rel="noopener"
                        class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-primary hover:underline"
                        :title="[c.title, c.agent ? tr('работал {v0}', { v0: c.agent }) : ''].filter(Boolean).join(' · ')"
                      >{{ c.sha }}</a>
                    </div>
                  </div>
                  <!-- Кто из агентов исполнял: коммит подписан человеком с его
                       машины, и без этой строки работа агента не видна. -->
                  <div v-if="agentsWorked.length" class="border-b border-border/60 py-2" :title="tr(FIELD_HINTS.agent!)">
                    <div class="text-xs text-muted-foreground">{{ tr('Исполнял агент') }}</div>
                    <div class="mt-0.5">{{ agentsWorked.join(', ') }}</div>
                  </div>
                  <!-- Токены: во что обошлась работа агента. Вход, выход и кэш
                       врозь — они стоят по-разному. -->
                  <div
                    v-for="row in tokenRows" :key="row.key"
                    v-show="hasUsage"
                    class="border-b border-border/60 py-2"
                    :title="FIELD_HINTS[row.key] ? tr(FIELD_HINTS[row.key]!) : undefined"
                  >
                    <div class="text-xs text-muted-foreground">{{ row.label }}</div>
                    <div class="mt-0.5 tabular-nums">
                      {{ row.value > 0 ? row.value.toLocaleString(intlLocale()) : '—' }}
                    </div>
                  </div>
                  <!-- сделки контрагента: число и сумма -->
                  <div v-if="dealsSum && dealsSum.count > 0" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ tr('Сделки') }}</div>
                    <div class="mt-0.5">
                      {{ dealsSum.count }}<template v-if="dealsSum.sum != null"> {{ tr('на') }} {{ formatMoney(dealsSum.sum, { fractionDigits: 0 }) }}</template>
                    </div>
                  </div>
                  <!-- кастомные поля записи (read-only сводка) -->
                  <div v-for="f in summaryFields" :key="f.key" class="border-b border-border/60 py-2">
                    <div class="text-xs text-muted-foreground">{{ f.name }}</div>
                    <!-- «Организация» ведёт в карточку юрлица: связь есть в
                         data.companyId, но значение было простым текстом. -->
                    <Button
                      v-if="f.key === 'organization' && companyId"
                      type="button"
                      variant="link"
                      size="sm"
                      class="mt-0.5 h-auto justify-start whitespace-normal break-words p-0 text-left text-sm font-normal underline-offset-2"
                      @click="openMentionedRecord(companyId)"
                    >{{ fieldText(f) }}</Button>
                    <div v-else class="mt-0.5 break-words">{{ fieldText(f) }}</div>
                  </div>
                  <!-- Прогресс проекта — доля закрытых задач; ручного поля больше нет (0212). -->
                  <div v-if="record.objectTypeKey === 'project'" class="border-b border-border/60 py-2" :title="tr('Доля закрытых задач проекта: считается сама, руками не задаётся')">
                    <div class="text-xs text-muted-foreground">{{ tr('Прогресс') }}</div>
                    <div class="mt-0.5">{{ projectProgressLabel(projectProgress) }}</div>
                    <Progress v-if="projectProgress?.percent != null" class="mt-1 h-1.5" :model-value="projectProgress.percent" />
                  </div>
                </div>
                <div class="flex flex-col gap-5">
                  <!-- ── Закреплённые комментарии ── -->
                  <section v-if="pinnedComments.length" class="flex flex-col gap-3">
                    <div class="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      <Pin class="size-3.5" /> {{ tr('Закреплённые') }} </div>
                    <div class="flex flex-col gap-3 rounded-lg border border-status-warning-border bg-status-warning-bg p-3">
                      <CommentItem
                        v-for="p in pinnedComments" :key="p.id"
                        :action="p"
                        :author-name="authorOf(p)"
                        :people="peopleByLogin"
                        :users="mentionUsers"
                        :viewer="feedViewer"
                        :my-user-id="myUserId"
                        :saving="editingCommentIds.has(p.id)"
                        @reply="startReply"
                        @edit="editComment"
                        @delete="deleteComment"
                        @pin="pinComment"
                        @react="onCommentReact"
                        @open-record="openMentionedRecord"
                      />
                    </div>
                  </section>

                  <!-- ── Прочие действия (системные / email / омниканал) — только в режиме «Все» ── -->
                  <template v-if="feedFilter === 'all'">
                    <div
                      v-for="a in otherActions" :key="`other-${a.id}`"
                      :class="isSystemAction(a) ? 'text-xs text-muted-foreground' : 'flex gap-3'"
                    >
                      <template v-if="isSystemAction(a)">
                        <span class="font-medium">{{ authorName(a.authorId) }}</span>
                        <span> · {{ systemActionText(a, systemNaming) }}</span>
                        <span
                          v-if="mergedFromId(a)"
                          class="ml-1 rounded bg-muted px-1"
                          :title="tr('Перенесено при объединении из записи #{v0}', { v0: mergedFromId(a) })"
                        >{{ tr('из #') }}{{ mergedFromId(a) }}</span>
                        <span class="ml-1 opacity-70">{{ formatDateTime(a.createdAt) }}</span>
                      </template>
                      <template v-else>
                        <Avatar :holiday-icon="authorBadge(a)" class="size-8 shrink-0">
                          <AvatarFallback class="text-[11px]">{{ initials(actionAuthor(a)) }}</AvatarFallback>
                        </Avatar>
                        <div class="min-w-0 flex-1">
                          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span class="text-sm font-medium">{{ actionAuthor(a) }}</span>
                            <Badge
                              v-if="a.channel"
                              class="gap-1 text-white border-transparent text-[10px]"
                              :style="{ background: channelMeta(a.channel).color }"
                            >
                              <ArrowDownLeft v-if="a.direction === 'in'" class="size-3" />
                              <ArrowUpRight v-else-if="a.direction === 'out'" class="size-3" />
                              {{ channelMeta(a.channel).label }}
                            </Badge>
                            <Badge v-if="actionMark(a)" :class="actionMark(a)!.cls" class="text-[10px]">
                              {{ actionMark(a)!.label }}
                            </Badge>
                            <Badge
                              v-if="mergedFromId(a)" variant="outline" class="text-[10px]"
                              :title="tr('Перенесено при объединении из записи #{v0}', { v0: mergedFromId(a) })"
                            >{{ tr('из #') }}{{ mergedFromId(a) }}</Badge>
                            <Badge v-if="deliveryBadge(a)" variant="outline" :class="deliveryBadge(a)!.cls" class="text-[10px]" :title="deliveryBadge(a)!.title">
                              {{ deliveryBadge(a)!.label }}
                            </Badge>
                            <span class="text-xs text-muted-foreground">{{ formatDateTime(a.createdAt) }}</span>
                          </div>

                          <!-- email-действие: тема + отправитель + направление -->
                          <div
                            v-if="isEmailAction(a)"
                            class="mt-1.5 rounded-md border border-border bg-muted/30 px-3 py-2"
                          >
                            <div class="flex items-start gap-2">
                              <Mail class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                              <div class="min-w-0 flex-1">
                                <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span class="text-sm font-semibold leading-snug">
                                    {{ emailActionMeta(a).subject || tr('(без темы)') }}
                                  </span>
                                  <span
                                    class="inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                                    :class="a.direction === 'out'
                                      ? 'bg-primary/10 text-primary'
                                      : 'bg-status-success-bg text-status-success-fg'"
                                  >
                                    <ArrowUpRight v-if="a.direction === 'out'" class="size-3" />
                                    <ArrowDownLeft v-else class="size-3" />
                                    {{ a.direction === 'out' ? tr('исходящее') : tr('входящее') }}
                                  </span>
                                </div>
                                <p v-if="emailActionMeta(a).fromLabel" class="mt-0.5 truncate text-xs text-muted-foreground"> {{ tr('От:') }} {{ emailActionMeta(a).fromLabel }}
                                </p>
                              </div>
                            </div>
                            <!-- Длинное письмо показываем началом: раньше одно
                                 письмо занимало в ленте несколько экранов, и
                                 следующее приходилось искать прокруткой. -->
                            <p
                              v-if="a.text"
                              class="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground/90"
                              :class="expandedMail.has(a.id) ? '' : 'line-clamp-6'"
                            >{{ mailBodyForFeed(a.text) }}</p>
                            <Button
                              v-if="a.text && mailBodyForFeed(a.text).length > MAIL_CLAMP_CHARS"
                              type="button"
                              variant="link"
                              size="xs"
                              class="mt-1 h-auto p-0 font-normal underline-offset-2"
                              @click="toggleMail(a.id)"
                            >{{ expandedMail.has(a.id) ? tr('Свернуть письмо') : tr('Показать письмо целиком') }}</Button>

                            <!-- Переход к самому письму: сквозной путь карточка → почта,
                                 чтобы ответить сразу, не разыскивая письмо руками. -->
                            <ButtonGroup v-if="mailReachable(a)" :aria-label="tr('Действия с письмом')" class="mt-2">
                              <Button type="button" size="xs" variant="outline" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="openMail(a, false)">
                                <Mail class="size-3.5" /> {{ tr('Открыть письмо') }} </Button>
                              <Button type="button" size="xs" variant="outline" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="openMail(a, true)">
                                <Reply class="size-3.5" /> {{ tr('Ответить') }} </Button>
                            </ButtonGroup>
                          </div>

                          <!-- обычный текст действия (не email) -->
                          <p v-else-if="a.text" class="mt-1 whitespace-pre-wrap text-sm">
                            <template v-for="(seg, si) in mentionSegments(a.text)" :key="si"><span
                              v-if="seg.mention" class="font-medium text-primary"
                            >{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template>
                          </p>
                          <!-- Звонок: был ли разговор, длительность, кто говорил, запись (GitLab #289).
                               Звонки рисуются здесь, а не в CommentItem: первая попытка встроить
                               проигрыватель попала не в тот компонент, и в ленте его не было. -->
                          <CallSummary v-if="a.type === 'call'" :action-id="a.id" :payload="a.payload ?? null" />
                          <!-- файлы клиента из мессенджера (фото, документы, голосовые) -->
                          <ActionFiles :payload="a.payload" />

                          <!-- реакции + добавить реакцию -->
                          <div class="mt-1.5 flex flex-wrap items-center gap-1">
                            <Button
                              v-for="r in feedReactions(a)" :key="r.emoji"
                              type="button"
                              variant="outline"
                              size="xs"
                              :selected="reactedByMe(r.users)"
                              :aria-pressed="reactedByMe(r.users)"
                              class="h-6 gap-1 rounded-full px-2 py-0.5 text-xs font-normal shadow-none"
                              :class="reactedByMe(r.users) ? '' : 'text-muted-foreground'"
                              @click="react(a, r.emoji)"
                            >
                              <span>{{ r.emoji }}</span>
                              <span class="tabular-nums">{{ r.users.length }}</span>
                            </Button>
                            <Popover>
                              <PopoverTrigger as-child>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="icon-xs"
                                  class="size-6 rounded-full border-dashed text-muted-foreground shadow-none hover:border-primary hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3.5"
                                  :title="tr('Добавить реакцию')"
                                  :aria-label="tr('Добавить реакцию')"
                                ><SmilePlus class="size-3.5" /></Button>
                              </PopoverTrigger>
                              <PopoverContent class="w-auto p-1" align="start">
                                <div class="flex gap-0.5">
                                  <Button
                                    v-for="emoji in QUICK_REACTIONS" :key="emoji"
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    class="rounded-md text-base"
                                    :aria-label="tr('Реакция {v0}', { v0: emoji })"
                                    @click="react(a, emoji)"
                                  >{{ emoji }}</Button>
                                </div>
                              </PopoverContent>
                            </Popover>
                          </div>
                        </div>
                      </template>
                    </div>
                  </template>

                  <!-- ── Следы объединения: откуда в ленте чужие комментарии (GitLab #90) ── -->
                  <template v-if="feedFilter === 'comments'">
                    <div
                      v-for="a in mergeNotes" :key="`merge-${a.id}`"
                      class="text-xs text-muted-foreground"
                    >
                      <span class="font-medium">{{ authorName(a.authorId) }}</span>
                      <span> · {{ systemActionText(a, systemNaming) }}</span>
                      <span class="ml-1 opacity-70">{{ formatDateTime(a.createdAt) }}</span>
                    </div>
                  </template>

                  <!-- ── Комментарии тредами (верхний уровень + ответы) ── -->
                  <div
                    v-for="t in threads" :key="`thread-${t.root.id}`"
                    class="flex flex-col gap-3"
                  >
                    <CommentItem
                      :action="t.root"
                      :author-name="authorOf(t.root)"
                      :people="peopleByLogin"
                      :users="mentionUsers"
                      :viewer="feedViewer"
                      :my-user-id="myUserId"
                      :saving="editingCommentIds.has(t.root.id)"
                      @reply="startReply"
                      @edit="editComment"
                      @delete="deleteComment"
                      @pin="pinComment"
                      @react="onCommentReact"
                      @open-record="openMentionedRecord"
                    />
                    <div v-if="t.replies.length" class="flex flex-col gap-3 border-l-2 border-muted pl-2">
                      <CommentItem
                        v-for="rep in t.replies" :key="rep.id"
                        :action="rep"
                        :author-name="authorOf(rep)"
                        :people="peopleByLogin"
                        :users="mentionUsers"
                        :viewer="feedViewer"
                        :my-user-id="myUserId"
                        :saving="editingCommentIds.has(rep.id)"
                        reply
                        @reply="startReply"
                        @edit="editComment"
                        @delete="deleteComment"
                        @pin="pinComment"
                        @react="onCommentReact"
                        @open-record="openMentionedRecord"
                      />
                    </div>
                  </div>

                  <!-- Более ранние — внизу: свежее теперь сверху, и догружаем в ту сторону,
                       куда лента растёт. -->
                  <div v-if="record.actionsMeta?.hasMore" class="flex justify-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      class="text-muted-foreground"
                      :disabled="loadingOlder"
                      @click="loadOlderActions"
                    >
                      {{ loadingOlder ? tr('Загрузка…') : tr('Показать более ранние ({v0})', { v0: record.actionsMeta.total - record.actionsMeta.loaded }) }}
                    </Button>
                  </div>

                  <div v-if="!visibleActions.length" class="py-8 text-center text-sm text-muted-foreground"> {{ tr('Пока пусто') }} </div>
                </div>
              </div>

              <!-- Компактная строка ввода на мобильном экране до фокуса (#499), чтобы лента не сжималась. -->
              <div
                v-if="showMobileComposerCollapsed && mayComment"
                class="sticky bottom-0 z-10 flex shrink-0 items-center gap-2 border-t border-border bg-card/95 px-3 py-2 backdrop-blur"
                data-test="mobile-composer-collapsed"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  class="h-9 flex-1 justify-start text-left font-normal text-muted-foreground"
                  data-test="mobile-composer-expand"
                  @click="expandMobileComposer"
                >
                  <MessageSquare class="size-4 shrink-0" />
                  <span class="truncate">{{ replyChannel ? tr('Написать ответ или заметку…') : tr('Написать комментарий…') }}</span>
                </Button>
              </div>

              <!-- единый переключаемый нижний композер для обращений с ответом клиенту -->
              <div
                v-if="replyChannel && mayComment"
                v-show="!showMobileComposerCollapsed"
                class="shrink-0 border-t border-border bg-card"
                data-test="ticket-unified-composer"
              >
                <div class="flex items-center gap-1 border-b border-border/80 bg-muted/40 px-3 pt-1.5" role="tablist" :aria-label="tr('Режим ответа')">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    role="tab"
                    :aria-selected="ticketComposerTab === 'reply'"
                    class="h-auto gap-1.5 rounded-b-none rounded-t-md border-0 border-b-2 px-3 py-1.5 text-xs font-medium [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :class="ticketComposerTab === 'reply'
                      ? 'border-primary bg-primary/5 text-primary hover:bg-primary/10'
                      : 'border-transparent text-muted-foreground hover:text-foreground'"
                    data-test="composer-tab-reply"
                    @click="ticketComposerTab = 'reply'"
                  >
                    <Send class="size-3.5" /> {{ tr('Ответ клиенту (') }}{{ replyChannel }})
                    <span v-if="ticketComposerTab !== 'reply' && clientReplyRef?.hasDraft?.()" class="size-1.5 rounded-full bg-primary" :aria-label="tr('Есть черновик')" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    role="tab"
                    :aria-selected="ticketComposerTab === 'note'"
                    class="h-auto gap-1.5 rounded-b-none rounded-t-md border-0 border-b-2 px-3 py-1.5 text-xs font-medium [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :class="ticketComposerTab === 'note'
                      ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)] hover:bg-[var(--tone-warning-bg)]'
                      : 'border-transparent text-muted-foreground hover:text-foreground'"
                    data-test="composer-tab-note"
                    @click="ticketComposerTab = 'note'"
                  >
                    <Lock class="size-3.5" /> {{ tr('Внутренняя заметка') }} <span v-if="ticketComposerTab !== 'note' && composerRef?.hasDraft?.()" class="size-1.5 rounded-full bg-[var(--tone-warning-fg)]" :aria-label="tr('Есть черновик')" />
                  </Button>
                  <Button
                    v-if="isTicket && helpdeskKbCanRead"
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="kbDrawerOpen"
                    :aria-expanded="kbDrawerOpen"
                    class="ml-auto mb-1 gap-1.5 px-2.5 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    :class="kbDrawerOpen ? '' : 'text-muted-foreground hover:text-foreground'"
                    data-test="ticket-kb-toggle"
                    @click="kbDrawerOpen = !kbDrawerOpen"
                  >
                    <BookOpen class="size-3.5" /> {{ tr('База знаний') }} </Button>
                  <Button
                    v-if="narrowScreen"
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    class="mb-1 shrink-0 text-muted-foreground hover:text-foreground"
                    :class="!(isTicket && helpdeskKbCanRead) ? 'ml-auto' : ''"
                    :title="tr('Свернуть поле ввода')"
                    :aria-label="tr('Свернуть поле ввода')"
                    data-test="mobile-composer-collapse"
                    @click="collapseMobileComposer"
                  >
                    <ChevronDown class="size-4" />
                  </Button>
                </div>
                <ClientReplyBox
                  v-show="ticketComposerTab === 'reply'"
                  :key="record.id"
                  ref="clientReplyRef"
                  :record-id="record.id"
                  :source-action-id="record.ticketReply?.sourceActionId"
                  :channel="replyChannel"
                  :client-name="record.contactName ?? record.counterpartyName"
                  embedded
                  @sent="reload"
                />
                <CommentComposer
                  v-show="ticketComposerTab === 'note'"
                  ref="composerRef"
                  :record-id="record.id"
                  :draft-key="draftKeyOf(record.id)"
                  :users="mentionUsers"
                  :reply-to-author="replyTo ? authorOf(replyTo) : null"
                  :ai-busy="aiBusy"
                  :sending="sending"
                  :default-internal="record.objectTypeKey === 'ticket'"
                  embedded
                  @send="sendComment"
                  @ai-draft="aiDraft"
                  @cancel-reply="cancelReply"
                />
              </div>
              <template v-else>
                <p v-if="record.ticketReply?.reason && record.data?.channelKey !== 'phone'" class="border-t px-5 py-3 text-xs text-muted-foreground max-md:px-3">{{ record.ticketReply.reason }}</p>
                <!-- ввод комментария; наблюдателю — только чтение (жучок №228) -->
                <p v-if="!mayComment" class="border-t px-5 py-3 text-xs text-muted-foreground max-md:px-3">{{ readOnlyReason ?? tr('Комментировать эту запись вам нельзя') }}</p>
                <div v-else v-show="!showMobileComposerCollapsed" class="shrink-0" data-test="record-comment-composer-wrap">
                  <div v-if="narrowScreen" class="flex items-center justify-end border-t border-border bg-muted/30 px-3 py-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      class="h-6 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                      :aria-label="tr('Свернуть поле ввода')"
                      data-test="mobile-composer-collapse"
                      @click="collapseMobileComposer"
                    >
                      <ChevronDown class="size-3.5" /> {{ tr('Свернуть') }}
                    </Button>
                  </div>
                  <div v-if="isTicket && helpdeskKbCanRead" class="flex items-center justify-between border-t border-border bg-muted/30 px-4 py-1.5">
                    <span class="text-xs text-muted-foreground">{{ tr('Быстрый поиск инструкций для ответа') }}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      :selected="kbDrawerOpen"
                      :aria-expanded="kbDrawerOpen"
                      class="gap-1.5 px-2.5 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                      :class="kbDrawerOpen ? '' : 'text-muted-foreground hover:text-foreground'"
                      data-test="ticket-kb-toggle"
                      @click="kbDrawerOpen = !kbDrawerOpen"
                    >
                      <BookOpen class="size-3.5" /> {{ tr('База знаний') }} </Button>
                  </div>
                  <CommentComposer
                    ref="composerRef"
                    :record-id="record.id"
                    :draft-key="draftKeyOf(record.id)"
                    :users="mentionUsers"
                    :reply-to-author="replyTo ? authorOf(replyTo) : null"
                    :ai-busy="aiBusy"
                    :sending="sending"
                    :default-internal="record.objectTypeKey === 'ticket'"
                    @send="sendComment"
                    @ai-draft="aiDraft"
                    @cancel-reply="cancelReply"
                  />
                </div>
              </template>
            </TabsContent>

            <!-- Поля / Детали (как в Planfix: фильтр по полю + системные + кастомные) -->
            <TabsContent v-if="isContact" value="crm-overview" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <CompanyOverview v-if="isCounterparty" :key="record.id" :record-id="record.id" @open-record="openFromGraph" />
              <PersonOverview v-else :title="record.title" :data="record.data" :company-id="record.counterpartyId" :company-name="record.counterpartyName" :record-id="record.id" @open-record="openFromGraph" />
            </TabsContent>
            <TabsContent value="fields" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <!-- Фильтр по полю -->
              <div class="sticky top-0 z-10 -mt-4 mb-3 flex flex-col gap-2 bg-card pt-4">
                <div class="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="note">
                  <span class="min-w-0 flex-1">{{ tr('Изменения сохраняются сразу, как только вы выходите из поля.') }}</span>
                  <Button v-if="lastFieldChange" type="button" size="xs" variant="outline" @click="undoLastFieldChange"> {{ tr('Отменить: «') }}{{ lastFieldChange.field.name }}»
                  </Button>
                  <Button type="button" variant="default" size="xs" @click="switchTab('feed')">{{ tr('Готово') }}</Button>
                </div>
                <Input v-model="fieldFilter" :placeholder="tr('Фильтр по полю')" class="h-9" />
              </div>

              <!-- номер + ссылки на связанные записи (редактируемые свойства — в правой панели «Деталей») -->
              <div class="mb-3 flex flex-col">
                <div v-if="matchesFieldFilter(tr('Номер'))" class="border-b border-border/60 py-2">
                  <div class="text-xs text-muted-foreground">{{ tr('Номер') }}</div>
                  <div class="mt-0.5 tabular-nums">#{{ record.id }}</div>
                </div>
                <div v-if="record.counterpartyId != null && matchesFieldFilter(tr('Контрагент'))" class="border-b border-border/60 py-2">
                  <div class="text-xs text-muted-foreground">{{ tr('Контрагент') }}</div>
                  <Button type="button" variant="link" size="sm" class="mt-0.5 h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.counterpartyId)">{{ record.counterpartyName ?? ('#' + record.counterpartyId) }}</Button>
                </div>
                <!-- Проект и приоритет правятся и здесь: в режиме «Редактировать»
                     их не было, приоритет пропадал из виду (жучок №107). -->
                <div v-if="record.objectTypeKey !== 'project' && matchesFieldFilter(tr('Проект'))" class="border-b border-border/60 py-2">
                  <div class="text-xs text-muted-foreground">{{ tr('Проект') }}</div>
                  <div class="mt-0.5 flex items-center gap-2">
                    <Button v-if="record.projectId != null" type="button" variant="link" size="sm" class="h-auto min-w-0 justify-start p-0 text-left text-sm font-normal" @click="openFromGraph(record.projectId)"><span class="truncate">{{ record.projectName ?? ('#' + record.projectId) }}</span></Button>
                    <span v-else class="text-muted-foreground">—</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-foreground"
                      @click="switchTab('links', () => { projectPicking = true; })"
                    >{{ record.projectId != null ? tr('сменить') : tr('указать') }}</Button>
                  </div>
                </div>
                <div v-if="hasPriority && matchesFieldFilter(tr('Приоритет'))" class="border-b border-border/60 py-2">
                  <div class="text-xs text-muted-foreground">{{ tr('Приоритет') }}</div>
                  <Select :model-value="priorityValue" @update:model-value="setPriority">
                    <SelectTrigger class="mt-0.5 h-8 w-48" :aria-label="tr('Приоритет')"><SelectValue :placeholder="tr('Без приоритета')" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{{ tr('Без приоритета') }}</SelectItem>
                      <SelectItem v-for="(label, level) in PRIORITY_LABELS" :key="level" :value="String(level)">{{ label }}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div v-if="record.parentId != null && matchesFieldFilter(tr('Родитель'))" class="border-b border-border/60 py-2">
                  <div class="text-xs text-muted-foreground">{{ tr('Родитель') }}</div>
                  <Button type="button" variant="link" size="sm" class="mt-0.5 h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.parentId)">{{ record.parentTitle ?? ('#' + record.parentId) }}</Button>
                </div>
              </div>

              <!--
                Реквизиты организации/ИП из ЕГРЮЛ: ИНН, КПП и
                юридический адрес до этого переписывали из договора руками, а
                ликвидацию узнавали в последнюю очередь. Здесь три инструмента:
                организация, адрес и банк; каждый заполняет свои поля.
              -->
              <div v-if="isCounterparty && dadataOn" class="flex flex-col gap-2 rounded-lg border border-border p-3">
                <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Заполнить из DaData') }}</span>
                <p class="text-xs text-muted-foreground">{{ partyFilling ? tr('Получаем реквизиты…') : tr('Выберите организацию: загрузим реквизиты, доступные email, телефоны и адрес. Уже заполненные значения сохранятся.') }}</p>
                <DadataSuggest
                  kind="party"
                  :label="tr('Организация по названию или ИНН')"
                  :placeholder="tr('ООО «Ромашка» или 7707083893')"
                  @pick="onPickParty"
                />
                <DadataSuggest
                  kind="address"
                  :label="tr('Юридический адрес')"
                  :placeholder="tr('город, улица, дом')"
                  @pick="onPickAddress"
                />
                <DadataSuggest
                  kind="bank"
                  :label="tr('Банк по БИК или названию')"
                  :placeholder="tr('044525225 или Сбербанк')"
                  @pick="onPickBank"
                />
              </div>

              <Button v-if="isCounterparty && partySnapshot" type="button" variant="link" size="sm" class="h-auto justify-start p-0 text-left text-sm font-normal" @click="downloadPartyData">{{ tr('Скачать все сведения DaData') }}</Button>

              <!-- кастомные поля (редактируемые), фильтруются по названию -->
              <div class="flex flex-col gap-3">
                <div
                  v-for="f in cardFields" :key="f.key"
                  v-show="matchesFieldFilter(f.name)"
                  class="flex items-start gap-3"
                >
                  <label class="w-28 shrink-0 pt-1.5 text-sm text-muted-foreground">{{ f.name }}</label>
                  <div class="min-w-0 flex-1">
                    <!-- calc (read-only: вычисляется автоматически бэком) -->
                    <div v-if="f.type === 'calc'" class="pt-1.5">
                      <Badge variant="secondary" class="font-normal tabular-nums">
                        {{ calcDisplay(f) }}
                      </Badge>
                      <p class="mt-1 text-xs text-muted-foreground">{{ tr('вычисляется автоматически') }}</p>
                    </div>
                    <!-- checkbox -->
                    <div v-else-if="f.type === 'checkbox'" class="pt-1.5">
                      <Checkbox
                        :disabled="isFieldReadOnly(f.key)"
                        :model-value="!!fieldValue(f.key)"
                        @update:model-value="onFieldCheckbox(f, $event)"
                      />
                    </div>
                    <!-- list -->
                    <Select
                      v-else-if="f.type === 'list'"
                      :disabled="isFieldReadOnly(f.key)"
                      :model-value="(fieldValue(f.key) as string | undefined) ?? undefined"
                      @update:model-value="onFieldSelect(f, $event)"
                    >
                      <SelectTrigger class="h-9" :disabled="isFieldReadOnly(f.key)"><SelectValue placeholder="—" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem v-for="v in fieldOptions(f)" :key="v" :value="v">{{ v }}</SelectItem>
                      </SelectContent>
                    </Select>
                    <!-- multilist (одиночный выбор через Select; полноценный мультиселект — позже) -->
                    <Select
                      v-else-if="f.type === 'multilist'"
                      :disabled="isFieldReadOnly(f.key)"
                      :model-value="(Array.isArray(fieldValue(f.key)) ? (fieldValue(f.key) as string[])[0] : undefined) ?? undefined"
                      @update:model-value="onFieldSelect(f, $event ? [$event] : [])"
                    >
                      <SelectTrigger class="h-9" :disabled="isFieldReadOnly(f.key)"><SelectValue placeholder="—" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem v-for="v in fieldOptions(f)" :key="v" :value="v">{{ v }}</SelectItem>
                      </SelectContent>
                    </Select>
                    <!-- date / datetime -->
                    <input
                      v-else-if="f.type === 'date' || f.type === 'datetime'"
                      type="date"
                      :disabled="isFieldReadOnly(f.key)"
                      :aria-label="f.name"
                      :aria-invalid="fieldErrors[f.key] ? 'true' : undefined"
                      :aria-describedby="fieldErrors[f.key] ? `field-err-${f.key}` : undefined"
                      class="h-9 rounded-md border bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:opacity-60"
                      :class="fieldErrors[f.key] ? 'border-destructive focus:ring-destructive' : 'border-input focus:ring-ring'"
                      :value="toDateInput((fieldValue(f.key) as string | null | undefined) ?? null)"
                      @change="onFieldDateChange(f, $event)"
                      @blur="onFieldDateBlur(f, $event)"
                    />
                    <!-- money / number -->
                    <div v-else-if="f.type === 'money' || f.type === 'number'" class="flex items-center gap-1.5">
                      <!-- Текстовое поле, не type="number": «1 234,50» браузер резал до 123450 (GitLab #98). -->
                      <Input
                        type="text"
                        class="h-9"
                        :disabled="isFieldReadOnly(f.key)"
                        v-bind="numberInputAttrs(f)"
                        :model-value="numberInputValue(fieldValue(f.key))"
                        @change="onFieldInputChange(f, $event)"
                      />
                      <span v-if="f.type === 'money'" class="text-sm text-muted-foreground">{{ moneyFieldCurrencySymbol(f.options) }}</span>
                    </div>
                    <!-- composite (адрес/валюта/телефон/email/ФИО): набор инпутов подполей -->
                    <div
                      v-else-if="isCompositeType(f.type)"
                      class="grid gap-2"
                      :class="f.type === 'address' ? 'sm:grid-cols-2' : 'sm:grid-cols-2'"
                    >
                      <div
                        v-for="sub in compositeSubfields(f.type)"
                        :key="sub.key"
                        class="flex flex-col gap-1"
                      >
                        <span class="text-xs text-muted-foreground">{{ sub.label }}</span>
                        <Input
                          :type="sub.kind === 'number' ? 'number' : 'text'"
                          class="h-9"
                          :disabled="isFieldReadOnly(f.key)"
                          :model-value="compositeSubValue(f, sub)"
                          @change="onCompositeSubChange(f, sub, $event)"
                        />
                      </div>
                    </div>
                    <!-- text -->
                    <Textarea
                      v-else-if="f.type === 'text'"
                      class="min-h-[64px]"
                      :disabled="isFieldReadOnly(f.key)"
                      :model-value="(fieldValue(f.key) as string | undefined) ?? ''"
                      @change="onFieldInputChange(f, $event)"
                    />
                    <!-- Сотрудник: выбор человека, а не свободный текст — сервер
                         хранит id и на текст отвечал «должно быть ссылкой» (№113). -->
                    <div v-else-if="f.type === 'employee'" class="flex min-h-9 flex-wrap items-center gap-2">
                      <span v-if="employeeName(f)" class="text-sm">{{ employeeName(f) }}</span>
                      <span v-else class="text-sm text-muted-foreground">—</span>
                      <PersonPickMenu v-if="!isFieldReadOnly(f.key)" include-non-assignable :people="users" :title="f.name" @pick="(id) => saveField(f, id)">
                        <Button type="button" variant="ghost" size="xs" class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-foreground">
                          {{ fieldValue(f.key) != null ? tr('сменить') : tr('выбрать') }}
                        </Button>
                      </PersonPickMenu>
                      <Button
                        v-if="!isFieldReadOnly(f.key) && fieldValue(f.key) != null"
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-destructive"
                        @click="saveField(f, null)"
                      >{{ tr('убрать') }}</Button>
                    </div>
                    <!-- Ссылка на контакт, задачу или проект — поиском по названию. -->
                    <RecordRefPicker
                      v-else-if="REF_FIELD_TYPES[f.type]"
                      :object-type-key="REF_FIELD_TYPES[f.type]!"
                      :value="refValue(f)"
                      :exclude-id="record.id"
                      :disabled="isFieldReadOnly(f.key)"
                      @pick="(id) => saveField(f, id)"
                      @open="openFromGraph"
                    />
                    <!-- остальное -->
                    <Input
                      v-else
                      class="h-9"
                      :disabled="isFieldReadOnly(f.key)"
                      :model-value="(fieldValue(f.key) as string | undefined) ?? ''"
                      @change="onFieldInputChange(f, $event)"
                    />
                    <p
                      v-if="isFieldPermissionReadOnly(f.key) && f.type !== 'calc'"
                      class="mt-1 text-xs text-muted-foreground"
                      data-test="field-readonly-hint"
                    > {{ tr('Только чтение') }} </p>
                    <p
                      v-if="fieldErrors[f.key]"
                      :id="`field-err-${f.key}`"
                      class="mt-1 text-xs text-destructive"
                      role="alert"
                    >
                      {{ fieldErrors[f.key] }}
                    </p>
                  </div>
                </div>
                <div v-if="!(meta?.fields ?? []).length" class="text-sm text-muted-foreground">{{ tr('Полей нет') }}</div>
              </div>
            </TabsContent>

            <!-- Чек-лист (только task) -->
            <TabsContent v-if="isTask" value="checklist" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <div class="flex flex-col gap-4">
                <!-- прогресс -->
                <div class="flex flex-col gap-2">
                  <div class="flex items-center justify-between text-sm">
                    <span class="flex items-center gap-1.5 font-medium">
                      <ListChecks class="size-4 text-muted-foreground" /> {{ tr('Чек-лист') }} </span>
                    <span class="text-muted-foreground tabular-nums">
                      {{ checklistDone }} {{ tr('из') }} {{ checklistTotal }}
                    </span>
                  </div>
                  <HolidayProgress v-if="decorations" v-bind="decorations" :percent="checklistPercent" />
                  <Progress v-else :model-value="checklistPercent" />
                </div>

                <!-- пункты -->
                <div class="flex flex-col gap-1">
                  <div
                    v-for="(item, i) in checklist" :key="i"
                    class="group flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-row-hover"
                  >
                    <Checkbox
                      :model-value="item.done"
                      :disabled="checklistSaving"
                      @update:model-value="toggleChecklistItem(i, $event === true)"
                    />
                    <input
                      v-if="editingItem === i"
                      :id="`checklist-edit-${i}`"
                      v-model="itemDraft"
                      class="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm"
                      :aria-label="tr('Текст пункта')"
                      @keydown.enter.prevent="saveItemEdit(i)"
                      @keydown.esc.prevent="cancelItemEdit"
                      @blur="saveItemEdit(i)"
                    />
                    <Button
                      v-else
                      type="button"
                      variant="ghost"
                      size="sm"
                      class="h-auto min-w-0 flex-1 cursor-text justify-start whitespace-normal px-1 py-0.5 text-left text-sm font-normal hover:bg-transparent"
                      :class="item.done ? 'text-muted-foreground line-through' : ''"
                      :title="tr('Щёлкните, чтобы исправить текст')"
                      :disabled="checklistSaving"
                      @click="startItemEdit(i)"
                    >{{ item.text }}</Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      class="size-6 shrink-0 text-muted-foreground opacity-0 transition motion-hover hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                      :disabled="checklistSaving"
                      :aria-label="tr('Удалить пункт')"
                      @click="removeChecklistItem(i)"
                    >
                      <X class="size-4" />
                    </Button>
                  </div>
                  <div v-if="!checklistTotal" class="py-6 text-center text-sm text-muted-foreground"> {{ tr('Пунктов пока нет') }} </div>
                </div>

                <!-- добавление -->
                <div class="flex items-center gap-2">
                  <Input
                    v-model="checklistDraft"
                    :placeholder="tr('Новый пункт…')"
                    class="h-9"
                    :disabled="checklistSaving"
                    @keyup.enter="addChecklistItem"
                  />
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    class="h-9 shrink-0"
                    :disabled="checklistSaving || !checklistDraft.trim()"
                    @click="addChecklistItem"
                  >
                    <Plus class="size-4" /> {{ tr('Добавить') }} </Button>
                </div>
              </div>
            </TabsContent>

            <!-- Связи -->
            <!-- Страница записи: развёрнутое описание. Своя прокрутка внутри
                 редактора, поэтому обёртка без overflow и отступов. -->
            <TabsContent value="page" class="min-h-0 flex-1 max-md:min-h-[60dvh]">
              <RecordPageEditor
                v-if="record && activeTab === 'page'"
                ref="pageEditorRef"
                :source="recordPageSource(record.id)"
                :readonly="!mayEdit"
                :users="mentionUsers"
                :parent-id="record.parentId ?? null"
                :parent-title="record.parentTitle ?? null"
                @open-record="openMentionedRecord"
              />
            </TabsContent>

            <TabsContent value="links" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <!-- системные привязки (контрагент/проект/родитель) — read-only сводка -->
              <div class="mb-5 flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
                <!-- Контрагента можно назначить прямо здесь: у сделок и договоров
                     поля контрагента не было ни в карточке, ни в диалоге создания —
                     связь заводилась только импортом. -->
                <div class="flex gap-3">
                  <span class="w-28 shrink-0 text-muted-foreground">{{ record.objectTypeKey === 'contact' ? tr('Работает у') : tr('Контрагент') }}</span>
                  <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <div class="flex items-center gap-2">
                      <Button v-if="record.counterpartyId != null" type="button" variant="link" size="sm" class="h-auto min-w-0 justify-start p-0 text-left text-sm font-normal" @click="openFromGraph(record.counterpartyId)"><span class="truncate">{{ record.counterpartyName || `#${record.counterpartyId}` }}</span></Button>
                      <span v-else>—</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-foreground"
                        @click="counterpartyPicking = !counterpartyPicking"
                      >{{ record.counterpartyId != null ? tr('сменить') : tr('указать') }}</Button>
                      <Button
                        v-if="record.counterpartyId != null"
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-destructive"
                        @click="setCounterparty(null)"
                      >{{ tr('убрать') }}</Button>
                    </div>
                    <div v-if="counterpartyPicking" class="flex flex-col gap-1">
                      <Input v-model="counterpartyQuery" class="h-8 text-xs" :placeholder="tr('Найти организацию или ИП…')" />
                      <Button
                        v-for="hit in counterpartyHits" :key="hit.id"
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-auto w-full justify-start rounded px-2 py-1 text-left font-normal"
                        @click="setCounterparty(hit.id)"
                      ><span class="truncate">#{{ hit.id }} · {{ hit.title }}</span></Button>
                    </div>
                  </div>
                </div>
                <div v-if="record.objectTypeKey !== 'project'" class="flex gap-3">
                  <span class="w-28 shrink-0 text-muted-foreground">{{ tr('Проект') }}</span>
                  <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <div class="flex items-center gap-2">
                      <Button v-if="record.projectId != null" type="button" variant="link" size="sm" class="h-auto min-w-0 justify-start p-0 text-left text-sm font-normal" @click="openFromGraph(record.projectId)"><span class="truncate">{{ record.projectName || `#${record.projectId}` }}</span></Button>
                      <span v-else>—</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-foreground"
                        @click="projectPicking = !projectPicking"
                      >{{ record.projectId != null ? tr('сменить') : tr('указать') }}</Button>
                      <Button
                        v-if="record.projectId != null"
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-destructive"
                        @click="setProject(null)"
                      >{{ tr('убрать') }}</Button>
                    </div>
                    <div v-if="projectPicking" class="flex flex-col gap-1">
                      <Input v-model="projectQuery" class="h-8 text-xs" :placeholder="tr('Найти проект…')" :aria-label="tr('Найти проект')" />
                      <Button
                        v-for="hit in projectHits" :key="hit.id"
                        type="button"
                        variant="ghost"
                        size="xs"
                        class="h-auto w-full justify-start rounded px-2 py-1 text-left font-normal"
                        @click="setProject(hit.id)"
                      ><span class="truncate">#{{ hit.id }} · {{ hit.title }}</span></Button>
                      <p v-if="projectQuery.trim().length >= 2 && !projectHits.length" class="px-2 text-xs text-muted-foreground">{{ tr('Проектов не найдено') }}</p>
                    </div>
                  </div>
                </div>
                <div class="flex gap-3">
                  <span class="w-28 shrink-0 text-muted-foreground">{{ tr('Родитель') }}</span>
                  <Button v-if="record.parentId != null" type="button" variant="link" size="sm" class="h-auto justify-start whitespace-normal p-0 text-left text-sm font-normal" @click="openFromGraph(record.parentId)">{{ record.parentTitle || `#${record.parentId}` }}</Button>
                  <span v-else>—</span>
                </div>
              </div>
              <!-- Подзадачи: счета, акты и прочее, что заводят под договором -->
              <div v-if="children.length" ref="childrenList" tabindex="-1" class="mb-5 rounded focus-visible:focus-ring">
                <p class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ tr('Подзадачи ·') }} {{ children.length }}
                </p>
                <p v-if="closedParentWarning" class="mb-1.5 rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-1.5 text-xs text-status-warning-fg" role="note">
                  {{ closedParentWarning }}
                </p>
                <ul class="divide-y divide-border rounded-lg border">
                  <li v-for="c in children" :key="c.id">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      class="h-auto w-full justify-start gap-2 rounded-none px-3 py-2 text-left text-sm font-normal"
                      @click="openFromGraph(c.id)"
                    >
                      <span class="shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] tabular-nums">#{{ c.id }}</span>
                      <span class="min-w-0 flex-1 truncate">{{ c.title }}</span>
                      <span v-if="c.statusName" class="shrink-0 text-xs text-muted-foreground">{{ c.statusName }}</span>
                    </Button>
                  </li>
                </ul>
              </div>

              <ProjectDocuments
                v-if="isTask && record.id === recordId && record.projectId != null && currentUser && currentUser.isStaff !== false"
                :key="`task-docs-${record.id}-${record.projectId}-${rights?.edit}`"
                class="mb-4" :project-id="record.projectId" :task-id="record.id" :can-create="rights?.edit === true"
              />
              <ProjectDocuments
                v-else-if="record.objectTypeKey === 'project' && record.id === recordId && currentUser && currentUser.isStaff !== false"
                :key="`project-docs-${record.id}`"
                class="mb-4" :project-id="record.id" :can-create="mayEdit"
              />
              <!-- зависимости/связи записей (управление) -->
              <RecordLinks :record-id="record.id" :revision="revision" @open-record="openFromGraph" @changed="revision++" />
            </TabsContent>

            <!-- Структура (Company-граф: родитель/дети/сделки/связанные) -->
            <TabsContent value="structure" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <CompanyGraph :record-id="record.id" :revision="revision" @open="openFromGraph" />
            </TabsContent>

            <!-- Документы (генерация версий по шаблонам) -->
            <TabsContent value="documents" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <!-- договоры по шаблонам .docx: формирование, редакции, сверка; права проверяет сервер -->
              <!-- Обе системы шаблонов показываются, только если для типа есть
                   шаблоны или уже есть документы; иначе — одно пояснение, где
                   их завести (жучки №161, №193). -->
              <div v-if="typicalContract" class="mb-5 flex flex-wrap items-center gap-3 rounded-md border px-3 py-2">
                <p class="mr-auto min-w-0 text-sm">
                  <span class="font-medium">{{ tr('Типовой договор (NDA / партнёрский)') }}</span>
                  <span class="block text-xs text-muted-foreground">{{ tr('Контрагент проверяется по ЕГРЮЛ, договор получает номер в реестре') }}{{ record.objectTypeKey === 'deal' ? tr(' и связывается с этой сделкой') : '' }}.</span>
                </p>
                <Button type="button" size="sm" variant="outline" @click="openTypicalContract"><FileText class="size-4" />{{ tr('Создать договор') }}</Button>
                <ContractCreateDialog
                  v-if="typicalContractUsed"
                  :key="`typical-${record.id}`"
                  v-model:open="typicalContractOpen"
                  v-bind="typicalContract"
                  @created="reload"
                  @open-record="openFromGraph"
                />
              </div>
              <DocumentsPanel
                :key="`docx-${record.id}`"
                :record-id="record.id"
                :object-type-key="record.objectTypeKey"
                :contacts="documentsContacts"
                :can-edit="currentUser?.isStaff !== false"
                hide-when-unused
                @availability="docsAvailability = { ...docsAvailability, docx: $event }"
              />
              <RecordDocuments
                :key="`print-${record.id}`"
                class="mt-6"
                :record-id="record.id"
                :object-type-key="record.objectTypeKey"
                hide-when-unused
                @availability="docsAvailability = { ...docsAvailability, print: $event }"
              />
              <div v-if="docsAvailability.docx === false && docsAvailability.print === false" class="grid place-items-center px-6 py-14 text-center">
                <div class="max-w-md">
                  <span class="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-muted text-muted-foreground">
                    <FileText class="size-7" />
                  </span>
                  <p class="text-sm font-medium text-foreground">{{ tr('Для типа «') }}{{ record.objectTypeName }}{{ tr('» шаблонов документов нет') }}</p>
                  <!-- Жучок №202: раздел шаблонов один, у него две части; счёт — из 1С, а не по шаблону. -->
                  <p class="mt-2 text-xs text-muted-foreground"> {{ tr('Шаблоны заводит администратор в «Настройки → Шаблоны документов»: договор из файла Word с номером, датой и сверкой экземпляра клиента (шаблон договора подходит и сделкам) — в части «Договоры Word»; КП, акт, письмо по полям записи — в части «Печатные формы». Счёт на оплату выставляется в 1С и появляется в ERP после загрузки.') }} </p>
                </div>
              </div>
            </TabsContent>

            <!-- История изменений (аудит полей/статусов/перемещений) -->
            <TabsContent value="changes" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <RecordHistory :record-id="record.id" :revision="revision" :date-keys="dateFieldKeys" />
            </TabsContent>

            <!-- Данные (строки «Меток данных» записи) -->
            <TabsContent value="data" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <DataTagEditor :record-id="record.id" :object-type-key="record.objectTypeKey" />
            </TabsContent>

            <!-- Время: тот же блок, что в панели «Разработки» -->
            <TabsContent value="time" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <TimeSpentCard :record-id="record.id" :people="users" :can-log="rights?.logTime !== false" @changed="onTimeChanged" />
            </TabsContent>

            <!-- Файлы (вложения, перенесённые из писем) -->
            <TabsContent value="files" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <RecordFilesTab
                :record-id="record.id"
                :object-type-key="record.objectTypeKey"
                :can-compare="currentUser?.isStaff !== false"
                :can-make-template="currentUser?.role === 'owner' || currentUser?.role === 'admin'"
                @changed="onFilesChanged"
              />
            </TabsContent>

            <!-- Взыскание задолженности (CRM «Продажи»: сделки, договоры и контрагенты, TEAM-028) -->
            <TabsContent v-if="showCounterpartySummary" value="collections" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3" data-test="crm-collections-tab">
              <div class="space-y-3">
                <div>
                  <h3 class="text-sm font-semibold text-foreground">{{ tr('Взыскание и списание задолженности') }}</h3>
                  <p class="mt-0.5 text-xs text-muted-foreground"> {{ tr('Контроль просроченных счетов, перевод этапов взыскания и подготовка писем клиенту прямо из CRM.') }} </p>
                </div>
                <CollectionPanel
                  v-if="isLinkTarget"
                  :key="`collection-${record.id}`"
                  :record-id="record.id"
                  :may-edit="mayEdit"
                  default-open
                  @changed="reload"
                  @open-record="openFromGraph"
                />
                <template v-else-if="isCounterparty">
                  <p v-if="counterpartyCollectionLoading" role="status" class="text-xs text-muted-foreground">{{ tr('Загружаем сделки и договоры контрагента…') }}</p>
                  <Banner v-else-if="counterpartyCollectionError" tone="danger">
                    {{ counterpartyCollectionError }}
                    <template #actions>
                      <Button type="button" variant="outline" size="xs" @click="loadCounterpartyCollectionCases">{{ tr('Повторить') }}</Button>
                    </template>
                  </Banner>
                  <p v-else-if="!counterpartyCollectionCases.length" class="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground"> {{ tr('У этого контрагента пока нет сделок или договоров для взыскания.') }} </p>
                  <div v-else class="space-y-4">
                    <div
                      v-for="item in counterpartyCollectionCases"
                      :key="item.id"
                      class="rounded-lg border border-border/80 bg-muted/20 p-3"
                    >
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          class="h-auto min-w-0 justify-start p-0 text-left text-sm"
                          @click="openFromGraph(item.id)"
                        >
                          <span class="truncate">{{ item.objectTypeKey === 'deal' ? tr('Сделка') : tr('Договор') }} #{{ item.id }} · {{ item.title }}</span>
                        </Button>
                        <span v-if="item.statusName" class="text-xs text-muted-foreground">{{ item.statusName }}</span>
                      </div>
                      <CollectionPanel
                        :key="`collection-${item.id}`"
                        :record-id="item.id"
                        :may-edit="mayEdit"
                        :default-open="counterpartyCollectionCases.length === 1"
                        @changed="reload"
                        @open-record="openFromGraph"
                      />
                    </div>
                  </div>
                </template>
              </div>
            </TabsContent>

            <!-- Общение договора и сделки -->
            <TabsContent v-if="isLinkTarget" value="talk" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <p v-if="talkError" class="mb-3 text-sm text-destructive" role="alert">{{ talkError }}</p>
              <p v-else-if="!talkFeed" class="py-8 text-center text-sm text-muted-foreground">{{ tr('Загружаем общение…') }}</p>
              <ContactFeed v-if="talkFeed" record-feed :contact-id="record.id" :history="talkFeed" @open-mail="emit('open-mail', $event)" @open-record="openFromGraph" />
            </TabsContent>

            <!-- История (только contact) -->
            <TabsContent v-if="isContact" value="history" class="min-h-0 flex-1 overflow-y-auto px-5 py-4 max-md:flex-none max-md:overflow-visible max-md:px-3 max-md:py-3">
              <div v-if="isCounterparty && employees.length" class="mb-4 rounded-lg border p-3">
                <p class="mb-2 font-medium">{{ tr('Контакты организации') }}</p>
                <Button v-for="person in employees" :key="person.id" type="button" variant="link" size="sm" class="flex h-auto justify-start whitespace-normal px-0 py-1 text-left text-sm font-normal" @click="openFromGraph(person.id)">{{ person.title }}</Button>
              </div>
              <ContactFeed :contact-id="record.id" :history="history" @open-mail="emit('open-mail', $event)" @open-record="openFromGraph" />
            </TabsContent>
        </div>

        <!-- Встроенная боковая панель Базы знаний для обращений без ухода с тикета (TEAM-005, GitLab #308) -->
        <TicketKnowledgeDrawer
          v-if="isTicket && helpdeskKbCanRead && kbDrawerOpen"
          :ticket-id="record.id"
          :ticket-title="record.title"
          :last-client-message="ticketLastClientMessage"
          @close="kbDrawerOpen = false"
          @insert="insertKnowledgeIntoComposer"
        />

        <!-- ── Правая панель свойств: видна только в разделе «Детали» (клик по иконке-ползункам) ── -->
        <!-- Ручка ширины панели свойств: тянуть мышью, стрелки с клавиатуры,
             двойной щелчок — ширина по умолчанию. На узком экране панель под
             текстом во всю ширину, ручки нет. -->
        <div
          v-show="activeTab === 'fields'"
          role="separator"
          aria-orientation="vertical"
          :aria-label="tr('Ширина панели свойств')"
          :aria-valuenow="propsPanel.width.value"
          tabindex="0"
          :title="tr('Потяните, чтобы изменить ширину; двойной щелчок — как было')"
          class="relative z-10 -mx-1 hidden w-2 shrink-0 cursor-col-resize transition-colors motion-hover hover:bg-primary/25 focus-visible:bg-primary/30 focus-visible:outline-none md:block"
          @pointerdown="propsPanel.startResize"
          @dblclick="propsPanel.reset"
          @keydown="propsPanel.onKey"
        ></div>
        <aside v-show="activeTab === 'fields'" class="flex w-full shrink-0 flex-col gap-3.5 overflow-y-auto border-t px-5 pb-5 pt-3 text-sm max-md:overflow-visible max-md:px-3 md:w-[var(--props-w)] md:border-l md:border-t-0 md:pt-2" :style="{ '--props-w': `${propsPanel.width.value}px` }">
          <!-- статус -->
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Статус') }}</span>
            <Select :model-value="record.statusKey ?? undefined" :disabled="!mayChange" @update:model-value="changeStatus">
              <SelectTrigger class="h-9" :aria-label="tr('Статус записи')" :title="mayChange ? undefined : (readOnlyReason ?? undefined)"><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                <!-- Архивные статусы из Planfix («Устаревший процесс», «Актуальная статья») не
                     предлагаем, текущий остаётся (жучок №116, п. 4).
                     Недопустимые по графу переходов статусы помечаем и отключаем (#244). -->
                <SelectItem
                  v-for="s in pickableStatuses(meta?.statuses ?? [], record.statusKey)"
                  :key="s.key"
                  :value="s.key"
                  :disabled="!statusTransitionCheck(s.key).allowed"
                  :data-transition-disabled="!statusTransitionCheck(s.key).allowed ? 'true' : undefined"
                >
                  <span>{{ s.name }}</span>
                  <span v-if="!statusTransitionCheck(s.key).allowed" class="ml-1.5 text-xs text-muted-foreground">{{ tr('(недоступен)') }}</span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <!-- почтовый адрес записи -->
          <div v-if="inboxAddress" class="flex flex-col gap-1.5">
            <span class="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <AtSign class="size-3.5" /> {{ tr('Почтовый адрес записи') }} </span>
            <div class="flex items-center gap-1.5 rounded-md border border-input bg-muted/40 px-2 py-1.5">
              <code class="min-w-0 flex-1 select-all break-all font-mono text-xs leading-snug text-foreground">{{ inboxAddress }}</code>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="shrink-0 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="tr('Скопировать адрес')"
                :aria-label="tr('Скопировать адрес')"
                @click="copyInboxAddress"
              ><Copy class="size-3.5" /></Button>
            </div>
            <p class="text-xs leading-snug text-muted-foreground"> {{ tr('Письма на этот адрес попадут в ленту записи.') }} </p>
          </div>

          <!-- исполнители -->
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Исполнители') }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <span
                v-for="a in assigneesMain" :key="a.id"
                class="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 pl-0.5 pr-2"
              >
                <Avatar class="size-6"><AvatarFallback class="text-[10px]">{{ initials(a.name) }}</AvatarFallback></Avatar>
                <span class="text-xs">{{ a.name }}</span>
                <!-- Крестик стоял вплотную к «плюсу» и оба были без подписи:
                     снять исполнителя и добавить нового различались только
                     значком, и промах менял состав исполнителей молча. -->
                <Button
                  v-if="mayRemoveMember(a.id)"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-4 rounded-full p-0 opacity-60 hover:bg-transparent hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3"
                  :title="tr('Убрать исполнителя: {v0}', { v0: a.name })"
                  :aria-label="tr('Убрать исполнителя: {v0}', { v0: a.name })"
                  @click="removeAssignee(a.id)"
                >
                  <X class="size-3" />
                </Button>
              </span>
              <PersonPickMenu v-if="mayAddMembers" :people="users" :exclude="assigneesMain.map((a) => a.id)" :title="tr('Добавить исполнителя')" @pick="addAssignee">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-6 gap-1 rounded-full border-dashed px-2 font-normal text-muted-foreground shadow-none hover:border-primary hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="tr('Добавить исполнителя')"
                  :aria-label="tr('Добавить исполнителя')"
                ><Plus class="size-3.5" /> {{ tr('исполнитель') }}</Button>
              </PersonPickMenu>
            </div>
          </div>

          <!-- наблюдатели (жучок №113): видят и получают уведомления, но не меняют -->
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground" :title="OBSERVER_HINT">{{ tr('Наблюдатели') }}</span>
            <div class="flex flex-wrap items-center gap-1.5">
              <span
                v-for="a in observers" :key="a.id"
                class="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 pl-0.5 pr-2"
              >
                <Avatar class="size-6"><AvatarFallback class="text-[10px]">{{ initials(a.name) }}</AvatarFallback></Avatar>
                <span class="text-xs">{{ a.name }}</span>
                <Button
                  v-if="mayChange && mayRemoveMember(a.id)"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-4 rounded-full p-0 opacity-60 hover:bg-transparent hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3"
                  :title="tr('Убрать наблюдателя: {v0}', { v0: a.name })"
                  :aria-label="tr('Убрать наблюдателя: {v0}', { v0: a.name })"
                  @click="removeObserver(a.id)"
                >
                  <X class="size-3" />
                </Button>
              </span>
              <PersonPickMenu v-if="mayAddMembers" include-non-assignable :people="users" :exclude="observerPickExclude" :title="tr('Добавить наблюдателя')" @pick="addObserver">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-6 gap-1 rounded-full border-dashed px-2 font-normal text-muted-foreground shadow-none hover:border-primary hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :title="OBSERVER_HINT"
                  :aria-label="tr('Добавить наблюдателя')"
                ><Plus class="size-3.5" /> {{ tr('наблюдатель') }}</Button>
              </PersonPickMenu>
            </div>
            <p class="text-xs leading-snug text-muted-foreground">{{ OBSERVER_HINT }}</p>
          </div>

          <!-- срок -->
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Срок') }}</span>
            <input
              type="date"
              class="h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
              :value="toDateInput(record.dueAt)"
              @change="onRecordDateChange('due', $event)"
              @blur="onRecordDateBlur('due', $event)"
            />
          </div>

          <!-- старт -->
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Старт') }}</span>
            <input
              type="date"
              class="h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
              :value="toDateInput(record.startAt)"
              @change="onRecordDateChange('start', $event)"
              @blur="onRecordDateBlur('start', $event)"
            />
          </div>

          <!-- напоминание по времени -->
          <div class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Напоминание') }}</span>
            <div class="flex items-center gap-1.5">
              <input
                type="datetime-local"
                class="h-9 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
                :value="reminderInput"
                @change="saveReminder(($event.target as HTMLInputElement).value)"
              />
              <Button
                v-if="reminderInput"
                type="button"
                variant="outline"
                size="icon"
                class="size-9 shrink-0 text-muted-foreground shadow-none hover:border-destructive hover:text-destructive"
                :title="tr('Убрать напоминание')"
                :aria-label="tr('Убрать напоминание')"
                @click="clearReminder"
              ><X class="size-4" /></Button>
            </div>
          </div>

          <!-- повтор (только для задач) -->
          <div v-if="isTask" class="flex flex-col gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Повтор') }}</span>
            <TaskRecurrenceEditor :key="record.id" :record-id="record.id" :value="record.data?.recurrence" :disabled="!mayEdit" @saved="applyRecord" />
          </div>

          <!-- read-only -->
          <div class="flex flex-col gap-2 border-t pt-4 text-xs text-muted-foreground">
            <div class="flex justify-between"><span>{{ tr('Затрачено') }}</span><span class="text-foreground">{{ formatMinutes(timeSummary?.totalMinutes ?? 0) }}</span></div>
            <div class="flex justify-between"><span>{{ tr('Команда') }}</span><span class="text-foreground">{{ record.teamName || '—' }}</span></div>
            <div class="flex justify-between"><span>{{ tr('Создано') }}</span><span class="text-foreground">{{ formatDate(record.createdAt) }}</span></div>
            <div class="flex justify-between"><span>{{ tr('Обновлено') }}</span><span class="text-foreground">{{ formatDate(record.updatedAt) }}</span></div>
          </div>
        </aside>
        </div>

        <!-- ── ПРАВЫЙ ЦВЕТНОЙ РЕЙЛ РАЗДЕЛОВ (как в Planfix) ── -->
        <TooltipProvider :delay-duration="200">
        <TabsList class="flex h-auto w-12 shrink-0 flex-col items-center justify-start gap-1 self-stretch rounded-none border-l border-border bg-muted/40 p-1.5 max-md:sticky max-md:top-0 max-md:max-h-dvh max-md:self-start max-md:overflow-y-auto">
          <Tooltip v-for="s in sectionTabs" :key="s.value">
            <TooltipTrigger as-child>
          <TabsTrigger
            :value="s.value"
            :aria-label="s.label"
            class="size-9 shrink-0 rounded-md p-0 data-[state=active]:text-white data-[state=active]:shadow"
            :style="activeTab === s.value ? { backgroundColor: s.color } : undefined"
          >
            <component :is="s.icon" class="size-5" />
          </TabsTrigger>
            </TooltipTrigger>
            <TooltipContent side="left">
              <p class="font-medium">{{ s.label }}</p>
              <p class="text-xs opacity-80">{{ s.hint }}</p>
            </TooltipContent>
          </Tooltip>
        </TabsList>
        </TooltipProvider>
      </Tabs>
  </div>
</template>
