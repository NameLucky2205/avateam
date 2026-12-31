// Singleton-стор модуля «Почта». Вся оркестрация (папки, список, чтение ветки,
// действия, массовые действия, метки, композер, конвертация) живёт здесь — одно
// состояние делят MailFolders (левый сайдбар App.vue) и MailView (рабочая область).
// Состояние module-scoped, поэтому useMail() всегда возвращает один и тот же стор.
//
// Режим списка зависит от настройки threadView (useMailSettings):
//   true  → треды (api.mail.threads); открытие грузит ветку api.mail.thread;
//   false → плоский список (api.mail.list), адаптированный под MailThread.
// Массовые действия и метки делегированы в use-mail-selection / use-mail-labels.
import { mailRulePrompt } from './mail-rule-prompt';
import { computed, reactive, ref, watch, type ComputedRef, type Ref } from 'vue';
import { token, currentUser } from '../auth';
import {
  api,
  type MailConvertResult,
  type MailFolder,
  type MailFolderKey,
  type MailLabel,
  type MailMessageDetail,
  type MailThread,
  type MailMailbox,
  type MailAccountScope,
  type MailAccountStats,
  type SavedMailFilter,
  type MailFilterConditions,
} from '../api';
import type { ComposeMode } from './mail-types';
import { setMailUnread } from './unread-badge';
import { createOutboxWatch } from './outbox-watch';
import {
  applyThreadView,
  countActiveFilters,
  type MailFilters,
  type MailSortBy,
} from './mail-sort';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { folderMeta, messageToThread, FLAT_THREAD_PREFIX } from './mail-types';
import { appendPage, nextPageParams, pageMayContinue } from './mail-page';
import { useMailSettings } from './use-mail-settings';
import { conditionsToParams, quickFilterParams, type MailShelf } from './mail-filters';
import {
  createSelectionSlice, type SelectionSlice,
} from './use-mail-selection';
import {
  createLabelsSlice, type LabelsSlice,
} from './use-mail-labels';
import {
  createThreadSlice, type ThreadSlice,
} from './use-mail-thread';
import { t as tr } from '@/i18n';

// Реэкспорт типов сортировки/фильтров — потребители импортируют их из стора.
export type { MailFilters, MailSortBy } from './mail-sort';

/** Цель конвертации письма в запись метамодели. */
export type ConvertTarget = 'task' | 'lead' | 'deal' | 'contract' | 'ticket';

/** Правая панель рабочей области: чтение ветки либо композер. */
export type RightPane =
  | { kind: 'reader' }
  | { kind: 'compose'; mode: ComposeMode; base: MailMessageDetail | null };

/**
 * Колбэк «открыть запись» (CRM-контакт или созданная конвертацией запись).
 * MailView регистрирует обработчик через setOpenRecordHandler, стор вызывает его.
 */
type OpenRecordHandler = (id: number) => void;

/** Публичный интерфейс стора (refs + методы + слайсы). Без any в сигнатурах. */
export interface MailStore extends SelectionSlice, LabelsSlice, ThreadSlice {
  // состояние списка-тредов
  readonly folders: Ref<MailFolder[]>;
  readonly activeFolder: Ref<MailFolderKey>;
  readonly activeAccountId: Ref<MailAccountScope>;
  readonly mailAccounts: Ref<MailMailbox[]>;
  /** Время последней проверки почты (ISO) — выбранного ящика или свежайшего. */
  readonly lastCheckedAt: Ref<string | null>;
  readonly loadMailAccounts: () => Promise<void>;
  readonly accountStats: Ref<MailAccountStats | null>;
  readonly categoryUnread: Ref<Record<string, number>>;
  readonly hiddenInFolder: ComputedRef<number>;
  selectAccount: (id: MailAccountScope) => Promise<void>;
  readonly searchQuery: Ref<string>;
  readonly threads: Ref<MailThread[]>;
  readonly listLoading: Ref<boolean>;
  readonly checkLoading: Ref<boolean>;
  readonly checkMail: () => Promise<void>;
  readonly listError: Ref<string>;
  readonly sortBy: Ref<MailSortBy>;
  readonly filters: MailFilters;
  // чтение ветки (тред целиком)
  readonly activeThreadId: Ref<string | null>;
  readonly threadMessages: Ref<MailMessageDetail[]>;
  readonly readerLoading: Ref<boolean>;
  /** Последнее (главное) письмо открытой ветки — для конвертации/композера. */
  readonly selected: ComputedRef<MailMessageDetail | null>;
  readonly rightPane: Ref<RightPane>;
  readonly convertOpen: Ref<boolean>;
  readonly convertTarget: Ref<ConvertTarget>;
  /** Письмо-база текущего действия (конвертация/композер); fallback — selected. */
  readonly actionMessage: ComputedRef<MailMessageDetail | null>;
  // производные
  readonly activeFolderLabel: ComputedRef<string>;
  /** Треды после клиентских фильтров и сортировки (для рендера). */
  readonly visibleThreads: ComputedRef<MailThread[]>;
  readonly activeFilterCount: ComputedRef<number>;
  // сохранённые фильтры (именованные наборы условий)
  readonly savedFilters: Ref<SavedMailFilter[]>;
  readonly activeFilterId: Ref<number | null>;
  readonly activeCategory: Ref<MailShelf | null>;
  selectCategory: (v: MailShelf | null) => Promise<void>;
  shelveSender: (email: string, category: 'social' | 'newsletter' | 'service' | 'personal') => Promise<void>;
  labelSender: (email: string, labelId: number) => Promise<void>;
  /** Перенести одно письмо на полку разово — без правила на отправителя. */
  shelveMessage: (messageId: number, category: string | null) => Promise<void>;
  readonly activeFilter: ComputedRef<SavedMailFilter | null>;
  readonly filtersError: Ref<string>;
  /** Открыть письмо по номеру (переход из карточки записи); reply — сразу ответ. */
  openMessageById: (messageId: number, opts?: { reply?: boolean }) => Promise<void>;
  /** Раздел может загрузиться позже письма. Он сам выберет панель или полное окно. */
  readonly linkedReaderId: Ref<string | null>;
  cancelMessageLink: () => void;
  loadSavedFilters: () => Promise<void>;
  applyFilter: (id: number) => Promise<void>;
  clearFilter: () => Promise<void>;
  saveFilter: (p: { id: number | null; name: string; conditions: MailFilterConditions }) => Promise<SavedMailFilter>;
  removeFilter: (id: number) => Promise<void>;
  // регистрация моста «открыть запись» наверх
  setOpenRecordHandler: (cb: OpenRecordHandler | null) => void;
  // жизненный цикл / загрузка
  init: () => Promise<void>;
  loadFolders: () => Promise<void>;
  loadThreads: (options?: { background?: boolean }) => Promise<void>;
  /** Следующая страница списка («Показать ещё»). */
  loadMore: () => Promise<void>;
  /** За загруженными строками, вероятно, есть ещё. */
  readonly hasMore: Ref<boolean>;
  readonly loadingMore: Ref<boolean>;
  /** «Прочитать все» в активной папке — весь объём, не только загруженную сотню. */
  markFolderReadAll: () => Promise<void>;
  // навигация / открытие (openThread/onOpenFromList — в ThreadSlice)
  selectFolder: (key: MailFolderKey) => Promise<void>;
  onSearch: (q: string) => Promise<void>;
  // клиентская сортировка / фильтры
  setSortBy: (sort: MailSortBy) => void;
  toggleFilter: (key: keyof MailFilters) => void;
  resetFilters: () => void;
  // действия над веткой/письмами вынесены в ThreadSlice
  closeReader: () => void;
  // конвертация письма в задачу/сделку/договор
  startConvert: (target: ConvertTarget, base?: MailMessageDetail | null) => void;
  onConverted: (result: MailConvertResult) => void;
  onOpenContact: (contactId: number) => void;
  onContactSaved: () => Promise<void>;
  // композер
  startCompose: (mode: ComposeMode, base?: MailMessageDetail | null) => void;
  openDraft: () => void;
  /** Открыть черновик по номеру в окне письма (после «Остановить» отправку). */
  openDraftById: (id: number) => Promise<void>;
  onComposerSent: () => Promise<void>;
  onComposerCancel: () => void;
  /** Письмо легло в «Исходящие» или вернулось из них: перечитать сейчас и следить, пока не уйдёт. */
  watchOutbox: () => Promise<void>;
  /** Контакт прикрепили к организации: обновить её у его писем в открытой переписке. */
  setContactOrg: (contactId: number, org: { id: number; name: string } | null) => void;
  /** Перестать следить за «Исходящими» (уход из почты). */
  stopOutboxWatch: () => void;
}

