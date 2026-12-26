import { t } from '@avateam/shared';
// fetch с пределом ожидания для ИСХОДЯЩИХ вызовов к внешним сервисам.
//
// Внешний сервис (Microsoft Graph, OAuth-эндпоинт почты) может принять
// соединение и замолчать. Без предела такой вызов держит обработчик запроса
// и взятое им соединение пула БД до ~300 с undici — снаружи это неотличимо
// от «интерфейс завис».
//
// AbortSignal.timeout, а не таймер с clearTimeout: сигнал действует и пока
// читается тело (res.json()/res.text()), то есть застрявшая передача тела
// тоже прерывается, а не только ожидание заголовков.

/** Предел по умолчанию — как у интеграций календаря Google/CalDAV. */
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

export interface FetchTimeoutOptions {
  /** Предел ожидания, мс. */
  timeoutMs?: number;
  /** Что вызывали — попадает в текст ошибки. */
  what?: string;
}

function isAbortLike(e: unknown): boolean {
  return e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

/** Таймаут, объединённый с сигналом вызывающего, если он есть. */
function signalFor(timeoutMs: number, existing?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return existing ? AbortSignal.any([existing, timeout]) : timeout;
}

/**
 * fetch с жёстким пределом ожидания. По истечении — Error со status 504 и
 * текстом для человека; прочие сетевые ошибки пробрасываются как есть.
 */
export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  opts: FetchTimeoutOptions = {},
): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  try {
    return await fetch(input, { ...init, signal: signalFor(timeoutMs, init.signal) });
  } catch (e) {
    // Отменил сам вызывающий — это не таймаут, отдаём его отмену как есть.
    if (!isAbortLike(e) || init.signal?.aborted) throw e;
    throw Object.assign(
      new Error(t('{v0}: превышено время ожидания ({v1} с)', { v0: opts.what ?? 'Внешний сервис', v1: Math.max(1, Math.round(timeoutMs / 1000)) })),
      { status: 504, cause: e },
    );
  }
}
