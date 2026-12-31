import { sanitizeBugDiagnostics } from '../../shared/src/bug-diagnostics.js';

export const MAX_DESCRIPTION_LENGTH = 4000;
export const WIDGET_HEADER = 'X-Avateam-Bug-Capture';

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Одинаковая очистка в браузере и на границе доверия стенда. */
export function widgetDiagnostics(value: unknown, standOrigin: string): Record<string, unknown> {
  const { url, userAgent, viewport, capturedAt, consoleTail } = isObject(value) ? value : {};
  const page = typeof url === 'string' && url.startsWith(standOrigin + '/') ? url : standOrigin;
  return sanitizeBugDiagnostics({ url: page, userAgent, viewport, capturedAt, consoleTail });
}

function isId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Не возвращаем на страницу произвольные поля или ссылки из ответа ERP. */
export function captureReceipt(value: unknown): { id: number; taskId?: number } | null {
  if (!isObject(value) || !isId(value.id)) return null;
  return isId(value.taskId) ? { id: value.id, taskId: value.taskId } : { id: value.id };
}
