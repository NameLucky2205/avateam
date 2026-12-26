// Заголовки отписки от рассылки: List-Unsubscribe (RFC 2369) и
// List-Unsubscribe-Post (RFC 8058, отписка одним запросом).
//
// Было: при приёме письма эти заголовки не сохранялись вовсе, а там, где на
// них смотрели, искали ключ `list-unsubscribe` — которого у mailparser нет: все
// List-* он складывает в один ключ `list`, причём из нескольких ссылок
// оставляет одну. ИИ-агент по MCP видел только List-Id, а у многих рассылок он
// пуст; отписаться по заголовку было нечем.
//
// Стало: берём сырую строку заголовка (headerLines) — в ней все адреса как
// прислал отправитель; разобранный `list` — запасной путь.

/** Сколько знаков заголовка храним: несколько адресов с длинными токенами. */
export const LIST_UNSUBSCRIBE_MAX_LEN = 4000;
const LIST_UNSUBSCRIBE_POST_MAX_LEN = 200;
/** Больше адресов в одном заголовке не бывает; остальное — мусор. */
const MAX_TARGETS = 10;

interface HeaderLine { key: string; line: string }

/** То, что нужно от разобранного письма (подмножество ParsedMail из mailparser). */
export interface ListHeaderSource {
  headerLines?: ReadonlyArray<HeaderLine>;
  headers?: ReadonlyMap<string, unknown>;
}

export interface ListUnsubscribeHeaders {
  /** Значение List-Unsubscribe: `<https://…>, <mailto:…>`. */
  unsubscribe: string;
  /** Значение List-Unsubscribe-Post, обычно `List-Unsubscribe=One-Click`. */
  post: string | null;
}

/** Значение сырого заголовка: без имени, переносы строк склеены. */
function rawHeaderValue(lines: ReadonlyArray<HeaderLine> | undefined, key: string): string | null {
  // У письма без заголовков mailparser отдаёт здесь false, а не пустой список.
  if (!Array.isArray(lines)) return null;
  const found = (lines as ReadonlyArray<HeaderLine>).find((h) => String(h.key).toLowerCase() === key);
  if (!found || typeof found.line !== 'string') return null;
  const colon = found.line.indexOf(':');
  if (colon < 0) return null;
  const value = found.line.slice(colon + 1).replace(/\r?\n[ \t]*/g, ' ').trim();
  return value || null;
}

interface ParsedListEntry { url?: string; mail?: string; name?: string }

/** Запасной путь: то, что mailparser оставил в `list` (одна ссылка и один адрес). */
function fromParsedList(headers: ReadonlyMap<string, unknown> | undefined): ListUnsubscribeHeaders | null {
  const list = headers?.get('list') as { unsubscribe?: ParsedListEntry; 'unsubscribe-post'?: ParsedListEntry } | undefined;
  const entry = list?.unsubscribe;
  if (!entry) return null;
  const parts: string[] = [];
  if (typeof entry.url === 'string' && entry.url) parts.push(`<${entry.url}>`);
  if (typeof entry.mail === 'string' && entry.mail) parts.push(`<mailto:${entry.mail}>`);
  if (!parts.length) return null;
  const post = list?.['unsubscribe-post']?.name;
  return { unsubscribe: parts.join(', '), post: typeof post === 'string' && post ? post : null };
}

/** Заголовки отписки письма как их прислал отправитель; null — их нет. */
export function listUnsubscribeOf(parsed: ListHeaderSource): ListUnsubscribeHeaders | null {
  const raw = rawHeaderValue(parsed.headerLines, 'list-unsubscribe');
  if (!raw) return fromParsedList(parsed.headers);
  const post = rawHeaderValue(parsed.headerLines, 'list-unsubscribe-post');
  return {
    unsubscribe: raw.slice(0, LIST_UNSUBSCRIBE_MAX_LEN),
    post: post ? post.slice(0, LIST_UNSUBSCRIBE_POST_MAX_LEN) : null,
  };
}

/** Способы отписки, разобранные для агента и интерфейса. */
export interface ListUnsubscribe {
  /** Ссылки http(s) из заголовка, в порядке отправителя. */
  http: string[];
  /** Адреса mailto: (с параметрами `?subject=…`, как в заголовке). */
  mailto: string[];
  /**
   * Отписка одним POST-запросом (RFC 8058): есть List-Unsubscribe-Post со
   * значением One-Click и https-ссылка. Тело запроса — `List-Unsubscribe=One-Click`.
   */
  oneClick: boolean;
}

/**
 * Разобрать сохранённый List-Unsubscribe. Адреса — в угловых скобках через
 * запятую; пробелы внутри скобок — след переноса длинной строки, их убираем.
 * Чужие схемы (не http/https/mailto) отбрасываем: это адрес из письма
 * постороннего, а не доверенная ссылка.
 */
export function parseListUnsubscribe(
  unsubscribe: string | null | undefined, post?: string | null,
): ListUnsubscribe | null {
  const raw = (unsubscribe ?? '').slice(0, LIST_UNSUBSCRIBE_MAX_LEN);
  if (!raw.trim()) return null;
  const bracketed = [...raw.matchAll(/<([^<>]*)>/g)].map((m) => m[1] ?? '');
  // Без скобок присылают редко, но присылают: тогда значение — один адрес или
  // несколько через запятую.
  const candidates = bracketed.length ? bracketed : raw.split(',');
  const http: string[] = [];
  const mailto: string[] = [];
  for (const candidate of candidates.slice(0, MAX_TARGETS)) {
    const target = candidate.replace(/\s+/g, '');
    if (/^https?:\/\/[^/]/i.test(target)) {
      if (!http.includes(target)) http.push(target);
    } else if (/^mailto:[^?]*@/i.test(target)) {
      if (!mailto.includes(target)) mailto.push(target);
    }
  }
  if (!http.length && !mailto.length) return null;
  const oneClick = /list-unsubscribe\s*=\s*one-click/i.test(post ?? '') && http.some((url) => /^https:/i.test(url));
  return { http, mailto, oneClick };
}
