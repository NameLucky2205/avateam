import { t } from './i18n/core.js';

// Техническая диагностика багрепорта. Произвольные поля и тела запросов не пересылаются.
const hiddenMarker = (): string => t('[скрыто]');
const PRIVATE_TEXT = /(?:password|passwd|passphrase|парол|секрет|токен|authorization|set[-_ ]?cookie|cookie|secret|token|api[-_ ]?key|private[-_ ]?key|client[-_ ]?key|session|bearer\s|basic\s|\bpwd\b|(?:^|[\s?&"'.,;])(?:auth|key|code|pin|otp|signature|sid)\s*["']?\s*[:=]|(?:glpat-|gh[pousr]_|sk-|bugcap_|bugstand_)[a-z\d_-]{6,}|[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|[A-Za-z\d_-]{36,})/i;
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const ALLOWED_CONSOLE_KINDS = new Set([
  'console.log',
  'console.info',
  'console.warn',
  'console.error',
  'window.error',
  'unhandledrejection',
]);

/** Убираем всю строку с чувствительным ключом, включая значения с пробелами и кавычками. */
export function safeDiagnosticText(value: unknown): string {
  if (typeof value !== 'string' || value.length > 4096) return hiddenMarker();
  let check = value;
  for (let i = 0; i < 2 && check.includes('%'); i++) {
    try { check = decodeURIComponent(check); } catch { return hiddenMarker(); }
  }
  if (PRIVATE_TEXT.test(check) || /(?:https?:\/\/\S*@|[?#]\S+)/i.test(check)) return hiddenMarker();
  return value.slice(0, 500);
}

/** Не переносим query, fragment, userinfo и произвольные значения из пути. */
export function diagnosticLocation(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192) return hiddenMarker();
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return hiddenMarker();
    const prefix = url.pathname.split('/')[1] ?? '';
    const area = /^(api|dev|calendar|records|tasks|mail|crm|projects|wiki|admin|reports|boards|helpdesk|login|knowledge|incidents|labs|stands|courses)$/.test(prefix)
      ? prefix : '';
    return url.origin + '/' + area;
  } catch {
    return hiddenMarker();
  }
}

/** Выделяет безопасную область API из pathname (`/api/<area>` или `/api/v1/<area>`). */
export function diagnosticNetworkArea(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'api') {
    const candidate = /^v\d+$/.test(parts[1] ?? '') ? (parts[2] ?? '') : (parts[1] ?? '');
    return diagnosticRequestArea(candidate);
  }
  return diagnosticRequestArea(parts[0] ?? '');
}

export function sanitizeBugDiagnostics(raw: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const key of ['build', 'section', 'userAgent', 'viewport', 'screen', 'capturedAt', 'screenshotError']) {
    if (typeof raw[key] === 'string') clean[key] = safeDiagnosticText(raw[key]);
  }
  if (raw.source === 'erp' || raw.source === 'external') clean.source = raw.source;
  if (typeof raw.dpr === 'number' && Number.isFinite(raw.dpr)) clean.dpr = raw.dpr;
  if (typeof raw.recordingDurationSec === 'number' && Number.isFinite(raw.recordingDurationSec)
      && raw.recordingDurationSec >= 0 && raw.recordingDurationSec <= 180) {
    clean.recordingDurationSec = Math.round(raw.recordingDurationSec);
  }
  if (raw.url != null) clean.url = diagnosticLocation(raw.url);
  if (Array.isArray(raw.layers)) clean.layers = raw.layers.slice(0, 25).map(safeDiagnosticText);
  if (Array.isArray(raw.consoleTail)) {
    clean.consoleTail = raw.consoleTail.slice(-60).flatMap(entry => {
      if (!entry || typeof entry !== 'object') return [];
      const { time, kind, text } = entry as Record<string, unknown>;
      if (typeof kind !== 'string' || !ALLOWED_CONSOLE_KINDS.has(kind)) return [];
      return [{ time: safeDiagnosticText(time), kind, text: safeDiagnosticText(text) }];
    });
  }
  if (Array.isArray(raw.network)) {
    clean.network = raw.network.slice(-30).flatMap(entry => {
      if (!entry || typeof entry !== 'object') return [];
      const { area, status, duration, method } = entry as Record<string, unknown>;
      if (typeof area !== 'string' || typeof status !== 'number' || !Number.isInteger(status) || status < 0 || status > 599
          || typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) return [];
      const item: { area: string; status: number; duration: number; method?: string } = {
        area: diagnosticRequestArea(area),
        status,
        duration: Math.min(600000, Math.round(duration)),
      };
      if (typeof method === 'string' && ALLOWED_METHODS.has(method.toUpperCase())) {
        item.method = method.toUpperCase();
      }
      return [item];
    });
  }
  return clean;
}

export function diagnosticRequestArea(area: string): string {
  return /^(records|projects|boards|dev|tasks|objects|mail|helpdesk|files|calendar|reports|wiki|auth|notifications|users|search|knowledge|bug-reports|bug-capture|labs|stands|courses|health)$/.test(area)
    ? area : 'other';
}
