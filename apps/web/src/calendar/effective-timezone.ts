import { isUnsetTimezone, isValidTimezone } from '@avateam/shared';
import { t } from '@/i18n';

/**
 * Пояс календаря. Личный — главнее; дальше пояс организации, но если она
 * осталась на умолчании UTC, а личного нет, — пояс браузера, как у остального
 * интерфейса. Иначе в Якутске «сегодня» в календаре было вчера, а срок 09:00
 * показывался как 00:00 (жучок №106). Сервер решает так же
 * (resolveUserTimeZone в @avateam/shared) по заголовку X-Time-Zone.
 */
export function effectiveTimeZone(
  prefs: { timeZone: string; personalTimeZone?: string | null; organizationTimeZone?: string | null },
  browserZone: string | undefined,
): string {
  if (prefs.personalTimeZone) return prefs.personalTimeZone;
  const organization = prefs.organizationTimeZone ?? prefs.timeZone;
  if (isUnsetTimezone(organization) && browserZone && isValidTimezone(browserZone)) return browserZone;
  return prefs.timeZone;
}

/** Пояс, когда личного нет: организация, а на её умолчании UTC — браузер. */
export function unsetPersonalZone(
  prefs: { timeZone: string; organizationTimeZone?: string | null },
  browserZone: string | undefined,
): string {
  // prefs.timeZone уже учёл личный пояс — без него берём пояс организации.
  const organization = prefs.organizationTimeZone ?? prefs.timeZone;
  return effectiveTimeZone({ timeZone: organization, personalTimeZone: null, organizationTimeZone: organization }, browserZone);
}

/**
 * Подпись варианта «без личного пояса» в настройках. Организация на умолчании
 * UTC — пишем, что работает пояс браузера, а не «Etc/UTC»: календарь и сроки
 * идут по браузеру (GitLab #110).
 */
export function organizationZoneLabel(organization: string, browserZone: string | undefined): string {
  if (isUnsetTimezone(organization) && browserZone && isValidTimezone(browserZone)) {
    return t('Как в организации — пояс не задан, по браузеру: {v0}', { v0: browserZone.replaceAll('_', ' ') });
  }
  return t('Как в организации — {v0}', { v0: organization.replaceAll('_', ' ') });
}
