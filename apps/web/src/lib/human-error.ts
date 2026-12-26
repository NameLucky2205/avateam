import { t } from '@/i18n';
export interface HumanizedError {
  message: string;
  detail?: string;
}

const NETWORK_ERROR_RE =
  /failed to fetch|networkerror|load failed|network request failed|fetch failed|err_network|err_internet_disconnected/i;
const GATEWAY_ERROR_RE = /\b(502|503|504)\b|bad gateway|service unavailable|gateway time-?out/i;
const SERVER_500_RE = /\b500\b|internal server error/i;
const AUTH_401_RE = /\b401\b|unauthorized/i;
const FORBIDDEN_403_RE = /\b403\b|forbidden/i;
const HTTP_STATUS_PREFIX_RE = /^HTTP\s+(\d{3})\b/i;
const CYRILLIC_RE = /[А-Яа-яЁё]/;

function extractRawMessage(err: unknown): string {
  if (err instanceof Error) return err.message.trim();
  if (typeof err === 'string') return err.trim();
  if (err !== null && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message.trim();
  }
  return '';
}

function extractStatus(err: unknown, raw: string): number | undefined {
  if (err !== null && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number') {
    return (err as { status: number }).status;
  }
  const match = HTTP_STATUS_PREFIX_RE.exec(raw);
  if (match) return Number(match[1]);
  return undefined;
}

function extractFirstFieldError(err: unknown): string | undefined {
  if (err === null || typeof err !== 'object') return undefined;
  const fieldErrors = (err as { fieldErrors?: unknown }).fieldErrors;
  if (fieldErrors === null || typeof fieldErrors !== 'object' || Array.isArray(fieldErrors)) return undefined;
  for (const val of Object.values(fieldErrors as Record<string, unknown>)) {
    if (typeof val === 'string' && val.trim() !== '') return val.trim();
  }
  return undefined;
}

function hasCyrillic(text: string): boolean {
  return CYRILLIC_RE.test(text);
}

function translated(message: string, raw: string, status?: number): HumanizedError {
  const detail = raw || (status !== undefined ? `HTTP ${status}` : undefined);
  if (detail && detail !== message) return { message, detail };
  return { message };
}

/**
 * Преобразует сырые ошибки сети/браузера и HTTP-коды в понятные русские формулировки,
 * сохраняя технический текст в `detail` для всплывающей подсказки.
 */
export function humanizeError(err: unknown): HumanizedError {
  const raw = extractRawMessage(err);
  const status = extractStatus(err, raw);

  if (NETWORK_ERROR_RE.test(raw)) {
    return translated(t('Нет связи с сервером. Проверьте подключение к интернету.'), raw, status);
  }

  if (status === 502 || status === 503 || status === 504 || GATEWAY_ERROR_RE.test(raw)) {
    return translated(t('Сервер временно недоступен. Попробуйте ещё раз.'), raw, status);
  }

  if (status === 500 || (status !== undefined && status >= 500) || SERVER_500_RE.test(raw)) {
    return translated(t('Ошибка на сервере. Попробуйте повторить через минуту.'), raw, status);
  }

  if (status === 401 || AUTH_401_RE.test(raw) || raw === 'Требуется вход') {
    return translated(t('Сессия истекла — войдите заново.'), raw, status ?? 401);
  }

  if (status === 403 || FORBIDDEN_403_RE.test(raw)) {
    if (hasCyrillic(raw)) return { message: raw };
    return translated(t('Недостаточно прав для этого действия.'), raw, status ?? 403);
  }

  if (status === 404) {
    if (hasCyrillic(raw)) return { message: raw };
    return translated(t('Запрошенные данные не найдены.'), raw, status);
  }

  if (status === 400 || status === 422) {
    if (hasCyrillic(raw)) return { message: raw };
    const firstField = extractFirstFieldError(err);
    if (firstField && hasCyrillic(firstField)) {
      return translated(firstField, raw, status);
    }
    return translated(t('Проверьте введённые данные.'), raw, status);
  }

  if (raw && hasCyrillic(raw)) {
    return { message: raw };
  }

  return translated(t('Не удалось выполнить запрос. Попробуйте ещё раз.'), raw, status);
}