// ---- module-scoped reactive state (общее для всех вызовов useMail) ----
const folders = ref<MailFolder[]>([]);
const activeFolder = ref<MailFolderKey>('inbox');
const searchQuery = ref('');
// Выбранный подключённый ящик (null = письма всех ящиков). Нужен, когда
// подключено несколько ящиков: иначе почта показывается вперемешку.
const activeAccountId = ref<MailAccountScope>(null);
const mailAccounts = ref<MailMailbox[]>([]);
const accountStats = ref<MailAccountStats | null>(null);
const categoryUnread = ref<Record<string, number>>({});

const threads = ref<MailThread[]>([]);
const hasMore = ref(false);
const loadingMore = ref(false);
const listLoading = ref(false);
const checkLoading = ref(false);
const listError = ref('');
let mailSessionEpoch = 0;
// Номер сессии последнего пользовательского изменения filters — отличает
// сброс при выходе/смене пользователя от клика по чипу, чтобы не слать лишние
// запросы в момент выхода (#503).
let lastFilterMutationEpoch = 0;

const sortBy = ref<MailSortBy>('date_desc');
const filters = reactive<MailFilters>({
  unreadOnly: false,
  realOnly: false,
  withAttachments: false,
  starredOnly: false,
});

// ---- сохранённые фильтры (именованные наборы условий, хранятся на сервере) ----
const savedFilters = ref<SavedMailFilter[]>([]);
const activeFilterId = ref<number | null>(null);
// Активная полка писем. Отдельно от сохранённых фильтров: это быстрый отбор в
// один щелчок, которым пользуются каждый день, а не именованный набор условий.
const activeCategory = ref<MailShelf | null>(null);
const filtersError = ref('');

// Переключение чипов перезагружает список с сервера (отбор по всей папке).
// Чипы, выставленные вместе с другим действием (настройки при входе в почту,
// сброс при смене папки), уже учтены запросом, который это действие запустило.
// Второй такой же запрос отменял первый в браузере, но не в базе: при входе
// во «Входящие» сервер считал одну и ту же папку дважды (жучок №111).
watch(filters, () => {
  if (!token.value || lastFilterMutationEpoch !== mailSessionEpoch) return;
  if (listRequest().key === inFlightListKey) return;
  void loadThreads();
});

const activeFilter = computed<SavedMailFilter | null>(
  () => savedFilters.value.find((f) => f.id === activeFilterId.value) ?? null,
);

const activeThreadId = ref<string | null>(null);
const threadMessages = ref<MailMessageDetail[]>([]);
const readerLoading = ref(false);

const convertOpen = ref(false);
const convertTarget = ref<ConvertTarget>('task');
// База конвертации/композера: конкретное письмо ветки, выбранное действием.
const actionBase = ref<MailMessageDetail | null>(null);

const rightPane = ref<RightPane>({ kind: 'reader' });

// Главное письмо ветки (последнее) — для конвертации «Создать из письма».
const selected = computed<MailMessageDetail | null>(() => {
  const list = threadMessages.value;
  return list.length > 0 ? (list[list.length - 1] ?? null) : null;
});

const activeFolderLabel = computed<string>(() => folderMeta(activeFolder.value).label);

// Письмо-база действия (конвертация/композер): выбранное действием письмо ветки,
// иначе главное (последнее) письмо ветки.
const actionMessage = computed<MailMessageDetail | null>(
  () => actionBase.value ?? selected.value,
);

