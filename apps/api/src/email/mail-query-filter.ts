// Условия почтового фильтра: разбор параметров запроса и SQL-предикаты.
//
// Фильтр применяется НА СЕРВЕРЕ. Список отдаёт только последние 100 переписок,
// поэтому отбор «письма от Иванова за год» в браузере искал бы совпадения лишь
// внутри этой сотни и молча соврал бы.
//
// Границы периода приходят АБСОЛЮТНЫМИ МОМЕНТАМИ (ISO с зоной), а не датами:
// «сегодня» у человека в Москве начинается в 21:00 UTC предыдущих суток, и
// сравнение с полуночью по Гринвичу теряло бы письма первых часов суток.
//
// Условия бывают двух видов:
//  * по письму  (отправитель, тема, период) — выбирают конкретные письма;
//  * признаки   (непрочитанное, вложение, звезда, метка) — тоже свойства письма,
//    но в списке переписок проверяются по ветке целиком: «есть ли в ветке хоть
//    одно непрочитанное».

const MAX_TERM = 200;
const CATEGORIES: readonly string[] = ['clients', 'social', 'newsletter', 'service', 'personal'];
// Виртуальная полка «Клиенты» сверяется со справочником при чтении: новый
// контакт сразу поднимает и старые письма, без переукладки и фонового бэкфилла.
// Любой доступный контакт, независимо от коммерческой группы (#185).
// Входящие — по отправителю, исходящие — по адресатам. Только точный адрес.
// Явный выбор полки (в том числе правилом пользователя) сильнее этой эвристики.
// account_id входит в ключ, а обычный RLS продолжает ограничивать справочник.
//
// Было (аудит почты 16.10.2026, M10): набор адресов всех клиентов строился на
// каждый запрос — ~146–192 мс, в listThreads дважды. Потом (0142) — две
// точечные проверки на письмо по индексам выражений над records.data.
//
// Было (жучок №111): под RLS (роль приложения avateam_app) индекс по выражению
// с lower/btrim/->> не используется — эти функции не leakproof, и PostgreSQL не
// вправе вычислять их до политики доступа. Каждая проверка перебирала все
// 58 тыс. карточек аккаунта: «Входящие» и счётчики полок — по 30 с (план с
// боевого 18.10.2026); замер 0142 делался суперпользователем, которому RLS не
// мешает. Стало: адреса уже нормализованы в mail_contact_addresses (0150,
// держит триггер), сравнение столбца с параметром идёт через texteq — leakproof,
// и индекс (account_id, email) работает под RLS. Удаление и права проверяются
// по самой карточке — одна строка по первичному ключу.
// OFFSET 0 по-прежнему держит проверку точечной, без хеша по всем адресам.
export function buildClientCorrespondenceSql(existsForAddress: (addressSql: string) => string): string {
  return `(NOT (m.category_manual AND m.category IS NOT NULL) AND (
    (m.direction='in' AND ${existsForAddress('m.from_email')}) OR
    (m.direction='out' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(
        COALESCE(m.to_addrs,'[]'::jsonb) || COALESCE(m.cc_addrs,'[]'::jsonb) || COALESCE(m.bcc_addrs,'[]'::jsonb)
      ) recipient WHERE ${existsForAddress("recipient->>'email'")}
    ))
  ))`;
}
// Предикат для SQL-диагностики и чистых фильтров. HTTP-модель всегда передаёт
// вариант с правами конкретного сотрудника из contact-visibility.ts.
export const CLIENT_SENDER_SQL = buildClientCorrespondenceSql(addressSql => `EXISTS (
    SELECT 1 FROM mail_contact_addresses ca
      JOIN records r ON r.id = ca.record_id
     WHERE ca.account_id = m.account_id
       AND ca.email = lower(btrim(${addressSql}))
       AND r.deleted_at IS NULL
    OFFSET 0)`);
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Условия отбора. Пустое поле — условие не задано. */
export interface MailQueryFilter {
  from: string;             // отправитель: подстрока имени или адреса
  subject: string;          // тема: подстрока
  after: string | null;     // момент начала периода (ISO с зоной), включительно
  before: string | null;    // момент конца периода (ISO с зоной), исключительно
  unreadOnly: boolean;
  /** Только реальные переписки: без полок рассылок/уведомлений/соцсетей. */
  realOnly: boolean;
  withAttachments: boolean;
  starredOnly: boolean;
  labelId: number | null;
  /** Полка письма; clients вычисляется по справочнику, остальные хранятся в category. */
  category: string | null;
}

