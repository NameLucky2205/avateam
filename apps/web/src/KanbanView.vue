<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { closeDebtWarning } from '@avateam/shared';
import { req as apiFetch } from './http';
import { CLOSE_WITH_DEBT_HELP, confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { toast } from '@/components/ui/sonner';
import { workflowApi } from './documents/api';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from './records/open-children-consent';
import { withReturnReasonPrompt } from './records/return-reason-prompt';
import DevBlockedMoveDialog from './dev/DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from './dev/DevReturnReasonDialog.vue';
import { confirmBlockedClose, isCompletingStatus } from './dev/board-cards';
import { api, type Funnel, type ObjectTypeTransition, type RecordSearchInput } from './api';
import { checkStatusTransition, forbiddenTransitionMessage } from './records/status-transitions';
import { openStages } from './reports/funnel-stages';
import { routeRelatedRecord } from './records/related-record';
import { saleTitle, shortDate, titleAside } from './records/list-model';
import { currentUser } from './auth';
import { type FilterConditions } from './filters';
import { dslContextOf, fetchAllRecords, recordQuery } from './records/server-query';
import { taskScopeKey } from './tasks/task-view-scope';
import { listedStatuses } from './records/status-pick';
import { bucketsByStatus, cardAmount, dealStage, isDeleteRequested, orderedKanbanStatuses } from './records/kanban-buckets';
import RecordDetailSheet from './records/RecordDetailSheet.vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import { Plus, RefreshCw, AlertTriangle, GlassIcon, ChevronDown, ChevronUp, Lock } from '@/components/icons';
import { formatMoney, t } from '@/i18n';

// ---- props ----
const props = defineProps<{ objectTypeKey: string; teamId?: number | null; filter?: FilterConditions }>();
const emit = defineEmits<{
  'open-record': [id: number, typeKey: string];
  'open-mail': [payload: { messageId: number; reply: boolean }];
}>();

// форматирование денег с учётом локали (RU: «123 456 ₽», EN: «$123,456»)
function money(n: number): string {
  return formatMoney(Math.round(n), { fractionDigits: 0 }).replace(/\u00a0(?=[^\d])/g, ' ');
}

// ---- local types (self-contained; matches the documented API contract) ----
interface KanbanStatus {
  id: number;
  key: string;
  name: string;
  color: string | null;
  active: boolean;
  is_initial: boolean;
  position: number;
  wip_limit: number | null;
  archived?: boolean;
  outcome?: 'won' | 'lost' | null;
}

interface KanbanField {
  id: number;
  key: string;
  name: string;
  type: string;
  options: unknown;
}

interface KanbanMeta {
  id: number;
  key: string;
  name: string;
  status_set_id: number | null;
  statuses: KanbanStatus[];
  fields: KanbanField[];
}

interface KanbanAssignee {
  id: number;
  name: string;
  role: string;
}

interface KanbanCard {
  id: number;
  title: string;
  counterpartyName?: string | null;
  statusKey: string | null;
  statusName: string | null;
  statusColor: string | null;
  data: Record<string, unknown>;
  assignees: KanbanAssignee[];
  dueAt: string | null;
  createdAt: string;
  /** Пометка «На удаление» (0175): карточка видна, но в Σ колонки не входит. */
  deleteRequestedAt?: string | null;
}

// ---- state ----
const meta = ref<KanbanMeta | null>(null);
const transitions = ref<ObjectTypeTransition[]>([]);
const cards = ref<KanbanCard[]>([]);
// Сколько карточек подходит под условие всего (цифра сервера) и упёрлись ли в потолок.
const total = ref(0);
const truncated = ref(false);
const loading = ref(false);
const error = ref('');
let requestGeneration = 0;
const dragId = ref<number | null>(null);
const dragOverKey = ref<string | null>(null);
const draftTitle = ref<Record<string, string>>({});
const draftNextAction = ref<Record<string, string>>({});
const FUNNEL_COLLAPSE_KEY = 'avateam.kanban.funnelExpanded';
const funnelExpanded = ref<boolean>((() => {
  try { return localStorage.getItem(FUNNEL_COLLAPSE_KEY) !== '0'; } catch { return true; }
})());
function toggleFunnelExpanded(): void {
  funnelExpanded.value = !funnelExpanded.value;
  try { localStorage.setItem(FUNNEL_COLLAPSE_KEY, funnelExpanded.value ? '1' : '0'); } catch { /* приватный режим */ }
}
const creatingKey = ref<string | null>(null);

// ---- воронка (CRM-метрики из отдельного API) ----
const funnel = ref<Funnel | null>(null);
const funnelFailed = ref(false);
const isDeal = computed(() => props.objectTypeKey === 'deal');
const stages = computed(() => new Map(funnel.value?.byStatus.map((s) => [s.statusKey, s])));
function visibleField(key: string) {
  return meta.value?.fields.some((f) => f.key === key) === true;
}
const showAmounts = computed(() => !isDeal.value || visibleField('amount'));
const showProbability = computed(() => meta.value?.fields.some((f) => f.key === 'probability' || /^вероятность/i.test(f.name)));

// ---- карточка записи (детальная панель) ----
const detailOpen = ref(false);
const detailId = ref<number | null>(null);
// Компактный диалог причины проигрыша при переносе сделки в статус «Проиграна» (TEAM-028).
const lossDialog = ref<{ card: KanbanCard; target: KanbanStatus; generation: number } | null>(null);
const lossReasonDraft = ref('');
const lossSaving = ref(false);
const lossError = ref('');
/** Связанная запись из карточки: своего типа — здесь же, чужого — в её разделе (жучок №198). */
async function showRelated(id: number): Promise<void> {
  const route = await routeRelatedRecord(id, props.objectTypeKey, (rid) => api.record(rid));
  if (route.kind === 'own') { detailId.value = id; detailOpen.value = true; return; }
  detailOpen.value = false;
  emit('open-record', id, route.typeKey);
}

// Колонки — статусы по порядку. Архивный статус из Planfix («Устаревший процесс»,
// «Актуальная статья») колонкой не встаёт, пока в нём нет ни одной записи:
// пустая колонка чужого процесса звала перетащить туда задачу (жучок №116, п. 4).
/*
 * Название карточки — то же, что в таблице и узком списке (saleTitle): у
 * договора вид, а организация второй строкой. Было: доска договоров называла
 * #40958 «УФНС по региону», таблица — «Secret Net Studio» (жучок №224).
 */
function cardTitle(card: KanbanCard): string {
  return saleTitle({ ...card, objectTypeKey: props.objectTypeKey });
}
function cardAside(card: KanbanCard): string | null {
  if (isDeal.value) return card.counterpartyName?.trim() || null;
  return titleAside({ ...card, objectTypeKey: props.objectTypeKey });
}

const columns = computed<KanbanStatus[]>(() => {
  const statuses = meta.value?.statuses ?? [];
  const all = orderedKanbanStatuses(isDeal.value ? statuses.map((s) => {
    const stage = stages.value.get(s.key);
    return dealStage({ ...s, outcome: s.outcome ?? stage?.outcome, active: s.active && stage?.active !== false });
  }) : statuses);
  const used = new Set(all.filter((st) => countForStatus(st.key) > 0).map((st) => st.key));
  return listedStatuses(all, used);
});

// Панель-фильтр применил сервер (см. load): карточки уже отфильтрованы, поэтому
// раскладка по колонкам идёт прямо по ним.
const visibleCards = computed<KanbanCard[]>(() => cards.value);

/**
 * Разбор карточек по колонкам — один проход по массиву.
 *
 * Раньше карточки, счётчик и сумма считались тремя отдельными переборами и
 * вызывались из шаблона для каждой колонки: на доске из восьми колонок
 * получалось двадцать четыре полных прохода на одну отрисовку. Карточки
 * «На удаление» в Σ не входят (records/kanban-buckets.ts, GitLab #94).
 */
const byStatus = computed(() => bucketsByStatus(visibleCards.value));
const EMPTY_BUCKET = { cards: [] as KanbanCard[], count: 0, sum: 0, forecast: null, withoutProbability: 0 };

function cardsForStatus(statusKey: string): KanbanCard[] {
  return byStatus.value.get(statusKey)?.cards ?? EMPTY_BUCKET.cards;
}

/*
 * Счётчик колонки берётся с сервера, а не из загруженных карточек.
 *
 * При выборке больше потолка догрузки бейдж показывал 2000 в одной колонке и
 * нули в соседних — цифру, которой не соответствует ничто. Сервер считает те же
 * записи одним проходом и с тем же фильтром, что и выборка, поэтому число в
 * колонке не расходится с её содержимым.
 */
const serverCounts = ref<Record<string, number>>({});
/** Сервер берёт до 20 корзин за запрос — статусы шлём пачками. */
const COUNT_BUCKETS_MAX = 20;

function countForStatus(statusKey: string): number {
  return serverCounts.value[statusKey] ?? byStatus.value.get(statusKey)?.count ?? 0;
}

async function loadCounts(generation: number, base: RecordSearchInput): Promise<void> {
  const statuses = meta.value?.statuses ?? [];
  if (!statuses.length) { serverCounts.value = {}; return; }
  const chunks: (typeof statuses)[] = [];
  for (let i = 0; i < statuses.length; i += COUNT_BUCKETS_MAX) {
    chunks.push(statuses.slice(i, i + COUNT_BUCKETS_MAX));
  }
  try {
    const parts = await Promise.all(chunks.map((chunk) => api.recordCounts({
      ...base,
      buckets: Object.fromEntries(chunk.map((st) => [
        st.key,
        { logic: 'AND' as const, items: [{ field: 'statusKey', op: 'eq' as const, value: st.key }] },
      ])),
    })));
    if (generation !== requestGeneration) return;
    serverCounts.value = Object.assign({}, ...parts.map((part) => part.counts));
  } catch {
    // Счётчики — надстройка над карточками: не прошёл запрос, показываем число
    // загруженных, как раньше, а не пустую доску.
    if (generation === requestGeneration) serverCounts.value = {};
  }
}

// WIP-лимит колонки: задан, если > 0. Превышение — когда видимых карточек больше лимита.
function wipLimit(status: KanbanStatus): number | null {
  return status.wip_limit && status.wip_limit > 0 ? status.wip_limit : null;
}
function isWipExceeded(status: KanbanStatus): boolean {
  const limit = wipLimit(status);
  return limit != null && countForStatus(status.key) > limit;
}

// У сделок суммы и прогноз всегда по всей выборке. Временная ошибка воронки
// не должна подменять итог суммой первых 2000 карточек.
function sumForStatus(statusKey: string): number | null {
  if (!showAmounts.value) return null;
  if (isDeal.value) {
    const stage = stages.value.get(statusKey);
    return stage && stage.withAmount !== 0 ? stage.sum : null;
  }
  const sum = byStatus.value.get(statusKey)?.sum ?? 0;
  return sum > 0 ? sum : null;
}
function forecastForStatus(status: KanbanStatus) {
  const stage = stages.value.get(status.key);
  if (!isDeal.value || !status.active || !showAmounts.value || !showProbability.value || stage?.forecast === undefined) return null;
  return { label: stage.forecast === null ? '—' : money(stage.forecast), unknown: stage.withoutProbability };
}

const pipelineHasAmount = computed(() => !isDeal.value ||
  openStages(funnel.value?.byStatus ?? []).some((s) => (s.withAmount ?? s.count) > 0),
);

const showFunnelBar = computed(() => isDeal.value
  ? showAmounts.value && (funnel.value?.withAmount ?? funnel.value?.total.sum ?? 0) > 0
  : cards.value.some((c) => cardAmount(c) > 0) || (funnel.value?.total.sum ?? 0) > 0,
);

/*
 * Слова сводки по типу доски. У договоров нет «выиграно/проиграно» и
 * конверсии, а подписи были сделочные: «Сделок 830», «по 714 сделкам»
 * (жучок №109).
 */
const FUNNEL_NOUNS: Record<string, { title: string; byMany: string; perOne: string }> = {
  deal: { title: t('Сделок'), byMany: t('сделкам'), perOne: t('на сделку') },
  contract: { title: t('Договоров'), byMany: t('договорам'), perOne: t('на договор') },
};
const funnelNouns = computed(() => FUNNEL_NOUNS[props.objectTypeKey] ?? { title: t('Записей'), byMany: t('записям'), perOne: t('на запись') });
/** Исход (выиграно/проиграно) размечен хотя бы у одного статуса — только тогда есть конверсия. */
const funnelHasOutcome = computed(() => (funnel.value?.byStatus ?? []).some((s) => s.outcome));

// Порядок и видимость стадий в сводке повторяют колонки доски сделок.
const summaryStages = computed(() => {
  if (!isDeal.value) return funnel.value?.byStatus ?? [];
  return columns.value.flatMap(({ key }) => {
    const stage = stages.value.get(key);
    return stage ? [stage] : [];
  });
});

// максимум суммы среди стадий — для масштабирования мини-баров
const maxStageSum = computed<number>(() => {
  const sums = summaryStages.value.map((s) => s.sum);
  return sums.length ? Math.max(...sums, 1) : 1;
});

async function load(): Promise<void> {
  const generation = ++requestGeneration;
  loading.value = true;
  error.value = '';
  funnel.value = null;
  funnelFailed.value = false;
  serverCounts.value = {};
  if (meta.value?.key !== props.objectTypeKey) {
    transitions.value = [];
  }
  if (isDeal.value || meta.value?.key === 'deal') {
    cards.value = [];
    total.value = 0;
    truncated.value = false;
    onDragEnd();
    if (meta.value?.key !== props.objectTypeKey) {
      meta.value = null;
      lossDialog.value = null;
      lossError.value = '';
    }
  }
  try {
    const key = encodeURIComponent(props.objectTypeKey);
    // Метамодель и граф переходов — до выборки: статусы нужны транслятору панель-фильтра,
    // а граф переходов подсказывает допустимые колонки при перетаскивании (#244).
    const [freshMeta, freshTransitions] = await Promise.all([
      apiFetch<KanbanMeta>(`/api/object-types/${key}`),
      api.objectTypeTransitions(props.objectTypeKey).catch(() => null),
    ]);
    if (generation !== requestGeneration) return;
    meta.value = freshMeta;
    transitions.value = Array.isArray(freshTransitions?.transitions) ? freshTransitions.transitions : [];
    const statuses = isDeal.value ? freshMeta.statuses.map((s) => dealStage(s)) : freshMeta.statuses;
    const query = recordQuery({
      objectTypeKey: props.objectTypeKey,
      teamId: props.teamId,
      filter: props.filter,
      ctx: dslContextOf(currentUser.value?.id, statuses),
    });
    const res = await fetchAllRecords(query);
    if (generation !== requestGeneration) return;
    cards.value = res.rows as unknown as KanbanCard[];
    total.value = res.total;
    truncated.value = res.truncated;
    const freshFunnel = await (isDeal.value
      ? api.searchFunnel({ ...query, objectTypeKey: props.objectTypeKey })
      : api.funnel(props.objectTypeKey, props.teamId)).catch(() => null);
    if (generation !== requestGeneration) return;
    funnel.value = freshFunnel;
    funnelFailed.value = isDeal.value && !freshFunnel;
    await loadCounts(generation, query);
  } catch (e) {
    if (generation === requestGeneration) error.value = e instanceof Error ? e.message : t('Не удалось загрузить доску');
  } finally {
    if (generation === requestGeneration) loading.value = false;
  }
}

// открыть карточку записи по клику (drag и click различаются — dnd не мешает)
function openCard(card: KanbanCard): void {
  detailId.value = card.id;
  detailOpen.value = true;
}

// props.filter теперь часть запроса, а не браузерной фильтрации, — смена фильтра
// обязана перезагружать доску.
watch(() => [props.objectTypeKey, props.teamId, props.filter], load, { immediate: true, deep: true });
watch(taskScopeKey, () => {
  if (props.objectTypeKey !== 'task') return;
  cards.value = [];
  total.value = 0;
  truncated.value = false;
  serverCounts.value = {};
  funnel.value = null;
  detailOpen.value = false;
  void load();
}, { flush: 'sync' });

// ---- drag & drop ----
const draggingCard = computed<KanbanCard | null>(() =>
  dragId.value == null ? null : (cards.value.find((c) => c.id === dragId.value) ?? null),
);

function transitionCheckFor(card: KanbanCard | null, targetKey: string) {
  if (!card) return { allowed: true, requireComment: false } as const;
  return checkStatusTransition(transitions.value, card.statusKey, targetKey);
}

function isColumnDropDisallowed(statusKey: string): boolean {
  const card = draggingCard.value;
  if (!card || card.statusKey === statusKey) return false;
  return !transitionCheckFor(card, statusKey).allowed;
}

function onDragStart(card: KanbanCard, ev: DragEvent): void {
  dragId.value = card.id;
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', String(card.id));
  }
}

