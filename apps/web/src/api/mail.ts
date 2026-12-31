import type { MailBrandKey } from '@avateam/shared';
import { req } from '../http';
import { i18n, t } from '@/i18n';

const MAIL_READ_DEADLINE_MSG = i18n('Почта долго не отвечает. Повторите загрузку.');

function readMail<T>(url: string, signal?: AbortSignal): Promise<T> {
  return req<T>(url, { signal }, { timeoutMs: 15_000, timeoutMessage: t(MAIL_READ_DEADLINE_MSG) });
}

// --- модуль «Почта» (почтовый клиент) ---
export type MailFolderKey = 'inbox' | 'sent' | 'drafts' | 'starred' | 'archive' | 'trash' | 'outbox' | 'spam';
export interface MailFolder {
  key: MailFolderKey;
  name: string;
  unread: number;           // непрочитанных в выбранном ящике
  total: number;            // писем в выбранном ящике
  totalAll: number;         // писем в папке по всем ящикам (сколько скрыто фильтром)
}

// Выбор ящика: id, 'unassigned' (письма без ящика) или null («Все ящики»).
export type MailAccountScope = number | 'unassigned' | null;

// Правило почты: условие + действия. Те же поля принимает MCP (mail_create_rule),
// только ящик там называется mailboxId.
export type MailRuleMatchType = 'from_email' | 'from_domain' | 'subject' | 'to_email' | 'list_id';
export type MailRuleCategory = 'social' | 'newsletter' | 'service' | 'personal';
/** Куда правило может переложить письмо. «Исходящие» — очередь отправки, туда нельзя. */
export type MailRuleFolder = 'inbox' | 'archive' | 'spam' | 'trash';

export interface MailRule {
  id: number;
  matchType: MailRuleMatchType;
  pattern: string;
  category: MailRuleCategory | null;
  labelId: number | null;
  folder: MailRuleFolder | null;
  markRead: boolean;
  /** Меньше — раньше; по умолчанию 100. */
  priority: number;
  stopProcessing: boolean;
  enabled: boolean;
  /** Только для этого подключённого ящика; null — для всех. */
  imapAccountId: number | null;
}

/** Не переданное необязательное поле при правке сервер не меняет. */
export interface MailRuleInput {
  matchType: MailRuleMatchType;
  pattern: string;
  category?: MailRuleCategory | null;
  labelId?: number | null;
  folder?: MailRuleFolder | null;
  markRead?: boolean;
  priority?: number;
  stopProcessing?: boolean;
  enabled?: boolean;
  imapAccountId?: number | null;
}

export interface MailRuleApplication {
  applyToExisting: boolean;
  existingAccount?: MailAccountScope;
  existingFolder?: MailFolderKey | null;
  overrideManual?: boolean;
}

// Счётчики по подключённым ящикам для переключателя (id=null — «Без ящика»).
export interface MailAccountStat {
  id: number | null;
  email: string | null;
  total: number;   // всего писем ящика
  unread: number;  // непрочитанных во «Входящих»
}
// `all` приходит с сервера отдельным счётчиком: суммировать строки нельзя —
// письмо на два адреса попадает в обе, и сумма завышает общий счётчик.
export interface MailAccountStats {
  /** Внутренний ящик сотрудника: чью почту он сейчас видит. */
  mailbox?: { id: number; email: string };
  all: { total: number; unread: number };
  boxes: MailAccountStat[];
  unassigned: MailAccountStat | null;
}

