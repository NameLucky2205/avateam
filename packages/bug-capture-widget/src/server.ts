// Только для бэкенда стенда. У браузерного виджета отдельная точка входа index.ts.
import { captureReceipt, isObject, MAX_DESCRIPTION_LENGTH, WIDGET_HEADER, widgetDiagnostics } from './contract.js';

export interface BugCaptureProxyOptions {
  standOrigin: string;
  erpOrigin: string;
  token: string | undefined;
  /** Проверяет сессию и право отправить отчёт средствами самого стенда. */
  authorize: (request: Request) => boolean | Promise<boolean>;
}

// Виджет отправляет только текст и диагностику, без файлов расширения.
const BODY_LIMIT = 256 * 1024;
const RESPONSE_HEADERS = { 'Cache-Control': 'no-store' };

function isHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && !url.hostname.includes('*');
  } catch {
    return false;
  }
}

function fail(status: number): Response {
  return new Response(null, { status, headers: RESPONSE_HEADERS });
}

/** Учитываем и потоковые запросы, где поля Content-Length нет. */
async function readJson(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > BODY_LIMIT) {
        await reader.cancel();
        return fail(413);
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    return fail(400);
  } finally {
    reader.releaseLock();
  }
}

/** Подключается как обработчик POST на фиксированном маршруте стенда (Fetch API). */
export function createBugCaptureProxy(options: BugCaptureProxyOptions): (request: Request) => Promise<Response> {
  const { standOrigin, erpOrigin, token, authorize } = options;
  if (!isHttpsOrigin(standOrigin) || !isHttpsOrigin(erpOrigin)) {
    throw new Error('Для стенда и ERP нужны точные HTTPS origin без пути и параметров.');
  }
  if (typeof token !== 'string' || !/^bugstand_[1-9]\d*_[a-f0-9]{48}$/.test(token) || typeof authorize !== 'function') {
    throw new Error('Настройте серверный ключ захвата и проверку доступа на стенде.');
  }
  const destination = erpOrigin + '/api/bug-capture/external';

  return async (request) => {
    if (request.method !== 'POST') return fail(405);
    const { headers } = request;
    const site = headers.get('Sec-Fetch-Site');
    if (headers.get('Origin') !== standOrigin || headers.get(WIDGET_HEADER) !== '1'
        || (site !== null && site !== 'same-origin')) return fail(403);
    if (headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      return fail(415);
    }
    try {
      if (await authorize(request) !== true) return fail(403);
    } catch {
      return fail(503);
    }

    if (Number(headers.get('Content-Length')) > BODY_LIMIT) return fail(413);
    const input = await readJson(request);
    if (input instanceof Response) return input;
    if (!isObject(input) || typeof input.description !== 'string') return fail(400);
    const description = input.description.trim();
    if (!description || description.length > MAX_DESCRIPTION_LENGTH) return fail(400);

    try {
      // Не копируем заголовки, адрес или произвольные поля от клиента.
      const response = await fetch(destination, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Origin: standOrigin,
        },
        body: JSON.stringify({
          description,
          createIntakeTask: true,
          diagnostics: widgetDiagnostics(input.diagnostics, standOrigin),
        }),
      });
      if (response.status !== 201) {
        await response.body?.cancel();
        return fail(response.status === 429 ? 429 : 502);
      }
      const receipt = captureReceipt(await response.json());
      if (!receipt) return fail(502);
      return Response.json(receipt, { status: 201, headers: RESPONSE_HEADERS });
    } catch {
      return fail(502);
    }
  };
}
