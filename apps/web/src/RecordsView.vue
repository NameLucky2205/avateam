<script setup lang="ts">
import { useVisiblePolling } from './composables/useVisiblePolling';
import { contactDisplayName } from './records/contact-name';
import { closeDebtWarning, dateRangeProblem, decimalOrNull, formatReaction, reactionSeconds, requisiteError, type TaskReturnReason } from '@avateam/shared';
import CounterpartyPicker from './records/CounterpartyPicker.vue';
import { CLOSE_WITH_DEBT_HELP, confirmAction, RECORD_DELETE_HELP } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { CLOSE_WITH_CHILDREN_HELP } from './records/open-children-consent';
import { workflowApi } from './documents/api';
import { checkStatusTransition, forbiddenTransitionMessage } from './records/status-transitions';
import { BLOCKED_BULK_HELP, blockedBulkQuestion, findBlockedTasks, isCompletingStatus } from './dev/board-cards';
import { EARLY_CLOSE_BULK_HELP, earlyCloseBulkQuestion, findEarlyCloses } from './dev/release-basis';
import { batchSummary, mergeRetry, openChildrenIds, returnReasonIds } from './records/batch-report';
import DevReturnReasonDialog from './dev/DevReturnReasonDialog.vue';
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { defaultCurrency, intlLocale, t as tr, tp } from '@/i18n';

// Карточка записи со всей начинкой (редакторы, очистка разметки, лента) весит
// больше сотни килобайт и открывается по щелчку, а не при показе списка.
// Грузим по требованию, а чтобы щелчок не ждал сети — подтягиваем кусок
// заранее, когда курсор наводится на строку.
const RecordDetailPanel = defineAsyncComponent(() => import('./records/RecordDetailPanel.vue'));
const RecordDetailSheet = defineAsyncComponent(() => import('./records/RecordDetailSheet.vue'));
const RecordsImportDialog = defineAsyncComponent(() => import('./records/RecordsImportDialog.vue'));
const PossibleDuplicates = defineAsyncComponent(() => import('./crm/PossibleDuplicates.vue'));

let detailPreloaded = false;
function preloadDetail(): void {
  if (detailPreloaded) return;
  detailPreloaded = true;
  void import('./records/RecordDetailPanel.vue');
}
import { api, type BatchOpResult, type BatchResult, type DirectoryValue, type FilterGroup, type ObjectType, type ObjectTypeTransition, type RecordFull, type StatusRow, type TeamRow, type SortItem } from './api';
import { currentUser } from './auth';
import { systemFiltersFor, type FilterConditions } from './filters';
import { dslContextOf, fetchAllRecords, fetchMoreRecords, recordQuery, SERVER_PAGE_LIMIT, FETCH_ALL_CAP } from './records/server-query';
import { andGroups } from './filters-to-dsl';
import { matchesToolbarFilters, toolbarFiltersActive, type ToolbarFilters } from './records/list-toolbar-filters';
import { listSearchGroup } from './records/list-search';
import { LIFE_BUCKETS, lifeStateGroup, listCountLabel, listFooterText, presetCountsOf, type PresetCounts } from './records/list-counts';
import { useCreateDuplicates } from './records/use-create-duplicates';
import { taskScopeKey } from './tasks/task-view-scope';
import TaskScopeNote from './tasks/TaskScopeNote.vue';
import { recordPath } from './records/record-link';
import { Button } from '@/components/ui/button';
import { Toolbar } from '@/components/ui/toolbar';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { pickerGroups, personLabel, type Person } from './lib/people';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from '@/components/ui/sonner';
import { partialLoad } from '@/lib/partial-load';
import { humanizeError } from '@/lib/human-error';
import { HttpError } from './http';
import { formatRecordCellValue } from './records/cell-date-format';
import {
  ChevronRight, ChevronDown, X, Upload,
  Columns3, ArrowUp, ArrowDown, Check, RefreshCw, Loader2, Hand, MailWarning,
  GlassIcon, glassIconForKey,
} from '@/components/icons';
import { useMediaQuery } from './composables/useMediaQuery';
import {
  compositeSubfields, emptyCompositeValue, fieldCurrencyCode, formatComposite, formatMoneyFieldValue,
  isCompositeType, moneyFieldCurrencySymbol,
} from './records/composite-fields';
import PersonPickMenu from './records/PersonPickMenu.vue';
import RecordRefPicker from './records/RecordRefPicker.vue';
import { isFieldHidden, shownInCreateForm } from './records/field-visibility';
import { listedStatuses, pickableStatuses } from './records/status-pick';
import { coerceFieldValue, fieldOptions, numberBoundsError, numberInputAttrs } from './records/record-detail';
import { innFillHint } from './records/inn-fill-hint';
import {
  statusName, statusColor, statusKeyOf, isListedActive, contractTermIssue, contractEndDate, assigneeNames, contractNo,
  bestIdentifier, dueBucket, shortDate, fillRate, DUE_LABELS, dueOrder, COLUMN_MIN_FILL, saleTitle,
  type GroupAxis, type LifePreset, type DueBucket,
} from './records/list-model';
import { loadListPrefs, saveListPref } from './records/list-prefs';
import { writeHash, readOpenRecordId } from './records/view-hash';
import { csvBlob } from './csv-file';
import { newIdempotencyKey, useSingleFlight } from './records/single-flight';
import { combineMeetingDate } from './calendar/calendar-layout';
import { loadCalendarTimeZone } from './calendar/calendar-timezone';
import {
  allColumns, loadColumnPrefs, saveColumnPrefs, serverSortField, sortRows, DEFAULT_VISIBLE, TICKET_DEFAULT_VISIBLE,
  defaultFieldColumns,
  type ListColumn, type SortState,
} from './records/list-columns';
import { takeTickets, bulkTakeSummary, takeableIds, spamTickets, bulkSpamSummary, spamableIds, ticketsWord } from './records/ticket-bulk';
import { quickContactOf } from './records/ticket-contact';
import TicketQuickReply from './records/TicketQuickReply.vue';
import CallButton from './channels/CallButton.vue';
import { canTakeFromList, isTicketSlaPaused, stampLabel, ticketChannelOf, ticketDeadline as deadlineAt, ticketDefaultSort, waitingSince, waitingText, DEADLINE_TONE, overdueTicketsFirst } from './records/ticket-list';
import { CHANNEL_ICONS } from './channels/channel-icons';
import { COMMUNICATION_CHANNELS } from './channels/communication-view';
import { ticketQueueBuckets } from './records/ticket-queue-counts';

const props = defineProps<{ objectTypeKey: string; teamId?: number | null; filter?: FilterConditions; taskDraftTitle?: string }>();
/** Запись другого типа открывается в своём разделе — его выбирает App. */
const emit = defineEmits<{
  'draft-opened': [];
  'open-record': [id: number, typeKey: string];
  'open-mail': [payload: { messageId: number; reply: boolean }];
  /** Числа рабочих пресетов обращений для левой панели; null — не удалось посчитать. */
  'queue-counts': [counts: Record<string, number> | null];
}>();

// JSON-поля сервер сравнивает как текст, статус — по ключу, а название —
// без естественного порядка чисел. Явную сортировку этих колонок сохраняем
// по прежним правилам в браузере; начальный порядок справочников — серверный.
function listServerSortField(key: string): string | null {
  if (key === 'title' || key === 'status' || key.startsWith('f:')) return null;
  return serverSortField(key);
}
const sortState = ref<SortState | null>(null);
const REFERENCE_TYPES = new Set(['contact', 'company', 'counterparty']);
// Явный выбор пользователя важнее порядка по сроку и ожиданию клиента.
const effectiveSort = computed<SortState | null>(() => sortState.value ?? ticketDefaultSort(props.objectTypeKey, props.filter));
// Просрочки должны попасть на первую страницу даже у длинной очереди.
// По ожиданию клиента сортируем уже загруженные строки в браузере.
const listSort = computed<SortItem[] | undefined>(() => {
  const st = effectiveSort.value;
  if (!sortState.value && st?.key === 'answerBy' && props.objectTypeKey === 'ticket' && props.filter?.statusState !== 'open') {
    return [{ field: 'ticketResponseDue', dir: 'asc' }];
  }
  const field = st ? listServerSortField(st.key) : null;
  if (st && field) return [{ field, dir: st.dir }];
  if (!sortState.value && st?.key === 'waiting') return [{ field: 'slaDeadlineAt', dir: 'asc' }];
  return REFERENCE_TYPES.has(props.objectTypeKey) ? [{ field: 'title', dir: 'asc' }] : undefined;
});
const localSortOnly = computed(() => !!effectiveSort.value && !listServerSortField(effectiveSort.value.key));

const meta = ref<ObjectType | null>(null);
const rows = ref<RecordFull[]>([]);
// Сколько записей подходит под условие ВСЕГО (цифра сервера) и упёрлись ли в
// потолок догрузки. rows.length может быть меньше — тогда об этом сказано в шапке.
const total = ref(0);
const truncated = ref(false);
const teams = ref<TeamRow[]>([]);
const loading = ref(false);
const error = ref('');
const errorDetail = ref('');
let requestGeneration = 0;
let refreshGeneration = 0;
let pageGeneration = 0;
const pendingLoad = ref(false);
let columnPrefsType = '';
const showCreate = ref(false);

// ── импорт/экспорт CSV ──
const showImport = ref(false);
const exporting = ref(false);
// Импорт требует права create — показываем только owner/admin (бэк всё равно
// проверяет RBAC и вернёт 403 при попытке без прав).
const canImport = computed(() => {
  const r = currentUser.value?.role;
  return r === 'owner' || r === 'admin';
});

async function exportCsv() {
  if (exporting.value) return;
  if (pendingLoad.value || loadingMore.value) {
    toast.warning(tr('Дождитесь загрузки списка'), { description: tr('Экспорт станет доступен после загрузки текущей выборки.') });
    return;
  }
  exporting.value = true;
  const exportKey = `${cacheKey()}:${JSON.stringify(toolbarFilters.value)}`;
  try {
    /*
     * Выгружаем то, что видно в списке.
     *
     * Экспорт брал первые записи типа целиком и игнорировал отбор: человек
     * фильтровал договоры одного контрагента, а в файле получал всё подряд.
     */
    const exportFilter = recordQuery({
      objectTypeKey: props.objectTypeKey,
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, meta.value?.statuses ?? []),
      extra: listExtra(),
    }).filter;
    /*
     * И то, что отобрано уже в браузере: «Активные», исполнитель, тег, срок.
     * Фильтр сервера их не знает, и при 114 сделках на экране в файл уходило
     * 117 (жучок №160). Шлём строки экрана в его порядке; если отбора в
     * браузере нет, а список упёрся в потолок загрузки — выгружаем по фильтру
     * всё, что за потолком.
     */
    // Наличие условия, а не число совпадений на первой странице: следующие
    // страницы могут уже не подходить, даже если текущая подходит целиком.
    const subsetOnly = clientFiltersActive.value || localSortOnly.value;
    const partialExport = subsetOnly && truncated.value;
    const ids = subsetOnly || !truncated.value ? sortedRows.value.map((r) => r.id) : undefined;
    const result = await api.exportRecordsCsv(props.objectTypeKey, undefined, exportFilter, ids);
    if (`${cacheKey()}:${JSON.stringify(toolbarFilters.value)}` !== exportKey) return;
    const fileName = `${meta.value?.name ?? props.objectTypeKey}.csv`;
    const blob = csvBlob(result.csv); // с BOM: Response.text() его срезает (GitLab #96)
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    if (result.truncated) toast.warning(tr('Выгружены не все записи'), { description: ids ? tr('{v0} из {v1}: остальных уже нет или они за потолком выгрузки', { v0: result.rows, v1: ids.length }) : tr('Первые {v0} — это потолок выгрузки', { v0: result.rows }) });
    else if (partialExport) toast.warning(tr('Выгружена загруженная часть списка'), { description: tr('{v0} совпадений среди {v1} из {v2} записей. Догрузите список или сузьте отбор панелью слева.', { v0: result.rows, v1: rows.value.length, v2: total.value }) });
    else toast.success(tr('Экспорт готов'), { description: tr('{v0} — {v1} записей, как в списке', { v0: fileName, v1: result.rows }) });
  } catch (e) {
    toast.error(tr('Ошибка экспорта'), { description: humanizeError(e).message });
  } finally {
    exporting.value = false;
  }
}

// ── мульти-выбор + массовые операции ──
// Состояние выбранных id — Set, обновляется иммутабельно (новый Set при изменении).
// Bulk-действия (статус/удаление) — только owner/admin; member видит чекбоксы,
// но тулбар не показывается. Бэк всё равно проверяет RBAC.
const selectedIds = ref<Set<number>>(new Set());
const bulkStatus = ref<string>('');
const bulkBusy = ref(false);

const canBulk = computed(() => {
  const r = currentUser.value?.role;
  return r === 'owner' || r === 'admin';
});
/*
 * Флажки в списке обращений — у всех сотрудников (AVA-61486): оператору нужно
 * взять несколько ничьих обращений разом. Статус и удаление по-прежнему только
 * owner/admin — у остальных в панели одна кнопка «Взять».
 */
const canSelect = computed(() => canBulk.value || (isTicketList.value && currentUser.value?.isStaff !== false));

function isSelected(id: number): boolean {
  return selectedIds.value.has(id);
}
function toggleSelect(id: number, on: boolean): void {
  const next = new Set(selectedIds.value);
  if (on) next.add(id);
  else next.delete(id);
  selectedIds.value = next;
}
function clearSelection(): void {
  selectedIds.value = new Set();
}

// id записей, реально видимых (после фильтров) — основа «выбрать все».
const visibleIds = computed<number[]>(() => filteredRows.value.map((r) => r.id));
const selectedCount = computed(() => selectedIds.value.size);
const allVisibleSelected = computed(
  () => visibleIds.value.length > 0 && visibleIds.value.every((id) => selectedIds.value.has(id)),
);
const someVisibleSelected = computed(
  () => visibleIds.value.some((id) => selectedIds.value.has(id)) && !allVisibleSelected.value,
);
// model-value «выбрать все»: true / false / 'indeterminate' (reka-ui Checkbox).
const headerChecked = computed<boolean | 'indeterminate'>(() =>
  allVisibleSelected.value ? true : someVisibleSelected.value ? 'indeterminate' : false,
);
function toggleSelectAll(on: boolean | 'indeterminate'): void {
  // При клике по шапке: если отмечены все — снять выбор всех видимых, иначе выбрать все видимые.
  if (on === true) {
    const next = new Set(selectedIds.value);
    for (const id of visibleIds.value) next.add(id);
    selectedIds.value = next;
  } else {
    const next = new Set(selectedIds.value);
    for (const id of visibleIds.value) next.delete(id);
    selectedIds.value = next;
  }
}

/** Сводный toast по результату batch-операции (ok/failed). */
function reportBatch(res: BatchResult, verb: string): void {
  const summary = batchSummary(res, verb);
  const description = summary.reasons.length ? summary.reasons.join('\n') : undefined;
  toast[summary.level](summary.title, description ? { description } : undefined);
}

/*
 * «Взять» прямо в строке очереди. Раньше обращение брали только из карточки:
 * открыть, дождаться загрузки, нажать — на каждое из очереди (AVA-61414).
 * Права проверяет сервер (то же /take, что у карточки); отказ «уже взял …»
 * показываем как есть и обновляем список, чтобы было видно, кто взял.
 */
