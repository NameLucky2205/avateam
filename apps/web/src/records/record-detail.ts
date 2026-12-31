// Утилиты и типы карточки записи «уровня Planfix».
// Держим вне .vue-компонента, чтобы файл оставался сфокусированным (high cohesion).

import type { ActionPayload, FieldRow, RecordAction, RecordFull } from '../api';
import { describeChecklistChange } from './checklist-diff';
import { decimalOrNull, formatDecimalPlain, formatReturnReason, isTaskReturnReason, numberFieldBounds, numberFieldError } from '@avateam/shared';
import { formatMoney, getLocale, i18n, intlLocale, t } from '@/i18n';

export type { ActionPayload, RecordAction };

/**
 * Кто написал входящее сообщение.
 *
 * У сообщения клиента из мессенджера или письма автора-сотрудника нет, и лента
 * подписывала клиента «Система» — переписка читалась как разговор с самим
 * собой. Отправитель лежит в payload.from: имя, иначе почта, телефон, ник.
 */
export function inboundSenderName(a: RecordAction): string | null {
  if (a.direction !== 'in') return null;
  const from = a.payload?.from;
  if (!from || typeof from !== 'object' || Array.isArray(from)) return null;
  const sender = from as Record<string, unknown>;
  for (const key of ['name', 'email', 'phone', 'handle'] as const) {
    const value = typeof sender[key] === 'string' ? (sender[key] as string).trim() : '';
    if (value) return key === 'handle' ? `@${value.replace(/^@/, '')}` : value;
  }
  return null;
}

/** Маленький набор быстрых реакций для кнопки «добавить реакцию». */
export const QUICK_REACTIONS: readonly string[] = ['👍', '❤️', '🎉', '✅', '👀'];

/** Пара «эмодзи + участники» для рендера реакций под действием. */
export interface ReactionEntry {
  emoji: string;
  users: number[];
}

/** Список реакций действия (стабильный порядок ключей payload.reactions). */
export function reactionsOf(a: RecordAction): ReactionEntry[] {
  const raw = a.payload?.reactions;
  if (!raw || typeof raw !== 'object') return [];
  const out: ReactionEntry[] = [];
  for (const [emoji, users] of Object.entries(raw)) {
    if (Array.isArray(users) && users.length) {
      out.push({ emoji, users: users.filter((x): x is number => typeof x === 'number') });
    }
  }
  return out;
}

/** Сегмент текста для подсветки @упоминаний: обычный текст либо упоминание. */
export interface TextSegment {
  text: string;
  mention: boolean;
  /** Логин упоминания — остаётся в подсказке, когда показываем имя. */
  login?: string;
}

// @login: тот же набор символов, что и в бэкенде (см. records.ts parseMentionLogins).
const MENTION_SPLIT_RE = /(@[A-Za-z0-9_.-]+)/g;

/**
 * Разбивает текст на сегменты, помечая @упоминания. Используется для подсветки
 * без v-html (XSS-безопасно — рендерим через интерполяцию по сегментам).
 */
export function mentionSegments(
  text: string | null | undefined,
  /**
   * Логин → имя. Упоминание писалось логином и таким же оставалось в ленте:
   * «@dev-bot проанализируй» — понятно тому, кто помнит логины, и загадка для
   * остальных. Показываем имя, логин остаётся в подсказке.
   */
  names?: ReadonlyMap<string, string>,
): TextSegment[] {
  if (!text) return [];
  return text
    .split(MENTION_SPLIT_RE)
    .filter((part) => part !== '')
    .map((part) => {
      const mention = /^@[A-Za-z0-9_.-]+$/.test(part);
      if (!mention) return { text: part, mention: false };
      const login = part.slice(1).toLowerCase();
      const name = names?.get(login);
      return { text: name ? `@${name}` : part, mention: true, login: part.slice(1) };
    });
}