// Внешний почтовый адрес сотрудника (SMTP). Пароль наружу не отдаётся.
export interface MailExternalAccount {
  id: number;
  fromName: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  useSsl: boolean;
  useTls: boolean;
  replyToSelf: boolean;
  saveToSent: boolean;
  isDefault: boolean;
  signature: string;
}
export interface MailExternalAccountInput {
  fromName?: string;
  fromEmail: string;
  smtpHost: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  useSsl?: boolean;
  useTls?: boolean;
  replyToSelf?: boolean;
  saveToSent?: boolean;
  isDefault?: boolean;
  signature?: string;
}
export interface MailImapAccount {
  id: number;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  useSsl: boolean;
  folder: string;
  spamFolder: string | null;
  enabled: boolean;
  deleteOnFetch: boolean;
  lastUid: number;
  lastSyncAt: string | null;
  lastError: string | null;
}
export interface MailImapAccountInput {
  imapHost: string;
  imapPort?: number;
  imapUser: string;
  imapPass?: string;
  useSsl?: boolean;
  folder?: string;
  spamFolder?: string | null;
  enabled?: boolean;
  deleteOnFetch?: boolean;
}
// Единый «Почтовый ящик» = приём (IMAP) + отправка (SMTP) как один аккаунт.
export interface MailMailbox {
  id: number;
  name: string;
  email: string;
  incomingHost: string;
  incomingPort: number;
  incomingSsl: boolean;
  folder: string;
  spamFolder: string | null;
  leaveCopies: boolean;
  enabled: boolean;
  outgoingHost: string;
  outgoingPort: number;
  outgoingSsl: boolean;
  smtpUseIncoming: boolean;
  isDefault: boolean;
  authType: 'password' | 'oauth';
  oauthProvider: string | null;
  /** Когда была последняя попытка опроса — она бывает и неудачной. */
  lastSyncAt: string | null;
  lastError: string | null;
  /** Последний опрос БЕЗ ошибки и последнее принятое письмо; ошибок подряд. */
  lastSuccessAt: string | null;
  lastInboundAt: string | null;
  failStreak: number;
  /** «Домен доставляет почту на beget.com, а читаем с yandex.ru» — если так. */
  serverHint?: string | null;
  /** Папка «Отправленные» на сервере: null — ещё не найдена (ищем сами), '' — не забирать. */
  sentFolder: string | null;
  /** Когда «Отправленные» в последний раз прочитаны без ошибки. */
  sentSyncedAt: string | null;
  sentError: string | null;
  /** Класть копию отправленного из ERP в «Отправленные» сервера. */
  appendSent: boolean;
  /** Рабочий ящик: переписка с клиентами видна команде в карточке контрагента. */
  teamFeed: boolean;
  /** Ящик поддержки рабочий по смыслу: его письма команда видит и так. */
  supportLine: boolean;
}
export interface MailMailboxInput {
  name?: string;
  email: string;
  password?: string;
  incomingHost: string;
  incomingPort?: number;
  incomingSsl?: boolean;
  folder?: string;
  spamFolder?: string | null;
  leaveCopies?: boolean;
  enabled?: boolean;
  outgoingHost: string;
  outgoingPort?: number;
  outgoingSsl?: boolean;
  smtpUseIncoming?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  isDefault?: boolean;
  sentFolder?: string | null;
  appendSent?: boolean;
}
export interface MailAddress { name: string | null; email: string; }
export interface MailAttachment {
  id: number; filename: string; mimeType: string; size: number;
  /** Content-ID встроенной картинки (тело ссылается на неё как cid:…), иначе null. */
  contentId?: string | null;
  /** Картинка показана в тексте письма — в списке вложений её не повторяем. */
  inline?: boolean;
}
export interface MailMessage {
  id: number;
  folder: MailFolderKey;
  direction: 'in' | 'out';
  from: MailAddress;
  to: MailAddress[];
  subject: string;
  preview: string;        // первые ~140 символов тела
  date: string;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;
  isClient: boolean;
  contactId: number | null;   // CRM-привязка (если from/to совпал с контактом)
  contactName: string | null;
  labelIds: number[];         // назначенные метки/ярлыки
  mailboxEmail: string | null;
  /** Ошибка последней попытки отправки (письма в «Исходящих»). */
  sendError?: string | null;
  deliveryUnconfirmed?: boolean;
  /** Когда письмо из «Исходящих» уйдёт (конец задержки или следующая попытка); null — не ждёт. */
  sendAt?: string | null;
}
export interface MailMessageDetail extends MailMessage {
  bodyText: string;
  bodyHtml: string | null;
  cc: MailAddress[];
  bcc?: MailAddress[];
  attachments: MailAttachment[];
  threadId: string | null;
  brand: MailBrandKey | null; // фирменное оформление письма (шапка и подвал)
  /** Организация (контрагент) контакта письма; null — не указана или не видна. */
  contactOrg?: { id: number; name: string } | null;
  /** Режим «Чат»: новый текст отдельно от цитат и подписи; chat=false — показывать карточкой. */
  chat?: { own: string; hidden: string; chat: boolean };
}
// Встреча, распознанная в письме: ссылка на конференцию и реквизиты входа.
export interface MailMeeting {
  platform: string | null;
  platformName: string | null;
  joinUrl: string | null;
  conferenceId: string | null;
  pin: string | null;
  password: string | null;
  phone: string | null;
  startAt: string | null;
  endAt: string | null;
  title: string | null;
  links: string[];
}