// ---- метки (слайс) ----
const labelsSlice = createLabelsSlice({
  reloadList: () => loadThreads(),
  reloadFolders: () => loadFolders(),
  patchThreadLabels,
  patchMessageLabels,
  sessionKey: () => mailSessionEpoch,
  onSelectLabel: (nextLabelId) => {
    if (nextLabelId === null) return;
    // Метка не должна застревать в «Корзине», «Спаме», «Черновиках» или «Исходящих»,
    // где помеченных рабочих писем обычно нет: переключаем область во «Входящие».
    if (activeFilterId.value !== null) {
      activeFilterId.value = null;
      searchQuery.value = '';
    }
    activeCategory.value = null;
    if (
      activeFolder.value === 'trash'
      || activeFolder.value === 'spam'
      || activeFolder.value === 'drafts'
      || activeFolder.value === 'outbox'
    ) {
      activeFolder.value = 'inbox';
      resetReader();
    }
    clearSelection();
  },
});
const { labels, activeLabel } = labelsSlice;

// ---- клиентские фильтры + сортировка списка (логика в ./mail-sort) ----
const visibleThreads = computed<MailThread[]>(() =>
  applyThreadView(threads.value, filters, sortBy.value, activeLabel.value),
);

const activeFilterCount = computed<number>(() => countActiveFilters(filters));

function setSortBy(sort: MailSortBy): void {
  sortBy.value = sort;
}

function toggleFilter(key: keyof MailFilters): void {
  // Список перечитывает watch(filters) ниже — отбор серверный, и без запроса
  // чип менял бы только видимость уже загруженных переписок.
  lastFilterMutationEpoch = mailSessionEpoch;
  filters[key] = !filters[key];
}

function resetFilters(): void {
  lastFilterMutationEpoch = mailSessionEpoch;
  filters.unreadOnly = false;
  filters.withAttachments = false;
  filters.starredOnly = false;
  // realOnly не сбрасываем: это закреплённый режим показа, а не разовый чип.
}

// ---- мост «открыть запись» наверх (App) ----
let openRecordHandler: OpenRecordHandler | null = null;

function setOpenRecordHandler(cb: OpenRecordHandler | null): void {
  openRecordHandler = cb;
}

function emitOpenRecord(id: number): void {
  openRecordHandler?.(id);
}

// ---- приватные хелперы (иммутабельные обновления) ----
function patchThreadInList(threadId: string, patch: Partial<MailThread>): void {
  threads.value = threads.value.map((t) => (t.threadId === threadId ? { ...t, ...patch } : t));
}

function patchThreadLabels(threadId: string, labelIds: readonly number[]): void {
  patchThreadInList(threadId, { labelIds: [...labelIds] });
}

function patchMessageLabels(messageId: number, labelIds: readonly number[]): void {
  threadMessages.value = threadMessages.value.map((m) =>
    m.id === messageId ? { ...m, labelIds: [...labelIds] } : m,
  );
}

function patchMessageInThread(messageId: number, patch: Partial<MailMessageDetail>): void {
  threadMessages.value = threadMessages.value.map((m) =>
    m.id === messageId ? { ...m, ...patch } : m,
  );
}

/** Контакт прикрепили к другой организации — у всех его писем в открытой переписке. */
function setContactOrg(contactId: number, org: { id: number; name: string } | null): void {
  threadMessages.value = threadMessages.value.map((m) =>
    m.contactId === contactId ? { ...m, contactOrg: org } : m,
  );
}

// ---- загрузка папок / меток ----
async function loadFolders(): Promise<void> {
  const session = mailSessionEpoch;
  try {
    const fresh = await api.mail.folders(activeAccountId.value);
    if (session !== mailSessionEpoch) return;
    folders.value = fresh;
    // Счётчики непрочитанных по полкам (категориям) — параллельно, best-effort.
    api.mail.categoryCounts(activeAccountId.value)
      .then((c) => {
        if (session === mailSessionEpoch) categoryUnread.value = c;
      })
      .catch(() => { /* полки без цифр не критичны */ });
  } catch (e) {
    if (session !== mailSessionEpoch) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось загрузить папки'));
  }
  if (session !== mailSessionEpoch) return;
  // Цифры в переключателе ящиков обязаны меняться вместе с бейджами папок,
  // иначе они расходятся и остаются расходящимися до перезахода в раздел.
  void refreshAccountStats();
}

/** Список подключённых ящиков и счётчики по ним (для переключателя над папками). */
// Когда почта последний раз проверялась: выбранный ящик, иначе свежайший из всех.
const lastCheckedAt = computed<string | null>(() => {
  const boxes = mailAccounts.value;
  if (!boxes.length) return null;
  const id = activeAccountId.value;
  if (typeof id === 'number') return boxes.find((b) => b.id === id)?.lastSyncAt ?? null;
  const times = boxes.map((b) => b.lastSyncAt).filter((t): t is string => !!t);
  return times.length ? times.reduce((a, b) => (a > b ? a : b)) : null;
});

async function loadMailAccounts(): Promise<void> {
  const session = mailSessionEpoch;
  try {
    const [boxes, stats] = await Promise.all([api.mail.mailboxes(), api.mail.accountStats()]);
    if (session !== mailSessionEpoch) return;
    mailAccounts.value = boxes;
    accountStats.value = stats;
    // Бейдж в шапке держим в курсе, пока человек в почте: ждать минуты до
    // следующего опроса незачем — число уже посчитано.
    setMailUnread(stats.all.unread);
    // Ящик мог быть удалён или отключён в другой вкладке: сервер тогда молча
    // показывает все письма — сообщаем об этом, а не оставляем ложный фильтр.
    const active = activeAccountId.value;
    if (typeof active === 'number' && !boxes.some((b) => b.id === active)) {
      activeAccountId.value = null;
      toast.info(tr('Выбранный ящик недоступен — показаны все ящики'));
      await Promise.all([loadFolders(), loadThreads()]);
    }
  } catch {
    if (session !== mailSessionEpoch) return;
    // Прежние значения не обнуляем: иначе переключатель пропадал бы при разрыве
    // связи, а активный фильтр по ящику оставался бы — без возможности снять его.
    if (accountStats.value == null) toast.error(tr('Не удалось загрузить список ящиков'));
  }
}