const takingId = ref<number | null>(null);
async function takeRow(row: RecordFull): Promise<void> {
  // Пока идёт массовое «Взять», строки не трогаем: два прохода по одной очереди
  // дали бы лишний отказ «уже взял» и две перезагрузки списка подряд.
  if (takingId.value != null || bulkBusy.value) return;
  takingId.value = row.id;
  try {
    const answer = await api.takeTicket(row.id);
    const reaction = formatReaction(answer.reactionSeconds);
    if (answer.statusWarning) toast.warning(`№${row.id}. ${answer.statusWarning}`);
    else if (answer.alreadyTaken) toast.success(tr('Обращение уже ваше'));
    else {
      const suffix = reaction ? tr(' — время реакции {reaction}', { reaction }) : '';
      toast.success(tr('Обращение №{id} ваше{suffix}', { id: row.id, suffix }));
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось взять обращение'));
  } finally {
    takingId.value = null;
    await load();
  }
}

/*
 * «Взять N» в панели выбранного (AVA-61486): из выбранных — только ничьи
 * открытые, по одному через тот же /take (ticket-bulk.ts). Итог — одним
 * уведомлением с причиной у каждого невзятого номера.
 */
const bulkTakeIds = computed(() => (isTicketList.value ? takeableIds(filteredRows.value, selectedIds.value) : []));
const bulkTakeTitle = computed(() => {
  const n = bulkTakeIds.value.length;
  if (!n) return tr('Из выбранных взять нечего: они уже в работе или закрыты');
  return n < selectedCount.value
    ? tr('Возьмём {v0} из {v1}: остальные уже в работе или закрыты', { v0: n, v1: selectedCount.value })
    : tr('Взять выбранные обращения в работу');
});
async function bulkTake(): Promise<void> {
  const ids = bulkTakeIds.value;
  if (!ids.length || bulkBusy.value) return;
  bulkBusy.value = true;
  try {
    const summary = bulkTakeSummary(await takeTickets(ids, (id) => api.takeTicket(id)));
    const description = summary.reasons.length ? summary.reasons.join('\n') : undefined;
    toast[summary.level](summary.title, description ? { description } : undefined);
    clearSelection();
  } finally {
    bulkBusy.value = false;
    await load();
  }
}

/*
 * «Спам N» (23.11.2026): реклама в очереди закрывается пачкой, и письма её
 * отправителей больше не становятся обращениями (helpdesk/spam.ts).
 */
const BULK_SPAM_HELP = {
  effect: tr('Обращения закроются, уведомления по ним погаснут. Письма их отправителей больше не станут обращениями — останутся в ящике.'),
  scope: tr('Только выбранные открытые обращения, которые вы вправе вести. Отправитель — домен письма, у бесплатной почты — адрес.'),
  undo: tr('Откройте обращение снова любым открытым статусом — отправитель снова будет заводить обращения.'),
};
const bulkSpamIds = computed(() => (isTicketList.value ? spamableIds(filteredRows.value, selectedIds.value, currentUser.value) : []));
async function bulkSpam(): Promise<void> {
  const ids = bulkSpamIds.value;
  if (!ids.length || bulkBusy.value) return;
  if (!(await confirmAction(
    tr('Закрыть как спам {v0} {v1}?', { v0: ids.length, v1: ticketsWord(ids.length) }),
    BULK_SPAM_HELP,
    { destructive: true, confirmLabel: tr('Закрыть как спам') },
  ))) return;
  bulkBusy.value = true;
  try {
    const summary = bulkSpamSummary(await spamTickets(ids, (id) => api.markTicketSpam(id)));
    const description = summary.reasons.length ? summary.reasons.join('\n') : undefined;
    toast[summary.level](summary.title, description ? { description } : undefined);
    clearSelection();
  } finally {
    bulkBusy.value = false;
    await load();
  }
}

/** Быстрая связь с клиентом из строки: ответ письмом или звонок (ticket-contact.ts). */
function replyChannelOf(row: RecordFull): string | null {
  const contact = quickContactOf(row, currentUser.value);
  return contact?.kind === 'reply' ? contact.channel : null;
}
function callPhoneOf(row: RecordFull): string | null {
  const contact = quickContactOf(row, currentUser.value);
  return contact?.kind === 'call' ? contact.phone : null;
}

const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const statusTransitions = ref<ObjectTypeTransition[]>([]);
let transitionsTypeKey = '';
let transitionsSeq = 0;

async function ensureTransitions(typeKey: string): Promise<ObjectTypeTransition[]> {
  if (transitionsTypeKey === typeKey) return statusTransitions.value;
  const seq = ++transitionsSeq;
  if (typeof api.objectTypeTransitions !== 'function') {
    statusTransitions.value = [];
    transitionsTypeKey = typeKey;
    return [];
  }
  try {
    const res = await api.objectTypeTransitions(typeKey);
    const list = Array.isArray(res?.transitions) ? res.transitions : [];
    if (seq === transitionsSeq && props.objectTypeKey === typeKey) {
      statusTransitions.value = list;
      transitionsTypeKey = typeKey;
    }
    return list;
  } catch {
    if (seq === transitionsSeq && props.objectTypeKey === typeKey) statusTransitions.value = [];
    return [];
  }
}

watch(() => props.objectTypeKey, (typeKey) => {
  transitionsTypeKey = '';
  statusTransitions.value = [];
  void ensureTransitions(typeKey);
}, { immediate: true });

async function bulkChangeStatus(): Promise<void> {
  const ids = [...selectedIds.value];
  const statusKey = bulkStatus.value;
  const typeKey = props.objectTypeKey;
  if (!ids.length || !statusKey || bulkBusy.value) return;
  bulkBusy.value = true;
  try {
    const transitions = await ensureTransitions(typeKey);
    if (props.objectTypeKey !== typeKey) return;
    const rowById = new Map(rows.value.map((r) => [r.id, r]));
    const targetStatus = meta.value?.statuses.find((st) => st.key === statusKey);
    const toLabel = targetStatus?.name || statusKey;
    const allowedIds: number[] = [];
    const needsCommentIds = new Set<number>();
    const disallowedResults: BatchOpResult[] = [];
    for (const id of ids) {
      const row = rowById.get(id);
      const fromKey = row?.statusKey ?? null;
      const transition = checkStatusTransition(transitions, fromKey, statusKey);
      if (!transition.allowed) {
        const fromLabel = row?.statusName
          ?? meta.value?.statuses.find((s) => s.key === fromKey)?.name
          ?? fromKey
          ?? '—';
        disallowedResults.push({
          op: 'status',
          ok: false,
          id,
          error: forbiddenTransitionMessage(fromLabel, toLabel, transition.reason),
        });
        continue;
      }
      allowedIds.push(id);
      if (transition.requireComment) needsCommentIds.add(id);
    }
    if (!allowedIds.length) {
      toast.error(disallowedResults[0]?.error || tr('Переход в выбранный статус запрещён правилами переходов'));
      return;
    }
    let transitionComment: string | undefined;
    if (needsCommentIds.size > 0) {
      const text = await openPromptDialog({
        title: tr('Комментарий к переходу'),
        message: tr('Для этого перехода требуется комментарий. Он будет записан в ленту.'),
        placeholder: tr('Введите комментарий…'),
        multiline: true,
        required: true,
        confirmLabel: tr('Перевести'),
      });
      if (props.objectTypeKey !== typeKey) return;
      if (!text?.trim()) {
        toast.error(tr('Переход отменён: комментарий обязателен'));
        return;
      }
      transitionComment = text.trim();
    }
    if ((typeKey === 'deal' || typeKey === 'contract') && targetStatus && !targetStatus.active) {
      const checks = await Promise.all(
        allowedIds.map(async (id) => {
          const detail = await workflowApi.detail(id).catch(() => null);
          const warning = detail ? closeDebtWarning(detail.record) : null;
          return warning ? { id, warning } : null;
        }),
      );
      if (props.objectTypeKey !== typeKey) return;
      const withDebt = checks.filter((item): item is { id: number; warning: string } => item !== null);
      if (withDebt.length) {
        const question = withDebt.length === 1
          ? withDebt[0]!.warning
          : tr('У выбранных записей ({v0}) есть неоплаченные счета. Завершить их?', { v0: withDebt.map((d) => `#${d.id}`).join(', ') });
        if (!(await confirmAction(question, CLOSE_WITH_DEBT_HELP, { confirmLabel: tr('Завершить') }))) return;
        if (props.objectTypeKey !== typeKey) return;
      }
    }
    // Задачи с открытым блокером — одним вопросом на весь выбор, той же проверкой,
    // что на доске «Разработки»: раньше пакет завершал их молча. Отказ не меняет ничего.
    if (typeKey === 'task' && isCompletingStatus(targetStatus)) {
      const blocked = await findBlockedTasks(allowedIds, (id) => api.recordLinks(id));
      if (blocked.length && !(await confirmAction(blockedBulkQuestion(blocked), BLOCKED_BULK_HELP, { confirmLabel: tr('Завершить') }))) return;
      const early = await findEarlyCloses(allowedIds, (id) => api.recordGit(id));
      if (early.length && !(await confirmAction(earlyCloseBulkQuestion(early), EARLY_CLOSE_BULK_HELP, { confirmLabel: tr('Завершить') }))) return;
      if (props.objectTypeKey !== typeKey) return;
    }

    const executeStatus = async (
      targetIds: number[],
      opts: { closeChildren?: boolean; returnReason?: TaskReturnReason; returnNote?: string } = {},
    ): Promise<BatchResult> => {
      const commentIds = transitionComment ? targetIds.filter((id) => needsCommentIds.has(id)) : [];
      const batchIds = transitionComment ? targetIds.filter((id) => !needsCommentIds.has(id)) : targetIds;
      const combined: BatchOpResult[] = [];
      if (batchIds.length) {
        const batchRes = await api.recordsBatch({ status: batchIds.map((id) => ({ id, statusKey, ...opts })) });
        combined.push(...batchRes.results);
      }
      for (const id of commentIds) {
        try {
          await api.setStatus(id, statusKey, transitionComment, opts);
          combined.push({ op: 'status', ok: true, id });
        } catch (err) {
          const code = (err as { code?: string } | null)?.code;
          combined.push({
            op: 'status',
            ok: false,
            id,
            error: err instanceof Error ? err.message : tr('Ошибка операции'),
            ...(code ? { code } : {}),
          });
        }
      }
      const ok = combined.filter((r) => r.ok).length;
      return { total: combined.length, ok, failed: combined.length - ok, results: combined };
    };

    let res = await executeStatus(allowedIds);
    if (disallowedResults.length) {
      const results = [...res.results, ...disallowedResults];
      const ok = results.filter((r) => r.ok).length;
      res = { total: results.length, ok, failed: results.length - ok, results };
    }
    // Открытые подзадачи — с вопросом «закрыть вместе / отменить», как в карточке
    // и на доске (GitLab #87, #119): согласие повторяет только отказанные строки.
    const withChildren = openChildrenIds(res);
    if (withChildren.length) {
      const which = withChildren.map((id) => `#${id}`).join(', ');
      const question = withChildren.length === 1
        ? tr('У задачи {v0} есть незавершённые подзадачи.', { v0: which })
        : tr('У задач {v0} есть незавершённые подзадачи.', { v0: which });
      if (await confirmAction(tr('{v0}\n\nЗакрыть вместе с подзадачами?', { v0: question }), CLOSE_WITH_CHILDREN_HELP)) {
        const retry = await executeStatus(withChildren, { closeChildren: true });
        res = mergeRetry(res, retry);
      }
    }
    const needingReason = returnReasonIds(res);
    if (needingReason.length) {
      const which = needingReason.map((id) => `#${id}`).join(', ');
      const answer = await returnReasonDialog.value?.ask(tr('Возврат с проверки для {v0}: укажите причину.', { v0: which }));
      if (answer) {
        const retry = await executeStatus(needingReason, answer);
        res = mergeRetry(res, retry);
      }
    }
    reportBatch(res, tr('Статус изменён'));
    bulkStatus.value = '';
    clearSelection();
    await load();
  } catch (e) {
    toast.error(humanizeError(e).message);
  } finally {
    bulkBusy.value = false;
  }
}

/**
 * Удалить выбранные — или, без права удаления типа, поставить их «На удаление»
 * (решение владельца 18.10.2026, жучки №163, №172): иначе каждая строка
 * падала с «Недостаточно прав на удаление записи».
 */
const bulkCanDelete = computed(() => meta.value?.canDelete !== false);
async function bulkDelete(): Promise<void> {
  const ids = [...selectedIds.value];
  if (!ids.length || bulkBusy.value) return;
  const mark = !bulkCanDelete.value;
  const help = mark
    ? { effect: tr('Записи получат пометку «На удаление»; удалит их тот, у кого есть право удаления.'),
        scope: tr('Выбранные записи.'), undo: tr('Пометку снимают в карточке записи.') }
    : RECORD_DELETE_HELP;
  if (!(await confirmAction(
    `${mark ? tr('Поставить на удаление') : tr('Удалить')} ${ids.length} ${pluralRecords(ids.length)}?`,
    help,
    { destructive: true, confirmLabel: mark ? tr('Поставить на удаление') : tr('Удалить') },
  ))) return;
  bulkBusy.value = true;
  try {
    const res = await api.recordsBatch(mark ? { requestDelete: ids } : { delete: ids });
    reportBatch(res, mark ? tr('Поставлено на удаление') : tr('Удалено'));
    clearSelection();
    await load();
  } catch (e) {
    toast.error(humanizeError(e).message);
  } finally {
    bulkBusy.value = false;
  }
}

/** Склонение «запись/записи/записей» / «record/records». */
function pluralRecords(n: number): string {
  return tp(n, ['запись', 'записи', 'записей'], ['record', 'records']);
}

// ── карточка записи (Sheet) ──
// Выбранная запись. На широком экране (≥1280px) показывается боковой панелью
// рядом со списком (трёхпанельник как Planfix), на узких — модальным Sheet.
const selectedId = ref<number | null>(null);
const isWide = useMediaQuery('(min-width: 1280px)');
// Planfix-режим: запись открыта на широком экране → список схлопывается в узкий
// рейл заголовков, а карточка занимает всю оставшуюся ширину.
const splitView = computed(() => selectedId.value != null && isWide.value);

// ── быстрые фильтры ──
const filterStatus = ref<string>('all');
// Поле ввода и отбор разведены: строка в поле меняется на каждую букву, а
// список пересчитывается через паузу. Иначе при наборе слова из десяти букв
// перебор всех записей выполнялся десять раз подряд.
const filterInput = ref('');
const filterQuery = ref('');
const FILTER_DEBOUNCE_MS = 250;
let filterTimer: ReturnType<typeof setTimeout> | null = null;

watch(filterInput, (v) => {
  if (filterTimer) clearTimeout(filterTimer);
  // Очистку применяем сразу: человек ждёт мгновенного возврата полного списка.
  if (!v) { filterQuery.value = ''; return; }
  filterTimer = setTimeout(() => { filterQuery.value = v; }, FILTER_DEBOUNCE_MS);
});

// Поиск изменился — перезапрашиваем у сервера: он видит все записи, а не
// загруженную страницу.
watch(filterQuery, () => { void load(); });
/**
 * Поиск по названию отдаём серверу.
 *
 * Список грузится до потолка в 2000 записей, а контактов 7168 — фильтрация в
 * браузере искала по загруженному куску и находила 14 совпадений вместо 135.
 * Остальные пять тысяч были недостижимы, и человек считал, что записи нет.
 * Что именно ищется (видимое название, поля контакта, номер) — list-search.ts.
 */
function titleSearchGroup(): FilterGroup | null {
  return listSearchGroup(filterQuery.value);
}

/** Условие экрана для сервера: поиск по названию и пресет «Активные / Архив». */
function listExtra(): FilterGroup | null {
  const group = andGroups(titleSearchGroup(), lifeStateGroup(lifePreset.value));
  return group.items.length ? group : null;
}


const filterAssignee = ref<string>('all'); // 'all' | 'none' | String(userId)
const filterDue = ref<string>('all');      // 'all' | 'overdue' | 'today' | 'week' | 'none'

/**
 * Явные фильтры списка: проект, автор, приоритет, тег.
 *
 * Раньше отобрать «мои задачи по этому проекту с высоким приоритетом» было
 * нечем — оставались поиск и глаза (жалоба №31). Считаем по загруженному
 * набору, как и прежние фильтры панели инструментов.
 */
const filterProject = ref<string>('all');
const filterAuthor = ref<string>('all');
const filterPriority = ref<string>('all');
const filterTag = ref<string>('all');
const filterSupportLine = ref<string>('all'); // 'all' | 'l1' | 'l2' (обращения)
const filterChannel = ref<string>('all');     // 'all' | 'email' | 'telegram' | 'whatsapp' | 'max' | 'phone' (обращения)

const PRIORITY_LABELS: Record<string, string> = { '1': tr('Высокий'), '2': tr('Средний'), '3': tr('Низкий') };

/** Значения для выпадающих списков берём из того, что реально есть в наборе. */
const uniqueProjects = computed(() => {
  const m = new Map<number, string>();
  for (const r of rows.value) if (r.projectId != null) m.set(r.projectId, r.projectName ?? `#${r.projectId}`);
  return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
});

const uniqueAuthors = computed(() => {
  const m = new Map<number, string>();
  for (const r of rows.value) {
    const a = r as unknown as { authorId?: number | null; authorName?: string | null; authorLogin?: string | null };
    if (a.authorId != null) m.set(a.authorId, (a.authorName ?? '').trim() || (a.authorLogin ?? '') || `#${a.authorId}`);
  }
  return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
});

const uniqueTags = computed(() => {
  const set = new Set<string>();
  for (const r of rows.value) {
    const t = (r.data as Record<string, unknown> | undefined)?.tags;
    if (Array.isArray(t)) for (const x of t) if (typeof x === 'string' && x.trim()) set.add(x);
  }
  return [...set].sort((a, b) => a.localeCompare(b, intlLocale()));
});

// ── пресет «жизненности»: 86% импорта — закрытые записи, и без этого
// переключателя список выглядит свалкой архива ──
const lifePreset = ref<LifePreset>('open');
/*
 * У обращений переключателя «Активные / Все / Архив» нет: открытые и
 * завершённые там выбирают пресеты слева («Открытые», «Завершённые»), и три
 * органа на одно и то же спорили между собой (AVA-61414). Пресет «Все» у
 * обращения значит все.
 */
const hasLifeToggle = computed(() => props.objectTypeKey !== 'ticket');
function initialLifePreset(key: string): LifePreset {
  return key === 'ticket' ? 'all' : (loadListPrefs(key).preset ?? 'open');
}
const openRows = computed(() => rows.value.filter((r) => isListedActive(r, meta.value?.statuses ?? [])));
const contractTermCounts = computed(() => {
  const active = rows.value.filter((r) => isListedActive(r, meta.value?.statuses ?? []));
  return {
    expired: active.filter((r) => contractTermIssue(r) === 'expired').length,
    missing: active.filter((r) => contractTermIssue(r) === 'missing').length,
  };
});

/*
 * Завершённая запись не бывает просроченной.
 *
 * Срок красился красным по одной дате: выигранная сделка со сроком в прошлом
 * выглядела долгом, хотя работа сделана. Корзину срока считаем с оглядкой на
 * статус — и в группировке, и в цвете.
 */
/** Подсказка к пометке «на удаление»: кто и когда попросил (жучки №163, №172). */
function deleteRequestTitle(row: RecordFull): string {
  const when = row.deleteRequestedAt ? new Date(row.deleteRequestedAt).toLocaleString(intlLocale()) : '';
  const who = row.deleteRequestedByName ? `: ${row.deleteRequestedByName}` : '';
  const at = when ? `, ${when}` : '';
  return tr('Поставлена на удаление{who}{at}', { who, at });
}

/** Подсказка к пометке «истёк»: до какого дня договор действовал. */
function expiredTitle(row: RecordFull): string {
  const end = contractEndDate(row);
  const day = end ? end.toLocaleDateString(intlLocale()) : '';
  return tr('Срок действия истёк{day}, а договор всё ещё «Действующий» — проверьте условия до выставления счетов', { day: day ? ` ${day}` : '' });
}

function dueOf(row: { dueAt: string | null; statusKey?: string | null }): DueBucket {
  return dueBucket(row.dueAt, !isListedActive(row as RecordFull, meta.value?.statuses ?? []));
}

// ── группировка ──
// Ось не задаётся константой: подбираем ту, которая реально режет список
// (заполнена у большинства строк и даёт вменяемое число групп).
const groupBy = ref<GroupAxis>('none');
const groupTouched = ref(false);           // пользователь выбрал ось руками
const collapsedGroups = ref<Set<string>>(new Set());
const expandedFolds = ref<Set<string>>(new Set());

/** Заполненность ключа оси по загруженным записям — на ней держится автоподбор. */
function axisFill(axis: GroupAxis): number {
  const list = rows.value;
  if (axis === 'project') return fillRate(list, (r) => r.projectName);
  if (axis === 'status') return fillRate(list, (r) => statusName(r));
  if (axis === 'due') return fillRate(list, (r) => r.dueAt);
  if (axis === 'assignee') return fillRate(list, (r) => assigneeNames(r));
  if (axis === 'team') return fillRate(list, (r) => r.teamName);
  return 0;
}

/** Сколько групп даст ось (без построения самих групп). */
function axisGroupCount(axis: GroupAxis): number {
  const keys = new Set<string>();
  for (const r of rows.value) {
    if (axis === 'project') keys.add(r.projectName ?? '∅');
    else if (axis === 'status') keys.add(statusKeyOf(r));
    else if (axis === 'due') keys.add(dueOf(r));
    else if (axis === 'team') keys.add(r.teamName ?? '∅');
    else if (axis === 'assignee') for (const n of assigneeNames(r)) keys.add(n);
  }
  return keys.size;
}

const AXIS_PRIORITY: GroupAxis[] = ['project', 'status', 'due', 'assignee', 'team'];

/** Ось «работает», если заполнена у большинства строк и групп не слишком много. */
function axisUsable(axis: GroupAxis): boolean {
  const n = axisGroupCount(axis);
  return axisFill(axis) >= 0.6 && n >= 2 && n <= 40;
}

function pickDefaultAxis(): GroupAxis {
  // У обращений одна очередь по сроку ответа, пока пользователь сам не выбрал группы.
  if (props.objectTypeKey === 'ticket') return 'none';
  return AXIS_PRIORITY.find(axisUsable) ?? 'none';
}

/**
 * Исполнители для фильтра — те же, что видны в колонке.
 *
 * У перенесённых записей исполнители сохранены именами в данных, а связи с
 * учётками нет. Список показывал имена, а фильтр смотрел только на связи —
 * и получалось, что у записи с тремя фамилиями «нет исполнителя». Берём то
 * же, что показывает колонка: связанных по номеру, остальных по имени.
 */
const uniqueAssignees = computed(() => {
  const byId = new Map<number, string>();
  const byName = new Set<string>();
  for (const r of rows.value) {
    for (const a of r.assignees) byId.set(a.id, a.name);
    if (!r.assignees.length) for (const n of assigneeNames(r)) byName.add(n);
  }
  const linked = [...byId.entries()].map(([id, name]) => ({ value: String(id), name }));
  const imported = [...byName].map((name) => ({ value: `name:${name}`, name }));
  return [...linked, ...imported].sort((a, b) => a.name.localeCompare(b.name, intlLocale()));
});

// денежное поле метамодели (для суммы по группам) — берём первое money-поле
const moneyField = computed(() => (meta.value?.fields ?? []).find((f) => f.type === 'money') ?? null);

// Фильтры по импортированным именам/статусам повторяют значения колонок.
// Для них нет равнозначного серверного условия, поэтому по запросу пользователя
// догружаем прежний ограниченный набор, сохраняя быстрые первые 200 строк.
const toolbarFilters = computed<ToolbarFilters>(() => ({
  status: filterStatus.value, project: filterProject.value, author: filterAuthor.value,
  priority: filterPriority.value, tag: filterTag.value, assignee: filterAssignee.value,
  due: filterDue.value,
  supportLine: props.objectTypeKey === 'ticket' ? filterSupportLine.value : 'all',
  channel: props.objectTypeKey === 'ticket' ? filterChannel.value : 'all',
}));
const clientFiltersActive = computed(() => toolbarFiltersActive(toolbarFilters.value));
const filterOptionsRequested = ref(false);

function prepareToolbarFilters(open = true): void {
  if (!open) return;
  filterOptionsRequested.value = true;
  void ensureToolbarRows();
}

async function ensureToolbarRows(): Promise<void> {
  if (pendingLoad.value || (!filterOptionsRequested.value && !clientFiltersActive.value && !localSortOnly.value)) return;
  if (rows.value.length < FETCH_ALL_CAP && truncated.value) {
    await loadMore(FETCH_ALL_CAP - rows.value.length);
  }
}

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Панель-фильтр слева (системные и сохранённые планировщики) и пресет
// «жизненности» применяет СЕРВЕР — см. load() и listExtra(): пресет, посчитанный
// здесь по загруженным 2000 строкам, врал о числе активных (жучок №133). Здесь
// остаются только фильтры панели инструментов: они уточняют уже отобранный набор.
// Фильтр по статусу считается тут, потому что умеет падать на статус из Planfix
// (planfixStatus), сохранённый в data.
/**
 * Статусы для фильтра: архивные («Устаревший процесс», «Актуальная статья» из Planfix) —
 * только если они есть у загруженных записей (жучок №116, п. 4).
 */
const filterStatuses = computed(() => listedStatuses(
  meta.value?.statuses ?? [],
  new Set(rows.value.map((r) => statusKeyOf(r)).filter((k): k is string => !!k)),
));

const filteredRows = computed(() => rows.value.filter((r) => matchesToolbarFilters(r, toolbarFilters.value)));

const slaNow = ref(new Date());
watch(() => props.objectTypeKey, () => { slaNow.value = new Date(); });

// Отсортированные строки: группировка и виртуализация работают уже с ними.
const sortedRows = computed(() => {
  const st = effectiveSort.value;
  if (!st) return filteredRows.value;
  const col = localSortOnly.value ? columnCatalog.value.find((c) => c.key === st.key) : null;
  const sorted = col
    ? sortRows(filteredRows.value, col, st.dir, { clientFallbackToCounterparty: !orgColumnShown.value })
    : filteredRows.value;
  return !sortState.value && props.objectTypeKey === 'ticket' ? overdueTicketsFirst(sorted, slaNow.value) : sorted;
});

const hasActiveFilters = computed(() =>
  filterInput.value.trim() !== '' ||
  filterQuery.value.trim() !== '' ||
  filterStatus.value !== 'all' ||
  filterProject.value !== 'all' ||
  filterAuthor.value !== 'all' ||
  filterPriority.value !== 'all' ||
  filterTag.value !== 'all' ||
  filterAssignee.value !== 'all' ||
  filterDue.value !== 'all' ||
  (props.objectTypeKey === 'ticket' && (filterSupportLine.value !== 'all' || filterChannel.value !== 'all')),
);

function resetFilters() {
  if (filterTimer) {
    clearTimeout(filterTimer);
    filterTimer = null;
  }
  filterInput.value = '';
  filterQuery.value = '';
  filterStatus.value = 'all';
  filterAssignee.value = 'all';
  filterDue.value = 'all';
  filterProject.value = 'all';
  filterAuthor.value = 'all';
  filterPriority.value = 'all';
  filterTag.value = 'all';
  filterSupportLine.value = 'all';
  filterChannel.value = 'all';
}

// ── построение групп из УЖЕ отфильтрованных строк ──
interface RecordGroup {
  key: string;
  label: string;
  rows: RecordFull[];
  count: number;
  sum: number; // сумма по денежному полю (0, если поля нет)
}

function moneySum(groupRows: RecordFull[]): number {
  const mf = moneyField.value;
  if (!mf) return 0;
  let total = 0;
  for (const r of groupRows) {
    // То же правило, что у «Пайплайна» и агрегатов (amount-sql.ts): «1e5» и
    // 16-значные значения не складываются (GitLab #92).
    const v = decimalOrNull((r.data as Record<string, unknown>)[mf.key]);
    if (v !== null) total += v;
  }
  return total;
}

function groupKeysForRow(row: RecordFull): { key: string; label: string }[] {
  if (groupBy.value === 'project') {
    return [{ key: row.projectId == null ? '∅' : `p${row.projectId}`, label: row.projectName ?? tr('Без проекта') }];
  }
  if (groupBy.value === 'status') {
    // Статус берём с запасным источником: у импорта системный статус пуст,
    // иначе все записи свалились бы в одну группу «Без статуса».
    return [{ key: statusKeyOf(row), label: statusName(row) ?? tr('Без статуса') }];
  }
  if (groupBy.value === 'due') {
    const b = dueOf(row);
    return [{ key: `d${b}`, label: tr(DUE_LABELS[b]) }];
  }
  if (groupBy.value === 'team') {
    return [{ key: row.teamId == null ? '∅' : `t${row.teamId}`, label: row.teamName ?? tr('Без команды') }];
  }
  const names = assigneeNames(row);
  if (!names.length) return [{ key: '∅', label: tr('Без исполнителя') }];
  return names.map((n) => ({ key: `u${n}`, label: n }));
}

/**
 * Сколько строк добавляет группировка сверх числа записей.
 *
 * По исполнителю запись с двумя исполнителями попадает в обе группы — это
 * правильно: каждый видит её у себя. Но счётчик говорил «2», а строк было 4,
 * и это читалось как ошибка выборки. Разницу называем вслух.
 */
const groupedRowCount = computed<number>(() =>
  groups.value.reduce((n, g) => n + g.rows.length, 0)
);

const groups = computed<RecordGroup[]>(() => {
  if (groupBy.value === 'none') return [];
  const acc = new Map<string, RecordGroup>();
  for (const r of sortedRows.value) {
    for (const { key, label } of groupKeysForRow(r)) {
      const existing = acc.get(key);
      if (existing) existing.rows.push(r);
      else acc.set(key, { key, label, rows: [r], count: 0, sum: 0 });
    }
  }
  const list = [...acc.values()];
  for (const g of list) {
    g.count = g.rows.length;
    g.sum = moneySum(g.rows);
  }
  // «по сроку» — в естественном порядке срочности; остальные оси — по величине
  // группы: крупные проекты сверху, чтобы список читался как оглавление.
  return list.sort((a, b) => {
    if (a.key === '∅' && b.key !== '∅') return 1;
    if (b.key === '∅' && a.key !== '∅') return -1;
    if (groupBy.value === 'due') {
      return dueOrder(a.key.slice(1) as DueBucket) - dueOrder(b.key.slice(1) as DueBucket);
    }
    if (a.count !== b.count) return b.count - a.count;
    return a.label.localeCompare(b.label, intlLocale());
  });
});

function isCollapsed(key: string): boolean {
  return collapsedGroups.value.has(key);
}
function toggleGroup(key: string) {
  const next = new Set(collapsedGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  collapsedGroups.value = next;
}

function fmtMoney(n: number): string {
  return formatMoneyFieldValue(n, moneyField.value?.options);
}

// плоский список для рендера: чередование заголовков групп и строк.
// строки скрытых (свёрнутых) групп не попадают в список.
type DisplayItem =
  | { kind: 'header'; group: RecordGroup }
  | { kind: 'row'; row: RecordFull; rowKey: string }
  | { kind: 'fold'; groupKey: string; count: number };

const ARCHIVE_FOLD_MIN = 20;

const displayList = computed<DisplayItem[]>(() => {
  if (groupBy.value === 'none') {
    return sortedRows.value.map((row) => ({ kind: 'row', row, rowKey: String(row.id) }));
  }
  const statuses = meta.value?.statuses ?? [];
  const out: DisplayItem[] = [];
  for (const g of groups.value) {
    out.push({ kind: 'header', group: g });
    if (isCollapsed(g.key)) continue;

    // Группы уже собраны из sortedRows. Срок ответа и ручной порядок обращений
    // не зависят от срока задачи dueAt и разделения на активные и архив.
    if (props.objectTypeKey === 'ticket') {
      for (const row of g.rows) out.push({ kind: 'row', row, rowKey: `${g.key}:${row.id}` });
      continue;
    }

    // Внутри группы сначала живые (просроченные выше), затем архив. Длинный
    // архивный хвост сворачиваем в одну строку — иначе «ДОГОВОРЫ УЦ» это
    // простыня на 483 строки, в которой не видно текущей работы.
    const live: RecordFull[] = [];
    const archive: RecordFull[] = [];
    for (const row of g.rows) (isListedActive(row, statuses) ? live : archive).push(row);
    live.sort((a, b) => dueOrder(dueOf(a)) - dueOrder(dueOf(b)));

    for (const row of live) out.push({ kind: 'row', row, rowKey: `${g.key}:${row.id}` });

    const folded = lifePreset.value !== 'archive'
      && archive.length >= ARCHIVE_FOLD_MIN
      && !expandedFolds.value.has(g.key);
    if (folded) {
      out.push({ kind: 'fold', groupKey: g.key, count: archive.length });
    } else {
      for (const row of archive) out.push({ kind: 'row', row, rowKey: `${g.key}:${row.id}` });
    }
  }
  return out;
});

function toggleFold(key: string): void {
  const next = new Set(expandedFolds.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  expandedFolds.value = next;
}

// ── оконная виртуализация рендера списка ──
// Рендерим только видимый срез displayList (+ overscan): список из тысяч строк держит
// КОНСТАНТНЫЙ DOM (иначе браузер лагает на 1000+ <tr>). Включается только БЕЗ группировки
// (строки одинаковой высоты → точное позиционирование spacer'ами); в группированном
// режиме заголовки разной высоты и наборы обычно меньше — рендерим как есть.
// ВАЖНО: эти три числа обязаны совпадать с высотами в разметке (классы h-[45px]
// и h-[34px]). Виртуализация считает по ним смещения; если строка окажется выше,
// список «прыгает» и строки пропадают при быстрой прокрутке — поэтому ячейки
// строки принудительно однострочные.
const ROW_H = 45;            // высота строки списка, px
// Запас строк за пределами окна. 10 хватало при медленной прокрутке, но колесом
// мыши список проскакивает больше — и на мгновение появлялась пустота.
const OVERSCAN = 25;
const VIRT_THRESHOLD = 80;   // ниже — виртуализация не нужна
const listScrollTop = ref(0);
// Высота окна списка: до первой прокрутки стояло 600 — на большом экране это
// оставляло пустоту внизу, потому что строк рисовалось меньше, чем помещается.
// Меряем сразу после появления списка и следим за изменением размера.
const listViewportH = ref(600);
const listBox = ref<HTMLElement | null>(null);
let listResizeObserver: ResizeObserver | null = null;

function measureViewport(): void {
  const el = listBox.value;
  if (el && el.clientHeight > 0) listViewportH.value = el.clientHeight;
}

onMounted(() => {
  measureViewport();
  if (typeof ResizeObserver !== 'undefined' && listBox.value) {
    listResizeObserver = new ResizeObserver(measureViewport);
    listResizeObserver.observe(listBox.value);
  }
});

onUnmounted(() => {
  listResizeObserver?.disconnect();
  listResizeObserver = null;
});

// Очередь обращений обновляется сама: новые обращения и сообщения клиентов
// появляются без перезагрузки страницы.
useVisiblePolling(() => {
  slaNow.value = new Date();
  return refresh(cacheKey(), requestGeneration);
}, 30_000, () => props.objectTypeKey === 'ticket' && !loading.value);

const HEADER_H = 34;         // высота заголовка группы, px
const FOLD_H = 34;           // высота свёрнутого архивного хвоста, px

// Раньше виртуализация работала только БЕЗ группировки. Теперь группировка
// включена по умолчанию, поэтому считаем смещения по фактическим высотам
// элементов — иначе дефолт немедленно отключал бы виртуализацию на 699 строках.
// Реальные высоты: при масштабе браузера или другой плотности они отличаются от
// констант, а расхождение в пару пикселей на сотнях строк уводит окно рендера.
const measured = ref({ row: ROW_H, header: HEADER_H, fold: FOLD_H });

function measureRows(el: HTMLElement): void {
  const row = el.querySelector('tr[data-kind="row"]') as HTMLElement | null;
  const header = el.querySelector('tr[data-kind="header"]') as HTMLElement | null;
  const rowH = row?.offsetHeight ?? 0;
  const headerH = header?.offsetHeight ?? 0;
  if (rowH > 0 && rowH !== measured.value.row) {
    measured.value = { ...measured.value, row: rowH, fold: measured.value.fold };
  }
  if (headerH > 0 && headerH !== measured.value.header) {
    measured.value = { ...measured.value, header: headerH, fold: headerH };
  }
}

function itemHeight(item: DisplayItem): number {
  if (item.kind === 'header') return measured.value.header;
  if (item.kind === 'fold') return measured.value.fold;
  return measured.value.row;
}

/** Префиксные суммы высот: offsets[i] — координата верха i-го элемента. */
const offsets = computed<number[]>(() => {
  const items = displayList.value;
  const acc = new Array<number>(items.length + 1);
  acc[0] = 0;
  for (let i = 0; i < items.length; i++) acc[i + 1] = acc[i]! + itemHeight(items[i]!);
  return acc;
});

const virtualize = computed(() => displayList.value.length > VIRT_THRESHOLD);

/** Индекс элемента, накрывающего координату y (двоичный поиск по смещениям). */
function indexAt(acc: readonly number[], y: number): number {
  let lo = 0;
  let hi = acc.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (acc[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const virtualWindow = computed(() => {
  const items = displayList.value;
  if (!virtualize.value) return { items, top: 0, bottom: 0 };
  const acc = offsets.value;
  const total = acc[items.length] ?? 0;
  const first = indexAt(acc, listScrollTop.value);
  const last = indexAt(acc, listScrollTop.value + listViewportH.value);
  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(items.length, last + 1 + OVERSCAN);
  return { items: items.slice(start, end), top: acc[start] ?? 0, bottom: total - (acc[end] ?? total) };
});

function onListScroll(e: Event): void {
  const el = e.target as HTMLElement;
  listScrollTop.value = el.scrollTop;
  listViewportH.value = el.clientHeight;
  measureRows(el);
}

// первые 3 поля показываем колонками в списке
// Колонки полей: показываем только те, где данные реально есть. Колонка из
// 699 прочерков ничего не сообщает, а место занимает — у импорта из Planfix
// пустыми оказались номер, вид и сумма договора.
const listFields = computed(() => {
  const candidates = (meta.value?.fields ?? []).filter((f) => !isFieldHidden(f)).slice(0, 6);
  const visible = filteredRows.value;
  return candidates
    .filter((f) => fillRate(visible, (r) => (r.data as Record<string, unknown>)[f.key]) >= COLUMN_MIN_FILL)
    .slice(0, 3);
});

/** Колонка исполнителей — только если исполнители где-то проставлены. */
const showAssigneeCol = computed(() => fillRate(filteredRows.value, (r) => assigneeNames(r)) >= COLUMN_MIN_FILL);

// общее число колонок таблицы (для colspan заголовка группы)
// +1 колонка под чекбокс мульти-выбора, когда доступны bulk-действия.
const totalCols = computed(() => columns.value.length + (canSelect.value ? 1 : 0));

// Кэш загруженных разделов на время сеанса: возврат в раздел показывает список
// мгновенно, а свежие данные подтягиваются следом и заменяют показанные. Без
// этого каждый переход between разделами выглядел как «список грузится заново».
const cache = new Map<string, { rows: RecordFull[]; meta: ObjectType; at: number; total: number; truncated: boolean }>();
const CACHE_TTL_MS = 5 * 60_000;

function cacheKey(): string {
  // Панель-фильтр теперь часть ЗАПРОСА, а не браузерной фильтрации: без него в
  // ключе переключение планировщика показывало бы набор от предыдущего фильтра.
  // Поиск по названию — тоже часть запроса (см. load): иначе набор из кэша
  // подменял бы результат поиска списком без него.
  return `${countsKey()}:life=${lifePreset.value}:sort=${JSON.stringify(listSort.value ?? [])}`;
}

/** Тот же запрос без пресета — по нему считаются числа «Активные / Все / Архив». */
function countsKey(): string {
  return `${props.objectTypeKey}:${props.teamId ?? 'all'}:${JSON.stringify(props.filter ?? {})}:q=${filterQuery.value.trim()}:scope=${props.objectTypeKey === 'task' ? taskScopeKey.value : ''}`;
}

/**
 * Числа по пресетам — цифры сервера по всей базе, а не по загруженному куску.
 * null — ещё не пришли или запрос не удался: тогда подпись о скрытых пресетом
 * записях не показываем вовсе, а не пишем ноль.
 */
const presetCounts = ref<PresetCounts | null>(null);
const presetCountsCache = new Map<string, PresetCounts>();
let presetCountsFor = '';

/** Числа у рабочих пресетов обращений — для левой панели App (ticket-queue-counts.ts). */
let queueCountsGeneration = 0;
let queueCountsSent: string | undefined;
/*
 * Наверх уходят только изменившиеся числа. Родитель перерисовывается на каждое
 * событие, и если он передаёт фильтр новым объектом, глубокий наблюдатель
 * фильтра перезапустил бы загрузку — а с ней и подсчёт: вечный круг.
 */
function sendQueueCounts(counts: Record<string, number> | null): void {
  const sent = JSON.stringify(counts);
  if (sent === queueCountsSent) return;
  queueCountsSent = sent;
  emit('queue-counts', counts);
}
async function loadQueueCounts(): Promise<void> {
  if (props.objectTypeKey !== 'ticket') return;
  const generation = ++queueCountsGeneration;
  try {
    const ctx = dslContextOf(currentUser.value?.id, meta.value?.statuses ?? []);
    const buckets = ticketQueueBuckets(systemFiltersFor('ticket'), { teamId: props.teamId, ctx });
    const res = await api.recordCounts({ objectTypeKey: 'ticket', buckets });
    if (generation === queueCountsGeneration) sendQueueCounts(res.counts);
  } catch {
    // Число у пресета — подсказка: без него очередь работает. Ноль вместо
    // неизвестного не рисуем — панель просто останется без чисел.
    if (generation === queueCountsGeneration) sendQueueCounts(null);
  }
}

async function loadPresetCounts(): Promise<void> {
  void loadQueueCounts();
  const key = countsKey();
  presetCountsFor = key;
  presetCounts.value = presetCountsCache.get(key) ?? null;
  try {
    const { filter } = recordQuery({
      objectTypeKey: props.objectTypeKey,
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, meta.value?.statuses ?? []),
      extra: titleSearchGroup(),
    });
    const res = await api.recordCounts({ objectTypeKey: props.objectTypeKey, filter, buckets: { ...LIFE_BUCKETS } });
    if (presetCountsFor !== key) return;
    const counts = presetCountsOf(res);
    presetCountsCache.set(key, counts);
    presetCounts.value = counts;
  } catch {
    // Числа у переключателя — подсказка: без них список работает, а подпись
    // «из N» просто не появится. Ноль вместо неизвестного не рисуем.
    if (presetCountsFor === key) presetCounts.value = null;
  }
}

/** Ключ запроса, чьи строки сейчас на экране. */
let shownKey = '';
/** Раздел, чей пресет уже выставлен: пресет — часть запроса, и ставится ДО него. */
let presetTypeKey = '';
async function load() {
  if (presetTypeKey !== props.objectTypeKey) {
    presetTypeKey = props.objectTypeKey;
    lifePreset.value = initialLifePreset(props.objectTypeKey);
    filterOptionsRequested.value = false;
    const knownMeta = meta.value?.key === props.objectTypeKey ? meta.value
      : [...cache.values()].find((entry) => entry.meta.key === props.objectTypeKey)?.meta;
    sortState.value = loadColumnPrefs(props.objectTypeKey, allColumns(knownMeta?.fields ?? [], props.objectTypeKey)).sort;
    columnPrefsType = knownMeta ? props.objectTypeKey : '';
  }
  // Фильтр про закрытые записи снимает «Активные» — тоже до запроса, иначе
  // сервер вернул бы пустое пересечение «завершённые ∩ активные».
  if (filterWantsClosed(props.filter) && lifePreset.value === 'open') lifePreset.value = 'all';
  const generation = ++requestGeneration;
  ++pageGeneration;
  ++refreshGeneration;
  loadingMore.value = false;
  pendingLoad.value = true;
  let key = cacheKey();
  // Числа прежнего запроса за ответ на новый не выдаём: из кэша или «нет».
  if (presetCountsFor !== countsKey()) presetCounts.value = presetCountsCache.get(countsKey()) ?? null;
  const hit = cache.get(key);
  if (hit) {
    // Показываем сразу то, что уже загружали, и молча обновляем в фоне.
    shownKey = key;
    meta.value = hit.meta;
    if (presetCountsFor !== countsKey()) void loadPresetCounts();
    rows.value = hit.rows;
    total.value = hit.total;
    truncated.value = hit.truncated;
    applyPrefs();
    applyColumnPrefs();
    if (Date.now() - hit.at < CACHE_TTL_MS) {
      loading.value = false;
      error.value = '';
      errorDetail.value = '';
      pendingLoad.value = false;
      void refresh(key, generation);
      void ensureToolbarRows();
      return;
    }
  }
  loading.value = !hit;
  error.value = '';
  errorDetail.value = '';
  // Строки другого запроса (прежний фильтр) не выдаём за ответ на новый:
  // «Просроченные» несколько секунд показывали прежние 8 задач (жучок №108).
  if (!hit && shownKey !== key) {
    rows.value = [];
    total.value = 0;
    truncated.value = false;
  }
  shownKey = key;
  try {
    const freshMeta = await api.objectType(props.objectTypeKey);
    if (generation !== requestGeneration || cacheKey() !== key) return;
    meta.value = freshMeta;
    applyKnownColumns();
    if (columnPrefsType !== props.objectTypeKey) {
      columnPrefsType = props.objectTypeKey;
      sortState.value = loadColumnPrefs(props.objectTypeKey, columnCatalog.value).sort;
      key = cacheKey();
      shownKey = key;
    }
    // Числа по пресетам — параллельно со строками: догрузка списка идёт до
    // полуминуты, и всё это время у переключателя стояли бы числа прежнего
    // запроса. Статусы для транслятора фильтра уже есть.
    void loadPresetCounts();
    // Команды нужны форме создания (команда по умолчанию). Не пришли — список
    // всё равно показываем, но говорим об этом: иначе запись молча уходила
    // без команды. Пустой список не кэшируется — следующая загрузка повторит.
    if (!teams.value.length) {
      const parts = partialLoad();
      teams.value = await parts.part(api.teams(), [], tr('список команд'));
      const partsMessage = parts.message();
      if (partsMessage) toast.error(partsMessage, { id: 'records-teams' });
    }
    if (generation !== requestGeneration || cacheKey() !== key) return;
    // Первая страница — один запрос, следующие только по «Загрузить ещё».
    // Доска и календарь по-прежнему могут запрашивать весь свой набор.
    const res = await fetchAllRecords(
      recordQuery({
        objectTypeKey: props.objectTypeKey,
        teamId: props.teamId,
        filter: props.filter,
        ctx: dslContextOf(currentUser.value?.id, meta.value?.statuses ?? []),
        extra: listExtra(),
        sort: listSort.value,
      }),
      clientFiltersActive.value || filterOptionsRequested.value || localSortOnly.value ? FETCH_ALL_CAP : SERVER_PAGE_LIMIT,
      (partial) => {
        if (generation !== requestGeneration || cacheKey() !== key) return;
        rows.value = partial.rows;
        total.value = partial.total;
        truncated.value = partial.truncated;
        loading.value = false;
      },
    );
    if (generation !== requestGeneration || cacheKey() !== key) return;
    rows.value = res.rows;
    total.value = res.total;
    truncated.value = res.truncated;
    cache.set(key, { rows: res.rows, meta: meta.value, at: Date.now(), total: res.total, truncated: res.truncated });
    // Перезагрузка списка инвалидирует прежний выбор (id могли исчезнуть).
    clearSelection();
    applyPrefs();
    applyColumnPrefs(!res.truncated);
    restoreOpenCard();
  } catch (e) {
    if (generation === requestGeneration) {
      const humanized = humanizeError(e);
      error.value = humanized.message;
      errorDetail.value = humanized.detail ?? '';
    }
  }
  finally {
    if (generation === requestGeneration) {
      loading.value = false;
      pendingLoad.value = false;
      void ensureToolbarRows();
    }
  }
}

/** Тихое обновление уже показанного списка: без индикатора и без мигания. */
async function refresh(key: string, generation: number): Promise<void> {
  if (pendingLoad.value || loadingMore.value || key !== shownKey) return;
  const refreshId = ++refreshGeneration;
  const current = () => generation === requestGeneration && refreshId === refreshGeneration && cacheKey() === key;
  try {
    const freshMeta = await api.objectType(props.objectTypeKey);
    if (!current()) return;
    const fresh = await fetchAllRecords(recordQuery({
      objectTypeKey: props.objectTypeKey,
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, freshMeta.statuses ?? []),
      extra: listExtra(),
      sort: listSort.value,
    }), Math.max(SERVER_PAGE_LIMIT, rows.value.length));
    if (!current()) return;
    rows.value = fresh.rows;
    total.value = fresh.total;
    truncated.value = fresh.truncated;
    meta.value = freshMeta;
    cache.set(key, { rows: fresh.rows, meta: freshMeta, at: Date.now(), total: fresh.total, truncated: fresh.truncated });
    applyColumnPrefs(!fresh.truncated);
    void loadPresetCounts();
  } catch {
    // Показанные данные остаются на экране — это лучше, чем пустой список.
  }
}
/*
 * Пресет — часть запроса, поэтому выставляется ДО загрузки, а не после неё.
 *
 * Раньше пресет из сохранённых предпочтений применялся к уже загруженным
 * строкам. Теперь он уходит на сервер, и загрузка с прежним пресетом была бы
 * лишним запросом с чужим ответом. Оба наблюдателя синхронные и объявлены до
 * наблюдателя загрузки — к её началу пресет уже верный.
 */
watch(() => props.objectTypeKey, (key) => {
  lifePreset.value = initialLifePreset(key);
}, { immediate: true, flush: 'sync' });

/*
 * Фильтр про закрытые записи снимает пресет «Активные».
 *
 * Пресет «Активные» стоит по умолчанию, и выбор фильтра «Выиграны» давал
 * «0 из 2 — активных записей нет»: два условия отрицали друг друга, и человек
 * видел пустой список там, где записи есть.
 */
function filterWantsClosed(f: FilterConditions | undefined): boolean {
  return !!f && (f.statusState === 'done' || typeof f.statusKey === 'string');
}
watch(() => props.filter, (f) => {
  const wantsClosed = !!f && (f.statusState === 'done' || typeof f.statusKey === 'string');
  if (wantsClosed && lifePreset.value === 'open') lifePreset.value = 'all';
}, { deep: true, immediate: true, flush: 'sync' });

// props.filter и пресет — часть запроса, поэтому их смена перезагружает список.
watch(() => [props.objectTypeKey, props.teamId, props.filter, lifePreset.value], load, { deep: true });
watch(listSort, () => { if (cacheKey() !== shownKey) void load(); }, { deep: true });
watch([toolbarFilters, localSortOnly], () => { void ensureToolbarRows(); }, { deep: true });
watch(taskScopeKey, () => {
  if (props.objectTypeKey !== 'task') return;
  rows.value = [];
  total.value = 0;
  truncated.value = false;
  clearSelection();
  void load();
}, { flush: 'sync' });

/** Применить сохранённую ось группировки; не выбрана — подобрать (пресет выставлен до загрузки). */
function applyPrefs(): void {
  const prefs = loadListPrefs(props.objectTypeKey);
  if (prefs.groupBy) {
    groupBy.value = prefs.groupBy;
    groupTouched.value = true;
  } else {
    groupTouched.value = false;
    groupBy.value = pickDefaultAxis();
  }
}

/** Смена раздела — своя память предпочтений и свой автоподбор оси. */
watch(() => props.objectTypeKey, () => {
  // Выбор принадлежит списку своего раздела: флажки обращений есть у всех
  // сотрудников (AVA-61486), и выбранное не должно доехать до задач или договоров.
  clearSelection();
  filterSupportLine.value = 'all';
  filterChannel.value = 'all';
  groupTouched.value = false;
  collapsedGroups.value = new Set();
  expandedFolds.value = new Set();
});

// при смене режима группировки начинаем с раскрытых групп
watch(groupBy, (axis) => {
  collapsedGroups.value = new Set();
  expandedFolds.value = new Set();
  if (groupTouched.value) saveListPref(props.objectTypeKey, 'groupBy', axis);
});

// Пресет — часть запроса: смена пресета перезапрашивает список. Если запрос
// с этим пресетом уже идёт (load выставил пресет раздела сам) — второй не шлём.
watch(lifePreset, (v) => {
  saveListPref(props.objectTypeKey, 'preset', v);
  if (cacheKey() !== shownKey) void load();
});

/** Пользователь выбрал ось руками — автоподбор больше не вмешивается. */
function setGroupBy(axis: GroupAxis): void {
  groupTouched.value = true;
  groupBy.value = axis;
}

/**
 * Счётчик списка — один для таблицы и для режима «список + карточка». Раньше
 * таблица показывала загруженные строки (200), рейл — «480 из 2000», и цифры
 * не сходились (жучок №94); во время загрузки стоял «0» (жучки №86, №97).
 * Число активных — серверное, по всей базе (жучки №133, №137).
 */
const countLabel = computed<string>(() => listCountLabel({
  loading: loading.value,
  shown: filteredRows.value.length,
  loaded: rows.value.length,
  total: total.value,
  preset: lifePreset.value,
  presets: presetCounts.value,
}));

/** Итог под списком: сколько на экране и из скольких (жучок №169). */
const footerText = computed<string>(() => listFooterText({
  shown: filteredRows.value.length,
  loaded: rows.value.length,
  total: total.value,
  truncated: truncated.value,
  preset: lifePreset.value,
  presets: presetCounts.value,
}));

/** «Загрузить ещё»: следующая порция после потолка (жучок №85). */
const loadingMore = ref(false);
async function loadMore(count = SERVER_PAGE_LIMIT): Promise<void> {
  if (pendingLoad.value || loadingMore.value || !truncated.value || cacheKey() !== shownKey) return;
  loadingMore.value = true;
  const key = cacheKey();
  const generation = requestGeneration;
  const pageId = ++pageGeneration;
  // Старое фоновое обновление не должно стереть только что добавленную страницу.
  ++refreshGeneration;
  const current = () => generation === requestGeneration && pageId === pageGeneration && cacheKey() === key;
  let advanced = false;
  try {
    const more = await fetchMoreRecords(recordQuery({
      objectTypeKey: props.objectTypeKey,
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, meta.value?.statuses ?? []),
      extra: listExtra(),
      sort: listSort.value,
    }), rows.value.length, count);
    if (!current()) return;
    const previousLength = rows.value.length;
    const seen = new Set(rows.value.map((r) => r.id));
    rows.value = [...rows.value, ...more.rows.filter((r) => !seen.has(r.id))];
    advanced = rows.value.length > previousLength;
    total.value = more.total || total.value;
    truncated.value = rows.value.length < total.value;
    applyColumnPrefs(!truncated.value);
    if (meta.value) cache.set(key, { rows: rows.value, meta: meta.value, at: Date.now(), total: total.value, truncated: truncated.value });
  } catch (e) {
    if (current()) {
      const humanized = humanizeError(e);
      error.value = humanized.message;
      errorDetail.value = humanized.detail ?? '';
    }
  } finally {
    if (current()) {
      loadingMore.value = false;
      if (advanced) void ensureToolbarRows();
    }
  }
}

// Загружена лишь часть списка: фильтры тулбара работают по уже
// ЗАГРУЖЕННОМУ набору, поэтому молчать об этом нельзя — иначе пустой результат
// читается как «таких записей нет», хотя они есть за границей потолка.
// Флаг truncated считался и раньше, но на экран не выводился.
const truncationNote = computed<string>(() =>
  truncated.value
    ? tr('Загружены первые {v0} из {v1} записей: фильтры и сортировка в браузере проверяют только их; CSV с таким отбором содержит только загруженные совпадения. ', { v0: rows.value.length, v1: total.value })
      + tr('Сузьте выборку панелью слева — она отбирает на сервере.')
    : '',
);

// ── колонки таблицы: состав, ширина, сортировка ──────────────────────────────
const columnCatalog = computed<ListColumn[]>(() => allColumns(meta.value?.fields ?? [], props.objectTypeKey));
const visibleKeys = ref<string[]>([...DEFAULT_VISIBLE]);
const columnWidths = ref<Record<string, number>>({});
/** Колонки к показу в заданном порядке, с учётом заданных ширин. */
const columns = computed<ListColumn[]>(() => {
  const byKey = new Map(columnCatalog.value.map((c) => [c.key, c]));
  return visibleKeys.value
    .map((k) => byKey.get(k))
    .filter((c): c is ListColumn => Boolean(c))
    .map((c) => ({ ...c, width: columnWidths.value[c.key] ?? c.width }));
});

/*
 * Набор колонок по умолчанию запоминается для типа один раз.
 *
 * Было: пока человек не выбрал колонки сам, набор пересчитывался по
 * заполненности строк на каждой загрузке — кэш, фоновое обновление и полная
 * выборка давали разные строки, и поля на границе порога то появлялись, то
 * исчезали (жучок №96). Стало: набор считается по полной выборке и хранится
 * (в памяти и localStorage) до смены набора полей типа.
 */
// v2: набор без колонок-двойников (жучок №138) — запомненный по старому
// правилу набор пересчитывается один раз; выбранное руками не трогаем.
const AUTO_COLUMNS_KEY = 'avateam.list.autoColumns.v2.';
function catalogSignature(): string {
  return columnCatalog.value.map((c) => c.key).join(',');
}
function rememberedAutoColumns(): string[] | null {
  // У обращений набор по умолчанию постоянный (TICKET_DEFAULT_VISIBLE), его
  // незачем запоминать: запомненный прежний набор из восьми колонок держал бы
  // таблицу шире экрана и после обновления (AVA-61416).
  if (props.objectTypeKey === 'ticket') return null;
  try {
    const raw = localStorage.getItem(AUTO_COLUMNS_KEY + props.objectTypeKey);
    const saved = raw ? JSON.parse(raw) as { sig?: string; keys?: unknown } : null;
    return saved?.sig === catalogSignature() && Array.isArray(saved.keys) ? saved.keys.filter((k): k is string => typeof k === 'string') : null;
  } catch { return null; }
}
function rememberAutoColumns(keys: string[]): void {
  try { localStorage.setItem(AUTO_COLUMNS_KEY + props.objectTypeKey, JSON.stringify({ sig: catalogSignature(), keys })); } catch { /* хранилище недоступно — посчитаем снова */ }
}

/*
 * Выбранный руками или уже запомненный набор колонок — сразу, как пришла
 * метамодель, а не после догрузки всех страниц. Было (жучок №200): после F5
 * кэша в памяти нет, и 5–8 секунд, пока догружались 3,9 тыс. контрагентов,
 * шапка показывала базовые «Контрагент | Статус | Исполнители | Срок», а потом
 * сменялась на «Телефон | Email | Тип» — при каждой перезагрузке.
 */
function applyKnownColumns(): void {
  const prefs = loadColumnPrefs(props.objectTypeKey, columnCatalog.value);
  const known = prefs.visible ?? rememberedAutoColumns();
  if (!known) return;
  visibleKeys.value = known;
  columnWidths.value = prefs.widths;
}

/** Загрузить сохранённый выбор колонок для текущего типа объекта. */
function applyColumnPrefs(complete = false): void {
  const prefs = loadColumnPrefs(props.objectTypeKey, columnCatalog.value);
  columnWidths.value = prefs.widths;
  if (prefs.visible) { visibleKeys.value = prefs.visible; return; }
  const remembered = rememberedAutoColumns();
  if (remembered) { visibleKeys.value = remembered; return; }
  visibleKeys.value = defaultVisibleFor();
  // Запоминаем только набор, посчитанный по полной выборке.
  if (complete) rememberAutoColumns(visibleKeys.value);
}

/**
 * Набор по умолчанию: базовые колонки плюс поля, которые реально заполнены.
 * Колонка из одних прочерков не помогает — её и не показываем.
 */
function defaultVisibleFor(): string[] {
  if (props.objectTypeKey === 'ticket') return [...TICKET_DEFAULT_VISIBLE];
  const filledFields = (meta.value?.fields ?? [])
    .filter((f) => fillRate(rows.value, (r) => (r.data as Record<string, unknown>)[f.key]) >= COLUMN_MIN_FILL)
    .map((f) => `f:${f.key}`);
  /*
   * Пустые системные колонки для типа не показываем.
   *
   * У справочника контактов нет ни статусов, ни исполнителей, ни сроков —
   * а список рисовал четыре колонки сплошных прочерков и предлагал фильтры
   * «Все исполнители» и «Любой срок», которым нечего фильтровать.
   */
  const hasStatuses = (meta.value?.statuses ?? []).length > 0;
  const hasAssignees = fillRate(rows.value, (r) => assigneeNames(r)) > 0;
  const hasDue = fillRate(rows.value, (r) => r.dueAt) > 0;
  const hasCounterparty = fillRate(rows.value, (r) => r.counterpartyName) > 0;
  const drop = new Set<string>();
  if (!hasStatuses) drop.add('status');
  if (!hasAssignees) drop.add('assignees');
  if (!hasDue) drop.add('due');
  if (!hasCounterparty) drop.add('counterparty');

  const base = DEFAULT_VISIBLE.filter((k) => !drop.has(k));
  const filled = defaultFieldColumns(filledFields, base);
  const titleAt = base.indexOf('title');
  base.splice(titleAt + 1, 0, ...filled);
  return base;
}

/**
 * Порядок списка по умолчанию.
 *
 * Сервер без указания сортирует по номеру записи вниз — «сначала новые». Для
 * задач и сделок это правильно, а справочники заводили пачкой по алфавиту, и
 * тот же порядок наизнанку выдавал сверху «훽» и «zzz»: список выглядел
 * случайным набором. Справочники сортируем по названию, остальное — как было.
 *
 * Сортировка идёт на сервере, а не в браузере: список грузится до потолка в
 * 2000 записей из семи тысяч, и переставить местами загруженный кусок значило
 * бы показать «первые по алфавиту» из случайной выборки.
 */
// Всё состояние запроса создано до первого watch: ключ кэша включает сортировку.
void load();

/** Есть ли у записей этого типа сроки: без них фильтр «Любой срок» бессмыслен. */
const typeHasDue = computed(() => fillRate(rows.value, (r) => r.dueAt) > 0);

function persistColumns(): void {
  saveColumnPrefs(props.objectTypeKey, {
    visible: visibleKeys.value,
    widths: columnWidths.value,
    sort: sortState.value,
  });
}

function toggleColumn(key: string): void {
  const current = visibleKeys.value;
  if (current.includes(key)) {
    if (current.length <= 1) return;     // последнюю колонку убрать нельзя
    visibleKeys.value = current.filter((k) => k !== key);
    persistColumns();
    return;
  }
  /*
   * Включение колонки не пересобирает остальные.
   *
   * Прежде весь список пересортировывался по каталогу: человек выстраивал
   * колонки под себя, включал одну лишнюю — и порядок сбрасывался к заводскому.
   * Новую колонку ставим на её место ОТНОСИТЕЛЬНО уже показанных, а их
   * взаимный порядок не трогаем.
   */
  const order = new Map(columnCatalog.value.map((c, i) => [c.key, i]));
  const place = order.get(key) ?? Number.MAX_SAFE_INTEGER;
  const at = current.findIndex((k) => (order.get(k) ?? Number.MAX_SAFE_INTEGER) > place);
  const next = [...current];
  next.splice(at < 0 ? next.length : at, 0, key);
  visibleKeys.value = next;
  persistColumns();
}

/** Клик по заголовку: по возрастанию → по убыванию → без сортировки. */
function toggleSort(key: string): void {
  const cur = effectiveSort.value;
  if (!cur || cur.key !== key) sortState.value = { key, dir: 'asc' };
  else if (cur.dir === 'asc') sortState.value = { key, dir: 'desc' };
  else sortState.value = null;
  persistColumns();
}

// ── изменение ширины перетаскиванием ─────────────────────────────────────────
let resizeKey: string | null = null;
let resizeStartX = 0;
let resizeStartW = 0;
// Наименьшую ширину и последнее значение держим отдельно: поиск колонки в
// каталоге на каждом движении мыши — лишняя работа, а само значение
// применяется раз в кадр, а не по два раза, как приходят события указателя.
let resizeMin = 80;
let resizePending: number | null = null;
let resizeFrame = 0;

function applyResizeWidth(): void {
  resizeFrame = 0;
  if (!resizeKey || resizePending == null) return;
  columnWidths.value = { ...columnWidths.value, [resizeKey]: resizePending };
}

function onResizeMove(e: PointerEvent): void {
  if (!resizeKey) return;
  const next = Math.max(resizeMin, Math.min(900, resizeStartW + (e.clientX - resizeStartX)));
  resizePending = Math.round(next);
  // Браузер шлёт события указателя чаще, чем рисует кадры; без этого список
  // пересчитывался по 120 раз в секунду и терял кадры.
  if (!resizeFrame) resizeFrame = requestAnimationFrame(applyResizeWidth);
}

function stopResize(): void {
  if (!resizeKey) return;
  // Последнее движение могло не успеть примениться — дожимаем, иначе колонка
  // останавливается чуть раньше, чем отпущена мышь.
  if (resizeFrame) {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
  }
  applyResizeWidth();
  resizePending = null;
  resizeKey = null;
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
  window.removeEventListener('pointermove', onResizeMove);
  window.removeEventListener('pointerup', stopResize);
  persistColumns();
}

function startResize(e: PointerEvent, col: ListColumn): void {
  e.preventDefault();
  e.stopPropagation();
  resizeKey = col.key;
  resizeStartX = e.clientX;
  resizeStartW = columnWidths.value[col.key] ?? col.width;
  resizeMin = col.minWidth;   // берём один раз: колонка на время перетаскивания не меняется
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  window.addEventListener('pointermove', onResizeMove);
  window.addEventListener('pointerup', stopResize);
}

const TABULAR_FIELD_TYPES = new Set(['number', 'money', 'date', 'datetime', 'phone']);
const TABULAR_FIELD_KEYS = new Set(['phone', 'phones', 'inn', 'kpp', 'ogrn']);
function isTabularColumn(col: ListColumn): boolean {
  if (col.align === 'right' || col.key === 'due' || col.key === 'created') return true;
  if (col.kind !== 'field' || !col.fieldKey) return false;
  if (TABULAR_FIELD_KEYS.has(col.fieldKey)) return true;
  const f = meta.value?.fields.find((x) => x.key === col.fieldKey);
  return !!f && TABULAR_FIELD_TYPES.has(f.type);
}

/** Значение ячейки для колонки. Пусто — значит пусто, прочерк не рисуем. */
function cellText(row: RecordFull, col: ListColumn): string {
  if (col.kind === 'field') return fmt(row, col.fieldKey ?? '');
  switch (col.key) {
    case 'id': return String(row.id);
    case 'title': return saleTitle(row);
    case 'counterparty': return row.counterpartyName ?? '';
    case 'project': return row.projectName ?? '';
    case 'status': return statusName(row) ?? '';
    case 'assignees': return assigneeNames(row)[0] ?? '';
    case 'team': return row.teamName ?? '';
    case 'due': return row.dueAt ? new Date(row.dueAt).toLocaleDateString(intlLocale()) : '';
    case 'created': return row.createdAt ? new Date(row.createdAt).toLocaleDateString(intlLocale()) : '';
    case 'client': return orgColumnShown.value
      ? (row.contactName ?? '')
      : [row.contactName, row.counterpartyName].filter(Boolean).join(' · ');
    case 'answerBy': return row.slaDeadlineAt ? stampLabel(row.slaDeadlineAt) : '';
    case 'reaction': return formatReaction(reactionSeconds(row.createdAt, row.takenAt));
    case 'waiting': return waitingText(row);
    default: return '';
  }
}

/*
 * Строка обращения в шесть колонок (AVA-61416): номер стоит внутри
 * «Обращения» рядом со значком канала, организация — рядом с клиентом. Если
 * человек сам включил колонки «№» или «Организация», в соседних ячейках их не
 * повторяем.
 */
const isTicketList = computed(() => props.objectTypeKey === 'ticket');
const idColumnShown = computed(() => visibleKeys.value.includes('id'));
const orgColumnShown = computed(() => visibleKeys.value.includes('counterparty'));
function ticketChannel(row: RecordFull): { icon: (typeof CHANNEL_ICONS)[keyof typeof CHANNEL_ICONS]; color: string; label: string } | null {
  const key = ticketChannelOf(row.data as Record<string, unknown> | undefined);
  const channel = key ? COMMUNICATION_CHANNELS.find((item) => item.key === key) : undefined;
  return key && channel ? { icon: CHANNEL_ICONS[key], color: channel.color, label: tr(channel.label) } : null;
}

function ticketDeadline(row: RecordFull) {
  return deadlineAt(row, slaNow.value);
}

/** Подсказка к метке «клиент ждёт ответа». */
function waitingLabel(since: string): string {
  return tr('Клиент ждёт ответа с {v0}', { v0: stampLabel(since) });
}

/** Срок ответа по SLA прошёл — строка «Ответить до» красная. */
function answerOverdue(row: RecordFull): boolean {
  return ticketDeadline(row)?.tone === 'overdue';
}

const LIFE_PRESETS: ReadonlyArray<{ value: LifePreset; label: string }> = [
  { value: 'open', label: tr('Активные') },
  { value: 'all', label: tr('Все') },
  { value: 'archive', label: tr('Архив') },
];
const CONTRACT_LIFE_PRESETS: ReadonlyArray<{ value: LifePreset; label: string }> = [
  { value: 'open', label: tr('Действуют') },
  { value: 'all', label: tr('Все') },
  { value: 'archive', label: tr('Остальные') },
];
const visibleLifePresets = computed(() => props.objectTypeKey === 'contract' ? CONTRACT_LIFE_PRESETS : LIFE_PRESETS);

const GROUP_AXES: readonly GroupAxis[] = ['project', 'status', 'due', 'assignee', 'team'];

const AXIS_LABELS: Record<GroupAxis, string> = {
  none: tr('Без группировки'),
  project: tr('По проекту'),
  status: tr('По статусу'),
  due: tr('По сроку'),
  assignee: tr('По исполнителю'),
  team: tr('По команде'),
};

function axisLabel(axis: GroupAxis): string {
  return AXIS_LABELS[axis];
}

/** Есть ли по этой оси данные — иначе пункт выключен, а не молча пуст. */
function axisHasData(axis: GroupAxis): boolean {
  return axisFill(axis) > 0;
}

/** Подпись «нет данных» у осей, по которым группировать нечем. */
function axisHint(axis: GroupAxis): string {
  return axisHasData(axis) ? '' : tr(' — нет данных');
}

/** Вторая строка в рейле: первое различающее значение, кроме оси группировки. */
function railSubtitle(row: RecordFull): string | null {
  return bestIdentifier(row, groupBy.value, numberFieldKey.value);
}

/** Есть ли у строки рейла вторая строка; у обращения в ней ещё ожидание и срок ответа (AVA-61421). */
function railHasCaption(row: RecordFull): boolean {
  if (railSubtitle(row)) return true;
  return isTicketList.value && Boolean(waitingText(row) || ticketDeadline(row));
}

/** Ключ поля «номер договора» в метамодели — для распознавания номера. */
const numberFieldKey = computed<string | null>(
  () => (meta.value?.fields ?? []).find((f) => f.key === 'number')?.key ?? null,
);

/** Ключ элемента списка для v-for (заголовок / катушка архива / строка). */
function itemKey(item: DisplayItem): string {
  if (item.kind === 'header') return `h:${item.group.key}`;
  if (item.kind === 'fold') return `f:${item.groupKey}`;
  return item.rowKey;
}

/** Подпись рядом с названием в широком списке: контрагент → проект → исполнитель. */
function rowSubtitle(row: RecordFull): string | null {
  return bestIdentifier(row, groupBy.value, numberFieldKey.value);
}
const openCount = computed(() => openRows.value.length);

function fmt(row: RecordFull, key: string) {
  const f = meta.value?.fields.find((x) => x.key === key);
  const v = (row.data as Record<string, unknown> | undefined)?.[key];
  if (v == null || v === '') return '';
  if (f && isCompositeType(f.type)) {
    const text = formatComposite(f.type, v, f.options);
    return text || '—';
  }
  if (f?.type === 'checkbox') return v ? tr('да') : tr('нет');
  if (f?.type === 'money') {
    const n = decimalOrNull(v);
    return n === null ? String(v) : formatMoneyFieldValue(n, f.options);
  }
  return formatRecordCellValue(v, f?.type);
}

// ---- создание ----
const form = ref<{
  title: string; teamId: number | null; data: Record<string, any>;
  assigneeId: number | null; dueAt: string; counterpartyId: number | null;
}>({ title: '', teamId: null, data: {}, assigneeId: null, dueAt: '', counterpartyId: null });

/*
 * Справочник: дубль по названию или ИНН видно до создания (жучок №171) —
 * «уже есть — открыть?»; создать всё равно можно, отметив, что это другая запись.
 */
const createDup = useCreateDuplicates({
  enabled: () => showCreate.value && REFERENCE_TYPES.has(props.objectTypeKey),
  typeKey: () => props.objectTypeKey,
  title: () => form.value.title,
  inn: () => String(form.value.data.inn ?? ''),
});
function openDuplicate(id: number): void {
  closeCreateDialog();
  openRecordId(id);
}

/*
 * Поля, которые заполняет DaData или импорт, а не человек (жучок №171): в
 * форме создания контрагента были «Проверено в DaData», «Заполнение
 * реквизитов», «Адрес из исходной базы», «Все телефоны», «Статус в ЕГРЮЛ»,
 * ОКВЭД/ОКПО. В карточке они остаются — там их заполняет «Заполнить по ИНН».
 * «address» служебный только у контрагента (набор «Данные организации»): у
 * контакта это обычный «Адрес».
 */
const PROVIDER_FILLED = new Set(['dadata_checked_at', 'enrichment_status', 'party_status', 'okved', 'okpo', 'opf',
  'registration_date', 'emails', 'phones']);
function filledByProvider(f: { key: string; set_name?: string }): boolean {
  return PROVIDER_FILLED.has(f.key) || (f.key === 'address' && f.set_name === 'Данные организации');
}
// Скрытые поля типа (служебные и дубли, жучок №113) и вычисляемые calc-поля в форму создания не идут.
const createFields = computed(() => (meta.value?.fields ?? []).filter((f) => f.type !== 'calc' && !filledByProvider(f) && shownInCreateForm(f)));
/** Поля-ссылки на запись и тип записей, среди которых их выбирают (как в RecordDetailPanel). */
const REF_FIELD_TYPES: Readonly<Record<string, string>> = { contact: 'contact', task: 'task', project: 'project' };
const directoryValuesById = ref<Record<number, DirectoryValue[]>>({});

function fieldDirectoryId(f: { options?: Record<string, unknown> | null }): number | null {
  const raw = f.options?.directoryId;
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function loadCreateDirectories(): Promise<void> {
  if (typeof api.directory !== 'function') return;
  const ids = [...new Set(
    createFields.value
      .filter((f) => f.type === 'directory')
      .map((f) => fieldDirectoryId(f))
      .filter((id): id is number => id != null && !(id in directoryValuesById.value)),
  )];
  if (!ids.length) return;
  await Promise.all(ids.map(async (dirId) => {
    try {
      const detail = await api.directory(dirId);
      directoryValuesById.value = { ...directoryValuesById.value, [dirId]: detail.values };
    } catch {
      // Если справочник недоступен, остаётся ручной ввод числового ID.
    }
  }));
}

function multilistSelected(key: string): string[] {
  const raw = form.value.data[key];
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
}

function toggleMultilistOption(key: string, opt: string): void {
  const cur = multilistSelected(key);
  const next = cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt];
  form.value.data[key] = next;
  clearCreateFieldError(`data.${key}`);
}

function createRefValue(key: string): number | null {
  const raw = form.value.data[key];
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : null;
}

function createEmployeeName(key: string): string | null {
  const id = createRefValue(key);
  if (id == null) return null;
  const person = staff.value.find((u) => u.id === id);
  return person ? personLabel(person) : tr('Сотрудник #{v0}', { v0: id });
}

function createCompositeValue(f: { key: string; type: string; options?: Record<string, unknown> | null }): Record<string, unknown> {
  const raw = form.value.data[f.key];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return emptyCompositeValue(f.type, f.options) as Record<string, unknown>;
}

function createCompositeSubValue(f: { key: string; type: string; options?: Record<string, unknown> | null }, subKey: string): string {
  const raw = createCompositeValue(f)[subKey];
  return raw == null ? '' : String(raw);
}

function setCreateCompositeSub(
  f: { key: string; type: string; options?: Record<string, unknown> | null },
  sub: { key: string; kind: 'string' | 'number' },
  raw: string,
): void {
  const next: Record<string, unknown> = { ...createCompositeValue(f) };
  next[sub.key] = raw === '' ? undefined : raw;
  form.value.data[f.key] = next;
  clearCreateFieldError(`data.${f.key}`);
}

function cleanCompositeValue(
  f: { type: string; options?: Record<string, unknown> | null },
  raw: unknown,
): { value?: Record<string, unknown>; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  if (f.type === 'currency') {
    const rawAmount = src.amount;
    let amount: number | undefined;
    if (rawAmount !== undefined && rawAmount !== null && rawAmount !== '') {
      const parsed = decimalOrNull(rawAmount);
      if (parsed === null) return { error: tr('Укажите корректное число') };
      amount = parsed;
    }
    const rawCode = typeof src.code === 'string' ? src.code.trim().toUpperCase() : '';
    const defaultCode = fieldCurrencyCode(f.options) ?? defaultCurrency();
    if (amount === undefined && (!rawCode || rawCode === defaultCode)) return {};
    const out: Record<string, unknown> = {};
    if (amount !== undefined) out.amount = amount;
    if (rawCode) out.code = rawCode;
    return Object.keys(out).length ? { value: out } : {};
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed) out[k] = trimmed;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return Object.keys(out).length ? { value: out } : {};
}

function createPeriodPart(key: string, part: 'from' | 'to'): string {
  const raw = form.value.data[key];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const v = (raw as Record<string, unknown>)[part];
  return typeof v === 'string' ? v : '';
}

function setCreatePeriodPart(key: string, part: 'from' | 'to', value: string): void {
  const cur = (form.value.data[key] && typeof form.value.data[key] === 'object' && !Array.isArray(form.value.data[key]))
    ? { ...(form.value.data[key] as Record<string, unknown>) }
    : {};
  const trimmed = value.trim();
  if (trimmed) cur[part] = trimmed;
  else delete cur[part];
  form.value.data[key] = Object.keys(cur).length ? cur : undefined;
  clearCreateFieldError(`data.${key}`);
}

function cleanPeriodValue(raw: unknown): { value?: { from?: string; to?: string }; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const from = typeof src.from === 'string' ? src.from.trim() : '';
  const to = typeof src.to === 'string' ? src.to.trim() : '';
  if (!from && !to) return {};
  if (from && to && to < from) return { error: tr('Дата окончания не может быть раньше начала.') };
  return { value: { ...(from ? { from } : {}), ...(to ? { to } : {}) } };
}

function createLocationAddress(key: string): string {
  const raw = form.value.data[key];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
  const v = (raw as Record<string, unknown>).address;
  return typeof v === 'string' ? v : '';
}

function setCreateLocationAddress(key: string, value: string): void {
  const trimmed = value.trim();
  form.value.data[key] = trimmed ? { address: value } : undefined;
  clearCreateFieldError(`data.${key}`);
}
/** Обязательное поле формы создания: по метамодели или по правилу сделок (next_action, C3A-1). */
function isCreateFieldRequired(f: { key: string; options?: Record<string, unknown> | null }): boolean {
  return f.options?.required === true || (props.objectTypeKey === 'deal' && f.key === 'next_action');
}
/** В форме есть ИНН — подсказываем, что реквизиты по нему заполнит карточка. */
const createHasInn = computed(() => createFields.value.some((f) => f.key === 'inn'));
/** Настроен ли DaData на сервере — от этого зависит подсказка под ИНН (innFillHint, GitLab #102). */
const dadataReady = ref<boolean | null>(null);
async function loadDadataReady(): Promise<void> {
  if (dadataReady.value !== null) return;
  try { dadataReady.value = (await api.dadataConfigured()).configured; } catch { dadataReady.value = false; }
}
/**
 * Окончание раньше Начала — ошибка у поля сразу, до отправки (GitLab #100):
 * раньше такой договор создавался молча. Сервер проверяет то же правило.
 */
const createRangeProblem = computed(() => dateRangeProblem(meta.value?.fields ?? [], form.value.data));

/**
 * Исполнитель и срок в форме — не украшение: у задачи они обязательны по
 * правилам предметной области, и сервер отвергает создание без них. Полей в
 * диалоге не было, задать их было негде, и путь «Создать» из списка вёл в
 * тупик с нативным окном «У задачи должен быть исполнитель» (отчёт TASK-196).
 */
const needsAssignee = computed<boolean>(() => props.objectTypeKey === 'task');

// Дата и время живут отдельно: «Весь день» скрывает часы, но не стирает введённое.
const creatingMeeting = computed(() => props.objectTypeKey === 'meeting');
const meetingDate = ref('');
const meetingTime = ref('');
const meetingAllDay = computed(() => form.value.data.all_day === true);
const meetingZone = ref<string | null>(null);
async function loadMeetingZone() {
  const key = createKey;
  meetingZone.value = null;
  try {
    const zone = await loadCalendarTimeZone();
    if (key === createKey) meetingZone.value = zone;
  } catch {
    if (key === createKey) meetingZone.value = '';
  }
}

/** Кто может быть исполнителем: люди и агенты аккаунта. */
const staff = ref<Person[]>([]);
/** Они же по группам — агенты первыми, заблокированные не показываются. */
const staffGroups = computed(() => pickerGroups(staff.value));

/** Срок по умолчанию — неделя: задача без срока не создаётся, а угадывать за человека дату нельзя. */
function defaultDue(): string {
  const d = new Date(Date.now() + 7 * 86400e3);
  d.setHours(18, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function loadStaff(): Promise<void> {
  if (staff.value.length) return;
  try {
    staff.value = await api.users();
  } catch {
    staff.value = [];
  }
}

const createFormEl = ref<HTMLFormElement | null>(null);
const createFieldErrors = ref<Record<string, string>>({});
const showCreateCloseConfirm = ref(false);
const createFormInitial = ref<{
  teamId: number | null;
  assigneeId: number | null;
  dueAt: string;
  counterpartyId: number | null;
}>({ teamId: null, assigneeId: null, dueAt: '', counterpartyId: null });

const createFormDirty = computed<boolean>(() => {
  const f = form.value;
  const init = createFormInitial.value;
  if (f.title.trim() !== '') return true;
  if (f.teamId !== init.teamId) return true;
  if (f.assigneeId !== init.assigneeId) return true;
  if (f.dueAt !== init.dueAt) return true;
  if (creatingMeeting.value && (meetingDate.value || meetingTime.value)) return true;
  if (f.counterpartyId !== init.counterpartyId) return true;
  for (const [key, val] of Object.entries(f.data)) {
    if (val === true) return true;
    if (typeof val === 'string' && val.trim() !== '') return true;
    if (typeof val === 'number' && !Number.isNaN(val)) return true;
    if (Array.isArray(val) && val.length > 0) return true;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const field = (meta.value?.fields ?? []).find((x) => x.key === key);
      if (field && isCompositeType(field.type)) {
        const cleaned = cleanCompositeValue(field, val);
        if (cleaned.error || cleaned.value !== undefined) return true;
      } else if (Object.values(val).some((sub) => (typeof sub === 'string' && sub.trim() !== '') || (typeof sub === 'number' && !Number.isNaN(sub)))) {
        return true;
      }
    }
  }
  return false;
});

watch(createFormDirty, (dirty) => {
  if (!dirty) showCreateCloseConfirm.value = false;
});

function clearCreateFieldError(key: string): void {
  if (!(key in createFieldErrors.value)) return;
  const next = { ...createFieldErrors.value };
  delete next[key];
  createFieldErrors.value = next;
}

function clearMeetingErrors(): void {
  clearCreateFieldError('startAt');
  clearCreateFieldError('meetingTime');
}
watch(meetingAllDay, clearMeetingErrors);

function customFieldError(fieldKey: string): string {
  const err = createFieldErrors.value[`data.${fieldKey}`];
  if (err) return err;
  return createRangeProblem.value?.key === fieldKey ? createRangeProblem.value.message : '';
}

async function focusFirstCreateError(errors: Record<string, string>): Promise<void> {
  await nextTick();
  const root = createFormEl.value;
  if (!root) return;
  const candidates = root.querySelectorAll<HTMLElement>('[data-create-field]');
  for (const el of candidates) {
    const key = el.dataset.createField;
    if (key && errors[key]) {
      el.focus();
      return;
    }
  }
}

function mapServerFieldErrors(err: unknown): Record<string, string> {
  const raw = err instanceof HttpError
    ? err.fieldErrors
    : (err !== null && typeof err === 'object' && 'fieldErrors' in err
      ? (err as { fieldErrors?: Record<string, string> }).fieldErrors
      : undefined);
  if (!raw) return {};
  const customKeys = new Set(createFields.value.map((f) => f.key));
  const out: Record<string, string> = {};
  for (const [key, msg] of Object.entries(raw)) {
    if (!msg) continue;
    let target: string | null = null;
    if (key === 'startAt' && creatingMeeting.value) {
      target = 'startAt';
    } else if (key === 'title' || key === 'dueAt' || key === 'teamId' || key === 'counterpartyId' || key === 'assigneeId') {
      target = key;
    } else if (key === 'assigneeIds' || key.startsWith('assigneeIds.')) {
      target = 'assigneeId';
    } else if (key.startsWith('data.')) {
      const fieldKey = key.slice(5);
      if (customKeys.has(fieldKey)) target = key;
    } else if (customKeys.has(key)) {
      target = `data.${key}`;
    }
    if (target && !(target in out)) out[target] = msg;
  }
  return out;
}

function closeCreateDialog(): void {
  showCreateCloseConfirm.value = false;
  createFieldErrors.value = {};
  showCreate.value = false;
}

function requestCloseCreate(): void {
  if (createFlight.busy.value) return;
  if (createFormDirty.value) {
    showCreateCloseConfirm.value = true;
    return;
  }
  closeCreateDialog();
}

function onCreateOpenChange(open: boolean): void {
  if (open) {
    showCreate.value = true;
    return;
  }
  requestCloseCreate();
}

function onCreateDismiss(event: Event): void {
  if (createFlight.busy.value) {
    event.preventDefault();
    return;
  }
  if (createFormDirty.value) {
    event.preventDefault();
    showCreateCloseConfirm.value = true;
  }
}

function onCreateSubmit(): void {
  if (createFlight.busy.value) return;
  if (createDup.hits.value.length > 0 && !createDup.acknowledged.value) return;
  showCreateCloseConfirm.value = false;
  void createFlight.run();
}

function startCreate() {
  const teamId = props.teamId ?? (teams.value[0]?.id ?? null);
  const assigneeId = needsAssignee.value ? (currentUser.value?.id ?? null) : null;
  const dueAt = needsAssignee.value ? defaultDue() : '';
  form.value = {
    title: '',
    teamId,
    data: {},
    assigneeId,
    dueAt,
    counterpartyId: null,
  };
  createFormInitial.value = { teamId, assigneeId, dueAt, counterpartyId: null };
  createFieldErrors.value = {};
  showCreateCloseConfirm.value = false;
  if (needsAssignee.value || createFields.value.some((f) => f.type === 'employee')) void loadStaff();
  if (createFields.value.some((f) => f.type === 'directory')) void loadCreateDirectories();
  if (createHasInn.value) void loadDadataReady();
  createKey = newIdempotencyKey();
  if (creatingMeeting.value) {
    meetingDate.value = '';
    meetingTime.value = '';
    void loadMeetingZone();
  }
  showCreate.value = true;
}
/** Ключ повтора открытой формы: повторный POST с ним вернёт ту же запись (GitLab #112). */
let createKey = newIdempotencyKey();
// Переход из финансов только открывает штатный диалог после загрузки полей.
watch([meta, loading, () => props.taskDraftTitle], () => {
  if (!props.taskDraftTitle || props.objectTypeKey !== 'task' || !meta.value || loading.value || showCreate.value) return;
  startCreate();
  form.value.title = props.taskDraftTitle;
  emit('draft-opened');
}, { immediate: true });
/** Двойной клик «Создать» — один запрос: кнопка выключена, пока он идёт. */
const createFlight = useSingleFlight(submitCreate);
async function submitCreate() {
  createFieldErrors.value = {};
  try {
    const errors: Record<string, string> = {};
    const title = form.value.title.trim();
    if (!title) errors.title = tr('Укажите название');
    if (needsAssignee.value && !form.value.assigneeId) errors.assigneeId = tr('Выберите исполнителя');
    if (needsAssignee.value && !form.value.dueAt) errors.dueAt = tr('Укажите срок');
    let startAt: string | undefined;
    if (creatingMeeting.value) {
      const zone = meetingZone.value;
      if (!zone) return;
      const day = combineMeetingDate(meetingDate.value, '', true, zone);
      if (!day) errors.startAt = tr('Укажите дату начала встречи');
      else if (meetingAllDay.value) startAt = day.toISOString();
      else {
        const start = combineMeetingDate(meetingDate.value, meetingTime.value, false, zone);
        if (start) startAt = start.toISOString();
        else errors.meetingTime = meetingTime.value
          ? tr('В выбранный день такого времени нет в часовом поясе календаря. Выберите другое время.')
          : tr('Укажите время начала встречи');
      }
    }
    if (createRangeProblem.value) {
      errors[`data.${createRangeProblem.value.key}`] = createRangeProblem.value.message;
    }
    if (props.objectTypeKey === 'deal' && createFields.value.some((f) => f.key === 'next_action')) {
      const rawNextAction = form.value.data.next_action;
      if (typeof rawNextAction !== 'string' || !rawNextAction.trim()) {
        errors['data.next_action'] = tr('Укажите следующее действие по сделке');
      }
    }

    // приведение значений к типам полей метамодели
    const data: Record<string, any> = {};
    for (const f of meta.value?.fields ?? []) {
      if (f.type === 'calc' || f.type === 'file') continue;
      let v = form.value.data[f.key];
      if (f.type === 'multilist') {
        if (Array.isArray(v) && v.length > 0) {
          data[f.key] = v.filter((x): x is string => typeof x === 'string');
        }
        continue;
      }
      if (f.type === 'employee' || f.type === 'contact' || f.type === 'task' || f.type === 'project') {
        if (typeof v === 'number' && Number.isInteger(v) && v > 0) {
          data[f.key] = v;
        }
        continue;
      }
      if (f.type === 'directory') {
        if (v === undefined || v === null || v === '') continue;
        if (typeof v === 'number' && Number.isInteger(v) && v > 0) {
          data[f.key] = v;
        } else if (typeof v === 'string' && /^\d+$/.test(v.trim()) && Number(v.trim()) > 0) {
          data[f.key] = Number(v.trim());
        } else {
          errors[`data.${f.key}`] = tr('Ожидается положительный числовой идентификатор');
        }
        continue;
      }
      if (isCompositeType(f.type)) {
        const cleaned = cleanCompositeValue(f, v);
        if (cleaned.error) errors[`data.${f.key}`] = cleaned.error;
        else if (cleaned.value !== undefined) data[f.key] = cleaned.value;
        continue;
      }
      if (f.type === 'period') {
        const cleaned = cleanPeriodValue(v);
        if (cleaned.error) errors[`data.${f.key}`] = cleaned.error;
        else if (cleaned.value !== undefined) data[f.key] = cleaned.value;
        continue;
      }
      if (f.type === 'location') {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const addr = typeof (v as { address?: unknown }).address === 'string'
            ? (v as { address: string }).address.trim()
            : '';
          if (addr) data[f.key] = { address: addr };
        }
        continue;
      }
      if (v === undefined || v === null || v === '') continue;
      if (f.type === 'number' || f.type === 'money') {
        const numberError = numberBoundsError(f, v);
        if (numberError) {
          errors[`data.${f.key}`] = numberError;
          continue;
        }
        v = coerceFieldValue(f, v);
        if (v === null) continue;
      }
      if (f.type === 'checkbox') v = !!v;
      data[f.key] = v;
    }

    for (const f of createFields.value) {
      if (f.options?.required === true && data[f.key] === undefined && !errors[`data.${f.key}`]) {
        errors[`data.${f.key}`] = tr('Поле «{v0}» обязательно', { v0: f.name });
      }
    }

    if (props.objectTypeKey === 'counterparty' && data.inn !== undefined) {
      const normalizedInn = typeof data.inn === 'string' ? data.inn.replace(/\s+/g, '') : data.inn;
      if (normalizedInn === '') {
        delete data.inn;
      } else {
        const innErr = requisiteError('inn', normalizedInn);
        if (innErr) errors['data.inn'] = innErr;
        else data.inn = normalizedInn;
      }
    }

    if (Object.keys(errors).length > 0) {
      createFieldErrors.value = errors;
      await focusFirstCreateError(errors);
      return;
    }

    // Проверка дублей не успела ответить, а «Создать» уже нажато — дождаться её (GitLab #112).
    const dups = await createDup.settle();
    if (dups.length && !createDup.acknowledged.value) {
      toast.warning(tr('Такая запись уже есть'), { description: tr('Откройте её или отметьте «Это другая запись — всё равно создать»') });
      return;
    }
    await api.createRecord({
      objectTypeKey: props.objectTypeKey,
      title,
      teamId: form.value.teamId,
      counterpartyId: form.value.counterpartyId,
      data,
      ...(startAt ? { startAt } : {}),
      ...(needsAssignee.value
        ? { assigneeIds: [form.value.assigneeId as number], dueAt: new Date(form.value.dueAt).toISOString() }
        : {}),
    }, { idempotencyKey: createKey });
    closeCreateDialog();
    await load();
  } catch (e) {
    const mapped = mapServerFieldErrors(e);
    if (Object.keys(mapped).length > 0) {
      createFieldErrors.value = mapped;
      await focusFirstCreateError(mapped);
      return;
    }
    // Ошибку сервера (например, «ИНН — 10 цифр…») — тостом рядом с формой, а не
    // системным окном браузера, которое закрывает форму от глаз (жучок №118).
    toast.error(humanizeError(e).message);
  }
}

/**
 * Клик по ссылке записи: обычный открывает карточку без перезагрузки,
 * с Ctrl/Cmd/средней кнопкой — отдаём браузеру, он откроет новую вкладку.
 */
function onRowLinkClick(e: MouseEvent, row: RecordFull): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  openCard(row);
}

function openCard(row: RecordFull) {
  selectedId.value = row.id;
}

// Открытая карточка живёт в адресе: после обновления страницы она должна
// открыться снова, а не закрыться вместе с потерянным состоянием.
watch(selectedId, (id) => writeHash('rec', id == null ? null : String(id)));
/*
 * Ушли из списка — номер его карточки в адресе больше ничего не значит.
 *
 * Он оставался и ехал в следующий раздел: «#view=mail&rec=54288» после
 * перехода из задач в «Почту», и F5 открывал задачу поверх писем (жучок №116,
 * п. 7). Стираем только свой номер: чужой (карточку, открытую по ссылке
 * другим экраном) не трогаем.
 */
onUnmounted(() => {
  if (selectedId.value != null && readOpenRecordId() === selectedId.value) writeHash('rec', null);
});

/**
 * Восстановить карточку, открытую до обновления страницы, — рядом со списком.
 *
 * Было: восстанавливалась только запись с первой страницы списка, остальные
 * App открывал во всю ширину без списка (жучок №88); запись другого типа
 * открывалась в чужом разделе — адрес type:counterparty&rec=<контакт>
 * показывал контакт под меню «Контрагент» (жучок №83). Один раз за жизнь
 * списка: дальше выбор ведёт сам человек.
 */
let cardRestored = false;
function restoreOpenCard(): void {
  if (cardRestored) return;
  cardRestored = true;
  const id = readOpenRecordId();
  if (id == null || selectedId.value === id) return;
  if (rows.value.some((r) => r.id === id)) { selectedId.value = id; return; }
  void showRecord(id);
}

/**
 * Показать запись: своего типа — в карточке рядом со списком, чужого — в её
 * разделе. Карточка открывала связанную запись (контрагента из сделки) у себя:
 * адрес и меню оставались от сделки, «Назад» уводил не туда (жучки №82, №92).
 */
async function showRecord(id: number): Promise<void> {
  try {
    const rec = await api.record(id);
    if (rec.objectTypeKey === props.objectTypeKey) { selectedId.value = id; return; }
    selectedId.value = null;
    emit('open-record', id, rec.objectTypeKey);
  } catch {
    // Нет доступа или запись удалена — карточка сама покажет причину.
    selectedId.value = id;
  }
}

/**
 * Название строки в узком списке рядом с карточкой — то же, что в таблице
 * (saleTitle): у договора вид, у контакта-заглушки «Без имени · телефон».
 * Было своё правило — само название, и договор #40958 в таблице назывался
 * «Secret Net Studio», а рядом с карточкой «УФНС по РС(Я)» (жучок №224).
 * Организация не теряется: она во второй строке (railSubtitle → bestIdentifier).
 */
function railTitle(row: RecordFull): string {
  return saleTitle(row);
}

/** Открыть карточку связанной записи — например, контрагента из строки списка. */
function openRecordId(id: number | null): void {
  if (id != null) selectedId.value = id;
}

/**
 * В штампе — номер КАРТОЧКИ в системе. По нему открывают запись и дают ссылку,
 * он единственный сквозной. Номер договора живёт в своём столбце и у разных
 * контрагентов повторяется, поэтому опознавательным знаком служить не может.
 */
function stampText(row: RecordFull): string {
  return `#${row.id}`;
}

function teamSelectValue(): string {
  return form.value.teamId == null ? 'none' : String(form.value.teamId);
}
function setFormTeam(v: unknown) {
  form.value.teamId = v === 'none' || v == null ? null : Number(v);
}
</script>

<template>
  <!-- Planfix-раскладка: полная таблица ИЛИ (при открытой записи) узкий рейл + широкая карточка -->
  <div class="flex h-full min-h-0">
  <!-- РЕЖИМ ТАБЛИЦЫ: запись не открыта (или узкий экран) -->
  <div v-if="!splitView" class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-5 py-4">
  <div class="mb-4 flex flex-wrap items-center gap-3">
    <h1 v-if="meta" class="text-lg font-semibold">{{ meta.name }}</h1>
    <span v-else class="h-6 w-28 animate-pulse rounded bg-skeleton" :aria-label="tr('Загрузка')" />
    <Badge variant="secondary" :title="truncationNote || undefined">{{ countLabel }}</Badge>
    <TaskScopeNote v-if="props.objectTypeKey === 'task'" />
    <div class="flex-1"></div>
    <PossibleDuplicates v-if="['counterparty', 'contact'].includes(props.objectTypeKey)" @open-record="showRecord" @changed="load" />
    <Button variant="outline" size="sm" :disabled="exporting || pendingLoad || loadingMore" @click="exportCsv">
      <GlassIcon name="download" :size="17" /> {{ tr('Экспорт CSV') }} </Button>
    <Button v-if="canImport" variant="outline" size="sm" @click="showImport = true">
      <Upload class="size-4" /> {{ tr('Импорт CSV') }} </Button>
    <Button size="sm" @click="startCreate"><GlassIcon name="plus" :size="17" /> {{ tr('Создать') }}</Button>
  </div>

  <!-- быстрые фильтры + группировка -->
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <div class="relative w-full sm:w-auto">
      <GlassIcon name="search" :size="16" class="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2" />
      <Input v-model="filterInput" :placeholder="tr('Поиск по названию или номеру…')" :aria-label="tr('Поиск записей')" class="h-9 w-full pl-8 sm:w-64" />
    </div>
    <Select v-if="meta?.statuses.length" v-model="filterStatus" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[220px]" :aria-label="tr('Фильтр по статусу')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Все статусы') }}</SelectItem>
        <SelectItem v-for="s in filterStatuses" :key="s.key" :value="s.key">{{ s.name }}</SelectItem>
      </SelectContent>
    </Select>
    <!-- Фильтры по исполнителю и сроку — только там, где они бывают
         заполнены: у справочника контактов их нет вовсе. -->
    <Select v-if="uniqueAssignees.length || truncated" v-model="filterAssignee" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[220px]" :aria-label="tr('Фильтр по исполнителю')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Все исполнители') }}</SelectItem>
        <SelectItem value="none">{{ tr('Без исполнителя') }}</SelectItem>
        <SelectItem v-for="a in uniqueAssignees" :key="a.value" :value="a.value">{{ a.name }}</SelectItem>
      </SelectContent>
    </Select>
    <Select v-if="uniqueProjects.length || truncated" v-model="filterProject" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[220px]" :aria-label="tr('Фильтр по проекту')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Все проекты') }}</SelectItem>
        <SelectItem v-for="p in uniqueProjects" :key="p.id" :value="String(p.id)">{{ p.name }}</SelectItem>
      </SelectContent>
    </Select>
    <Select v-if="uniqueAuthors.length || truncated" v-model="filterAuthor" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[220px]" :aria-label="tr('Фильтр по постановщику')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Постановщик: все') }}</SelectItem>
        <SelectItem v-for="a in uniqueAuthors" :key="a.id" :value="String(a.id)">{{ a.name }}</SelectItem>
      </SelectContent>
    </Select>
    <!-- Фильтры линии ТП и канала — только для обращений -->
    <Select v-if="props.objectTypeKey === 'ticket'" v-model="filterSupportLine" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[200px]" :aria-label="tr('Линия ТП')" data-test="ticket-filter-line">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Все линии') }}</SelectItem>
        <SelectItem value="l1">{{ tr('1-я линия') }}</SelectItem>
        <SelectItem value="l2">{{ tr('2-я линия') }}</SelectItem>
      </SelectContent>
    </Select>
    <Select v-if="props.objectTypeKey === 'ticket'" v-model="filterChannel" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[200px]" :aria-label="tr('Канал обращения')" data-test="ticket-filter-channel">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Все каналы') }}</SelectItem>
        <SelectItem value="email">{{ tr('Почта') }}</SelectItem>
        <SelectItem value="telegram">Telegram</SelectItem>
        <SelectItem value="whatsapp">WhatsApp</SelectItem>
        <SelectItem value="max">MAX</SelectItem>
        <SelectItem value="phone">{{ tr('Звонок') }}</SelectItem>
      </SelectContent>
    </Select>
    <!-- Обращениям приоритет никто не ставит: фильтр ничего не отбирал (AVA-61414). -->
    <Select v-if="props.objectTypeKey !== 'ticket'" v-model="filterPriority" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[200px]" :aria-label="tr('Фильтр по приоритету')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Приоритет: все') }}</SelectItem>
        <SelectItem v-for="(label, key) in PRIORITY_LABELS" :key="key" :value="key">{{ label }}</SelectItem>
      </SelectContent>
    </Select>
    <Select v-if="uniqueTags.length || truncated" v-model="filterTag" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[200px]" :aria-label="tr('Фильтр по тегу')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Любой тег') }}</SelectItem>
        <SelectItem v-for="t in uniqueTags" :key="t" :value="t">{{ t }}</SelectItem>
      </SelectContent>
    </Select>
    <Select v-if="typeHasDue || truncated" v-model="filterDue" @update:open="prepareToolbarFilters">
      <SelectTrigger class="h-9 w-auto min-w-fit max-w-[200px]" :aria-label="tr('Фильтр по сроку')"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{{ tr('Любой срок') }}</SelectItem>
        <SelectItem value="overdue">{{ tr('Просроченные') }}</SelectItem>
        <SelectItem value="today">{{ tr('Сегодня') }}</SelectItem>
        <SelectItem value="week">{{ tr('Эта неделя') }}</SelectItem>
        <SelectItem value="none">{{ tr('Без срока') }}</SelectItem>
      </SelectContent>
    </Select>

    <div class="flex max-w-full flex-wrap items-center gap-2 sm:ml-auto">
      <!-- пресет жизненности: 86% импорта — завершённые записи, и без этого
           переключателя список выглядит архивной свалкой -->
      <div
        v-if="hasLifeToggle"
        role="group"
        :aria-label="tr('Статус записей')"
        class="flex flex-wrap items-center gap-0.5 rounded-lg border border-[var(--v5b-segment-track-border)] bg-[var(--v5b-segment-track-bg)] p-0.5"
      >
        <Button
          v-for="p in visibleLifePresets" :key="p.value"
          type="button"
          variant="ghost"
          size="xs"
          :selected="lifePreset === p.value"
          :aria-pressed="lifePreset === p.value"
          class="min-h-7 gap-0 rounded-md px-2.5 py-1 text-xs enabled:data-[selected=true]:bg-[var(--v5b-segment-active-bg)] enabled:data-[selected=true]:shadow-[var(--v5b-segment-active-shadow)] enabled:aria-[pressed=true]:bg-[var(--v5b-segment-active-bg)] enabled:aria-[pressed=true]:shadow-[var(--v5b-segment-active-shadow)]"
          :class="lifePreset === p.value ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="lifePreset = p.value"
        >{{ p.label }}<span
          v-if="presetCounts"
          class="ml-1 tabular-nums"
          :class="lifePreset === p.value ? 'text-primary' : 'text-muted-foreground'"
        >{{ presetCounts[p.value] }}</span></Button>
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button variant="outline" size="sm" class="h-9">
            <Columns3 class="size-4" /> {{ tr('Колонки') }} </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="max-h-96 w-64 overflow-y-auto">
          <DropdownMenuLabel>{{ tr('Показывать столбцы') }}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            v-for="col in columnCatalog"
            :key="col.key"
            @select="(e: Event) => { e.preventDefault(); toggleColumn(col.key); }"
          >
            <Check class="size-4" :class="visibleKeys.includes(col.key) ? 'opacity-100' : 'opacity-0'" />
            <span class="min-w-0 flex-1 truncate">{{ col.title }}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <div class="flex max-w-full items-center gap-2">
        <span class="shrink-0 text-xs text-muted-foreground">{{ tr('Группировка') }}</span>
        <Select :model-value="groupBy" @update:model-value="setGroupBy($event as GroupAxis)">
          <SelectTrigger class="h-9 w-auto min-w-[11rem] max-w-full" :aria-label="tr('Группировка')"><SelectValue>{{ axisLabel(groupBy) }}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{{ tr('Без группировки') }}</SelectItem>
            <SelectItem
              v-for="a in GROUP_AXES" :key="a"
              :value="a"
              :disabled="!axisHasData(a)"
            >{{ axisLabel(a) }}{{ axisHint(a) }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>

    <!-- Плашка «Из Planfix не перенесены поля» убрана (жучок №98): перенос
         завершён, а служебное сообщение в каждом списке путало людей.
         Пустые колонки по-прежнему скрыты сами (fillRate). -->

    <div class="flex w-full items-center gap-2">
      <Badge v-if="filteredRows.length !== rows.length" variant="secondary" class="font-normal">
        {{ filteredRows.length }} {{ tr('из') }} {{ rows.length }}
      </Badge>
      <Badge
        v-if="groupBy !== 'none' && groupedRowCount > filteredRows.length"
        variant="secondary"
        class="font-normal"
        :title="tr('Запись с несколькими исполнителями показана в группе каждого из них — поэтому строк больше, чем записей.')"
      > {{ tr('строк') }} {{ groupedRowCount }}{{ tr(': у записей несколько исполнителей') }} </Badge>
      <Badge
        v-if="truncated || total > rows.length"
        variant="secondary"
        class="gap-1 font-normal text-status-warning-fg"
        :title="truncationNote"
      > {{ tr('показаны первые') }} {{ rows.length }} {{ tr('из') }} {{ total }}
      </Badge>
      <Button v-if="truncated && !loading" variant="outline" size="sm" class="h-7 px-2" :disabled="loadingMore" @click="loadMore()">
        {{ loadingMore ? tr('Загружаем…') : tr('Загрузить ещё') }}
      </Button>
      <span v-if="truncated && (clientFiltersActive || localSortOnly)" role="status" class="text-xs text-status-warning-fg"> {{ tr('Фильтры, сортировка и CSV — по загруженной части списка.') }} {{ loadingMore ? tr('Догружаем записи…') : tr('Догрузите список или сузьте отбор слева.') }}
      </span>
      <Button v-if="hasActiveFilters" variant="ghost" size="sm" class="h-7 px-2 text-muted-foreground" @click="resetFilters">
        <X class="size-3.5" /> {{ tr('Сбросить') }} </Button>
    </div>
  </div>

  <!-- bulk-тулбар: показывается, когда есть права и выбрана ≥1 запись -->
  <Toolbar
    v-if="canSelect && selectedCount > 0"
    variant="selection"
    :aria-label="tr('Массовые действия с выбранными записями')"
    class="mb-3 px-3 py-2"
  >
    <span class="text-sm font-medium">{{ tr('Выбрано') }} {{ selectedCount }}</span>
    <Badge variant="secondary" class="font-normal">{{ pluralRecords(selectedCount) }}</Badge>
    <div class="flex-1"></div>

    <!-- взять выбранные обращения: у всех сотрудников (AVA-61486) -->
    <Button v-if="isTicketList" type="button" variant="default" size="sm" :disabled="bulkBusy || !bulkTakeIds.length" :title="bulkTakeTitle" @click="bulkTake">
      <Loader2 v-if="bulkBusy" class="animate-spin" /><Hand v-else />{{ tr('Взять') }} {{ bulkTakeIds.length }}
    </Button>
    <Button
      v-if="isTicketList" type="button" size="sm" variant="destructive-soft" :disabled="bulkBusy || !bulkSpamIds.length"
      :title="bulkSpamIds.length ? tr('Реклама или рассылка: закрыть, и письма отправителей больше не станут обращениями') : tr('Из выбранных закрыть нечего: они закрыты или их ведёт другой')"
      @click="bulkSpam"
    >
      <MailWarning />{{ tr('Спам') }} {{ bulkSpamIds.length }}
    </Button>

    <!-- сменить статус -->
    <div v-if="canBulk && meta?.statuses.length" class="flex items-center gap-1.5">
      <GlassIcon name="tag" :size="17" />
      <Select v-model="bulkStatus" :disabled="bulkBusy">
        <SelectTrigger :aria-label="tr('Сменить статус выбранных записей')" class="h-9 w-44"><SelectValue :placeholder="tr('Сменить статус…')" /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="s in pickableStatuses(meta!.statuses)" :key="s.key" :value="s.key">{{ s.name }}</SelectItem>
        </SelectContent>
      </Select>
      <Button type="button" variant="default" size="sm" :disabled="bulkBusy || !bulkStatus" @click="bulkChangeStatus">{{ tr('Применить') }}</Button>
    </div>

    <!-- удалить -->
    <Button v-if="canBulk" type="button" variant="destructive" size="sm" :disabled="bulkBusy" @click="bulkDelete">
      <GlassIcon name="trash" :size="17" /> {{ bulkCanDelete ? tr('Удалить') : tr('На удаление') }}
    </Button>

    <!-- снять выбор -->
    <Button type="button" variant="ghost" size="sm" class="text-muted-foreground" :disabled="bulkBusy" @click="clearSelection">
      <X class="size-4" /> {{ tr('Снять выбор') }} </Button>
  </Toolbar>

  <div
    v-if="props.objectTypeKey === 'contract' && lifePreset === 'open' && (contractTermCounts.expired || contractTermCounts.missing)"
    class="mb-3 rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-fg"
  > {{ tr('Действующие по статусу Planfix:') }} {{ openRows.length }}.
    <span v-if="contractTermCounts.expired">{{ tr('С истёкшей датой окончания:') }} {{ contractTermCounts.expired }} {{ tr('— помечены в списке «истёк».') }}</span>
    <span v-if="contractTermCounts.missing">{{ tr('Без даты окончания:') }} {{ contractTermCounts.missing }}.</span> {{ tr('Условия таких договоров нужно проверить перед автоматическим выставлением счетов.') }} </div>

  <div
    v-if="error"
    class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    role="alert"
    :title="errorDetail || undefined"
  >
    <span>{{ error }}</span>
    <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load">
      <RefreshCw class="size-3.5" :class="loading ? 'animate-spin' : ''" /> {{ tr('Повторить') }} </Button>
  </div>

  <div ref="listBox" v-else class="min-h-0 flex-1 overflow-auto rounded-card border bg-card shadow-card" @scroll="onListScroll">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead v-if="canSelect" class="w-10">
            <Checkbox
              :model-value="headerChecked"
              :aria-label="tr('Выбрать все')"
              @update:model-value="toggleSelectAll"
            />
          </TableHead>
          <TableHead
            v-for="col in columns"
            :key="col.key"
            class="relative select-none border-r border-border/70 last:border-r-0"
            :style="{ width: col.width + 'px', minWidth: (columnWidths[col.key] ?? col.minWidth) + 'px' }"
          >
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto min-h-6 w-full justify-start gap-1 border-0 p-0 text-left text-inherit hover:bg-transparent hover:text-foreground active:bg-transparent focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
              :class="col.align === 'right' ? 'justify-end' : ''"
              :title="tr('Сортировать по «{v0}»', { v0: col.title })"
              @click="toggleSort(col.key)"
            >
              <span class="truncate">{{ col.title }}</span>
              <component
                v-if="effectiveSort?.key === col.key"
                :is="effectiveSort.dir === 'asc' ? ArrowUp : ArrowDown"
                class="size-3 shrink-0 text-primary"
              />
            </Button>
            <!-- потянуть за границу — изменить ширину колонки. У последней
                 колонки ручка внутри края: снаружи она выступала на 4 px, и
                 таблица, точно вставшая в экран, получала горизонтальную
                 прокрутку (AVA-61416). -->
            <span
              class="absolute inset-y-0 z-10 w-2 cursor-col-resize"
              :class="col.key === columns[columns.length - 1]?.key ? 'right-0' : '-right-1'"
              :title="tr('Потяните, чтобы изменить ширину')"
              @pointerdown="startResize($event, col)"
            ></span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <!-- верхний spacer виртуализации: высота невидимых строк выше окна -->
        <tr v-if="virtualWindow.top > 0" :style="{ height: virtualWindow.top + 'px' }" aria-hidden="true"><td :colspan="totalCols"></td></tr>
        <template v-for="item in virtualWindow.items" :key="itemKey(item)">
          <!-- заголовок группы -->
          <TableRow
            v-if="item.kind === 'header'"
            data-kind="header"
            role="button"
            tabindex="0"
            class="h-[34px] cursor-pointer select-none bg-muted/60 hover:bg-muted"
            @keydown.enter.self.prevent="toggleGroup(item.group.key)"
            @keydown.space.self.prevent="toggleGroup(item.group.key)"
            @click="toggleGroup(item.group.key)"
          >
            <TableCell :colspan="totalCols" class="py-2">
              <div class="flex items-center gap-2">
                <component :is="isCollapsed(item.group.key) ? ChevronRight : ChevronDown" class="size-4 text-muted-foreground" />
                <span class="font-medium">{{ item.group.label }}</span>
                <Badge variant="secondary" class="font-normal tabular-nums">{{ item.group.count }}</Badge>
                <span v-if="moneyField && item.group.sum" class="ml-auto text-sm font-medium tabular-nums text-muted-foreground">
                  {{ fmtMoney(item.group.sum) }}
                </span>
              </div>
            </TableCell>
          </TableRow>

          <!-- свёрнутый архивный хвост группы -->
          <TableRow v-else-if="item.kind === 'fold'" class="h-[34px]">
            <TableCell :colspan="totalCols" class="bg-muted/20 py-1.5">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-6 justify-start gap-2 border-0 p-0 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                @click="toggleFold(item.groupKey)"
              >
                <ChevronRight class="size-3.5" />
                {{ props.objectTypeKey === 'contract' ? tr('Остальные договоры') : tr('Завершённые') }} · {{ item.count }} {{ tr('· показать') }} </Button>
            </TableCell>
          </TableRow>

          <!-- строка записи -->
          <TableRow
            v-else-if="item.kind === 'row'"
            class="h-[45px]"
            data-kind="row"
            :data-state="canSelect && isSelected(item.row.id) ? 'selected' : undefined"
            :class="selectedId === item.row.id ? 'bg-primary/10 hover:bg-primary/10' : contractTermIssue(item.row) === 'expired' ? 'bg-destructive/5' : ''"
            @mouseenter="preloadDetail"
          >
            <TableCell v-if="canSelect" class="w-10 border-r border-border/40">
              <Checkbox
                :model-value="isSelected(item.row.id)"
                :aria-label="tr('Выбрать запись #{v0}', { v0: item.row.id })"
                @update:model-value="toggleSelect(item.row.id, $event === true)"
              />
            </TableCell>
            <TableCell
              v-for="col in columns"
              :key="col.key"
              class="border-r border-border/40 last:border-r-0"
              :class="[
                col.key === 'due' ? 'whitespace-nowrap' : 'max-w-0 truncate',
                col.key === 'created' ? 'whitespace-nowrap' : '',
                col.align === 'right' ? 'text-right' : '',
                isTabularColumn(col) ? 'tabular-nums' : '',
                col.key === 'id' ? 'relative text-muted-foreground' : '',
                col.key === 'due' && dueOf(item.row) === 'overdue' ? 'text-[var(--tone-danger-fg)]' : '',
                col.key === 'answerBy' && answerOverdue(item.row) ? 'font-medium text-[var(--tone-danger-fg)]' : '',
              ]"
              :style="{ width: col.width + 'px', minWidth: (columnWidths[col.key] ?? col.minWidth) + 'px' }"
              :title="cellText(item.row, col) || undefined"
            >
              <!-- цветная полоса статуса стоит у номера: она обозначает всю строку -->
              <span
                v-if="col.key === 'id' && statusColor(item.row)"
                class="absolute inset-y-1 left-0 w-1 rounded-r-sm"
                :style="{ background: statusColor(item.row)! }"
                aria-hidden="true"
              ></span>

              <!--
                Номер и название — настоящие ссылки, а не кнопки.

                Раньше строку можно было открыть только левым кликом: ни
                «в новой вкладке», ни средней кнопкой, ни «скопировать адрес».
                href ведёт на тот же путь, что и карточка, а обычный клик
                по-прежнему открывает её без перезагрузки страницы.
              -->
              <a
                v-if="col.key === 'id'"
                :href="recordPath(item.row.id)"
                class="inline-flex min-h-6 max-w-full items-center rounded-md border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-xs tabular-nums text-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
                :title="tr('Открыть запись #{v0}', { v0: item.row.id })"
                @click.stop="onRowLinkClick($event, item.row)"
              >
                <span class="truncate">{{ stampText(item.row) }}</span>
              </a>

              <!-- Контрагент ведёт в СВОЮ карточку, а не в текущую запись. -->
              <Button
                v-else-if="col.key === 'counterparty' && item.row.counterpartyId != null"
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 w-full justify-start p-0 text-left text-sm font-normal"
                :title="tr('Открыть контрагента: {v0}', { v0: item.row.counterpartyName ?? '' })"
                @click.stop="showRecord(item.row.counterpartyId)"
              ><span class="truncate">{{ cellText(item.row, col) }}</span></Button>

              <span v-else-if="col.key === 'title'" class="flex items-center gap-1.5 overflow-hidden">
                <template v-if="isTicketList">
                  <span
                    v-if="ticketChannel(item.row)"
                    class="flex shrink-0"
                    role="img"
                    :style="{ color: ticketChannel(item.row)!.color }"
                    :title="tr('Канал: {v0}', { v0: ticketChannel(item.row)!.label })"
                    :aria-label="tr('Канал: {v0}', { v0: ticketChannel(item.row)!.label })"
                  ><component :is="ticketChannel(item.row)!.icon" class="size-4" aria-hidden="true" /></span>
                  <a
                    v-if="!idColumnShown"
                    :href="recordPath(item.row.id)"
                    class="inline-flex min-h-6 shrink-0 items-center font-mono text-xs tabular-nums text-muted-foreground hover:text-primary"
                    :title="tr('Открыть обращение №{v0}', { v0: item.row.id })"
                    @click="onRowLinkClick($event, item.row)"
                  >№{{ item.row.id }}</a>
                </template>
                <!-- Последнее слово за клиентом — ему ещё не ответили (helpdesk/waiting.ts). -->
                <span
                  v-if="item.row.clientWaitingSince"
                  class="size-2 shrink-0 rounded-full bg-primary"
                  role="img"
                  :aria-label="waitingLabel(item.row.clientWaitingSince)"
                  :title="waitingLabel(item.row.clientWaitingSince)"
                />
                <a
                  :href="recordPath(item.row.id)"
                  class="inline-flex min-h-6 min-w-0 flex-1 items-center text-left text-primary hover:underline"
                  :class="item.row.clientWaitingSince ? 'font-semibold' : 'font-medium'"
                  :title="item.row.title || undefined"
                  @click="onRowLinkClick($event, item.row)"
                ><span class="truncate">{{ cellText(item.row, col) }}</span></a>
                <!-- Договор числится действующим, а срок прошёл (жучок №126): видно в строке, а не только в баннере. -->
                <span
                  v-if="contractTermIssue(item.row) === 'expired'"
                  class="shrink-0 rounded bg-[var(--tone-danger-bg)] px-1.5 text-xs font-medium text-[var(--tone-danger-fg)]"
                  :title="expiredTitle(item.row)"
                >{{ tr('истёк') }}</span>
                <span
                  v-if="item.row.deleteRequestedAt"
                  class="shrink-0 rounded bg-[var(--tone-danger-bg)] px-1.5 text-xs font-medium text-[var(--tone-danger-fg)]"
                  :title="deleteRequestTitle(item.row)"
                >{{ tr('на удаление') }}</span>
              </span>

              <!-- Ничьё обращение: вместо пустой ячейки — «Взять» (AVA-61414). -->
              <Button
                v-else-if="col.key === 'assignees' && canTakeFromList(item.row)"
                variant="outline"
                size="sm"
                class="h-7 px-2"
                :disabled="takingId != null || bulkBusy"
                :aria-label="tr('Взять обращение №{v0}', { v0: item.row.id })"
                @click.stop="takeRow(item.row)"
              ><Loader2 v-if="takingId === item.row.id" class="animate-spin" /><Hand v-else />{{ tr('Взять') }}</Button>

              <span v-else-if="col.key === 'assignees'" class="flex items-center gap-1 overflow-hidden">
                <span class="truncate">{{ cellText(item.row, col) }}</span>
                <span
                  v-if="assigneeNames(item.row).length > 1"
                  class="shrink-0 rounded bg-muted px-1 text-xs tabular-nums text-muted-foreground"
                >+{{ assigneeNames(item.row).length - 1 }}</span>
              </span>

              <span
                v-else-if="col.key === 'status' && cellText(item.row, col)"
                class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-xs font-medium text-foreground"
              >
                <span
                  v-if="statusColor(item.row)"
                  class="size-2 shrink-0 rounded-full"
                  :style="{ background: statusColor(item.row)! }"
                  aria-hidden="true"
                />
                <span class="truncate">{{ cellText(item.row, col) }}</span>
              </span>
              <span v-else-if="col.key === 'status'" />

              <!-- SLA на паузе («Ждёт клиента»): показываем понятную метку вместо пустоты/просрочки. -->
              <Badge
                v-else-if="col.key === 'answerBy' && isTicketSlaPaused(item.row)"
                variant="secondary"
                class="h-6 border-transparent px-2 text-xs font-medium text-muted-foreground"
                :title="item.row.slaDeadlineAt ? tr('SLA на паузе (прежний срок: {v0})', { v0: stampLabel(item.row.slaDeadlineAt) }) : tr('SLA на паузе')"
              >{{ tr('На паузе') }}</Badge>

              <!-- Срок ответа остатком: «через 25 мин», «просрочен 2 дн»; дата — в подсказке (AVA-61419). -->
              <span
                v-else-if="col.key === 'answerBy' && ticketDeadline(item.row)"
                class="tabular-nums"
                :class="DEADLINE_TONE[ticketDeadline(item.row)!.tone]"
                :title="item.row.slaDeadlineAt ? tr('Ответить до {v0}', { v0: stampLabel(item.row.slaDeadlineAt) }) : tr('SLA на паузе')"
              >{{ ticketDeadline(item.row)!.text }}</span>

              <!-- Клиент обращения и быстрая связь с ним: ответ письмом или звонок (AVA-61486). -->
              <span v-else-if="col.key === 'client' && isTicketList" class="flex items-center justify-start gap-1 overflow-hidden">
                <span
                  v-if="!orgColumnShown && item.row.counterpartyName"
                  class="min-w-0 flex-1 truncate"
                  :title="[item.row.contactName, item.row.counterpartyName].filter(Boolean).join(' · ')"
                >{{ item.row.contactName ?? '' }}<span class="text-muted-foreground">{{ item.row.contactName ? ' · ' : '' }}{{ item.row.counterpartyName }}</span></span>
                <span v-else-if="cellText(item.row, col)" class="min-w-0 flex-1 truncate">{{ cellText(item.row, col) }}</span>
                <TicketQuickReply
                  v-if="replyChannelOf(item.row)"
                  :record-id="item.row.id"
                  :source-action-id="item.row.ticketReply?.sourceActionId"
                  :channel="replyChannelOf(item.row)!"
                  :client-name="item.row.contactName ?? item.row.counterpartyName"
                  :title="item.row.title"
                  @sent="load"
                />
                <CallButton v-else-if="callPhoneOf(item.row)" :record-id="item.row.id" :phone="callPhoneOf(item.row)!" compact notify />
                <span v-else-if="item.row.ticketReply?.reason" class="shrink-0 text-xs text-muted-foreground"
                  :title="item.row.ticketReply.reason" :aria-label="item.row.ticketReply.reason">{{ tr('Ответ недоступен') }}</span>
              </span>

              <span
                v-else-if="col.key === 'waiting' && waitingSince(item.row)"
                class="tabular-nums"
                :title="waitingLabel(waitingSince(item.row)!)"
              >{{ cellText(item.row, col) }}</span>

              <template v-else>{{ cellText(item.row, col) }}</template>
            </TableCell>
          </TableRow>
        </template>
        <!-- нижний spacer виртуализации: высота невидимых строк ниже окна -->
        <tr v-if="virtualWindow.bottom > 0" :style="{ height: virtualWindow.bottom + 'px' }" aria-hidden="true"><td :colspan="totalCols"></td></tr>
        <TableEmpty v-if="!filteredRows.length && loading" :colspan="totalCols">
          <span class="inline-flex items-center gap-2 text-muted-foreground" role="status">
            <RefreshCw class="size-4 animate-spin" /> {{ tr('Загружаем…') }} </span>
        </TableEmpty>
        <TableEmpty v-if="!filteredRows.length && !loading" :colspan="totalCols">
          <!-- Фильтр объясняем первым: при включённых условиях (включая серверный
               поиск q, вернувший 0 строк) список пуст из-за них, а не потому, что
               записей нет вовсе (C4-02). -->
          <template v-if="hasActiveFilters">
            <div class="mx-auto flex max-w-sm flex-col items-center gap-2.5 py-10 text-center" data-test="empty-filtered">
              <div class="space-y-1">
                <p class="text-sm font-medium text-foreground">{{ tr('Ничего не найдено') }}</p>
                <p class="text-xs text-muted-foreground">
                  <template v-if="rows.length">{{ tr('Под выбранные условия не подошла ни одна запись из') }} {{ rows.length }}.</template>
                  <template v-else>{{ tr('По текущему запросу и фильтрам записей не нашлось.') }}</template>
                </p>
              </div>
              <Button variant="outline" size="sm" class="mt-1" @click="resetFilters">{{ tr('Сбросить фильтры') }}</Button>
            </div>
          </template>
          <!-- Пресет отбирает сервер: строк нет, а сколько всего — знают
               только числа по пресетам. -->
          <template v-else-if="lifePreset === 'open' && (presetCounts?.all ?? 0) > 0">
            <template v-if="props.objectTypeKey === 'contract'">{{ tr('Действующих договоров нет — остальные') }} {{ presetCounts?.all }} {{ tr('доступны в разделе «Все».') }}</template>
            <template v-else>{{ tr('Активных записей нет — все') }} {{ presetCounts?.all }} {{ tr('завершены.') }}</template>
            <Button type="button" variant="link" size="xs" class="ml-1 h-auto p-0 text-sm font-normal" @click="lifePreset = 'all'">{{ tr('Показать все') }}</Button>
          </template>
          <template v-else>
            <div class="mx-auto flex max-w-sm flex-col items-center gap-2.5 py-12 text-center">
              <GlassIcon :name="glassIconForKey(props.objectTypeKey, 'inbox')" :size="52" class="mb-0.5" />
              <div class="space-y-1">
                <p class="text-sm font-medium text-foreground">{{ tr('Записей пока нет') }}</p>
                <p class="text-xs text-muted-foreground">{{ tr('Создайте первую запись или выберите другой фильтр в панели слева.') }}</p>
              </div>
              <Button size="sm" class="mt-1" @click="startCreate"><GlassIcon name="plus" :size="17" /> {{ tr('Создать') }}</Button>
            </div>
          </template>
        </TableEmpty>
      </TableBody>
    </Table>
    <!-- Итог под списком: сколько показано. Прокрутка здесь «бесконечная»
         (виртуализация), и без итога непонятно, все ли записи на экране (баг №4). -->
    <div
      v-if="displayList.length"
      class="border-t border-border px-3 py-1.5 text-xs text-muted-foreground"
    >
      {{ footerText }}
    </div>
  </div>
  </div>
  <!-- /режим таблицы -->

  <!-- РЕЖИМ КАРТОЧКИ: узкий рейл-список заголовков (как левый список Planfix) -->
  <div v-else class="flex min-h-0 w-[300px] shrink-0 flex-col border-r border-border bg-card">
    <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2.5">
      <h2 v-if="meta" class="min-w-0 flex-1 truncate text-sm font-semibold">{{ meta.name }}</h2>
      <span v-else class="h-5 min-w-0 flex-1 animate-pulse rounded bg-skeleton" :aria-label="tr('Загрузка')" />
      <!-- Общее число известно с первой же страницы: «/ 7180» рядом с
           загруженными, а не «2000», будто это и есть все записи. -->
      <Badge
        variant="secondary"
        class="font-normal"
        :class="truncated ? 'text-status-warning-fg' : ''"
        :title="truncationNote || undefined"
      >{{ countLabel }}</Badge>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="text-muted-foreground hover:text-foreground"
        :title="tr('Создать запись')"
        :aria-label="tr('Создать запись')"
        @click="startCreate"
      ><GlassIcon name="plus" :size="16" /></Button>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <template v-for="item in displayList" :key="itemKey(item)">
        <!-- шмуцтитул группы: тот же порядок, что и в широком списке -->
        <Button
          v-if="item.kind === 'header'"
          type="button"
          variant="ghost"
          size="xs"
          class="sticky top-0 z-10 flex h-auto w-full justify-start gap-1.5 rounded-none border-0 border-b border-border bg-card px-2.5 py-1.5 text-left font-normal hover:bg-muted/60 focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="toggleGroup(item.group.key)"
        >
          <component :is="isCollapsed(item.group.key) ? ChevronRight : ChevronDown" class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {{ item.group.label }}
          </span>
          <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ item.group.count }}</span>
        </Button>

        <!-- свёрнутый архивный хвост -->
        <Button
          v-else-if="item.kind === 'fold'"
          type="button"
          variant="ghost"
          size="xs"
          class="flex h-auto w-full justify-start gap-1.5 rounded-none border-0 border-b border-border/60 bg-muted/20 px-3 py-1.5 text-left text-xs font-normal text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
          @click="toggleFold(item.groupKey)"
        >
          <ChevronRight class="size-3 shrink-0" />
          {{ props.objectTypeKey === 'contract' ? tr('Остальные договоры') : tr('Завершённые') }} · {{ item.count }} {{ tr('· показать') }} </Button>

        <!--
          строка записи: заголовок + первое различающее значение и дата.
          У обращения — ещё сколько ждёт клиент, остаток срока ответа и «Взять»
          (AVA-61421). «Взять» — отдельная кнопка рядом, а не внутри кнопки
          строки: вложенная кнопка недопустима и открывала бы карточку.
        -->
        <div
          v-else
          data-rail-row
          class="flex w-full items-stretch border-b border-border/60 transition-colors"
          :class="selectedId === item.row.id ? 'bg-primary/10' : 'hover:bg-row-hover'"
        >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="relative flex h-auto min-w-0 flex-1 items-start justify-start gap-2 whitespace-normal rounded-none border-0 py-2 pl-3 pr-2.5 text-left font-normal hover:bg-transparent active:bg-transparent focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          @click="openCard(item.row)"
        >
          <span
            class="absolute inset-y-1.5 left-0 w-[3px] rounded-r"
            :style="{ background: statusColor(item.row) ?? 'transparent' }"
            aria-hidden="true"
          ></span>
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline gap-2">
              <span
                class="min-w-0 flex-1 text-sm font-medium"
                :class="[
                  isListedActive(item.row, meta?.statuses ?? []) ? 'text-foreground' : 'text-muted-foreground',
                  railHasCaption(item.row) ? 'truncate' : 'line-clamp-2',
                ]"
                :title="item.row.title || undefined"
              >{{ railTitle(item.row) }}</span>
              <span
                v-if="contractTermIssue(item.row) === 'expired'"
                class="shrink-0 rounded bg-[var(--tone-danger-bg)] px-1 text-xs font-medium text-[var(--tone-danger-fg)]"
                :title="expiredTitle(item.row)"
              >{{ tr('истёк') }}</span>
              <span
                v-if="item.row.deleteRequestedAt"
                class="shrink-0 rounded bg-[var(--tone-danger-bg)] px-1 text-xs font-medium text-[var(--tone-danger-fg)]"
                :title="deleteRequestTitle(item.row)"
              >{{ tr('на удаление') }}</span>
              <span
                v-if="!isTicketList && shortDate(item.row.dueAt ?? item.row.startAt)"
                class="shrink-0 text-xs tabular-nums"
                :class="dueOf(item.row) === 'overdue' ? 'text-[var(--tone-danger-fg)]' : 'text-muted-foreground'"
              >{{ shortDate(item.row.dueAt ?? item.row.startAt) }}</span>
            </span>
            <!-- У обращения вторая строка: сколько ждёт клиент · остаток срока · организация.
                 Срок здесь, а не рядом с названием: в 300 px с «Взять» название сжималось до «Альфа — запр…». -->
            <!-- Строка не шире ячейки: «ждёт …» и «просрочен …» вместе не помещались рядом с «Взять»
                 и наезжали на кнопку. Срок ответа важнее — он цел, ожидание обрезается. -->
            <span v-if="isTicketList && railHasCaption(item.row)" class="mt-0.5 flex min-w-0 items-center gap-1 overflow-hidden text-xs text-muted-foreground" data-test="rail-ticket-caption">
              <span v-if="waitingText(item.row)" class="min-w-0 truncate" :title="tr('Клиент ждёт {v0}', { v0: waitingText(item.row) })">{{ tr('ждёт') }} {{ waitingText(item.row) }}</span>
              <template v-if="ticketDeadline(item.row)">
                <span v-if="waitingText(item.row)" class="shrink-0" aria-hidden="true">·</span>
                <span
                  class="shrink-0 tabular-nums"
                  :class="DEADLINE_TONE[ticketDeadline(item.row)!.tone]"
                  :title="item.row.slaDeadlineAt ? tr('Ответить до {v0}', { v0: stampLabel(item.row.slaDeadlineAt) }) : tr('SLA на паузе')"
                >{{ ticketDeadline(item.row)!.text }}</span>
              </template>
              <template v-if="railSubtitle(item.row)">
                <span v-if="waitingText(item.row) || ticketDeadline(item.row)" aria-hidden="true">·</span>
                <span class="min-w-0 truncate">{{ railSubtitle(item.row) }}</span>
              </template>
            </span>
            <span
              v-else-if="railSubtitle(item.row)"
              class="mt-0.5 block truncate text-xs text-muted-foreground"
            >{{ railSubtitle(item.row) }}</span>
          </span>
        </Button>
        <Button
          v-if="canTakeFromList(item.row)"
          variant="outline"
          size="sm"
          class="my-auto mr-2 h-7 shrink-0 px-2"
          :disabled="takingId != null || bulkBusy"
          :aria-label="tr('Взять обращение №{v0}', { v0: item.row.id })"
          @click="takeRow(item.row)"
        ><Loader2 v-if="takingId === item.row.id" class="animate-spin" /><Hand v-else />{{ tr('Взять') }}</Button>
        </div>
      </template>

      <div v-if="!filteredRows.length && !loading" class="px-3 py-8 text-center text-sm text-muted-foreground">
        <template v-if="hasActiveFilters">
          <p class="font-medium text-foreground">{{ tr('Ничего не найдено') }}</p>
          <Button variant="outline" size="sm" class="mt-2" @click="resetFilters">{{ tr('Сбросить фильтры') }}</Button>
        </template>
        <template v-else-if="lifePreset === 'open' && (presetCounts?.all ?? 0) > 0">
          {{ props.objectTypeKey === 'contract' ? tr('Действующих договоров нет') : tr('Активных записей нет') }}
          <Button type="button" variant="link" size="xs" class="mt-2 h-auto min-h-6 w-full p-0 text-xs font-normal" @click="lifePreset = 'all'"> {{ tr('Показать все (') }}{{ presetCounts?.all }})
          </Button>
        </template>
        <template v-else>{{ tr('Записей нет') }}</template>
      </div>
    </div>
    <div v-if="truncated" class="shrink-0 border-t border-border p-2">
      <p v-if="clientFiltersActive || localSortOnly" role="status" class="mb-2 text-xs text-status-warning-fg">{{ tr('Фильтры, сортировка и CSV — по загруженной части списка.') }}</p>
      <Button variant="outline" size="sm" class="w-full" :disabled="loadingMore || loading" @click="loadMore()">
        {{ loadingMore ? tr('Загружаем…') : tr('Загрузить ещё') }}
      </Button>
    </div>
  </div>

  <!-- КАРТОЧКА: занимает всю оставшуюся ширину (доминирует, как в Planfix) -->
  <aside v-if="splitView" class="min-w-0 flex-1 overflow-hidden bg-card">
    <RecordDetailPanel :record-id="selectedId" @updated="load" @close="selectedId = null" @open-record="showRecord" @open-mail="(payload) => emit('open-mail', payload)" />
  </aside>
  </div>
  <!-- /Planfix-раскладка -->

  <!-- создание -->
  <Dialog :open="showCreate" @update:open="onCreateOpenChange">
    <!-- Форма в две колонки на широком экране, обязательные поля со звёздочкой:
         форма контрагента была одной длинной колонкой без пометок (жучок №100). -->
    <DialogContent
      class="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
      @escape-key-down="onCreateDismiss"
      @interact-outside="onCreateDismiss"
    >
      <DialogHeader><DialogTitle>{{ tr('Новая запись:') }} {{ meta?.name }}</DialogTitle></DialogHeader>
      <form ref="createFormEl" class="flex flex-col gap-4" novalidate @submit.prevent="onCreateSubmit">
        <p class="text-xs text-muted-foreground"><span class="text-destructive">*</span> {{ tr('— обязательно для заполнения') }}</p>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="flex flex-col gap-1.5 sm:col-span-2">
            <Label for="create-field-title">{{ tr('Название') }} <span class="text-destructive" aria-hidden="true">*</span></Label>
            <Input
              id="create-field-title"
              v-model="form.title"
              data-create-field="title"
              aria-required="true"
              :aria-invalid="Boolean(createFieldErrors.title) || undefined"
              :aria-describedby="createFieldErrors.title ? 'create-err-title' : undefined"
              @update:model-value="clearCreateFieldError('title')"
            />
            <p v-if="createFieldErrors.title" id="create-err-title" class="text-xs text-destructive" role="alert">
              {{ createFieldErrors.title }}
            </p>
          </div>
          <div v-if="['contact','contract','deal'].includes(objectTypeKey)" class="flex flex-col gap-1.5">
            <Label>{{ objectTypeKey === 'contact' ? tr('Работает у') : tr('Контрагент') }}</Label>
            <CounterpartyPicker v-model="form.counterpartyId" @update:model-value="clearCreateFieldError('counterpartyId')" />
            <p v-if="createFieldErrors.counterpartyId" id="create-err-counterpartyId" class="text-xs text-destructive" role="alert">
              {{ createFieldErrors.counterpartyId }}
            </p>
          </div>
          <div v-if="teams.length" class="flex flex-col gap-1.5">
            <Label>{{ tr('Команда') }}</Label>
            <Select :model-value="teamSelectValue()" @update:model-value="(v) => { setFormTeam(v); clearCreateFieldError('teamId'); }">
              <SelectTrigger
                data-create-field="teamId"
                :aria-invalid="Boolean(createFieldErrors.teamId) || undefined"
                :aria-describedby="createFieldErrors.teamId ? 'create-err-teamId' : undefined"
              ><SelectValue :placeholder="tr('— без команды —')" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{{ tr('— без команды —') }}</SelectItem>
                <SelectItem v-for="t in teams" :key="t.id" :value="String(t.id)">{{ t.name }}</SelectItem>
              </SelectContent>
            </Select>
            <p v-if="createFieldErrors.teamId" id="create-err-teamId" class="text-xs text-destructive" role="alert">
              {{ createFieldErrors.teamId }}
            </p>
          </div>
          <!-- Исполнитель и срок: у задачи обязательны, и задать их надо здесь,
               иначе сервер отвергнет создание, а исправить будет негде. -->
          <template v-if="needsAssignee">
            <div class="flex flex-col gap-1.5">
              <Label>{{ tr('Исполнитель') }} <span class="text-destructive" aria-hidden="true">*</span></Label>
              <Select
                :model-value="form.assigneeId == null ? '' : String(form.assigneeId)"
                @update:model-value="(v) => { form.assigneeId = v ? Number(v) : null; clearCreateFieldError('assigneeId'); }"
              >
                <SelectTrigger
                  data-create-field="assigneeId"
                  :aria-invalid="Boolean(createFieldErrors.assigneeId) || undefined"
                  :aria-describedby="createFieldErrors.assigneeId ? 'create-err-assigneeId' : undefined"
                ><SelectValue :placeholder="tr('— выберите —')" /></SelectTrigger>
                <SelectContent>
                  <!-- Агенты — отдельной группой и первыми: они тоже исполнители -->
                  <SelectGroup v-for="g in staffGroups" :key="g.key">
                    <SelectLabel>{{ g.label }}</SelectLabel>
                    <SelectItem v-for="u in g.people" :key="u.id" :value="String(u.id)">
                      {{ personLabel(u) }}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <p v-if="createFieldErrors.assigneeId" id="create-err-assigneeId" class="text-xs text-destructive" role="alert">
                {{ createFieldErrors.assigneeId }}
              </p>
            </div>
            <div class="flex flex-col gap-1.5">
              <Label for="create-field-dueAt">{{ tr('Срок') }} <span class="text-destructive" aria-hidden="true">*</span></Label>
              <Input
                id="create-field-dueAt"
                v-model="form.dueAt"
                type="datetime-local"
                data-create-field="dueAt"
                aria-required="true"
                :aria-invalid="Boolean(createFieldErrors.dueAt) || undefined"
                :aria-describedby="createFieldErrors.dueAt ? 'create-err-dueAt' : undefined"
                @update:model-value="clearCreateFieldError('dueAt')"
              />
              <p v-if="createFieldErrors.dueAt" id="create-err-dueAt" class="text-xs text-destructive" role="alert">
                {{ createFieldErrors.dueAt }}
              </p>
            </div>
          </template>

          <template v-if="creatingMeeting">
            <div class="flex flex-col gap-1.5">
              <Label for="create-field-meeting-date">{{ tr('Дата начала') }} <span class="text-destructive" aria-hidden="true">*</span></Label>
              <Input
                id="create-field-meeting-date" v-model="meetingDate" type="date" data-create-field="startAt" aria-required="true"
                :aria-invalid="Boolean(createFieldErrors.startAt) || undefined"
                :aria-describedby="createFieldErrors.startAt ? 'create-err-startAt' : 'create-meeting-zone'"
                @update:model-value="clearMeetingErrors"
              />
              <p v-if="createFieldErrors.startAt" id="create-err-startAt" class="text-xs text-destructive" role="alert">
                {{ createFieldErrors.startAt }}
              </p>
            </div>
            <div v-if="!meetingAllDay" class="flex flex-col gap-1.5">
              <Label for="create-field-meeting-time">{{ tr('Время начала') }} <span class="text-destructive" aria-hidden="true">*</span></Label>
              <Input
                id="create-field-meeting-time" v-model="meetingTime" type="time" data-create-field="meetingTime" aria-required="true"
                :aria-invalid="Boolean(createFieldErrors.meetingTime) || undefined"
                :aria-describedby="createFieldErrors.meetingTime ? 'create-err-meetingTime' : 'create-meeting-zone'"
                @update:model-value="clearCreateFieldError('meetingTime')"
              />
              <p v-if="createFieldErrors.meetingTime" id="create-err-meetingTime" class="text-xs text-destructive" role="alert">
                {{ createFieldErrors.meetingTime }}
              </p>
            </div>
            <div id="create-meeting-zone" class="text-xs text-muted-foreground sm:col-span-2" role="status">
              <template v-if="meetingZone">{{ tr('Часовой пояс календаря —') }} {{ meetingZone }}</template>
              <template v-else-if="meetingZone === null">{{ tr('Загружаем часовой пояс календаря…') }}</template>
              <template v-else> {{ tr('Не удалось загрузить часовой пояс календаря.') }} <Button type="button" variant="link" size="sm" @click="loadMeetingZone">{{ tr('Повторить') }}</Button>
              </template>
            </div>
          </template>

          <div v-for="f in createFields" :key="f.key" class="flex flex-col gap-1.5" :class="isCompositeType(f.type) || f.type === 'text' || f.type === 'multilist' || f.type === 'period' ? 'sm:col-span-2' : ''">
            <Label :for="!isCompositeType(f.type) && f.type !== 'multilist' && f.type !== 'period' && f.type !== 'employee' && !REF_FIELD_TYPES[f.type] && f.type !== 'file' ? `create-field-${f.key}` : undefined">{{ f.name }}<span v-if="isCreateFieldRequired(f)" class="text-destructive" aria-hidden="true"> *</span></Label>
            <label v-if="f.type === 'checkbox'" class="flex items-center gap-2 text-sm">
              <input
                :id="`create-field-${f.key}`"
                v-model="form.data[f.key]"
                type="checkbox"
                :data-create-field="`data.${f.key}`"
                :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
                :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
                :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
                class="size-4 accent-primary"
                @change="clearCreateFieldError(`data.${f.key}`)"
              />
              <span class="text-muted-foreground">{{ tr('Да / нет') }}</span>
            </label>
            <Select
              v-else-if="f.type === 'list'"
              :model-value="form.data[f.key] ?? ''"
              @update:model-value="(v) => { form.data[f.key] = v; clearCreateFieldError(`data.${f.key}`); }"
            >
              <SelectTrigger
                :id="`create-field-${f.key}`"
                :data-create-field="`data.${f.key}`"
                :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
                :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
                :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              ><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="v in fieldOptions(f)" :key="v" :value="v">{{ v }}</SelectItem>
              </SelectContent>
            </Select>
            <!-- Набор значений (multilist): выбор нескольких элементов, уходит массивом string[] (#696). -->
            <div
              v-else-if="f.type === 'multilist'"
              :id="`create-field-${f.key}`"
              :data-create-field="`data.${f.key}`"
              tabindex="-1"
              role="group"
              :aria-label="f.name"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              class="flex flex-wrap gap-1.5 rounded-md border border-input bg-background p-2 focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <label
                v-for="opt in fieldOptions(f)"
                :key="opt"
                class="inline-flex cursor-pointer items-center gap-1.5 rounded border px-2 py-0.5 text-xs transition-colors"
                :class="multilistSelected(f.key).includes(opt) ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:bg-muted'"
              >
                <input
                  type="checkbox"
                  class="size-3.5 accent-primary"
                  :checked="multilistSelected(f.key).includes(opt)"
                  @change="toggleMultilistOption(f.key, opt)"
                />
                <span>{{ opt }}</span>
              </label>
              <span v-if="!fieldOptions(f).length" class="text-xs text-muted-foreground">{{ tr('Список значений не задан') }}</span>
            </div>
            <!-- Дата — выбором дня, как в карточке: текстовое поле принимало «20.10.2026»,
                 а сервер его отвергал (GitLab #100). -->
            <Input
              v-else-if="f.type === 'date' || f.type === 'datetime'"
              :id="`create-field-${f.key}`"
              v-model="form.data[f.key]"
              type="date"
              :data-create-field="`data.${f.key}`"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              @update:model-value="clearCreateFieldError(`data.${f.key}`)"
            />
            <!--
              Текст, не type="number": браузер резал «1 234,50» до 123450 и принимал «1e5»
              (GitLab #92, #98). Разбор и границы — общие с сервером (numberFieldError).
            -->
            <div v-else-if="f.type === 'number' || f.type === 'money'" class="flex items-center gap-1.5">
              <Input
                :id="`create-field-${f.key}`"
                v-model="form.data[f.key]"
                type="text"
                v-bind="numberInputAttrs(f)"
                :data-create-field="`data.${f.key}`"
                :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
                :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
                :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
                @update:model-value="clearCreateFieldError(`data.${f.key}`)"
              />
              <span v-if="f.type === 'money'" class="shrink-0 text-sm text-muted-foreground" :data-test="`create-money-currency-${f.key}`">{{ moneyFieldCurrencySymbol(f.options) }}</span>
            </div>
            <!-- Составные поля (адрес, сумма с валютой, телефон, email, ФИО) — подполя сразу при создании (#672, #696). -->
            <div
              v-else-if="isCompositeType(f.type)"
              :id="`create-field-${f.key}`"
              :data-create-field="`data.${f.key}`"
              tabindex="-1"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              class="grid gap-2 sm:grid-cols-2"
            >
              <div v-for="sub in compositeSubfields(f.type)" :key="sub.key" class="flex flex-col gap-1">
                <span class="text-xs text-muted-foreground">{{ sub.label }}</span>
                <Input
                  type="text"
                  :inputmode="sub.kind === 'number' ? 'decimal' : undefined"
                  :aria-label="`${f.name}: ${sub.label}`"
                  :data-composite-sub="`${f.key}.${sub.key}`"
                  :model-value="createCompositeSubValue(f, sub.key)"
                  @update:model-value="(val) => setCreateCompositeSub(f, sub, String(val))"
                />
              </div>
            </div>
            <!-- Сотрудник: выбор человека, отправляет id (#696). -->
            <div
              v-else-if="f.type === 'employee'"
              :id="`create-field-${f.key}`"
              :data-create-field="`data.${f.key}`"
              tabindex="-1"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              class="flex min-h-9 flex-wrap items-center gap-2 rounded-md border border-input px-2.5 py-1 focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <span v-if="createEmployeeName(f.key)" class="text-sm">{{ createEmployeeName(f.key) }}</span>
              <span v-else class="text-sm text-muted-foreground">—</span>
              <PersonPickMenu
                include-non-assignable
                :people="staff"
                :title="f.name"
                @pick="(id) => { form.data[f.key] = id; clearCreateFieldError(`data.${f.key}`); }"
              >
                <Button type="button" variant="ghost" size="xs" class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-foreground">
                  {{ form.data[f.key] != null ? tr('сменить') : tr('выбрать') }}
                </Button>
              </PersonPickMenu>
              <Button
                v-if="form.data[f.key] != null"
                type="button"
                variant="ghost"
                size="xs"
                class="h-6 shrink-0 px-1.5 font-normal text-muted-foreground hover:text-destructive"
                @click="form.data[f.key] = null; clearCreateFieldError(`data.${f.key}`)"
              >{{ tr('убрать') }}</Button>
            </div>
            <!-- Ссылка на контакт, задачу или проект — поиском по названию (#696). -->
            <div
              v-else-if="REF_FIELD_TYPES[f.type]"
              :id="`create-field-${f.key}`"
              :data-create-field="`data.${f.key}`"
              tabindex="-1"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              class="rounded-md border border-input px-2.5 py-0.5 focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <RecordRefPicker
                :object-type-key="REF_FIELD_TYPES[f.type]!"
                :value="createRefValue(f.key)"
                @pick="(id) => { form.data[f.key] = id; clearCreateFieldError(`data.${f.key}`); }"
                @open="openRecordId"
              />
            </div>
            <!-- Запись справочника: выбор из справочника (по id) или числовой id (#696). -->
            <template v-else-if="f.type === 'directory'">
              <Select
                v-if="fieldDirectoryId(f) != null && (directoryValuesById[fieldDirectoryId(f)!]?.length ?? 0) > 0"
                :model-value="form.data[f.key] != null ? String(form.data[f.key]) : ''"
                @update:model-value="(v) => { form.data[f.key] = v ? Number(v) : null; clearCreateFieldError(`data.${f.key}`); }"
              >
                <SelectTrigger
                  :id="`create-field-${f.key}`"
                  :data-create-field="`data.${f.key}`"
                  :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
                  :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
                  :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
                ><SelectValue placeholder="—" /></SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="dv in directoryValuesById[fieldDirectoryId(f)!]" :key="dv.id" :value="String(dv.id)">{{ dv.value }}</SelectItem>
                </SelectContent>
              </Select>
              <p
                v-else-if="fieldDirectoryId(f) != null && fieldDirectoryId(f)! in directoryValuesById"
                class="text-xs text-muted-foreground"
              >{{ tr('В справочнике пока нет значений') }}</p>
              <Input
                v-else
                :id="`create-field-${f.key}`"
                v-model="form.data[f.key]"
                type="text"
                inputmode="numeric"
                :placeholder="tr('ID записи справочника')"
                :data-create-field="`data.${f.key}`"
                :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
                :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
                :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
                @update:model-value="clearCreateFieldError(`data.${f.key}`)"
              />
            </template>
            <!-- Период времени: объект { from, to } (#696). -->
            <div
              v-else-if="f.type === 'period'"
              :id="`create-field-${f.key}`"
              :data-create-field="`data.${f.key}`"
              tabindex="-1"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              class="grid gap-2 sm:grid-cols-2"
            >
              <div class="flex flex-col gap-1">
                <span class="text-xs text-muted-foreground">{{ tr('Начало') }}</span>
                <Input
                  type="date"
                  :aria-label="`${f.name}: ${tr('Начало')}`"
                  :data-period-part="`${f.key}.from`"
                  :model-value="createPeriodPart(f.key, 'from')"
                  @update:model-value="(val) => setCreatePeriodPart(f.key, 'from', String(val))"
                />
              </div>
              <div class="flex flex-col gap-1">
                <span class="text-xs text-muted-foreground">{{ tr('Окончание') }}</span>
                <Input
                  type="date"
                  :aria-label="`${f.name}: ${tr('Окончание')}`"
                  :data-period-part="`${f.key}.to`"
                  :model-value="createPeriodPart(f.key, 'to')"
                  @update:model-value="(val) => setCreatePeriodPart(f.key, 'to', String(val))"
                />
              </div>
            </div>
            <!-- Местоположение: объект { address } (#696). -->
            <Input
              v-else-if="f.type === 'location'"
              :id="`create-field-${f.key}`"
              type="text"
              :placeholder="tr('Адрес')"
              :model-value="createLocationAddress(f.key)"
              :data-create-field="`data.${f.key}`"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              @update:model-value="(val) => setCreateLocationAddress(f.key, String(val))"
            />
            <!-- Файлы загружаются как вложения уже существующей записи (#696). -->
            <p v-else-if="f.type === 'file'" class="text-xs text-muted-foreground">{{ tr('Файлы можно прикрепить в карточке после создания') }}</p>
            <!-- Многострочный текст -->
            <Textarea
              v-else-if="f.type === 'text'"
              :id="`create-field-${f.key}`"
              v-model="form.data[f.key]"
              class="min-h-[64px]"
              :data-create-field="`data.${f.key}`"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              @update:model-value="clearCreateFieldError(`data.${f.key}`)"
            />
            <Input
              v-else
              :id="`create-field-${f.key}`"
              v-model="form.data[f.key]"
              :data-create-field="`data.${f.key}`"
              :aria-required="isCreateFieldRequired(f) ? 'true' : undefined"
              :aria-invalid="Boolean(customFieldError(f.key)) || undefined"
              :aria-describedby="customFieldError(f.key) ? `create-err-${f.key}` : undefined"
              @update:model-value="clearCreateFieldError(`data.${f.key}`)"
            />
            <p v-if="customFieldError(f.key)" :id="`create-err-${f.key}`" class="text-xs text-destructive" role="alert">
              {{ customFieldError(f.key) }}
            </p>
          </div>
        </div>
        <p v-if="createHasInn && innFillHint(dadataReady)" class="text-xs text-muted-foreground">
          {{ innFillHint(dadataReady) }}
        </p>
        <div
          v-if="createDup.hits.value.length"
          class="rounded-md border border-status-warning-border bg-status-warning-bg p-3 text-xs text-status-warning-fg"
          role="status"
        >
          <p class="font-medium">{{ tr('Такая запись уже есть — откройте её вместо новой:') }}</p>
          <div v-for="hit in createDup.hits.value" :key="hit.id" class="mt-1 flex items-center justify-between gap-2">
            <span class="min-w-0 truncate">{{ hit.title }} · #{{ hit.id }}<template v-if="hit.inn"> {{ tr('· ИНН') }} {{ hit.inn }}</template></span>
            <Button type="button" variant="link" size="xs" class="h-auto shrink-0 p-0 text-xs font-normal" @click="openDuplicate(hit.id)">{{ tr('Открыть') }}</Button>
          </div>
          <label class="mt-2 flex items-start gap-2">
            <input v-model="createDup.acknowledged.value" type="checkbox" class="mt-0.5" /> {{ tr('Это другая запись — всё равно создать') }} </label>
        </div>
        <div
          v-if="showCreateCloseConfirm"
          class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg"
          role="alert"
          data-test="create-close-confirm"
        >
          <span>{{ tr('Есть несохранённые данные — закрыть без сохранения?') }}</span>
          <div class="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" @click="showCreateCloseConfirm = false"> {{ tr('Остаться') }} </Button>
            <Button type="button" variant="destructive" size="sm" @click="closeCreateDialog"> {{ tr('Закрыть без сохранения') }} </Button>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" @click="requestCloseCreate">{{ tr('Отмена') }}</Button>
          <Button
            type="submit"
            :disabled="createFlight.busy.value || (creatingMeeting && !meetingZone) || (createDup.hits.value.length > 0 && !createDup.acknowledged.value)"
          >
            <Loader2 v-if="createFlight.busy.value" class="size-4 animate-spin" /> {{ tr('Создать') }} </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <!-- импорт из CSV (dryRun-проверка → импорт → обновление списка) -->
  <RecordsImportDialog
    v-model:open="showImport"
    :object-type-key="objectTypeKey"
    :type-name="meta?.name"
    @imported="load"
  />

  <!-- карточка записи: на узких экранах (<1280px) — модальный Sheet без затемнения;
       на широких показывается боковой панелью выше -->
  <RecordDetailSheet
    :open="selectedId != null && !isWide"
    :record-id="selectedId"
    @update:open="(v: boolean) => { if (!v) selectedId = null; }"
    @updated="load"
    @open-record="showRecord"
    @open-mail="(payload) => emit('open-mail', payload)"
  />
  <DevReturnReasonDialog v-if="objectTypeKey === 'task'" ref="returnReasonDialog" />
</template>