export interface MailSendInput {
  to: string;             // адреса через запятую
  cc?: string;
  bcc?: string;           // скрытая копия
  subject: string;
  text: string;           // plain-text версия (для превью/поиска)
  html?: string;          // rich-text HTML (тело письма)
  inReplyTo?: number | null;  // id письма, на которое отвечаем (для треда)
  draftId?: number | null;    // если отправляем/обновляем существующий черновик
  accountId?: number | null;  // из какого подключённого ящика отправляем
  forwardOf?: number | null;  // пересылка: письмо, чьи вложения уходят вместе с новым
  recordId?: number | null;   // письмо из окна записи — ложится в её ленту (GitLab #127)
  recordAttachmentIds?: number[]; // файлы этой записи — вложениями
  brand?: MailBrandKey | null;    // фирменное оформление: шапка с логотипом и подвал
}

// настройки почтового ящика пользователя (глубокие, как в Gmail/Outlook)
export type MailDensity = 'comfortable' | 'compact';
export type MailReadingPane = 'right' | 'bottom' | 'off';
export type MailSortPref = 'date_desc' | 'date_asc' | 'sender' | 'subject' | 'unread_first';
export type MailSendShortcut = 'enter' | 'mod_enter' | 'none';
export interface MailSettings {
  email: string;              // адрес ящика (только для показа)
  // Общие
  displayName: string;        // имя отправителя
  signature: string;          // подпись (автовставка)
  // Вид
  density: MailDensity;            // плотность списка
  readingPane: MailReadingPane;    // область чтения: справа / снизу / выкл
  threadView: boolean;             // группировать письма в переписки
  markReadOnOpen: boolean;         // помечать прочитанным при открытии
  defaultSort: MailSortPref;       // сортировка по умолчанию
  previewLines: number;            // строк превью (1–3)
  // Отправка
  undoSendSeconds: number;         // задержка отправки: сколько письмо ждёт в «Исходящих» (0 = сразу)
  quoteOnReply: boolean;           // цитировать оригинал при ответе
  sendShortcut: MailSendShortcut;  // горячая клавиша отправки
  requestReadReceipt: boolean;     // запрашивать уведомление о прочтении
  // Автоответ (vacation responder)
  autoReplyEnabled: boolean;
  autoReplyFrom: string | null;    // дата начала (ISO date)
  autoReplyTo: string | null;      // дата конца
  autoReplySubject: string;
  autoReplyText: string;
  // Уведомления
  notifyNewMail: boolean;
  onlyConversations: boolean;
  defaultBrand: MailBrandKey | null; // оформление нового письма по умолчанию
}
// тело сохранения настроек — всё, кроме read-only email
export type MailSettingsInput = Omit<MailSettings, 'email'>;

// метка/ярлык (Gmail-style labels)
export interface MailLabel { id: number; name: string; color: string; }
// тред (переписка): группа писем с общим thread_id
export interface MailThread {
  threadId: string;
  subject: string;
  last: MailAddress;        // отправитель последнего письма в ветке
  date: string;             // дата последнего письма
  count: number;            // писем в ветке
  unread: number;           // непрочитанных в ветке
  starred: boolean;         // есть ли отмеченное звездой
  hasAttachments: boolean;
  isClient: boolean;
  preview: string;
  folder: MailFolderKey;
  contactId: number | null;
  contactName: string | null;
  labelIds: number[];
  messageIds: number[];     // id писем ветки (для массовых действий)
  mailboxEmail: string | null; // ящик-получатель (показываем в режиме «Все ящики»)
}
// Сохранённый фильтр почты: именованный набор условий отбора писем.
// Отбор выполняет сервер — список отдаёт до 100 переписок, и фильтрация в
// браузере искала бы только внутри них.
export interface MailFilterConditions {
  folder: MailFolderKey;
  account: MailAccountScope;
  labelName: string | null;   // метка хранится ИМЕНЕМ: номер может смениться
  from: string;               // отправитель содержит
  subject: string;            // тема содержит
  query: string;              // слово в письме (полнотекстовый поиск)
  unreadOnly: boolean;
  withAttachments: boolean;
  starredOnly: boolean;
  /** Полка письма: соцсети, рассылки, уведомления, переписка. */
  category: 'social' | 'newsletter' | 'service' | 'personal' | null;
  period: 'any' | 'today' | 'week' | 'month' | 'year' | 'range';
  dateFrom: string | null;    // YYYY-MM-DD, для period='range'
  dateTo: string | null;
}
export interface SavedMailFilter { id: number; name: string; conditions: MailFilterConditions; }