/** Обновить только счётчики переключателя (после действий с письмами). */
async function refreshAccountStats(): Promise<void> {
  const session = mailSessionEpoch;
  try {
    const stats = await api.mail.accountStats();
    if (session !== mailSessionEpoch) return;
    accountStats.value = stats;
    setMailUnread(stats.all.unread);
  } catch {
    // Счётчики не критичны: оставляем прежние, ошибку уже покажет основной запрос.
  }
}

// ---- «Исходящие»: перечитывать, пока письма не уйдут (outbox-watch.ts) ----
/** Папки, список которых меняется, когда письмо уходит из «Исходящих» или возвращается в «Черновики». */
const OUTBOX_LIST_FOLDERS: ReadonlySet<MailFolderKey> = new Set<MailFolderKey>(['outbox', 'sent', 'drafts']);

/**
 * Перечитать счётчики папок и — если открыта затронутая папка — список.
 * Ответ: сколько писем ещё в «Исходящих». Без тостов: зовётся раз в 5 секунд,
 * сбой сети выбросит ошибку наверх, и слежение просто попробует снова.
 */
async function refreshOutbox(): Promise<number> {
  const session = mailSessionEpoch;
  const fresh = await api.mail.folders(activeAccountId.value);
  if (session !== mailSessionEpoch) return 0;
  folders.value = fresh;
  void refreshAccountStats();
  if (OUTBOX_LIST_FOLDERS.has(activeFolder.value)) await loadThreads({ background: true });
  if (session !== mailSessionEpoch) return 0;
  return folders.value.find((f) => f.key === 'outbox')?.total ?? 0;
}
const outboxWatch = createOutboxWatch(refreshOutbox);

async function watchOutbox(): Promise<void> {
  outboxWatch.touch();
  try {
    await refreshOutbox();
  } catch {
    // Следующий шаг слежения попробует снова через 5 секунд.
  }
}

/** Переключить ящик: перечитываем и папки (счётчики), и список писем. */
async function selectAccount(id: MailAccountScope): Promise<void> {
  // Выбор ящика вручную — выход из фильтра: у фильтра свой ящик в условиях, и
  // иначе список отбирался бы по одному ящику, а в панели был бы отмечен другой.
  forgetActiveFilter();
  activeAccountId.value = id;
  clearSelection();
  await Promise.all([loadFolders(), loadThreads()]);
}

// Сколько писем текущей папки скрыто выбором ящика — интерфейс обязан это назвать,
// иначе пустая папка выглядит как потеря писем.
const hiddenInFolder = computed<number>(() => {
  // Счётчики папок не знают про поиск, метку и клиентские фильтры — под ними
  // цифра «скрыто N» была бы неправдой, поэтому молчим.
  // При активном фильтре письма скрывает он, а не выбор ящика: подпись
  // «не относятся к ящику X» назвала бы неверную причину.
  if (activeFilterId.value !== null) return 0;
  if (searchQuery.value.trim() || activeLabel.value !== null || activeFilterCount.value > 0) return 0;
  const f = folders.value.find((x) => x.key === activeFolder.value);
  if (!f) return 0;
  return Math.max(0, f.totalAll - f.total);
});

// Стор настроек — единый источник применяемых настроек почты.
const settingsStore = useMailSettings();

// ---- сохранённые фильтры ----

/** Номер метки по имени. Метку храним ИМЕНЕМ: её номер может смениться. */
function labelIdByName(name: string | null): number | null {
  if (!name) return null;
  return labels.value.find((l) => l.name === name)?.id ?? null;
}

async function loadSavedFilters(): Promise<void> {
  const session = mailSessionEpoch;
  try {
    const fresh = await api.mail.filters();
    if (session !== mailSessionEpoch) return;
    savedFilters.value = fresh;
    filtersError.value = '';
  } catch (e) {
    if (session !== mailSessionEpoch) return;
    // Фильтры — вспомогательная вещь: их сбой не должен закрывать почту.
    filtersError.value = e instanceof Error ? e.message : tr('Не удалось загрузить фильтры');
  }
}

/**
 * Применить фильтр: его условия задают папку, ящик и поиск, остальное уходит
 * параметрами запроса. Список после этого показывает ровно то, что отобрано.
 */
async function applyFilter(id: number): Promise<void> {
  const f = savedFilters.value.find((x) => x.id === id);
  if (!f) return;
  activeFilterId.value = id;
  activeFolder.value = f.conditions.folder;
  activeAccountId.value = f.conditions.account;
  searchQuery.value = f.conditions.query;
  activeLabel.value = labelIdByName(f.conditions.labelName);
  // Метка хранится именем. Если её переименовали или удалили, условие молча
  // выпало бы и фильтр отдал бы больше писем, чем обещает названием.
  if (f.conditions.labelName && activeLabel.value === null) {
    toast.warning(tr('Метка «{v0}» не найдена — условие фильтра не применено', { v0: f.conditions.labelName }));
  }
  resetFilters();
  clearSelection();
  resetReader();
  await loadThreads();
}

/**
 * Убрать следы активного фильтра из состояния. Фильтр кладёт в стор свои поиск
 * и метку — оставшись после его снятия, они продолжали бы отбирать список, а
 * интерфейс уже говорил бы «папка целиком».
 */
function forgetActiveFilter(): void {
  if (activeFilterId.value === null) return;
  activeFilterId.value = null;
  searchQuery.value = '';
  activeLabel.value = null;
}

/** Снять фильтр и вернуть обычный список папки. */
/** Выбрать полку писем. Повторный выбор той же полки снимает отбор. */
/**
 * Завести правило «письма от этого отправителя — всегда на такую-то полку».
 *
 * Сразу перекладывает и накопившееся: правило, которое чинит только будущее,
 * выглядит нерабочим — полка остаётся замусоренной прямо на глазах.
 */
async function shelveMessage(messageId: number, category: string | null): Promise<void> {
  const session = mailSessionEpoch;
  try {
    await api.mail.setCategory([messageId], category);
    if (session !== mailSessionEpoch) return;
    toast.success(category === null ? tr('Полка определяется автоматически') : tr('Письмо перенесено на полку'));
    await Promise.all([loadThreads(), loadFolders()]);
  } catch (e) {
    if (session !== mailSessionEpoch) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось перенести письмо'));
  }
}

