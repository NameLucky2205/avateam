// Вырезание секретов из журнала HTTP-запросов (pino-http, server.ts).
//
// Журнал писал запрос целиком, со всеми заголовками. На 11.10.2026 в журнале
// боевого лежали 611 сессионных Bearer-токенов, 11 бессрочных MCP-ключей
// агентов, токен вебхука GitLab — и файл читали все пользователи сервера.
// Секрет вебхука вырезался только из url, а pino-http пишет ещё и разобранный
// query отдельным полем, так что секрет утекал там.
//
// Правило: в журнал попадает всё, по чему разбирают инциденты (метод, адрес,
// IP, браузер, статус), и ничего, что само по себе даёт доступ.

export const REDACTED = '[REDACTED]';

/** Заголовки, значение которых — пропуск в систему. Node отдаёт их в нижнем регистре. */
const SECRET_HEADERS: ReadonlySet<string> = new Set([
  'authorization',            // Bearer-токен сессии и MCP-ключ агента
  'proxy-authorization',
  'cookie',
  'x-api-key',                // MCP-ключ агента
  'x-gitlab-token',           // вебхук GitLab
  'webhook-signature',        // подпись вебхука GitLab (signing token, git/signature.ts)
  'x-webhook-secret',         // входящие вебхуки, inbound-guard.ts
  'x-telegram-bot-api-secret-token', // секрет вебхука бота Telegram (channels/bots)
  'x-max-bot-api-secret',            // секрет вебхука бота MAX
  'x-client-id',                    // идентификатор Интеграционного API Ростелекома
  'x-client-sign',                  // подпись запроса Ростелекома: не сохраняем для повторной отправки
]);

/** Параметры адреса с секретами: ?secret= у вебхуков, токены у сторонних колбэков. */
const SECRET_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'secret', 'token', 'access_token',
  'hub.verify_token',         // проверка подписки вебхука WhatsApp
]);

const SECRET_RESPONSE_HEADERS: ReadonlySet<string> = new Set(['set-cookie']);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SECRET_URL_PARAM_RE = new RegExp(
  `([?&](?:${[...SECRET_QUERY_PARAMS].map(escapeRegExp).join('|')})=)[^&#]*`, 'gi');

type Headers = Record<string, unknown>;

/** Запрос в том виде, в каком его отдаёт стандартный сериализатор pino. */
export interface LoggedRequest {
  url?: string;
  query?: Record<string, unknown>;
  headers?: Headers;
  [field: string]: unknown;
}

/** Ответ в том виде, в каком его отдаёт стандартный сериализатор pino. */
export interface LoggedResponse {
  headers?: Headers;
  [field: string]: unknown;
}

export function redactUrl(url: string): string {
  return url.replace(SECRET_URL_PARAM_RE, `$1${REDACTED}`);
}

function redactFields(fields: Headers, secret: ReadonlySet<string>): Headers {
  return Object.fromEntries(
    Object.entries(fields).map(([name, value]) => [name, secret.has(name.toLowerCase()) ? REDACTED : value]),
  );
}

/** Новый объект запроса без секретов; исходный не меняется. */
export function redactRequestForLog(req: LoggedRequest): LoggedRequest {
  return {
    ...req,
    ...(typeof req.url === 'string' && { url: redactUrl(req.url) }),
    ...(req.query && { query: redactFields(req.query, SECRET_QUERY_PARAMS) }),
    ...(req.headers && { headers: redactFields(req.headers, SECRET_HEADERS) }),
  };
}

/** Новый объект ответа без set-cookie; исходный не меняется. */
export function redactResponseForLog(res: LoggedResponse): LoggedResponse {
  return res.headers ? { ...res, headers: redactFields(res.headers, SECRET_RESPONSE_HEADERS) } : res;
}

/** Сериализаторы для pino-http. Трогая логирование запросов — только через них. */
export const httpLogSerializers = {
  req: redactRequestForLog,
  res: redactResponseForLog,
};