export const EMPTY_FILTER: MailQueryFilter = {
  from: '', subject: '', after: null, before: null,
  unreadOnly: false, realOnly: false, withAttachments: false, starredOnly: false, labelId: null, category: null,
};

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, MAX_TERM) : '';
}

function bool(v: unknown): boolean {
  return v === '1' || v === 'true' || v === true;
}

/**
 * Момент времени в виде ISO со смещением; всё остальное — null.
 *
 * Календарную дату проверяем отдельно: `new Date` несуществующее «31 февраля»
 * не отвергает, а молча переносит на 3 марта — фильтр отобрал бы не тот период.
 */
function instant(v: unknown): string | null {
  const s = str(v);
  if (!ISO_INSTANT.test(s)) return null;

  const [year, month, day] = s.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day || month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;

  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function posInt(v: unknown): number | null {
  const n = Number(str(v));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Разобрать условия из query-параметров. Ничему из запроса не доверяем. */
export function parseMailFilter(query: Record<string, unknown>): MailQueryFilter {
  return {
    from: str(query.from),
    subject: str(query.subject),
    after: instant(query.after),
    before: instant(query.before),
    unreadOnly: bool(query.unread),
    realOnly: bool(query.real),
    withAttachments: bool(query.attachments),
    starredOnly: bool(query.starred),
    labelId: posInt(query.label),
    category: CATEGORIES.includes(str(query.category)) ? str(query.category) : null,
  };
}

export function isEmptyFilter(f: Readonly<MailQueryFilter>): boolean {
  return !f.from && !f.subject && !f.after && !f.before
    && !f.unreadOnly && !f.realOnly && !f.withAttachments && !f.starredOnly && f.labelId == null && !f.category;
}

/** Экранировать спецсимволы ILIKE, чтобы «100%» искалось буквально. */
function likeTerm(term: string): string {
  return `%${term.replace(/([\\%_])/g, '\\$1')}%`;
}

/**
 * Предикаты по содержимому письма (отправитель, тема, период).
 * Работают по колонкам таблицы email_messages с алиасом `m`.
 */
export function messageConds(params: unknown[], f: Readonly<MailQueryFilter>): string[] {
  const conds: string[] = [];

  if (f.from) {
    params.push(likeTerm(f.from));
    const i = params.length;
    conds.push(`(m.from_email ILIKE $${i} OR m.from_name ILIKE $${i})`);
  }

  if (f.subject) {
    params.push(likeTerm(f.subject));
    conds.push(`m.subject ILIKE $${params.length}`);
  }

  if (f.after) {
    params.push(f.after);
    conds.push(`COALESCE(m.sent_at, m.created_at) >= $${params.length}::timestamptz`);
  }

  // Верхняя граница исключительная: клиент присылает начало следующих суток,
  // поэтому последний день периода входит целиком.
  if (f.before) {
    params.push(f.before);
    conds.push(`COALESCE(m.sent_at, m.created_at) < $${params.length}::timestamptz`);
  }

  return conds;
}

/** Предикаты-признаки письма (непрочитанное, вложение, звезда, метка). */
export function flagConds(params: unknown[], f: Readonly<MailQueryFilter>, clientSql = CLIENT_SENDER_SQL): string[] {
  const conds: string[] = [];

  if (f.unreadOnly) conds.push('NOT m.is_read');
  // Письмо клиента — реальная переписка даже при прежней классификации как
  // рассылка/уведомление; клиентская полка имеет высший приоритет.
  if (f.realOnly) conds.push(`(m.category IS NULL OR m.category = 'personal' OR ${clientSql})`);
  if (f.starredOnly) conds.push('m.is_starred');
  if (f.withAttachments) {
    // Встроенные картинки (логотип в подписи) вложением не считаем: у них есть
    // content_id, и приходят они телом письма, а не отдельным файлом. Иначе
    // фильтр показывал переписку, где «вложение» — эмодзи из Outlook.
    conds.push('EXISTS (SELECT 1 FROM email_attachments a WHERE a.message_id = m.id AND a.content_id IS NULL)');
  }
  if (f.category) {
    if (f.category === 'clients') {
      conds.push(clientSql);
    } else {
      params.push(f.category);
      conds.push(`m.category = $${params.length} AND NOT ${clientSql}`);
    }
  }
  if (f.labelId != null) {
    params.push(f.labelId);
    conds.push(
      `EXISTS (SELECT 1 FROM email_message_labels eml
                WHERE eml.message_id = m.id AND eml.label_id = $${params.length})`
    );
  }

  return conds;
}

/**
 * Условие HAVING для выборки ВЕТОК: ветка подходит, если хотя бы одно её письмо
 * отвечает условиям по содержимому, и по каждому признаку есть хотя бы одно
 * письмо с этим признаком («в переписке есть непрочитанное»).
 */
export function threadHavingSql(params: unknown[], f: Readonly<MailQueryFilter>, clientSql = CLIENT_SENDER_SQL): string {
  const parts: string[] = [];

  const msg = messageConds(params, f);
  if (msg.length) parts.push(`bool_or(${msg.join(' AND ')})`);

  for (const flag of flagConds(params, f, clientSql)) parts.push(`bool_or(${flag})`);
  // Ветка, в которой есть хотя бы одно письмо клиента, целиком принадлежит
  // приоритетной полке, пока человек явно не выбрал другую полку для письма.
  if (f.category && f.category !== 'clients') {
    params.push(f.category);
    parts.push(`(NOT bool_or(${clientSql}) OR bool_or(m.category_manual AND m.category = $${params.length}))`);
  }

  return parts.join(' AND ');
}

/** Условие WHERE для плоского списка писем: все условия — на одном письме. */
export function messageWhereSql(params: unknown[], f: Readonly<MailQueryFilter>, clientSql = CLIENT_SENDER_SQL): string {
  return [...messageConds(params, f), ...flagConds(params, f, clientSql)].join(' AND ');
}

/**
 * Курсор «Показать ещё» из запроса: cursorPinned=1|0 (закреплена ли звездой
 * последняя строка), cursorAt=ISO-момент, cursorKey=ключ последней строки.
 * Неполный или кривой курсор — первая страница, а не ошибка базы: значения
 * приходят от клиента. Прежний cursorClient (порядок «клиенты первыми») тоже
 * даёт первую страницу: он указывал на место в другом порядке.
 * Имена не before/after: те уже заняты периодом фильтра.
 */
const CURSOR_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export function parseListCursor(
  query: Record<string, unknown>, keyKind: 'thread' | 'message'
): { pinned: boolean; at: string; key: string } | null {
  const at = typeof query.cursorAt === 'string' ? query.cursorAt : '';
  const key = typeof query.cursorKey === 'string' ? query.cursorKey : '';
  const pinned = query.cursorPinned;
  if (!CURSOR_AT_RE.test(at) || Number.isNaN(Date.parse(at))) return null;
  if (pinned !== '1' && pinned !== '0') return null;
  if (!key || key.length > 600) return null;
  if (keyKind === 'message' && !/^\d{1,18}$/.test(key)) return null;
  return { pinned: pinned === '1', at, key };
}