async function shelveSender(
  email: string, category: 'social' | 'newsletter' | 'service' | 'personal',
): Promise<void> {
  const session = mailSessionEpoch;
  const categoryLabel = { social: tr('Соцсети'), newsletter: tr('Рассылки'), service: tr('Уведомления'), personal: tr('Переписка') }[category];
  try {
    const application = await mailRulePrompt.ask({
      pattern: email, target: categoryLabel, account: activeAccountId.value,
      folder: activeFolder.value, folderLabel: activeFolderLabel.value, accounts: mailAccounts.value,
    });
    if (!application || session !== mailSessionEpoch) return;
    const { applyToExisting } = application;
    const res = await api.mail.createRule({ matchType: 'from_email', pattern: email, category, ...application });
    if (session !== mailSessionEpoch) return;
    const label = { social: tr('Соцсети'), newsletter: tr('Рассылки'), service: tr('Уведомления'), personal: tr('Переписка') }[category];
    toast.success(applyToExisting
      ? tr('Правило для {v0} сохранено: «{v1}». Обновлено писем: {v2}', { v0: email, v1: label, v2: res.moved })
      : tr('Правило для {v0} сохранено: «{v1}»; действует для новых писем', { v0: email, v1: label }));
    await Promise.all([loadThreads(), loadFolders(), labelsSlice.loadLabels()]);
  } catch (e) {
    if (session !== mailSessionEpoch) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось создать правило'));
  }
}

async function labelSender(email: string, labelId: number): Promise<void> {
  const session = mailSessionEpoch;
  const label = labels.value.find((l) => l.id === labelId);
  if (!label) { toast.error(tr('Личная полка не найдена')); return; }
  const application = await mailRulePrompt.ask({
    pattern: email, target: label.name, account: activeAccountId.value,
    folder: activeFolder.value, folderLabel: activeFolderLabel.value, accounts: mailAccounts.value,
  });
  if (!application || session !== mailSessionEpoch) return;
  const { applyToExisting } = application;
  try {
    const res = await api.mail.createRule({ matchType: 'from_email', pattern: email, labelId, ...application });
    if (session !== mailSessionEpoch) return;
    toast.success(applyToExisting
      ? tr('Правило для {v0} сохранено: «{v1}». Отмечено писем: {v2}', { v0: email, v1: label.name, v2: res.moved })
      : tr('Правило для {v0} сохранено: «{v1}»; действует для новых писем', { v0: email, v1: label.name }));
    await Promise.all([loadThreads(), loadFolders(), labelsSlice.loadLabels()]);
  } catch (e) {
    if (session !== mailSessionEpoch) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось создать правило'));
  }
}

async function selectCategory(value: MailShelf | null): Promise<void> {
  // Полка и именованный фильтр — разные способы отбора; включая полку, снимаем
  // фильтр, иначе непонятно, чем именно отобран список.
  forgetActiveFilter();
  // Полки раскладывают «Входящие», и цифры рядом с ними считаются по ним же.
  // Было (27.10.2026, боевой): полка отбирала внутри открытой папки — после
  // разбора «Спама» щелчок по «Уведомлениям 942» показывал «Писем нет», а
  // «Клиенты» были пусты при девяти клиентских ветках во «Входящих».
  if (value !== null && activeFolder.value !== 'inbox') {
    activeFolder.value = 'inbox';
    resetReader();
  }
  activeCategory.value = value;
  clearSelection();
  await loadThreads();
}

async function clearFilter(): Promise<void> {
  if (activeFilterId.value === null) return;
  forgetActiveFilter();
  await loadThreads();
}

/**
 * «Проверить почту сейчас»: забрать новые письма со всех своих ящиков (IMAP),
 * затем перечитать список. Кнопка «Обновить» раньше только перечитывала базу —
 * новые письма приходили лишь фоновым циклом раз в ~2 минуты.
 */
async function checkMail(): Promise<void> {
  // IMAP может отвечать долго: проверка не должна скрывать уже загруженную
  // почту или конкурировать с индикатором перехода в другую папку.
  if (checkLoading.value) return;
  const session = mailSessionEpoch;
  checkLoading.value = true;
  // Нажали, пока список ещё грузится, — значит, ждать его надоело: начинаем
  // загрузку заново сразу, а не после проверки ящиков, которая сама идёт долго.
  if (listLoading.value) void loadThreads();
  try {
    try {
      const r = await api.mail.check();
      if (session !== mailSessionEpoch) return;
      if (r.errors.length) {
        toast.error(tr('Проверка почты: {v0}', { v0: r.errors[0] }));
      } else if (r.inserted > 0) {
        toast.success(tr('Новых писем: {v0}', { v0: r.inserted }));
      }
    } catch (e) {
      if (session !== mailSessionEpoch) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось проверить почту'));
    }
    await Promise.all([loadThreads({ background: true }), loadFolders(), loadMailAccounts()]);
  } finally {
    if (session === mailSessionEpoch) checkLoading.value = false;
  }
}

async function saveFilter(
  payload: { id: number | null; name: string; conditions: MailFilterConditions },
): Promise<SavedMailFilter> {
  const session = mailSessionEpoch;
  const saved = payload.id == null
    ? await api.mail.createFilter({ name: payload.name, conditions: payload.conditions })
    : await api.mail.updateFilter(payload.id, { name: payload.name, conditions: payload.conditions });
  if (session !== mailSessionEpoch) return saved;
  await loadSavedFilters();
  if (session !== mailSessionEpoch) return saved;
  // Применяем только тот фильтр, который человек уже смотрит, или только что
  // созданный. Иначе переименование постороннего фильтра швыряло бы его в
  // другую папку и закрывало открытое письмо.
  if (payload.id == null || activeFilterId.value === saved.id) await applyFilter(saved.id);
  return saved;
}

async function removeFilter(id: number): Promise<void> {
  const session = mailSessionEpoch;
  await api.mail.deleteFilter(id);
  if (session !== mailSessionEpoch) return;
  if (activeFilterId.value === id) forgetActiveFilter();
  await loadSavedFilters();
  if (session !== mailSessionEpoch) return;
  await loadThreads();
}

