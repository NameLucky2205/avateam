// Запись pino → строка таблицы app_logs.
//
// На вход приходит уже сериализованная строка журнала — та же, что ушла в
// stdout. Значит, секреты из неё вырезаны сериализаторами pino-http
// (security/log-redact.ts) ещё до нас. Здесь дополнительно ужимаем HTTP-записи:
// в stdout они несут все заголовки (~1,5 КБ на запрос), а для разбора инцидента
// хватает метода, адреса, статуса, IP и браузера. Заодно это вторая линия
// защиты — заголовков, кроме перечисленных, в базе нет вовсе.

import { redactUrl } from '../security/log-redact.js';

const MAX_MSG = 8_000;
const MAX_STACK = 16_000;
const MAX_SHORT = 200;
/** Предел «остальных полей» одной записи после JSON.stringify. */
export const MAX_EXTRA_CHARS = 16_000;

/** Поля, у которых есть свой столбец или которые не несут смысла (pid, hostname). */
const OWN_FIELDS: ReadonlySet<string> = new Set([
  'time', 'level', 'msg', 'module', 'reqId', 'userId', 'accountId', 'err', 'pid', 'hostname', 'v',
]);

/** Заголовки запроса, которые оставляем в базе: кто и откуда. */
const KEPT_REQUEST_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['user-agent', 'userAgent'],
  ['x-real-ip', 'realIp'],
  ['x-forwarded-for', 'forwardedFor'],
  ['referer', 'referer'],
];

export interface LogRow {
  ts: string;
  level: number;
  module: string | null;
  msg: string;
  req_id: string | null;
  user_id: number | null;
  account_id: number | null;
  err_type: string | null;
  err_message: string | null;
  err_stack: string | null;
  extra: Record<string, unknown>;
}

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Обрезка, не разрывающая суррогатную пару (эмодзи): одинокая половинка пары
 * — недопустимый для jsonb текст, и из-за неё база отклонила бы всю пачку.
 */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  const cut = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return `${text.slice(0, cut)}…`;
}

function shortString(value: unknown): string | null {
  if (typeof value === 'string' && value !== '') return truncate(value, MAX_SHORT);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function positiveInt(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : null;
}

function timestamp(value: unknown): string {
  const date = typeof value === 'number' || typeof value === 'string' ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function level(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : 30;
}

interface ErrParts {
  type: string | null;
  message: string | null;
  stack: string | null;
  rest: Obj | null;
}

/** err бывает объектом сериализатора pino, а бывает строкой: `{ err: e.message }`. */
function errParts(err: unknown): ErrParts {
  if (typeof err === 'string') return { type: null, message: truncate(err, MAX_MSG), stack: null, rest: null };
  if (!isObj(err)) return { type: null, message: null, stack: null, rest: null };
  const { type, message, stack, ...rest } = err;
  return {
    type: shortString(type),
    message: typeof message === 'string' ? truncate(message, MAX_MSG) : null,
    stack: typeof stack === 'string' ? truncate(stack, MAX_STACK) : null,
    rest: Object.keys(rest).length > 0 ? rest : null,
  };
}

/** Запрос pino-http без заголовков, кроме тех, по которым видно «кто и откуда». */
function compactRequest(req: Obj): Obj {
  const headers = isObj(req.headers) ? req.headers : {};
  // Referer — адрес страницы, а в нём бывают ?token=/?secret= (ссылки
  // приглашений, колбэки OAuth): чистим тем же правилом, что и url запроса.
  const kept = KEPT_REQUEST_HEADERS
    .filter(([name]) => typeof headers[name] === 'string')
    .map(([name, key]) => {
      const value = headers[name] as string;
      return [key, truncate(name === 'referer' ? redactUrl(value) : value, MAX_SHORT * 2)] as const;
    });
  return Object.fromEntries([
    ...(['id', 'method', 'url', 'remoteAddress'] as const)
      .filter((key) => req[key] !== undefined)
      .map((key) => [key, req[key]] as const),
    ...kept,
  ]);
}

function compactResponse(res: Obj): Obj {
  return res.statusCode !== undefined ? { statusCode: res.statusCode } : {};
}

/** Остальные поля записи; запрос и ответ — в сжатом виде; слишком большое — обрезанным. */
function extraFields(entry: Obj, errRest: Obj | null): Obj {
  const fields = Object.fromEntries(
    Object.entries(entry)
      .filter(([key]) => !OWN_FIELDS.has(key))
      .map(([key, value]) => {
        if (key === 'req' && isObj(value)) return [key, compactRequest(value)];
        if (key === 'res' && isObj(value)) return [key, compactResponse(value)];
        return [key, value];
      }),
  );
  const extra = errRest ? { ...fields, errDetails: errRest } : fields;
  const text = JSON.stringify(extra);
  return text.length > MAX_EXTRA_CHARS
    ? { truncated: true, preview: truncate(text, MAX_EXTRA_CHARS) }
    : extra;
}

/** Номер запроса: из контекста (reqId) или из записи доступа pino-http (req.id). */
function requestId(entry: Obj): string | null {
  return shortString(entry.reqId) ?? (isObj(entry.req) ? shortString(entry.req.id) : null);
}

/** Разобранная запись pino → строка app_logs. Не запись (не объект) — null. */
export function toLogRow(entry: unknown): LogRow | null {
  if (!isObj(entry)) return null;
  const err = errParts(entry.err);
  const msg = typeof entry.msg === 'string' ? entry.msg : (err.message ?? '');
  return {
    ts: timestamp(entry.time),
    level: level(entry.level),
    module: shortString(entry.module),
    msg: truncate(msg, MAX_MSG),
    req_id: requestId(entry),
    user_id: positiveInt(entry.userId),
    account_id: positiveInt(entry.accountId),
    err_type: err.type,
    err_message: err.message,
    err_stack: err.stack,
    extra: extraFields(entry, err.rest),
  };
}

/**
 * Пачка строк → JSON для jsonb_to_recordset. jsonb не принимает нулевой символ
 * («unsupported Unicode escape sequence») и одинокую половинку суррогатной пары;
 * одна такая строка роняла бы всю пачку. JSON.stringify выводит их только
 * экранированными (\u0000, \ud83d) — правим в готовом JSON: нуль вырезаем,
 * половинку меняем на «�». Нечётное число обратных косых перед `u` — это
 * экранирование; чётное — буквальный текст «\u0000» в сообщении, его не трогаем.
 */
const UNSAFE_ESCAPE_RE = /(\\+)u(0000|d[89a-f][0-9a-f]{2})/gi;

export function rowsToJson(rows: readonly LogRow[]): string {
  return JSON.stringify(rows).replace(UNSAFE_ESCAPE_RE, (whole, slashes: string, code: string) => {
    if (slashes.length % 2 === 0) return whole;
    return code === '0000' ? slashes.slice(1) : `${slashes}ufffd`;
  });
}