export type MailBatchAction = 'read' | 'unread' | 'star' | 'unstar' | 'archive' | 'trash' | 'move';
export interface MailContactSuggestion { name: string | null; email: string; }

// конвертация письма в задачу/сделку/договор (с автосозданием контакта и юрлица)
export interface MailConvertInput {
  requestKey?: string;
  nextAction?: string;
  target: 'task' | 'deal' | 'contract' | 'ticket' | 'lead';
  title: string;                 // название записи (по умолч. тема письма)
  contactName: string;           // контактное лицо
  contactEmail: string;          // пусто, если запись без контакта
  withContact?: boolean;         // false — не привязывать и не заводить контакт
  companyName?: string | null;   // юрлицо; пусто/null = не создавать
  amount?: number | null;        // сумма, ₽ (deal/contract)
  number?: string | null;        // № договора (для contract)
  copyAttachments?: boolean;     // перенести вложения письма в запись
  assigneeIds?: number[];        // задача: исполнитель (обязателен по правилам задач)
  dueAt?: string;                // задача: срок (обязателен по правилам задач)
  nextStep?: boolean;            // задача — «следующий шаг»: у переписки отметка «ждёт»
}
/** Заметка команды при переписке: письмом не является и клиенту не уходит. */
export interface MailThreadNote { id: number; authorId: number | null; authorName: string; body: string; createdAt: string; mine: boolean }
/** Собеседник в виде «Люди»: контакт CRM или адрес. */
export interface MailPerson {
  key: string; name: string; email: string; contactId: number | null;
  lastSubject: string; lastPreview: string; lastDate: string; lastDirection: 'in' | 'out';
  unread: number; total: number;
}
/** Открытая задача-«следующий шаг» по письму. */
export interface MailNextStep { messageId: number; recordId: number; title: string; dueAt: string | null; assigneeName: string | null }
export interface MailConvertResult {
  recordId: number;
  objectTypeKey: 'task' | 'deal' | 'contract' | 'ticket' | 'lead';
  title: string;
  contactId: number | null;      // null — запись создана без контакта
  companyId: number | null;
  attachmentsCopied: number;
  created?: boolean;
}