/** «Прочитать все» в активной папке — весь объём, не только загруженную сотню. */
async function markFolderReadAll(): Promise<void> {
  const session = mailSessionEpoch;
  // Действие по всей папке, включая не показанные письма, и вернуть его нечем,
  // кроме ручной разметки — поэтому спрашиваем (аудит почты 16.10.2026, L11).
  const unread = folders.value.find((f) => f.key === activeFolder.value)?.unread ?? 0;
  if (unread === 0) {
    toast.info(tr('Непрочитанных в папке нет'));
    return;
  }
  if (!(await confirmAction(tr('Пометить прочитанными все непрочитанные письма папки «{v0}» ({v1})?', { v0: folderMeta(activeFolder.value).label, v1: unread }), {
    effect: tr('Письма перестанут выделяться как новые и уйдут из счётчиков непрочитанных.'),
    scope: tr('Вся папка выбранного ящика, включая письма, которых нет на экране.'),
    undo: tr('Отменить разом нельзя — вернуть «непрочитано» можно только письмам по одному или выделением.'),
  }))) return;
  if (session !== mailSessionEpoch) return;
  try {
    const res = await api.mail.readAllFolder(activeFolder.value, activeAccountId.value ?? undefined);
    if (session !== mailSessionEpoch) return;
    toast.success(res.updated > 0 ? tr('Прочитано писем: {v0}', { v0: res.updated }) : tr('Непрочитанных не осталось'));
    await Promise.all([loadFolders(), loadThreads()]);
  } catch (e) {
    if (session !== mailSessionEpoch) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось пометить папку прочитанной'));
  }
}

// ---- загрузка списка активной папки (треды ИЛИ плоский список — по настройке) ----
// threadView=true  → api.mail.threads (группировка в переписки, как сейчас).
// threadView=false → api.mail.list (плоский список писем; адаптируем под MailThread).
// Номер последнего запроса списка: ответы приходят не в том порядке, в каком
// уходили, и медленный ответ прежнего фильтра затирал бы список нового.
let listRequestSeq = 0;
let loadedListKey: string | null = null;
// Ключ запроса, который сейчас в пути (null — ничего не грузится).
let inFlightListKey: string | null = null;
let listRequestController: AbortController | null = null;

/** Запрос списка по текущему состоянию: поиск, фильтр, полка, чипы. */
function listRequest(): { q: string; params: Record<string, string> | undefined; key: string } {
  const q = searchQuery.value.trim();
  // Условия активного фильтра уходят НА СЕРВЕР: список приходит страницами по
  // сотне, и отбор в браузере молча искал бы только внутри загруженного.
  const cond = activeFilter.value?.conditions ?? null;
  // Чипы-фильтры уходят НА СЕРВЕР: клиентский отбор искал только в загруженной
  // сотне, и непрочитанные старше неё были недостижимы (реальный случай).
  // Метка — такое же условие отбора, поэтому уходит тем же путём: раньше она
  // оставалась клиентской и искала метку только внутри загруженной сотни.
  const chips = quickFilterParams(filters, activeLabel.value);
  const base = cond
    ? conditionsToParams(cond, labelIdByName(cond.labelName), new Date())
    : (activeCategory.value ? { category: activeCategory.value } : {});
  const merged = { ...base, ...chips };
  const params = Object.keys(merged).length ? merged : undefined;
  const key = JSON.stringify([
    mailSessionEpoch, activeFolder.value, q, activeAccountId.value, settingsStore.settings.value.threadView, params,
  ]);
  return { q, params, key };
}

/** Одна страница списка: ветки или (без группировки) письма как ветки. */
async function fetchListPage(
  q: string, params: Record<string, string> | undefined, signal: AbortSignal,
): Promise<MailThread[]> {
  return settingsStore.settings.value.threadView
    ? api.mail.threads(activeFolder.value, q || undefined, activeAccountId.value, params, signal)
    : (await api.mail.list(activeFolder.value, q || undefined, activeAccountId.value, params, signal)).map(messageToThread);
}

async function loadThreads(options: { background?: boolean } = {}): Promise<void> {
  const seq = ++listRequestSeq;
  listRequestController?.abort();
  const controller = new AbortController();
  listRequestController = controller;
  if (!options.background) listLoading.value = true;
  listError.value = '';
  let requestKey: string | null = null;
  try {
    const { q, params, key } = listRequest();
    requestKey = key;
    inFlightListKey = key;
    // Сохраняем письма при перечитывании той же папки. При смене ящика или
    // фильтра чужая предыдущая выборка не должна оставаться под новым заголовком.
    if (requestKey !== loadedListKey) {
      threads.value = [];
      loadedListKey = null;
      listLoading.value = true;
    }
    const loaded = await fetchListPage(q, params, controller.signal);

    if (seq !== listRequestSeq) return;   // ответ устарел — его список уже не показывают
    threads.value = loaded;
    hasMore.value = pageMayContinue(loaded.length);
    loadedListKey = requestKey;
  } catch (e) {
    if (seq !== listRequestSeq) return;
    listError.value = e instanceof Error ? e.message : tr('Не удалось загрузить письма');
    // Сбой обновления не превращает уже загруженную папку в пустую.
    // Данные другого ящика/фильтра оставлять под новым заголовком нельзя.
    if (requestKey === null || requestKey !== loadedListKey) {
      threads.value = [];
      hasMore.value = false;
      loadedListKey = null;
    }
  } finally {
    if (seq === listRequestSeq) {
      listLoading.value = false;
      listRequestController = null;
      inFlightListKey = null;
    }
  }
}

/**
 * «Показать ещё»: следующая страница после последней загруженной строки.
 * Перечитывание списка (смена папки, фильтра, обновление) делает ответ
 * устаревшим — тогда он отбрасывается, как и в loadThreads.
 */
