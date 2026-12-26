import { authHeader, clearAuth } from './auth';
import { localeHeader, t } from './i18n';

// Единая обёртка fetch для всего фронтенда: подставляет Bearer-токен и при 401
// сбрасывает сессию (App покажет экран входа). Все вью обязаны ходить через неё —
// иначе запрос уйдёт без токена и упрётся в requireAuth-гейт сервера.
/*
 * Чтение переживает секунду простоя сервера.
 *
 * На выкладке API перезапускается две-четыре секунды, и nginx отвечает 502:
 * человек в это время видит «HTTP 502» вместо списка, хотя ничего не сломано.
 * Повторяем ОДИН раз и только чтение — повтор записи мог бы провести операцию
 * дважды. Пауза короткая: если сервер не поднялся, ошибку надо показать, а не
 * держать человека в ожидании.
 */
const RETRY_STATUSES = new Set([502, 503, 504]);
const RETRY_DELAY_MS = 900;

export interface RequestDeadline {
  timeoutMs: number;
  timeoutMessage?: string;
}

export interface ValidationDetailIssue {
  path?: ReadonlyArray<string | number> | string;
  message?: string;
  code?: string;
}

export type ErrorDetails = readonly ValidationDetailIssue[] | Record<string, unknown>;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function collectRecordFieldErrors(record: Record<string, unknown>, prefix: string, out: Record<string, string>): void {
  for (const [key, value] of Object.entries(record)) {
    const fieldKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      const msg = value.trim();
      if (msg && !(fieldKey in out)) out[fieldKey] = msg;
    } else if (Array.isArray(value)) {
      const first = value.find((item): item is string => typeof item === 'string' && item.trim() !== '');
      if (first && !(fieldKey in out)) out[fieldKey] = first.trim();
    } else if (isPlainRecord(value)) {
      collectRecordFieldErrors(value, fieldKey, out);
    }
  }
}

/**
 * Извлекает плоскую карту ошибок по полям из ответа валидации сервера:
 * поддерживает массив Zod issues (`[{ path: ['data', 'inn'], message }]`),
 * плоский/вложенный словарь (`{ title: '...', data: { inn: '...' } }`)
 * и формат Zod flatten (`{ fieldErrors: { title: ['...'] } }`).
 */
export function extractFieldErrors(details: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(details)) {
    for (const item of details) {
      if (!isPlainRecord(item)) continue;
      const msg = typeof item.message === 'string' ? item.message.trim() : '';
      if (!msg) continue;
      let fieldKey = '';
      if (Array.isArray(item.path)) {
        fieldKey = item.path
          .filter((seg): seg is string | number => typeof seg === 'string' || typeof seg === 'number')
          .map(String)
          .filter(Boolean)
          .join('.');
      } else if (typeof item.path === 'string') {
        fieldKey = item.path.trim();
      }
      if (fieldKey && !(fieldKey in out)) out[fieldKey] = msg;
    }
    return out;
  }
  if (isPlainRecord(details)) {
    if (isPlainRecord(details.fieldErrors)) {
      collectRecordFieldErrors(details.fieldErrors, '', out);
      if (Object.keys(out).length > 0) return out;
    }
    collectRecordFieldErrors(details, '', out);
  }
  return out;
}

export class HttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly capability?: string;
  readonly upgradeUrl?: string;
  readonly details?: ErrorDetails;
  readonly fieldErrors: Record<string, string>;

  constructor(
    message: string,
    options: {
      status: number;
      code?: string;
      capability?: string;
      upgradeUrl?: string;
      details?: ErrorDetails;
    },
  ) {
    super(message);
    this.name = 'HttpError';
    this.status = options.status;
    if (options.code !== undefined) this.code = options.code;
    if (options.capability !== undefined) this.capability = options.capability;
    if (options.upgradeUrl !== undefined) this.upgradeUrl = options.upgradeUrl;
    if (options.details !== undefined) this.details = options.details;
    this.fieldErrors = extractFieldErrors(options.details);
  }
}

export function isEditionRequiredError(error: unknown): error is HttpError {
  return error instanceof HttpError
    && error.status === 402
    && error.code === 'EDITION_CAPABILITY_REQUIRED';
}

function isRead(init?: RequestInit): boolean {
  const method = (init?.method ?? 'GET').toUpperCase();
  return method === 'GET' || method === 'HEAD';
}

/*
 * Потолок ожидания для запросов без своего предела. Раньше такой запрос мог
 * висеть вечно (молча оборванная связь), и экран застревал в скелетоне. 130 с —
 * чуть дольше, чем nginx на боевом ждёт API (proxy_read_timeout 120 с): всё,
 * что сегодня доходит до ответа, доходит и с потолком, а свой 504 сервер
 * успевает прислать сам. Короткие пределы экраны задают явно (почта, документы).
 */
export const DEFAULT_DEADLINE: RequestDeadline = { timeoutMs: 130_000 };

