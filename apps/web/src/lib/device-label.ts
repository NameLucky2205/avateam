import { t } from '@/i18n';
// Устройство по User-Agent — коротко и по-человечески: «Chrome · macOS».
//
// Одно правило для журнала входов (SecurityPanel), «Активных сессий» и окна
// активности сотрудника: иначе одна и та же сессия называлась бы по-разному.
// Полная строка — в title (по наведению): для разбора инцидента нужна она,
// для чтения — нет.

const MAX_RAW = 42;

export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return '';
  if (/AVATEAM[%20 _-]*Widgets/i.test(ua)) return t('Виджеты Mac');
  if (ua.startsWith('curl/')) return t('curl (скрипт)');
  if (/^node(\/|$|\s)/.test(ua) || ua === 'node') return t('скрипт (node)');
  const browser =
    /Edg\//.test(ua) ? 'Edge' :
    /YaBrowser\//.test(ua) ? t('Яндекс Браузер') :
    /OPR\//.test(ua) ? 'Opera' :
    /Firefox\//.test(ua) ? 'Firefox' :
    /Chrome\//.test(ua) ? 'Chrome' :
    /Safari\//.test(ua) ? 'Safari' : null;
  const os =
    /Windows/.test(ua) ? 'Windows' :
    /iPhone|iPad/.test(ua) ? 'iOS' :
    /Mac OS X|Macintosh/.test(ua) ? 'macOS' :
    /Android/.test(ua) ? 'Android' :
    /Linux/.test(ua) ? 'Linux' : null;
  if (browser) return os ? `${browser} · ${os}` : browser;
  if (/CFNetwork/.test(ua) && /Darwin/.test(ua)) return t('приложение macOS');
  return ua.length > MAX_RAW ? `${ua.slice(0, MAX_RAW)}…` : ua;
}

/** IP запроса; до включения TRUST_PROXY журнал писал адрес прокси. */
export function ipLabel(ip: string | null | undefined): string {
  if (!ip) return '';
  return ip === '127.0.0.1' || ip === '::1' ? t('локально') : ip;
}