// Разметка: тег целиком (с учётом «>» внутри кавычек атрибута) или текст
// между тегами. Без учёта кавычек тег «<a href="x>@admin">» резался бы по «>»
// в адресе, и замена попала бы внутрь атрибута.
const HTML_TAG_SPLIT_RE = /(<(?:[^>"']|"[^"]*"|'[^']*')*>)/;
const LOGIN_MENTION_RE = /@([A-Za-z0-9_.-]+)/g;

/**
 * Упоминания в оформленном комментарии — именами, как и в простом тексте.
 *
 * Редактор хранит упоминание логином («@admin»): так его разбирает сервер.
 * Простой текст ленты логин уже заменял именем, а оформленный показывался как
 * есть — и «@admin» превращался в «@Иван Петров» только после правки, когда
 * комментарий терял оформление (жучки №116 п. 2, №173). Меняем только текст
 * между тегами (атрибуты и адреса ссылок не трогаем); логин неизвестен —
 * оставляем как есть.
 */
export function withMentionNames(html: string, names?: ReadonlyMap<string, string>): string {
  if (!names?.size) return html;
  return html
    .split(HTML_TAG_SPLIT_RE)
    .map((part) => (part.startsWith('<') ? part : part.replace(LOGIN_MENTION_RE, (whole, login: string) => {
      const name = names.get(login.toLowerCase());
      return name ? `@${escapeHtmlText(name)}` : whole;
    })))
    .join('');
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Полная запись с лентой действий. */
// Форма записи в карточке = полная запись бэкенда (RecordFull) + лента с пагинацией.
export type FullRecord = RecordFull & {
  actions: RecordAction[];
  actionsMeta?: { total: number; loaded: number; hasMore: boolean; oldestId: number | null };
};

export interface ChannelMeta {
  label: string;
  color: string;
}

const CHANNELS: Readonly<Record<string, ChannelMeta>> = {
  email: { label: 'Email', color: '#1f86c7' },
  telegram: { label: 'Telegram', color: '#2aabee' },
  whatsapp: { label: 'WhatsApp', color: '#25d366' },
  max: { label: 'MAX', color: '#7c3aed' },
  phone: { label: i18n('Телефон'), color: '#64748b' },
};

const FALLBACK_CHANNEL_COLOR = '#94a3b8';

export function channelMeta(channel: string): ChannelMeta {
  const found = CHANNELS[channel];
  return found ? { ...found, label: t(found.label) } : { label: channel, color: FALLBACK_CHANNEL_COLOR };
}

/** Бейдж ИИ / сценарий по payload.by (тот же контракт, что actionMark в RecordsView). */
export interface ActionMark {
  label: string;
  cls: string;
}

export function actionMark(a: RecordAction): ActionMark | null {
  const by = (a.payload as { by?: unknown } | null)?.by;
  if (by === 'ai') return { label: t('ИИ'), cls: 'bg-[oklch(0.55_0.16_295)] text-white border-transparent' };
  if (by === 'scenario') return { label: t('сценарий'), cls: 'bg-[oklch(0.6_0.1_175)] text-white border-transparent' };
  return null;
}

/**
 * Действие перенесено из другой записи при объединении — номер источника.
 *
 * Без пометки (GitLab #99) статусы и «запись зарегистрирована» источника
 * стояли в ленте цели как её собственные, и история выглядела двойной.
 */
export function mergedFromId(a: RecordAction): number | null {
  const from = (a.payload as { mergedFrom?: unknown } | null)?.mergedFrom;
  return typeof from === 'number' && Number.isSafeInteger(from) && from > 0 ? from : null;
}

/**
 * Служебные действия ленты: у них нет тела, только сам факт.
 *
 * Показываем их одной серой строкой. Раньше сюда попадала только смена статуса,
 * а `system` и `field_change` уходили в ветку с аватаром — и лента рисовала
 * пустые карточки: имя, время и ничего между ними. По такой истории нельзя было
 * понять ни что произошло, ни кто это сделал.
 */
export function isSystemAction(a: RecordAction): boolean {
  return a.type === 'status_change' || a.type === 'status_changed'
    || a.type === 'system' || a.type === 'field_change';
}

/**
 * Отметка «присоединил запись #…» — след объединения в ленте цели.
 *
 * Она служебная и жила только в «Все действия», а лента открывается на
 * «Комментариях»: переехавший из дубля комментарий был виден, а откуда он
 * взялся — нет (GitLab #90). Такие отметки показываем и в «Комментариях».
 */
export function isMergeNote(a: RecordAction): boolean {
  return a.type === 'system' && (a.payload as { kind?: unknown } | null)?.kind === 'merge';
}

/** Как назвать статус и поле по-человечески (берётся из меты типа записи). */
export interface SystemActionNaming {
  status: (id: number | null, key: string | null) => string | null;
  field: (key: string) => string;
}

interface FieldChange { key?: unknown; label?: unknown; old?: unknown; new?: unknown; note?: unknown }

/** Приоритет хранится числом: в ленте нужна подпись, а не «1». */
const PRIORITY_NAMES: Record<number, string> = { 1: i18n('Высокий'), 2: i18n('Средний'), 3: i18n('Низкий') };
const MAX_VALUE_LEN = 40;

/** Значение поля для ленты; сложные значения (объекты, длинный текст) не показываем. */
function valueText(key: string, value: unknown): string | null {
  if (value == null || value === '') return '—';
  if (key === 'priority' && typeof value === 'number') {
    const label = PRIORITY_NAMES[value];
    return label ? t(label) : String(value);
  }
  if (typeof value === 'boolean') return value ? t('да') : t('нет');
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const iso = /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) ? new Date(value) : null;
    if (iso && !Number.isNaN(iso.getTime())) return iso.toLocaleDateString(intlLocale());
    return value.length > MAX_VALUE_LEN ? null : value;
  }
  return null;
}

/** Служебное поле метамодели: в ленте его имя человеку ничего не говорит. */
const isInternalKey = (key: string): boolean => key.startsWith('_');

/**
 * Встроенные колонки записи. В `fields` типа их нет — они живут в самой таблице,
 * поэтому без этой таблички лента показывала бы «изменил поля: dueAt, tags».
 */
const BUILTIN_FIELD_NAMES: Record<string, string> = {
  title: i18n('Название'),
  tags: i18n('Метки'),
  priority: i18n('Приоритет'),
  dueAt: i18n('Срок'),
  startAt: i18n('Старт'),
  reminderAt: i18n('Напоминание'),
  recurrence: i18n('Повтор'),
  teamId: i18n('Команда'),
  projectId: i18n('Проект'),
  parentId: i18n('Родитель'),
  counterpartyId: i18n('Контрагент'),
  assignees: i18n('Исполнители'),
  checklist: i18n('Чек-лист'),
};

function statusText(p: Record<string, unknown>, naming: SystemActionNaming): string {
  const from = naming.status(numOrNull(p.from), strOrNull(p.fromKey));
  const to = naming.status(numOrNull(p.to), strOrNull(p.toKey));
  const base = from && to
    ? t('сменил статус: {v0} → {v1}', { v0: from, v1: to })
    : to
      ? t('перевёл в «{v0}»', { v0: to })
      : from
        ? t('сменил статус с «{v0}»', { v0: from })
        : t('сменил статус');
  const rawReason = strOrNull(p.returnReason);
  if (rawReason && isTaskReturnReason(rawReason)) {
    return `${base} — ${formatReturnReason(rawReason, strOrNull(p.returnNote))}`;
  }
  return base;
}

function fieldsText(p: Record<string, unknown>, naming: SystemActionNaming): string {
  const changes = Array.isArray(p.changes) ? (p.changes as FieldChange[]) : [];
  const keys = changes.map((c) => strOrNull(c.key) ?? strOrNull(c.label)).filter((k): k is string => !!k);
  if (!keys.length) return t('изменил поля');

  const visible = keys.filter((k) => !isInternalKey(k));
  const hidden = keys.length - visible.length;
  if (!visible.length) return t('изменил служебные поля ({v0})', { v0: hidden });

  /*
   * Имя поля: встроенное, из метамодели, иначе подпись, которую сервер
   * положил в само изменение. Быстрая карточка задачи метамодели не знает, и
   * лента показывала служебный ключ «polzovateli» вместо «Пользователи»
   * (жучок №116, п. 1) — хотя подпись лежит в payload с момента записи.
   */
  const labelOf = new Map<string, string>();
  for (const c of changes) {
    const key = strOrNull(c.key);
    const label = strOrNull(c.label);
    if (key && label && label !== key) labelOf.set(key, label);
  }
  const nameOf = (k: string): string => {
    if (BUILTIN_FIELD_NAMES[k]) return t(BUILTIN_FIELD_NAMES[k]);
    const fromMeta = naming.field(k);
    return fromMeta !== k ? fromMeta : labelOf.get(k) ?? k;
  };
  // Одно поле — с значениями: «Приоритет: — → Высокий» (жучок №103: лента
  // показывала «field_change» без подробностей).
  if (keys.length === 1 && visible.length === 1) {
    const change = changes[0]!;
    const key = visible[0]!;
    // Чек-лист — пунктами: «добавлен пункт «…»», а не массивы (жучок №178).
    if (key === 'checklist') {
      const lines = describeChecklistChange(change.old, change.new);
      if (lines.length) return t('чек-лист: {v0}', { v0: lines.join('; ') });
    }
    const from = valueText(key, change.old);
    const to = valueText(key, change.new);
    // Пояснение источника: «срок взят из спринта …» (№60681).
    const note = strOrNull(change.note);
    if (to != null) {
      return note
        ? t('изменил поле «{v0}»: {v1} → {v2} ({v3})', { v0: nameOf(key), v1: from ?? '…', v2: to, v3: note })
        : t('изменил поле «{v0}»: {v1} → {v2}', { v0: nameOf(key), v1: from ?? '…', v2: to });
    }
  }
  const shown = visible.slice(0, 4).map(nameOf).join(', ');
  const rest = visible.length - Math.min(visible.length, 4) + hidden;
  return rest > 0
    ? t('изменил поля: {v0} и ещё {v1}', { v0: shown, v1: rest })
    : t('изменил поля: {v0}', { v0: shown });
}

const SYSTEM_KINDS: Record<string, string> = {
  column_move: i18n('перенёс карточку на доске'),
  board_add: i18n('добавил карточку на доску'),
  board_remove: i18n('убрал карточку с доски'),
};

/**
 * Строка ленты для служебного действия: что именно произошло.
 *
 * `text` с бэка (если он есть) главнее — там уже человеческая формулировка.
 */
export function systemActionText(a: RecordAction, naming: SystemActionNaming): string {
  if (a.text?.trim()) return a.text.trim();
  const p = (a.payload ?? {}) as Record<string, unknown>;
  if (a.type === 'status_change' || a.type === 'status_changed') return statusText(p, naming);
  if (a.type === 'field_change') return fieldsText(p, naming);
  const kind = strOrNull(p.kind);
  const kindLabel = kind ? SYSTEM_KINDS[kind] : null;
  return (kindLabel ? t(kindLabel) : null) || t('служебное действие');
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** Email-действия ленты (входящие/исходящие письма на адрес записи). */
export function isEmailAction(a: RecordAction): boolean {
  return a.type === 'email' || a.channel === 'email';
}

/** Разобранная «шапка» email-действия из payload (тема + отправитель). */
export interface EmailActionMeta {
  subject: string | null;
  fromLabel: string | null;
}

/**
 * Достаёт тему и отправителя из payload email-действия.
 * payload бэкенда: `{ subject: string | null, from: { name?, email?, ... } }`.
 */
export function emailActionMeta(a: RecordAction): EmailActionMeta {
  const payload = a.payload;
  const subjectRaw = (payload as { subject?: unknown } | null)?.subject;
  const subject = typeof subjectRaw === 'string' && subjectRaw.trim() ? subjectRaw.trim() : null;

  const from = (payload as { from?: unknown } | null)?.from;
  let fromLabel: string | null = null;
  if (from && typeof from === 'object') {
    const name = (from as { name?: unknown }).name;
    const email = (from as { email?: unknown }).email;
    const nameStr = typeof name === 'string' && name.trim() ? name.trim() : null;
    const emailStr = typeof email === 'string' && email.trim() ? email.trim() : null;
    if (nameStr && emailStr) fromLabel = `${nameStr} <${emailStr}>`;
    else fromLabel = nameStr ?? emailStr;
  }
  return { subject, fromLabel };
}

/**
 * Текст письма для ленты: без ведущей пустоты и без простыней пустых строк.
 *
 * HTML-письма сохраняются сырым текстом с отступами разметки: одно письмо
 * занимало в ленте 3936 px, из них 338 первых символов — пробелы и переводы
 * строк, и начало каждого письма выглядело пустым. Схлопываем отступы так же,
 * как их схлопывает сниппет в списке «Каналы».
 */
export function mailBodyForFeed(text: string | null): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    // пробелы в начале строк — остатки отступов разметки
    .replace(/^[ \t]+/gm, '')
    // три и больше пустых строк подряд читаются как одна
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Комментарии — для фильтра «Все | Комментарии». */
export function isComment(a: RecordAction): boolean {
  return a.type === 'comment';
}

/** Закреплённый комментарий (поле приходит с бэка). */
export function isPinned(a: RecordAction): boolean {
  return a.isPinned === true;
}

/** Скрытый/внутренний комментарий (не виден внешним ролям — фильтрация на будущее). */
export function isHidden(a: RecordAction): boolean {
  return a.isHidden === true;
}

/** Мягко удалённый комментарий (text=null, показываем плейсхолдер). */
export function isDeleted(a: RecordAction): boolean {
  return a.isDeleted === true;
}

/** Был отредактирован (показываем «(изменено)»). */
export function isEdited(a: RecordAction): boolean {
  return !!a.editedAt;
}

/** Ответ в треде — есть ссылка на родителя. */
export function isReply(a: RecordAction): boolean {
  return a.parentActionId != null;
}

/** Id упомянутых пользователей из payload.mentions (защитно). */
export function mentionsOf(a: RecordAction): number[] {
  const raw = a.payload?.mentions;
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is number => typeof x === 'number');
}

/**
 * Роли владельца/администратора аккаунта. Им разрешены правка/удаление/закрепление
 * любого комментария; автору — только своих.
 */
const PRIVILEGED_ROLES: ReadonlySet<string> = new Set(['owner', 'admin']);

/** Текущий пользователь ленты (минимум — id и роль; из стора auth). */
export interface FeedViewer {
  id: number;
  role: string;
}

/** Управлять комментарием (удаление/закрепление — модерация): автор ИЛИ owner/admin. */
export function canManageComment(a: RecordAction, viewer: FeedViewer | null): boolean {
  if (!viewer) return false;
  if (PRIVILEGED_ROLES.has(viewer.role)) return true;
  return a.authorId != null && a.authorId === viewer.id;
}

/**
 * Редактировать ТЕКСТ комментария может ТОЛЬКО его автор — даже owner/admin не
 * правит чужие слова (это подмена авторства). Модерация админа — удаление, не правка.
 */
export function canEditComment(a: RecordAction, viewer: FeedViewer | null): boolean {
  if (!viewer) return false;
  return a.authorId != null && a.authorId === viewer.id;
}

/** Пользователь для @автодополнения (login приходит с /api/users; в api.ts не типизирован). */
export interface MentionUser {
  id: number;
  name: string;
  login: string;
}

/**
 * Разбивает ленту комментариев на верхний уровень + ответы по parentActionId.
 * Верхний уровень — по времени (как приходят, сортировка по id с бэка);
 * ответы группируются под родителем в том же порядке.
 */
export interface CommentThread {
  root: RecordAction;
  replies: RecordAction[];
}

/**
 * Комментарии, которые стоит показывать в ленте.
 *
 * Удалённый комментарий оставался плашкой «Комментарий удалён», считался в
 * «Комментарии · N» и в быстрой карточке выглядел как «Без текста» (жучки №116
 * п. 6, №189). Плашку оставляем только там, где на удалённое уже ответили:
 * без неё ответ повис бы без контекста.
 */
export function visibleComments(comments: readonly RecordAction[]): RecordAction[] {
  const answered = new Set<number>();
  for (const c of comments) {
    if (c.parentActionId != null && !isDeleted(c)) answered.add(c.parentActionId);
  }
  return comments.filter((c) => !isDeleted(c) || answered.has(c.id));
}

/** Сколько живых (не удалённых) комментариев — цифра на вкладке. */
export function liveCommentCount(comments: readonly RecordAction[]): number {
  return comments.filter((c) => !isDeleted(c)).length;
}

export function buildThreads(comments: readonly RecordAction[]): CommentThread[] {
  const repliesByParent = new Map<number, RecordAction[]>();
  const roots: RecordAction[] = [];
  const ids = new Set(comments.map((c) => c.id));
  for (const c of comments) {
    const parent = c.parentActionId;
    // Ответ считаем вложенным, только если родитель присутствует в наборе;
    // «осиротевшие» ответы показываем как верхний уровень (не теряем).
    if (parent != null && ids.has(parent)) {
      const list = repliesByParent.get(parent) ?? [];
      list.push(c);
      repliesByParent.set(parent, list);
    } else {
      roots.push(c);
    }
  }
  return roots.map((root) => ({ root, replies: repliesByParent.get(root.id) ?? [] }));
}

/** Инициалы из «Имя Фамилия» (или одного слова) — для Avatar. */
export function initials(name: string | null | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return (parts[0]!.slice(0, 2)).toUpperCase();
  return ((parts[0]![0] ?? '') + (parts[1]![0] ?? '')).toUpperCase();
}

const DATE_FMT: Intl.DateTimeFormatOptions = {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
};

export function formatDateTime(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString(intlLocale(), DATE_FMT);
}

export function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(intlLocale());
}

const DATE_INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_DATE_INPUT_YEAR = 1900;
const MAX_DATE_INPUT_YEAR = 2100;

/**
 * Проверяет, что значение <input type="date"> — полная календарная дата YYYY-MM-DD
 * в разумном диапазоне лет (1900–2100). При ручном вводе года Chrome шлёт change
 * с промежуточными значениями «0002-12-31» / «0026-12-31» — их нельзя сохранять (GitLab #100).
 */
export function isValidDateInput(v: string): boolean {
  const m = DATE_INPUT_RE.exec(v.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < MIN_DATE_INPUT_YEAR || year > MAX_DATE_INPUT_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * ISO → значение <input type="date"> (yyyy-MM-dd). День без времени отдаём как
 * есть: new Date('2026-10-10') — это полночь UTC, и западнее Гринвича поле
 * показало бы 9 октября.
 */
export function toDateInput(iso: string | null): string {
  if (!iso) return '';
  if (DATE_INPUT_RE.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Значение <input type="date"> → ISO (полдень UTC, для полей типа datetime). */
export function dateInputToIso(v: string): string | null {
  if (!v) return null;
  const [y, m, d] = v.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1, 12)).toISOString();
}

/**
 * Значение <input type="date"> для срока/старта без времени (dueAt / startAt).
 * Отправляем голую дату YYYY-MM-DD, чтобы сервер сохранил 23:59 (срок) или
 * 00:00 (старт) в поясе организации — а не полдень UTC (21:00 Якутска, GitLab #328).
 */
export function dateOnlyInputValue(v: string): string | null {
  const trimmed = v.trim();
  if (!trimmed) return null;
  return isValidDateInput(trimmed) ? trimmed : null;
}

/**
 * Что сохранить в поле-дату из <input type="date">. У type=date — сам день
 * YYYY-MM-DD: момент «полдень UTC» история показывала «31.12.2026, 21:00»
 * (GitLab #101). У datetime — прежний момент, у него время есть по смыслу.
 */
export function dateFieldInputValue(type: string, v: string): string | null {
  if (!v) return null;
  return type === 'date' ? v : dateInputToIso(v);
}

/** ISO → значение <input type="datetime-local"> (yyyy-MM-ddTHH:mm, локальное время). */
export function toDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Значение <input type="datetime-local"> → ISO (трактуем как локальное время). */
export function dateTimeInputToIso(v: string): string | null {
  if (!v) return null;
  // new Date("yyyy-MM-ddTHH:mm") интерпретируется как локальное время — то, что нужно.
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Опции list/multilist-поля из options.values. */
export function fieldOptions(f: FieldRow): string[] {
  const values = (f.options as { values?: unknown } | null)?.values;
  return Array.isArray(values) ? values.filter((x): x is string => typeof x === 'string') : [];
}

/** Отображение значения поля (для read-only мест). */
export function formatFieldValue(f: FieldRow, value: unknown): string {
  if (value == null || value === '') return '—';
  if (f.type === 'checkbox') return value ? t('да') : t('нет');
  if (f.type === 'money') {
    const n = decimalOrNull(value);
    return n === null ? String(value) : formatMoney(n);
  }
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

/**
 * Атрибуты поля ввода числа: текстовое поле с цифровой клавиатурой и
 * подсказкой. Не `type="number"`: браузер молча выкидывал из «1 234,50» пробел
 * и запятую, и в базу уходило 123 450 — в сто раз больше (GitLab #98), а «1e5»
 * принимал как 100 000. Разбирает введённое общее правило (@avateam/shared,
 * decimal.ts), оно же — на сервере и в импорте.
 */
export function numberInputAttrs(f: FieldRow): { placeholder?: string; inputmode: 'decimal' | 'numeric' } {
  const o = (f.options ?? {}) as { placeholder?: unknown };
  const bounds = numberFieldBounds(f.type, f.options);
  const placeholder = typeof o.placeholder === 'string' && o.placeholder
    ? o.placeholder
    : f.type === 'money' ? (getLocale() === 'en' ? '1,234.50' : '1 234,50') : undefined;
  return {
    ...(placeholder ? { placeholder } : {}),
    inputmode: bounds.decimals === 0 ? 'numeric' : 'decimal',
  };
}

/** Значение числового поля для поля ввода: «1 234,5», а не «1234.5». */
export function numberInputValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const n = decimalOrNull(value);
  return n === null ? String(value) : formatDecimalPlain(n);
}

/**
 * Ошибка числового поля до отправки — тем же текстом, что у сервера
 * (field-validate.ts зовёт ту же numberFieldError). Было (жучок №205):
 * отрицательная «Сумма сделки» молча не сохранялась, в поле оставалось
 * «-2000», и человек думал, что сохранил.
 */
export function numberBoundsError(f: FieldRow, value: unknown): string | null {
  return numberFieldError(f, value);
}

/** Приведение введённого значения к типу поля перед сохранением. */
export function coerceFieldValue(f: FieldRow, value: unknown): unknown {
  if (f.type === 'number' || f.type === 'money') {
    if (value == null || (typeof value === 'string' && value.trim() === '')) return null;
    // Неразобранное — как есть: numberBoundsError назовёт ошибку, сервер не получит NaN.
    return decimalOrNull(value) ?? value;
  }
  if (f.type === 'checkbox') return !!value;
  return value;
}