export async function req<T>(url: string, init?: RequestInit, deadline: RequestDeadline = DEFAULT_DEADLINE, responseType: 'json' | 'blob' = 'json'): Promise<T> {
  const headers = { 'Content-Type': 'application/json', ...localeHeader(), ...authHeader(), ...(init?.headers || {}) };
  const controller = new AbortController();
  const signal = controller.signal;
  const cancel = () => controller.abort(init?.signal?.reason);
  if (init?.signal?.aborted) cancel();
  else init?.signal?.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadline.timeoutMs);
  try {
    let res = await fetch(url, { ...init, headers, signal });
    if (RETRY_STATUSES.has(res.status) && isRead(init)) {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        const aborted = () => { clearTimeout(pause); reject(signal.reason); };
        const pause = setTimeout(() => {
          signal.removeEventListener('abort', aborted);
          resolve();
        }, RETRY_DELAY_MS);
        signal.addEventListener('abort', aborted, { once: true });
      });
      res = await fetch(url, { ...init, headers, signal });
    }
    if (res.status === 401) {
      clearAuth();
      throw new HttpError(t('Требуется вход'), { status: 401 });
    }
    if (!res.ok) {
      // Тело ответа об ошибке может быть и не JSON (nginx 502) — тогда текста
      // нет, но ошибка всё равно бросается ниже с кодом ответа.
      const body = await res.json().catch(() => ({}));
      if (signal.aborted) throw signal.reason;
      // Код ответа рядом с текстом: экрану бывает нужно отличить «занято» (409)
      // от прочих отказов, не разбирая формулировку. Словесный код сервера
      // (`code`, например closed_task) — тоже: два разных 409 лечатся по-разному.
      // При 400/422 сохраняем `details` (Zod issues или словарь по полям), чтобы
      // форма могла подсветить конкретные поля.
      const { error, code, details, capability, upgradeUrl } = body as {
        error?: string;
        code?: unknown;
        details?: unknown;
        capability?: unknown;
        upgradeUrl?: unknown;
      };
      const validationDetails =
        (res.status === 400 || res.status === 422) && details !== null && typeof details === 'object'
          ? (details as ErrorDetails)
          : undefined;
      throw new HttpError(error || `HTTP ${res.status}`, {
        status: res.status,
        ...(typeof code === 'string' ? { code } : {}),
        ...(typeof capability === 'string' ? { capability } : {}),
        ...(typeof upgradeUrl === 'string' ? { upgradeUrl } : {}),
        ...(validationDetails !== undefined ? { details: validationDetails } : {}),
      });
    }
    // await обязателен: дедлайн действует и пока читается тело ответа.
    return (responseType === 'blob' ? await res.blob() : await res.json()) as T;
  } catch (error) {
    if (timedOut) throw new Error(deadline.timeoutMessage ?? t('Сервер долго не отвечает. Повторите попытку.'));
    throw error;
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener('abort', cancel);
  }
}

/*
 * Потолок тела для keepalive-запроса — 64 КБ по спецификации fetch. Больше
 * браузер не гарантирует доставить после ухода со страницы, и притворяться, что
 * отправили, нельзя: вызывающий должен успеть предупредить человека.
 */
const KEEPALIVE_MAX_BYTES = 64 * 1024;

/**
 * Отправка, переживающая уход со страницы (F5, закрытие вкладки).
 *
 * Обычный fetch браузер обрывает вместе со вкладкой — запрос, начатый в
 * `beforeunload`, до сервера не доезжает. `keepalive` доставку гарантирует, но
 * ответа мы уже не увидим и тело ограничено: отсюда синхронный ответ
 * «отправлено / не влезло», а не Promise.
 *
 * Зачем вообще: описание задачи сохраняется с задержкой, и набранное за
 * последнюю секунду перед F5 пропадало молча (жучок №61).
 */
export function reqKeepalive(url: string, method: 'POST' | 'PUT' | 'PATCH', body: unknown): boolean {
  const payload = JSON.stringify(body);
  if (new Blob([payload]).size > KEEPALIVE_MAX_BYTES) return false;
  try {
    void fetch(url, {
      method,
      keepalive: true,
      headers: { 'Content-Type': 'application/json', ...localeHeader(), ...authHeader() },
      body: payload,
    });
    return true;
  } catch {
    // Браузер отказал в постановке запроса (квота keepalive исчерпана) —
    // молчать нельзя, иначе человек уйдёт с несохранённым текстом.
    return false;
  }
}

// Вариант req для эндпоинтов, отдающих сырой текст (например, CSV-экспорт):
// та же авторизация, потолок ожидания и обработка 401/ошибок, но тело — text.
export async function reqText(url: string, init?: RequestInit, deadline: RequestDeadline = DEFAULT_DEADLINE): Promise<string> {
  const controller = new AbortController();
  const cancel = () => controller.abort(init?.signal?.reason);
  if (init?.signal?.aborted) cancel();
  else init?.signal?.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, deadline.timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: { ...localeHeader(), ...authHeader(), ...(init?.headers || {}) }
    });
    if (res.status === 401) {
      clearAuth();
      throw new HttpError(t('Требуется вход'), { status: 401 });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      let message = `HTTP ${res.status}`;
      let code: string | undefined;
      let validationDetails: ErrorDetails | undefined;
      try {
        const parsed = JSON.parse(body) as { error?: string; code?: unknown; details?: unknown };
        if (parsed.error) message = parsed.error;
        if (typeof parsed.code === 'string') code = parsed.code;
        if ((res.status === 400 || res.status === 422) && parsed.details !== null && typeof parsed.details === 'object') {
          validationDetails = parsed.details as ErrorDetails;
        }
      } catch {
        /* не JSON — оставляем код статуса */
      }
      throw new HttpError(message, {
        status: res.status,
        ...(code !== undefined ? { code } : {}),
        ...(validationDetails !== undefined ? { details: validationDetails } : {}),
      });
    }
    // await обязателен: потолок действует и пока читается тело ответа.
    return await res.text();
  } catch (error) {
    if (timedOut) throw new Error(deadline.timeoutMessage ?? t('Сервер долго не отвечает. Повторите попытку.'));
    throw error;
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener('abort', cancel);
  }
}