export const mailApi = {
  // account — id подключённого ящика (null/undefined = письма всех ящиков).
  folders: (account?: MailAccountScope) =>
    readMail<MailFolder[]>(`/api/mail/folders${account != null ? `?account=${account}` : ''}`),
  categoryCounts: (account?: MailAccountScope) =>
    readMail<Record<string, number>>(`/api/mail/category-counts${account != null ? `?account=${account}` : ''}`),
  // Скачать вложение письма (blob с авторизацией, как у вложений записей).
  downloadAttachment: async (id: number): Promise<Blob> => {
    const r = await fetch(`/api/mail/attachments/${id}/download`, {
      headers: { Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}` },
    });
    if (!r.ok) throw new Error(t('Не удалось скачать вложение'));
    return r.blob();
  },
  accountStats: () => readMail<MailAccountStats>('/api/mail/account-stats'),
  list: (folder: MailFolderKey, q?: string, account?: MailAccountScope, conditions?: Record<string, string>, signal?: AbortSignal) => {
    const p = new URLSearchParams({ folder });
    if (q) p.set('q', q);
    if (account != null) p.set('account', String(account));
    for (const [k, v] of Object.entries(conditions ?? {})) p.set(k, v);
    return readMail<MailMessage[]>(`/api/mail/messages?${p.toString()}`, signal);
  },
  get: (id: number) => readMail<MailMessageDetail>(`/api/mail/messages/${id}`),
  send: (body: MailSendInput) =>
    req<MailMessage>('/api/mail/send', { method: 'POST', body: JSON.stringify(body) }),
  meeting: (messageId: number) =>
    req<MailMeeting | null>(`/api/mail/messages/${messageId}/meeting`),
  addMeeting: (messageId: number, body: { title?: string; startAt?: string; durationMinutes?: number }) =>
    req<{ id: string }>(`/api/mail/messages/${messageId}/meeting`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  saveDraft: (body: MailSendInput) =>
    req<MailMessageDetail>('/api/mail/drafts', { method: 'POST', body: JSON.stringify(body) }),
  // Файл к черновику письма: сырое тело, как у вложений записи.
  uploadDraftAttachment: async (draftId: number, file: File): Promise<MailAttachment> => {
    const r = await fetch(`/api/mail/drafts/${draftId}/attachments?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
        'Content-Type': 'application/octet-stream',
        'X-File-Type': file.type || 'application/octet-stream',
      },
      body: file,
    });
    if (!r.ok) {
      const msg = await r.json().catch(() => null) as { error?: string } | null;
      throw new Error(msg?.error ?? (r.status === 413 ? t('Файл слишком большой для письма') : t('Не удалось приложить файл')));
    }
    return await r.json() as MailAttachment;
  },
  removeDraftAttachment: (draftId: number, attachmentId: number) =>
    req<{ ok: true }>(`/api/mail/drafts/${draftId}/attachments/${attachmentId}`, { method: 'DELETE' }),
  markRead: (id: number, read: boolean) =>
    req<{ ok: true }>(`/api/mail/messages/${id}/read`, { method: 'POST', body: JSON.stringify({ read }) }),
  star: (id: number, starred: boolean) =>
    req<{ ok: true }>(`/api/mail/messages/${id}/star`, { method: 'POST', body: JSON.stringify({ starred }) }),
  move: (id: number, folder: MailFolderKey) =>
    req<{ ok: true }>(`/api/mail/messages/${id}/move`, { method: 'POST', body: JSON.stringify({ folder }) }),
  remove: (id: number) => req<{ ok: true }>(`/api/mail/messages/${id}`, { method: 'DELETE' }),
  /** Заметки команды в переписке: клиенту не уходят, видны коллегам с этой веткой (#178). */
  threadNotes: (threadKey: string) => req<MailThreadNote[]>(`/api/mail/thread-notes?threadKey=${encodeURIComponent(threadKey)}`),
  addThreadNote: (threadKey: string, body: string) =>
    req<MailThreadNote>('/api/mail/thread-notes', { method: 'POST', body: JSON.stringify({ threadKey, body }) }),
  removeThreadNote: (id: number) => req<{ ok: true }>(`/api/mail/thread-notes/${id}`, { method: 'DELETE' }),
  /** Вид «Люди»: собеседники и вся переписка с одним из них одной лентой (#176). */
  people: () => req<MailPerson[]>('/api/mail/people'),
  personFeed: (key: string) => req<MailMessageDetail[]>(`/api/mail/people/feed?key=${encodeURIComponent(key)}`),
  /** Открытые «следующие шаги» по письмам: отметка «ждёт» в ветке и списке (#177). */
  nextSteps: (messageIds: number[]) =>
    req<MailNextStep[]>('/api/mail/next-steps/lookup', { method: 'POST', body: JSON.stringify({ messageIds }) }),
  convert: (id: number, body: MailConvertInput) =>
    req<MailConvertResult>(`/api/mail/messages/${id}/convert`, { method: 'POST', body: JSON.stringify(body) }),
  settings: () => readMail<MailSettings>('/api/mail/settings'),
  saveSettings: (body: Partial<MailSettingsInput>) =>
    req<MailSettings>('/api/mail/settings', { method: 'PUT', body: JSON.stringify(body) }),
  // --- треды (переписки) ---
  threads: (folder: MailFolderKey, q?: string, account?: MailAccountScope, conditions?: Record<string, string>, signal?: AbortSignal) => {
    const p = new URLSearchParams({ folder });
    if (q) p.set('q', q);
    if (account != null) p.set('account', String(account));
    for (const [k, v] of Object.entries(conditions ?? {})) p.set(k, v);
    return readMail<MailThread[]>(`/api/mail/threads?${p.toString()}`, signal);
  },
  // --- сохранённые фильтры почты ---
  // правила раскладки писем по полкам
  rules: () => req<MailRule[]>('/api/mail/rules'),
  createRule: (body: MailRuleInput & MailRuleApplication) =>
    req<{ rule: { id: number }; moved: number }>('/api/mail/rules', { method: 'POST', body: JSON.stringify(body) }),
  updateRule: (id: number, body: MailRuleInput & MailRuleApplication) =>
    req<{ rule: { id: number }; moved: number }>(`/api/mail/rules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteRule: (id: number) => req<{ ok: true }>(`/api/mail/rules/${id}`, { method: 'DELETE' }),
  // разовый перенос писем на полку, без правила на отправителя
  setCategory: (ids: number[], category: string | null) =>
    req<{ moved: number }>('/api/mail/messages/category', {
      method: 'POST', body: JSON.stringify({ ids, category }),
    }),
  filters: () => readMail<SavedMailFilter[]>('/api/mail/filters'),
  createFilter: (body: { name: string; conditions: MailFilterConditions }) =>
    req<SavedMailFilter>('/api/mail/filters', { method: 'POST', body: JSON.stringify(body) }),
  updateFilter: (id: number, body: { name: string; conditions: MailFilterConditions }) =>
    req<SavedMailFilter>(`/api/mail/filters/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteFilter: (id: number) =>
    req<{ ok: true }>(`/api/mail/filters/${id}`, { method: 'DELETE' }),
  thread: (threadId: string) =>
    readMail<MailMessageDetail[]>(`/api/mail/threads/${encodeURIComponent(threadId)}`),
  // --- массовые действия над письмами ---
  readAllFolder: (folder: MailFolderKey, account?: MailAccountScope) => {
    const p = new URLSearchParams();
    if (account != null) p.set('account', String(account));
    const qs = p.toString();
    return req<{ updated: number }>(`/api/mail/folders/${folder}/read-all${qs ? `?${qs}` : ''}`, { method: 'POST' });
  },
  reclassify: () =>
    req<{ scanned: number; changed: number; bulkDemoted: number }>('/api/mail/reclassify', { method: 'POST' }),
  retrySend: (id: number) =>
    req<{ ok: true }>(`/api/mail/messages/${id}/retry`, { method: 'POST' }),
  /** «Остановить»: письмо из «Исходящих» обратно в «Черновики»; 409 — уже уходит. */
  stopSend: (id: number) =>
    req<{ ok: true }>(`/api/mail/messages/${id}/stop`, { method: 'POST' }),
  batch: (ids: number[], action: MailBatchAction, folder?: MailFolderKey) =>
    req<{ ok: true }>('/api/mail/batch', { method: 'POST', body: JSON.stringify({ ids, action, folder }) }),
  // --- метки/ярлыки ---
  labels: () => readMail<MailLabel[]>('/api/mail/labels'),
  createLabel: (name: string, color: string) =>
    req<MailLabel>('/api/mail/labels', { method: 'POST', body: JSON.stringify({ name, color }) }),
  updateLabel: (id: number, patch: { name?: string; color?: string }) =>
    req<MailLabel>(`/api/mail/labels/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteLabel: (id: number) => req<{ ok: true }>(`/api/mail/labels/${id}`, { method: 'DELETE' }),
  assignLabel: (messageId: number, labelId: number, on: boolean) =>
    req<{ ok: true }>(`/api/mail/messages/${messageId}/label`, { method: 'POST', body: JSON.stringify({ labelId, on }) }),
  // --- автодополнение адресов получателей ---
  suggestContacts: (q: string) =>
    req<MailContactSuggestion[]>(`/api/mail/contacts?q=${encodeURIComponent(q)}`),
  contactsByAddress: (email: string) =>
    req<{ contacts: { id: number; name: string }[]; canCreate: boolean }>(`/api/mail/contact-by-address?email=${encodeURIComponent(email)}`),
  contactFromAddress: (body: { email: string; name: string }) =>
    req<{ contacts: { id: number; name: string }[]; created: boolean }>('/api/mail/contact-from-address', { method:'POST',body:JSON.stringify(body) }),
  // --- внешние адреса сотрудников (отправка через свой SMTP) ---
  externalAccounts: () => req<MailExternalAccount[]>('/api/mail/external-accounts'),
  createExternalAccount: (body: MailExternalAccountInput) =>
    req<MailExternalAccount>('/api/mail/external-accounts', { method: 'POST', body: JSON.stringify(body) }),
  updateExternalAccount: (id: number, body: MailExternalAccountInput) =>
    req<MailExternalAccount>(`/api/mail/external-accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteExternalAccount: (id: number) =>
    req<{ ok: true }>(`/api/mail/external-accounts/${id}`, { method: 'DELETE' }),
  testExternalAccount: (body: MailExternalAccountInput & { id?: number }) =>
    req<{ ok: true }>('/api/mail/external-accounts/test', { method: 'POST', body: JSON.stringify(body) }),
  // --- IMAP-ящики сотрудника (приём входящей почты) ---
  imapAccounts: () => req<MailImapAccount[]>('/api/mail/imap-accounts'),
  createImapAccount: (body: MailImapAccountInput) =>
    req<MailImapAccount>('/api/mail/imap-accounts', { method: 'POST', body: JSON.stringify(body) }),
  updateImapAccount: (id: number, body: MailImapAccountInput) =>
    req<MailImapAccount>(`/api/mail/imap-accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteImapAccount: (id: number) =>
    req<{ ok: true }>(`/api/mail/imap-accounts/${id}`, { method: 'DELETE' }),
  testImapAccount: (body: MailImapAccountInput & { id?: number }) =>
    req<{ ok: true }>('/api/mail/imap-accounts/test', { method: 'POST', body: JSON.stringify(body) }),
  syncImapAccount: (id: number) =>
    req<{ ok: true; inserted: number }>(`/api/mail/imap-accounts/${id}/sync`, { method: 'POST' }),
  // --- единый «Почтовый ящик» (приём IMAP + отправка SMTP) ---
  mailboxes: () => readMail<MailMailbox[]>('/api/mail/mailboxes'),
  /** «Рабочий ящик»: переписка с клиентами видна команде в карточке контрагента. */
  setTeamFeed: (id: number, teamFeed: boolean) =>
    req<{ id: number; teamFeed: boolean }>(`/api/mail/imap-accounts/${id}/team-feed`, { method: 'PUT', body: JSON.stringify({ teamFeed }) }),
  mailboxFolders: (id: number) => req<{ path: string; role: string | null }[]>(`/api/mail/mailboxes/${id}/folders`),
  createMailbox: (body: MailMailboxInput) =>
    req<MailMailbox>('/api/mail/mailboxes', { method: 'POST', body: JSON.stringify(body) }),
  updateMailbox: (id: number, body: MailMailboxInput) =>
    req<MailMailbox>(`/api/mail/mailboxes/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteMailbox: (id: number) =>
    req<{ ok: true }>(`/api/mail/mailboxes/${id}`, { method: 'DELETE' }),
  testMailbox: (body: MailMailboxInput & { id?: number }) =>
    req<{ ok: true }>('/api/mail/mailboxes/test', { method: 'POST', body: JSON.stringify(body) }),
  syncMailbox: (id: number) =>
    req<{ ok: true; inserted: number }>(`/api/mail/mailboxes/${id}/sync`, { method: 'POST' }),
  // Проверить все свои ящики сейчас (забрать новые письма с сервера).
  check: () =>
    req<{ inserted: number; checked: number; errors: string[] }>('/api/mail/check', { method: 'POST' }, {
      timeoutMs: 90_000,
      timeoutMessage: t('Проверка новых писем ещё не завершилась. Загруженные письма доступны; повторите проверку позже.'),
    }),
  // --- OAuth-подключение ящика (окно входа провайдера) ---
  oauthProviders: () => req<Record<string, boolean>>('/api/mail/oauth/providers'),
  oauthStart: (provider: string) =>
    req<{ url: string }>(`/api/mail/oauth/${encodeURIComponent(provider)}/start`, { method: 'POST' })
};