async function loadMore(): Promise<void> {
  if (loadingMore.value || listLoading.value || !hasMore.value) return;
  const cursor = nextPageParams(threads.value[threads.value.length - 1]);
  if (!cursor) return;
  const session = mailSessionEpoch;
  const seq = listRequestSeq;
  const { q, params, key } = listRequest();
  if (key !== loadedListKey) return;
  loadingMore.value = true;
  try {
    const page = await fetchListPage(q, { ...(params ?? {}), ...cursor }, new AbortController().signal);
    if (seq !== listRequestSeq || session !== mailSessionEpoch) return;
    threads.value = appendPage(threads.value, page);
    hasMore.value = pageMayContinue(page.length);
  } catch (e) {
    if (seq !== listRequestSeq || session !== mailSessionEpoch) return;
    toast.error(e instanceof Error ? e.message : tr('Не удалось загрузить следующие письма'));
  } finally {
    if (seq === listRequestSeq && session === mailSessionEpoch) loadingMore.value = false;
  }
}

// Применить стартовую сортировку из настроек (вызывается после загрузки настроек).
function applyDefaultSort(): void {
  sortBy.value = settingsStore.settings.value.defaultSort;
  // Закреплённый режим «только переписка» — из настроек ящика.
  lastFilterMutationEpoch = mailSessionEpoch;
  filters.realOnly = settingsStore.settings.value.onlyConversations ?? false;
}

// Переключение режима сохраняем в настройки ящика (переживает перезагрузку).
watch(() => filters.realOnly, (v) => {
  if (!token.value || lastFilterMutationEpoch !== mailSessionEpoch) return;
  if (v === (settingsStore.settings.value.onlyConversations ?? false)) return;
  // Не сохранилось — режим работает до перезагрузки, но человек должен знать,
  // что он не закреплён: раньше ошибка гасилась, и режим «сам» слетал.
  void settingsStore.save({ onlyConversations: v }).catch((e: unknown) => {
    toast.error(tr('Режим «только переписка» не сохранился в настройках: {v0}', { v0: e instanceof Error ? e.message : tr('ошибка сети') }));
  });
});

// ---- инициализация (вызывается из onMounted MailView; идемпотентна) ----
async function init(): Promise<void> {
  const session = mailSessionEpoch;
  // Сначала грузим настройки — от них зависит режим списка и сортировка.
  await settingsStore.ensureLoaded();
  if (session !== mailSessionEpoch) return;
  applyDefaultSort();
  await Promise.all([
    loadFolders(), loadThreads(), labelsSlice.loadLabels(), loadMailAccounts(), loadSavedFilters(),
  ]);
}

// ---- выбор папки ----
async function selectFolder(key: MailFolderKey): Promise<void> {
  // Переход по папке вручную — выход из фильтра: иначе список остался бы
  // отобранным, а по левой панели казалось бы, что открыта вся папка.
  forgetActiveFilter();
  activeCategory.value = null;
  activeFolder.value = key;
  searchQuery.value = '';
  activeLabel.value = null;
  resetFilters();
  clearSelection();
  resetReader();
  // Счётчики — вместе со списком: иначе «Исходящие 1» оставалось над пустой
  // папкой, пока не случится другое действие с письмами (жучок №211, п. 4).
  await Promise.all([loadThreads(), loadFolders()]);
  // В «Исходящих» письма уходят сами — папка должна это показать без F5.
  if (key === 'outbox') outboxWatch.touch();
}

let messageLinkVersion = 0;
const linkedReaderId = ref<string | null>(null);
function cancelMessageLink(): void {
  messageLinkVersion++;
  linkedReaderId.value = null;
}

function resetReader(): void {
  cancelMessageLink();
  clearReader();
}

function clearReader(): void {
  readerLoading.value = false;
  activeThreadId.value = null;
  threadMessages.value = [];
  rightPane.value = { kind: 'reader' };
}

// ---- слайс чтения ветки и действий над письмами/веткой ----
const threadSlice = createThreadSlice({
  threads,
  threadMessages,
  activeThreadId,
  readerLoading,
  activeFolder,
  selected: () => selected.value,
  loadThreads: () => loadThreads(),
  loadFolders: () => loadFolders(),
  resetReader,
  cancelMessageLink,
  openDraft: () => openDraft(),
  patchThreadInList,
  patchMessageInThread,
  markReadOnOpen: () => settingsStore.settings.value.markReadOnOpen,
  visibleThreads: () => visibleThreads.value,
  readerVisible: () => settingsStore.settings.value.readingPane !== 'off',
  sessionKey: () => mailSessionEpoch,
});
const { openThread } = threadSlice;

/**
 * Открыть конкретное письмо по его номеру — переход из карточки записи.
 *
 * Письмо может лежать в любой папке, поэтому переключаемся в его папку и
 * снимаем активный фильтр: иначе список остался бы отобранным, а открытого
 * письма в нём не было бы видно.
 */
async function openMessageById(messageId: number, opts?: { reply?: boolean }): Promise<void> {
  const version = ++messageLinkVersion;
  const [msg] = await Promise.all([api.mail.get(messageId), settingsStore.ensureLoaded()]);
  if (version !== messageLinkVersion) return;
  forgetActiveFilter();
  activeFolder.value = msg.folder;
  clearSelection();
  await loadThreads();
  if (version !== messageLinkVersion) return;
  const threadId = settingsStore.settings.value.threadView && msg.threadId
    ? msg.threadId : `${FLAT_THREAD_PREFIX}${msg.id}`;
  const opening = openThread(threadId);
  // openThread сам отменяет предыдущие переходы по номеру письма.
  const reading = messageLinkVersion;
  await opening;
  if (reading !== messageLinkVersion || activeThreadId.value !== threadId || !threadMessages.value.length) return;
  if (opts?.reply) startCompose('reply', msg);
  else linkedReaderId.value = threadId;
}

// ---- поиск (debounce приходит из MailList) ----
async function onSearch(q: string): Promise<void> {
  // Свой поиск подменяет условие «слово в письме» активного фильтра, поэтому
  // фильтр снимаем: иначе шапка обещала бы прежний отбор, а список был бы иным.
  // Совпадение с собственным словом фильтра — не подмена, его оставляем.
  const own = activeFilter.value?.conditions.query ?? '';
  if (activeFilterId.value !== null && q.trim() !== own.trim()) forgetActiveFilter();
  searchQuery.value = q;
  clearSelection();
  await loadThreads();
}