function onDragEnd(): void {
  dragId.value = null;
  dragOverKey.value = null;
}

function onDragOver(statusKey: string, ev: DragEvent): void {
  ev.preventDefault(); // required so the column becomes a valid drop target
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
  dragOverKey.value = statusKey;
}

function onDragLeave(statusKey: string): void {
  if (dragOverKey.value === statusKey) dragOverKey.value = null;
}

function dealText(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  return typeof value === 'string' ? value.trim() : '';
}

// Причина проигрыша заполняется в компактном диалоге прямо на доске (TEAM-028),
// следующее действие — в карточке. Проверяем права по полной записи, чтобы не
// предлагать редактирование скрытого поля или поля только для чтения.
async function canMoveDeal(card: KanbanCard, target: KanbanStatus, key: 'loss_reason' | 'next_action', generation: number) {
  if (!visibleField(key) || dealText(card.data, key)) return true;
  const fresh = await api.record(card.id);
  if (generation !== requestGeneration) return false;
  if (fresh.statusKey !== card.statusKey || fresh.objectTypeKey !== 'deal') {
    toast.info(t('Сделка изменилась. Проверьте её новый статус.'));
    await load();
    return false;
  }
  if (dealText(fresh.data, key)) return true;
  if (!fresh.rights?.edit || !fresh.rights.changeStatus || fresh.readOnlyFieldKeys?.includes(key)) {
    toast.error(t('Для переноса требуется поле, которое вы не можете изменить.'));
    return false;
  }
  if (key === 'loss_reason') {
    lossReasonDraft.value = '';
    lossCommentDraft.value = '';
    lossError.value = '';
    lossDialog.value = { card, target, generation };
    return false;
  }
  openCard(card);
  toast.info(t('Укажите в карточке следующее действие, сохраните и повторите перенос.'));
  return false;
}