function onOpenContact(contactId: number): void {
  emitOpenRecord(contactId);
}

async function onContactSaved(): Promise<void> {
  await Promise.all([loadThreads({ background:true }),loadFolders()]);
}

function closeReader(): void {
  resetReader();
}

// ---- конвертация письма в задачу/сделку/договор ----
function startConvert(target: ConvertTarget, base?: MailMessageDetail | null): void {
  const msg = base ?? selected.value;
  if (!msg) return;
  actionBase.value = msg;
  convertTarget.value = target;
  convertOpen.value = true;
}

function onConverted(result: MailConvertResult): void {
  emitOpenRecord(result.recordId);
}

// ---- композер ----
function startCompose(mode: ComposeMode, base?: MailMessageDetail | null): void {
  const resolved = mode === 'new' ? null : (base ?? selected.value);
  rightPane.value = { kind: 'compose', mode, base: resolved };
}

function openDraft(): void {
  rightPane.value = { kind: 'compose', mode: 'new', base: selected.value };
}

async function openDraftById(id: number): Promise<void> {
  const session = mailSessionEpoch;
  try {
    const draft = await api.mail.get(id);
    if (session !== mailSessionEpoch) return;
    rightPane.value = { kind: 'compose', mode: 'new', base: draft };
  } catch {
    if (session !== mailSessionEpoch) return;
    toast.error(tr('Черновик не открылся — письмо лежит в папке «Черновики»'));
  }
  if (session !== mailSessionEpoch) return;
  await loadFolders();
}

async function onComposerSent(): Promise<void> {
  resetReader();
  await Promise.all([loadThreads(), loadFolders()]);
}

function onComposerCancel(): void {
  rightPane.value = { kind: 'reader' };
}

// ---- множественный выбор + массовые действия (слайс) ----
const selectionSlice = createSelectionSlice({
  threads: visibleThreads,
  activeFolder,
  reloadList: () => loadThreads(),
  reloadFolders: () => loadFolders(),
  reloadLabels: () => labelsSlice.loadLabels(),
  sessionKey: () => mailSessionEpoch,
});
const { clearSelection, resetSelection } = selectionSlice;

// Singleton переживает выход из аккаунта. Почта, ящики, фильтры, метки,
// таймер «Исходящих» и ожидающие ответы старой сессии не должны утечь к
// следующему пользователю даже при сбое загрузки (#503).
watch([token, () => currentUser.value?.id], () => {
  mailSessionEpoch++;
  listRequestSeq++;
  listRequestController?.abort();
  listRequestController = null;
  loadedListKey = null;
  inFlightListKey = null;
  outboxWatch.stop();
  mailRulePrompt.finish(null);
  folders.value = [];
  activeFolder.value = 'inbox';
  searchQuery.value = '';
  activeAccountId.value = null;
  mailAccounts.value = [];
  accountStats.value = null;
  categoryUnread.value = {};
  setMailUnread(0);
  savedFilters.value = [];
  activeFilterId.value = null;
  activeCategory.value = null;
  filtersError.value = '';
  sortBy.value = 'date_desc';
  filters.unreadOnly = false;
  filters.realOnly = false;
  filters.withAttachments = false;
  filters.starredOnly = false;
  labelsSlice.resetLabels();
  threads.value = [];
  hasMore.value = false;
  loadingMore.value = false;
  listError.value = '';
  listLoading.value = false;
  checkLoading.value = false;
  readerLoading.value = false;
  resetReader();
  resetSelection();
  convertOpen.value = false;
  convertTarget.value = 'task';
  actionBase.value = null;
}, { flush: 'sync' });

// Реакция на смену настроек: переключение группировки (threadView) перезагружает
// список (треды ↔ плоский), смена дефолтной сортировки обновляет активную.
// Срабатывают, например, после сохранения настроек в диалоге.
watch(
  () => settingsStore.settings.value.threadView,
  () => {
    if (!token.value || !settingsStore.loaded.value) return;
    // Загрузка настроек при первом входе не отменяет переход из CRM.
    clearReader();
    clearSelection();
    void loadThreads();
  },
);

watch(
  () => settingsStore.settings.value.defaultSort,
  (next) => {
    sortBy.value = next;
  },
);

// Единый замороженный объект стора — стабильная ссылка между вызовами.
const store: MailStore = {
  folders,
  activeFolder,
  activeAccountId,
  mailAccounts,
  lastCheckedAt,
  loadMailAccounts,
  accountStats,
  categoryUnread,
  hiddenInFolder,
  selectAccount,
  searchQuery,
  threads,
  listLoading,
  checkLoading,
  checkMail,
  listError,
  sortBy,
  filters,
  activeThreadId,
  threadMessages,
  readerLoading,
  selected,
  rightPane,
  convertOpen,
  convertTarget,
  actionMessage,
  activeFolderLabel,
  visibleThreads,
  activeFilterCount,
  savedFilters,
  activeFilterId,
  activeCategory,
  selectCategory,
  shelveSender,
  labelSender,
  shelveMessage,
  activeFilter,
  filtersError,
  openMessageById,
  linkedReaderId,
  cancelMessageLink,
  loadSavedFilters,
  applyFilter,
  clearFilter,
  saveFilter,
  removeFilter,
  setOpenRecordHandler,
  init,
  loadFolders,
  loadThreads,
  loadMore,
  hasMore,
  loadingMore,
  markFolderReadAll,
  selectFolder,
  onSearch,
  setSortBy,
  toggleFilter,
  resetFilters,
  closeReader,
  startConvert,
  onConverted,
  onOpenContact,
  onContactSaved,
  startCompose,
  openDraft,
  openDraftById,
  watchOutbox,
  stopOutboxWatch: () => outboxWatch.stop(),
  setContactOrg,
  onComposerSent,
  onComposerCancel,
  // слайсы
  ...threadSlice,
  ...selectionSlice,
  ...labelsSlice,
};

/** Доступ к singleton-стору почты. Всегда возвращает один и тот же стор. */
export function useMail(): MailStore {
  return store;
}