const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
const lossCommentDraft = ref('');
const lossRequiresComment = computed(() =>
  Boolean(lossDialog.value && transitionCheckFor(lossDialog.value.card, lossDialog.value.target.key).requireComment),
);

async function confirmCloseWithDebt(card: KanbanCard, target: KanbanStatus): Promise<boolean> {
  if ((props.objectTypeKey !== 'deal' && props.objectTypeKey !== 'contract') || target.active) return true;
  const detail = await workflowApi.detail(card.id).catch(() => null);
  const warning = detail ? closeDebtWarning(detail.record) : null;
  return !warning || (await confirmAction(warning, CLOSE_WITH_DEBT_HELP));
}

async function executeStatusMove(
  card: KanbanCard,
  target: KanbanStatus,
  generation: number,
  required: 'loss_reason' | 'next_action' | null,
  comment?: string,
): Promise<void> {
  const id = card.id;
  const targetKey = target.key;
  const prevKey = card.statusKey;
  const prevName = card.statusName;
  const prevColor = card.statusColor;

  // optimistic move: replace the card immutably (no in-place mutation)
  const optimistic: KanbanCard = {
    ...card,
    statusKey: targetKey,
    statusName: target?.name ?? card.statusName,
    statusColor: target?.color ?? card.statusColor,
  };
  // Колонка сделки и её серверные итоги обновляются вместе.
  if (!isDeal.value) cards.value = cards.value.map((c) => (c.id === id ? optimistic : c));

  const revert = (): void => {
    cards.value = cards.value.map((c) =>
      c.id === id
        ? { ...c, statusKey: prevKey, statusName: prevName, statusColor: prevColor }
        : c,
    );
  };
  try {
    // Открытые подзадачи — с вопросом «закрыть вместе / отменить», как в карточке
    // (GitLab #87): раньше перенос отвечал сообщением с одной кнопкой «OK».
    const updated = await withReturnReasonPrompt(
      (returnAnswer) => withOpenChildrenConsent(
        (closeChildren) => apiFetch<KanbanCard>(`/api/records/${id}/status`, {
          method: 'POST',
          body: JSON.stringify({
            statusKey: targetKey,
            ...(comment ? { comment } : {}),
            ...(closeChildren ? { closeChildren } : {}),
            ...(returnAnswer ?? {}),
          }),
        }),
        (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
      ),
      () => returnReasonDialog.value?.ask() ?? Promise.resolve(null),
    );
    if (generation !== requestGeneration) return;
    if (!updated) { revert(); return; }
    // reconcile with the server's authoritative record
    cards.value = cards.value.map((c) => (c.id === id ? updated : c));
    await load();
  } catch (e) {
    if (generation !== requestGeneration) return;
    revert();
    if (required && !visibleField(required) && (e as { code?: string } | null)?.code === 'deal_incomplete') {
      toast.error(t('Для переноса требуется заполнить недоступное вам поле.'));
    } else {
      toast.error(e instanceof Error ? e.message : t('Не удалось изменить статус'));
    }
  }
}

async function submitLossReason(): Promise<void> {
  const pending = lossDialog.value;
  const reason = lossReasonDraft.value.trim();
  if (!pending || lossSaving.value) return;
  if (!reason) {
    lossError.value = t('Укажите причину проигрыша');
    return;
  }
  const trCheck = transitionCheckFor(pending.card, pending.target.key);
  if (!trCheck.allowed) {
    const fromLabel = pending.card.statusName
      ?? columns.value.find((s) => s.key === pending.card.statusKey)?.name
      ?? pending.card.statusKey
      ?? '—';
    lossError.value = forbiddenTransitionMessage(fromLabel, pending.target.name || pending.target.key, trCheck.reason);
    return;
  }
  const transitionComment = trCheck.requireComment ? lossCommentDraft.value.trim() : undefined;
  if (trCheck.requireComment && !transitionComment) {
    lossError.value = t('Укажите комментарий к переходу');
    return;
  }
  lossSaving.value = true;
  lossError.value = '';
  try {
    if (!(await confirmCloseWithDebt(pending.card, pending.target))) return;
    if (pending.generation !== requestGeneration) {
      lossDialog.value = null;
      return;
    }
    await api.updateRecord(pending.card.id, { data: { loss_reason: reason } });
    if (pending.generation !== requestGeneration) {
      lossDialog.value = null;
      return;
    }
    const updatedCard: KanbanCard = {
      ...pending.card,
      data: { ...pending.card.data, loss_reason: reason },
    };
    lossDialog.value = null;
    lossCommentDraft.value = '';
    await executeStatusMove(updatedCard, pending.target, pending.generation, 'loss_reason', transitionComment);
  } catch (e) {
    lossError.value = e instanceof Error ? e.message : t('Не удалось сохранить причину проигрыша');
  } finally {
    lossSaving.value = false;
  }
}

async function onDrop(targetKey: string, ev: DragEvent): Promise<void> {
  ev.preventDefault();
  dragOverKey.value = null;
  const id = dragId.value;
  dragId.value = null;
  if (id == null) return;

  const idx = cards.value.findIndex((c) => c.id === id);
  if (idx === -1) return;
  const card = cards.value[idx];
  if (!card || card.statusKey === targetKey) return;

  const target = columns.value.find((s) => s.key === targetKey);
  if (!target) return;
  const generation = requestGeneration;
  const trCheck = transitionCheckFor(card, targetKey);
  if (!trCheck.allowed) {
    const fromLabel = card.statusName
      ?? columns.value.find((s) => s.key === card.statusKey)?.name
      ?? card.statusKey
      ?? '—';
    toast.error(forbiddenTransitionMessage(fromLabel, target.name || target.key, trCheck.reason));
    return;
  }
  const required = isDeal.value && (target.outcome === 'lost' ? 'loss_reason' : target.active ? 'next_action' : null);
  if (required) {
    try {
      if (!(await canMoveDeal(card, target, required, generation)) || generation !== requestGeneration) return;
    } catch (e) {
      if (generation === requestGeneration) toast.error(e instanceof Error ? e.message : t('Не удалось проверить сделку'));
      return;
    }
  }
  // Задача с открытым блокером — тем же вопросом, что на доске «Разработки»,
  // и до оптимистичного переноса: отказ оставляет карточку на месте.
  if (props.objectTypeKey === 'task' && isCompletingStatus(target)
    && (!(await confirmBlockedClose(blockerDialog.value, id, target.name)) || generation !== requestGeneration)) return;

  if (!(await confirmCloseWithDebt(card, target)) || generation !== requestGeneration) return;

  let transitionComment: string | undefined;
  if (trCheck.requireComment) {
    const text = await openPromptDialog({
      title: t('Комментарий к переходу'),
      message: t('Этот переход требует комментарий. Он будет записан в ленту.'),
      placeholder: t('Введите комментарий…'),
      multiline: true,
      required: true,
      confirmLabel: t('Перевести'),
    });
    if (generation !== requestGeneration) return;
    if (!text?.trim()) {
      toast.error(t('Переход отменён: комментарий обязателен'));
      return;
    }
    transitionComment = text.trim();
  }

  await executeStatusMove(card, target, generation, required || null, transitionComment);
}

// ---- inline create in a column ----
async function createInColumn(statusKey: string): Promise<void> {
  const title = (draftTitle.value[statusKey] ?? '').trim();
  if (!title || creatingKey.value) return;
  if (isDeal.value && !visibleField('next_action')) return;
  if (isDeal.value && !(draftNextAction.value[statusKey] ?? '').trim()) { toast.error(t('Укажите следующее действие по сделке')); return; }
  creatingKey.value = statusKey;
  try {
    const created = await apiFetch<KanbanCard>('/api/records', {
      method: 'POST',
      body: JSON.stringify({
        objectTypeKey: props.objectTypeKey,
        title,
        statusKey,
        teamId: props.teamId ?? undefined,
        ...(props.objectTypeKey === 'task' && currentUser.value?.id ? { assigneeIds: [currentUser.value.id] } : {}),
        data: props.objectTypeKey === 'deal' ? { next_action: (draftNextAction.value[statusKey] ?? '').trim() } : {},
      }),
    });
    if (props.objectTypeKey !== 'task') cards.value = [...cards.value, created];
    draftTitle.value = { ...draftTitle.value, [statusKey]: '' };
    draftNextAction.value = { ...draftNextAction.value, [statusKey]: '' };
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось создать запись'));
  } finally {
    creatingKey.value = null;
  }
}

function assigneeLabel(card: KanbanCard): string {
  return card.assignees.filter((a) => !isDeal.value || a.role === 'assignee').map((a) => a.name).join(', ');
}

function dotColor(status: KanbanStatus): string {
  return status.color ?? '#8aa0b4';
}
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h2 v-if="meta" class="text-lg font-semibold">{{ meta.name }}</h2>
    <span v-else class="h-6 w-28 animate-pulse rounded bg-skeleton" :aria-label="t('Загрузка')" />
    <!-- Цифра у заголовка — размер выборки, а не число загруженных карточек:
         рядом с «показаны первые 2000 из 29600» второе прочитывается как ошибка. -->
    <Badge variant="secondary">{{ loading && !cards.length ? '…' : truncated ? total : visibleCards.length }}</Badge>
    <!-- Набор упёрся в потолок догрузки: честно говорим, что показано не всё
         (та же подпись, что в календаре), иначе часть выдаётся за целое. -->
    <Badge
      v-if="truncated"
      variant="secondary"
      class="gap-1 font-normal text-status-warning-fg"
      :title="isDeal ? t('Итоги учитывают все доступные сделки по фильтру. Сузьте выборку, чтобы увидеть нужные карточки.') : t('Фильтры и группировка на экране работают только по загруженным записям — сузьте выборку панелью слева.')"
    > {{ t('показаны первые') }} {{ cards.length }} {{ t('из') }} {{ total }}
    </Badge>
    <span v-if="loading" class="text-sm text-muted-foreground">{{ t('загрузка…') }}</span>
    <div class="flex-1"></div>
    <Button variant="outline" size="sm" :disabled="loading" @click="load">
      <RefreshCw class="size-4" :class="{ 'animate-spin': loading }" /> {{ t('Обновить') }} </Button>
  </div>

  <p v-if="funnelFailed && showAmounts" role="status" class="mb-3 text-sm text-status-warning-fg"> {{ t('Итоги сделок недоступны. Обновите доску, чтобы повторить запрос.') }} </p>

  <!-- полоса итогов воронки: компактная и сворачиваемая, чтобы оставалось больше экрана под карточки -->
  <section
    v-if="showFunnelBar && funnel"
    class="relative mb-3 overflow-hidden rounded-card border border-border bg-card px-3 py-2 shadow-card"
  >
    <div aria-hidden="true" class="kanban-brand-edge absolute inset-x-0 top-0 h-[2px]" />
    <div class="flex flex-nowrap items-center gap-x-3 overflow-x-auto">
      <!-- Пайплайн -->
      <div class="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
        <span class="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <GlassIcon name="sales" :size="15" /> {{ t('Пайплайн') }} </span>
        <span class="text-sm font-bold tabular-nums text-foreground">{{ pipelineHasAmount ? money(funnel.pipelineSum) : '—' }}</span>
      </div>
      <span class="h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
      <!-- Средний чек -->
      <div
        class="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap"
        :title="funnel.withAmount != null ? t('Средний чек по {v0} {v1}', { v0: funnel.withAmount, v1: funnelNouns.byMany }) : funnelNouns.perOne"
      >
        <span class="text-xs font-medium text-muted-foreground">{{ t('Средний чек') }}</span>
        <span class="text-sm font-bold tabular-nums text-foreground">{{ money(funnel.avg) }}</span>
        <span class="hidden text-xs text-muted-foreground 2xl:inline">
          ({{ funnel.withAmount != null ? t('по {v0} {v1}', { v0: funnel.withAmount, v1: funnelNouns.byMany }) : funnelNouns.perOne }})
        </span>
      </div>
      <!-- Конверсия: только если у статусов размечен исход -->
      <template v-if="funnelHasOutcome">
        <span class="h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
        <div class="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Конверсия') }}</span>
          <span class="text-sm font-bold tabular-nums text-primary">
            {{ funnel.conversion == null ? '—' : `${(funnel.conversion * 100).toFixed(0)}%` }}
          </span>
          <Progress :model-value="Math.min(100, Math.round((funnel.conversion ?? 0) * 100))" class="hidden h-1.5 w-14 sm:block" />
        </div>
      </template>
      <span class="h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />
      <!-- Сделок -->
      <div
        class="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap"
        :title="funnelHasOutcome ? t('Выиграно {v0} · проиграно {v1}', { v0: money(funnel.wonSum), v1: money(funnel.lostSum) }) : undefined"
      >
        <span class="text-xs font-medium text-muted-foreground">{{ funnelNouns.title }}</span>
        <span class="text-sm font-bold tabular-nums text-foreground">{{ funnel.total.count }}</span>
        <span v-if="funnelHasOutcome" class="hidden text-xs text-muted-foreground 2xl:inline"> {{ t('· выиграно') }} {{ money(funnel.wonSum) }} {{ t('· проиграно') }} {{ money(funnel.lostSum) }}
        </span>
      </div>
      <Button
        v-if="summaryStages.length"
        type="button"
        variant="ghost"
        size="xs"
        class="ml-auto shrink-0 gap-1 px-2 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :aria-expanded="funnelExpanded"
        data-test="kanban-funnel-toggle"
        @click="toggleFunnelExpanded"
      >
        {{ funnelExpanded ? t('Свернуть стадии') : t('По стадиям') }}
        <ChevronUp v-if="funnelExpanded" class="size-3.5" />
        <ChevronDown v-else class="size-3.5" />
      </Button>
    </div>

    <!-- мини-бары стадий: визуальная воронка по сумме -->
    <div v-if="funnelExpanded && summaryStages.length" class="mt-2 flex flex-wrap gap-x-3 gap-y-1.5 border-t border-border/70 pt-2">
      <div
        v-for="st in summaryStages"
        :key="st.statusKey"
        :data-summary-stage="st.statusKey"
        class="flex min-w-[110px] flex-1 flex-col gap-0.5"
      >
        <div class="flex items-center gap-1.5 text-xs">
          <span class="size-2 shrink-0 rounded-full" :style="{ background: st.color || '#8aa0b4' }"></span>
          <span class="truncate font-medium text-foreground">{{ st.statusName }}</span>
          <span class="ml-auto tabular-nums text-muted-foreground">{{ st.count }}</span>
        </div>
        <div class="h-1 overflow-hidden rounded-full bg-muted">
          <div
            class="h-full rounded-full transition-[width] duration-200"
            :style="{ width: `${Math.round((st.sum / maxStageSum) * 100)}%`, background: st.color || 'var(--primary)' }"
          ></div>
        </div>
        <span class="text-xs tabular-nums text-muted-foreground">{{ isDeal && st.withAmount === 0 ? '—' : money(st.sum) }}</span>
      </div>
    </div>
  </section>

  <div v-if="error" class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
    {{ error }}
  </div>

  <TooltipProvider v-else :delay-duration="200">
  <div class="flex items-start gap-4 overflow-x-auto pb-2" :class="objectTypeKey === 'task' && 'max-md:snap-x max-md:snap-mandatory'">
    <section
      v-for="status in columns"
      :key="status.key"
      :data-stage="status.key"
      :data-transition-disallowed="isColumnDropDisallowed(status.key) ? 'true' : undefined"
      class="relative flex w-72 shrink-0 flex-col overflow-hidden rounded-xl border bg-muted/45 transition-shadow"
      :class="[
        funnelExpanded && showFunnelBar && funnel ? 'max-h-[calc(100vh-215px)]' : 'max-h-[calc(100vh-155px)]',
        objectTypeKey === 'task' && 'max-md:w-full max-md:snap-start',
        dragOverKey === status.key
          ? (isColumnDropDisallowed(status.key) ? 'ring-2 ring-destructive/60 ring-offset-1' : 'ring-2 ring-primary ring-offset-1')
          : '',
        isColumnDropDisallowed(status.key)
          ? 'border-dashed border-border opacity-40'
          : (isWipExceeded(status) ? 'border-destructive/60' : 'border-border/80'),
        !isColumnDropDisallowed(status.key) && !status.active ? 'opacity-60' : '',
      ]"
      @dragover="onDragOver(status.key, $event)"
      @dragleave="onDragLeave(status.key)"
      @drop="onDrop(status.key, $event)"
    >
      <div aria-hidden="true" class="h-[2.5px] w-full shrink-0" :style="{ background: dotColor(status) }" />
      <header class="border-b border-border/75 bg-card/60 px-3 py-2.5">
        <div class="flex items-center gap-2">
          <span
            class="size-2.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.12)]"
            :style="{ background: dotColor(status) }"
          ></span>
          <span class="flex-1 truncate text-sm font-semibold text-foreground">{{ status.name }}</span>
          <!-- счётчик колонки; при заданном WIP-лимите — «N / лимит», превышение подсвечивается -->
          <template v-if="wipLimit(status) != null">
            <Tooltip v-if="isWipExceeded(status)">
              <TooltipTrigger as-child>
                <Badge variant="destructive" class="gap-1 px-1.5 tabular-nums">
                  <AlertTriangle class="size-3" />
                  {{ countForStatus(status.key) }} / {{ wipLimit(status) }}
                </Badge>
              </TooltipTrigger>
              <TooltipContent>{{ t('Превышен WIP-лимит (') }}{{ wipLimit(status) }})</TooltipContent>
            </Tooltip>
            <Badge v-else variant="secondary" class="px-1.5 tabular-nums">
              {{ countForStatus(status.key) }} / {{ wipLimit(status) }}
            </Badge>
          </template>
          <Badge v-else variant="secondary" class="px-1.5">{{ loading && !cards.length ? '…' : countForStatus(status.key) }}</Badge>
          <Badge v-if="!status.active" variant="outline" class="font-normal text-muted-foreground">
            {{ isDeal ? (status.outcome === 'lost' ? t('проиграно') : status.outcome === 'won' ? t('выиграно') : t('закрыто')) : t('архив') }}
          </Badge>
        </div>
        <!-- Σ суммы стадии: показываем только если в колонке есть деньги -->
        <div
          v-if="sumForStatus(status.key) !== null"
          class="mt-1 pl-[18px] text-xs font-semibold tabular-nums text-muted-foreground"
        >
          Σ {{ money(sumForStatus(status.key)!) }}
          <div v-if="forecastForStatus(status)" class="mt-1 font-normal" :title="t('Сумма × вероятность каждой сделки. Карточки «На удаление» не учитываются.')"> {{ t('Прогноз') }} {{ forecastForStatus(status)?.label }}
            <span v-if="forecastForStatus(status)?.unknown" class="block text-status-warning-fg"> {{ t('Без вероятности') }} {{ forecastForStatus(status)?.unknown }}
            </span>
          </div>
        </div>
        <div
          v-if="isColumnDropDisallowed(status.key)"
          data-test="kanban-transition-disallowed"
          class="mt-1.5 flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground"
        >
          <Lock class="size-3 shrink-0" aria-hidden="true" />
          <span>{{ t('Переход недоступен') }}</span>
        </div>
      </header>

      <div class="flex min-h-[60px] flex-1 flex-col gap-2 overflow-y-auto p-2">
        <article
          v-for="card in cardsForStatus(status.key)"
          :key="card.id"
          class="shrink-0 min-w-0 cursor-pointer overflow-hidden break-words [overflow-wrap:anywhere] rounded-card border border-border/85 bg-card px-3 py-2.5 shadow-card transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-[1px] hover:border-primary/45 hover:shadow-md active:cursor-grabbing"
          :class="{ 'opacity-45': dragId === card.id }"
          draggable="true"
          role="button"
          tabindex="0"
          @dragstart="onDragStart(card, $event)"
          @dragend="onDragEnd"
          @click="openCard(card)"
          @keydown.enter.prevent="openCard(card)"
          @keydown.space.prevent="openCard(card)"
        >
          <div class="min-w-0 overflow-hidden break-words [overflow-wrap:anywhere] text-sm leading-snug text-foreground">
            <span class="mr-1 text-xs tabular-nums text-muted-foreground">#{{ card.id }}</span>
            {{ cardTitle(card) }}
          </div>
          <div v-if="cardAside(card)" class="mt-0.5 truncate text-xs text-muted-foreground">{{ cardAside(card) }}</div>
          <div v-if="isDeal && status.active && visibleField('next_action')" class="mt-2 break-words [overflow-wrap:anywhere] text-xs">
            <span v-if="dealText(card.data, 'next_action')" class="line-clamp-3">
              <span class="font-medium text-muted-foreground">{{ t('Дальше ·') }} </span>{{ dealText(card.data, 'next_action') }}
            </span>
            <span v-else class="text-status-warning-fg">{{ t('Следующее действие не указано') }}</span>
          </div>
          <div class="mt-1.5 flex flex-wrap items-center gap-2">
            <span
              v-if="showAmounts && cardAmount(card) > 0"
              class="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-primary"
            >{{ money(cardAmount(card)) }}</span>
            <time v-if="isDeal && card.dueAt && shortDate(card.dueAt)" :datetime="card.dueAt" class="text-xs text-muted-foreground"> {{ t('До') }} {{ shortDate(card.dueAt) }}
            </time>
            <span v-if="assigneeLabel(card)" class="truncate text-xs text-muted-foreground">
              {{ assigneeLabel(card) }}
            </span>
            <!-- Как в списке: помеченная карточка видна, но в Σ колонки не входит. -->
            <span
              v-if="isDeleteRequested(card)"
              class="shrink-0 rounded bg-destructive/15 px-1.5 text-xs font-medium text-destructive"
              :title="t('Поставлена на удаление — в сумму колонки не входит')"
            >{{ t('на удаление') }}</span>
          </div>
        </article>

        <!-- Пока карточки грузятся — заглушки, а не «пусто»: доска 8 секунд
             показывала «Перетащите карточку сюда» и 0 во всех колонках (жучок №104). -->
        <template v-if="loading && !cards.length">
          <div v-for="n in 2" :key="n" class="h-16 animate-pulse rounded-lg bg-skeleton" aria-hidden="true" />
        </template>
        <div
          v-else-if="!countForStatus(status.key)"
          class="rounded-lg border border-dashed border-border px-2 py-4 text-center text-xs text-muted-foreground"
        > {{ t('Перетащите карточку сюда') }} </div>
      </div>

      <form v-if="!isDeal || (status.active && visibleField('next_action'))" class="flex flex-wrap gap-1.5 border-t border-border p-2" @submit.prevent="createInColumn(status.key)">
        <Input
          v-model="draftTitle[status.key]"
          class="h-8 flex-1 text-sm"
          :placeholder="t('+ создать…')"
          :disabled="creatingKey === status.key"
        />
        <Button
          type="submit"
          size="icon"
          class="size-8 shrink-0"
          :aria-label="t('Создать карточку в колонке')"
          :disabled="creatingKey === status.key || !(draftTitle[status.key] || '').trim()"
        >
          <Plus class="size-4" />
        </Button>
        <Input v-if="objectTypeKey === 'deal'" v-model="draftNextAction[status.key]" class="h-8 w-full text-sm" :placeholder="t('Следующее действие (обязательно)')" :aria-label="t('Следующее действие по новой сделке')" :disabled="creatingKey === status.key" />
      </form>
    </section>

    <div v-if="!columns.length && !loading" class="text-sm text-muted-foreground"> {{ t('У этого типа объекта нет статусов') }} </div>
  </div>
  </TooltipProvider>

  <!-- Компактный диалог причины проигрыша при переносе сделки в проигрыш (TEAM-028) -->
  <Dialog
    :open="lossDialog !== null"
    @update:open="(open) => { if (!open && !lossSaving) { lossDialog = null; lossError = ''; lossCommentDraft = ''; } }"
  >
    <DialogContent
      class="max-w-sm"
      :description="t('Укажите причину проигрыша перед переносом сделки')"
    >
      <DialogHeader>
        <DialogTitle>{{ t('Причина проигрыша') }}</DialogTitle>
        <DialogDescription v-if="lossDialog"> {{ t('Сделка «') }}{{ cardTitle(lossDialog.card) }}» → «{{ lossDialog.target.name }}»
        </DialogDescription>
      </DialogHeader>
      <form class="space-y-3" data-test="loss-reason-dialog" @submit.prevent="submitLossReason">
        <label class="block space-y-1 text-xs font-medium text-muted-foreground"> {{ t('Почему сделка не состоялась') }} <Textarea
            v-model="lossReasonDraft"
            rows="3"
            maxlength="2000"
            :placeholder="t('Например: выбрали конкурента, нет бюджета, перенесли сроки…')"
            :disabled="lossSaving"
            data-test="loss-reason-input"
            @keydown.ctrl.enter.prevent="submitLossReason"
            @keydown.meta.enter.prevent="submitLossReason"
          />
        </label>
        <label v-if="lossRequiresComment" class="block space-y-1 text-xs font-medium text-muted-foreground"> {{ t('Комментарий к переходу') }} <Textarea
            v-model="lossCommentDraft"
            rows="2"
            maxlength="2000"
            :placeholder="t('Обязательный комментарий к смене статуса…')"
            :disabled="lossSaving"
            data-test="loss-comment-input"
            @keydown.ctrl.enter.prevent="submitLossReason"
            @keydown.meta.enter.prevent="submitLossReason"
          />
        </label>
        <p v-if="lossError" role="alert" class="text-xs text-destructive">{{ lossError }}</p>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" :disabled="lossSaving" @click="lossDialog = null; lossError = ''; lossCommentDraft = ''">
            {{ t('Отмена') }}
          </Button>
          <Button type="submit" size="sm" :disabled="lossSaving || !lossReasonDraft.trim() || (lossRequiresComment && !lossCommentDraft.trim())" data-test="loss-reason-submit">
            {{ lossSaving ? t('Сохраняем…') : t('Сохранить и перенести') }}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>

  <!-- детальная карточка записи; перезагружаем доску и воронку после изменений -->
  <RecordDetailSheet v-model:open="detailOpen" :record-id="detailId" @updated="load" @open-record="showRelated" @open-mail="(payload) => emit('open-mail', payload)" />
  <DevBlockedMoveDialog v-if="objectTypeKey === 'task'" ref="blockerDialog" />
  <DevReturnReasonDialog v-if="objectTypeKey === 'task'" ref="returnReasonDialog" />
</template>

<style>
.kanban-brand-edge {
  background: linear-gradient(90deg, #5865f2 0%, #0095c7 48%, #0ea366 100%);
  opacity: 0.72;
}
html.dark .kanban-brand-edge {
  background: linear-gradient(90deg, #8f98ff 0%, #6be4ff 48%, #6dffb0 100%);
  opacity: 0.85;
}
html.hc .kanban-brand-edge {
  background: var(--foreground);
  opacity: 1;
}
</style>
