import { ref } from 'vue';
import { isValidTimezone } from '@avateam/shared';
import { api } from '../api';
import { currentUser } from '../auth';
import { effectiveTimeZone } from './effective-timezone';
import { browserTimeZone } from '../browser-timezone';
import { t } from '@/i18n';

export const calendarTimeZone = ref('UTC');

let pending: { userId: number | undefined; promise: Promise<string> } | null = null;
let stateVersion = 0;

function applyTimeZone(timeZone: string): void {
  if (!isValidTimezone(timeZone)) throw new Error(t('Неизвестный часовой пояс'));
  calendarTimeZone.value = timeZone;
}

/** Сохранённая настройка важнее ответа ранее начатой загрузки. */
export function setCalendarTimeZone(timeZone: string): void {
  applyTimeZone(timeZone);
  stateVersion += 1;
  pending = null;
}

/** Перечитываем настройку: другой пользователь или изменение пояса не живут в старом кэше. */
export async function loadCalendarTimeZone(): Promise<string> {
  const userId = currentUser.value?.id;
  if (pending?.userId === userId && pending) return pending.promise;
  const version = stateVersion;
  const promise = api.calendar.preferences().then((prefs) => {
    if (currentUser.value?.id !== userId) throw new Error(t('Пользователь изменился — откройте календарь снова'));
    if (version === stateVersion) applyTimeZone(effectiveTimeZone(prefs, browserTimeZone()));
    return calendarTimeZone.value;
  });
  pending = { userId, promise };
  try {
    return await promise;
  } finally {
    if (pending?.promise === promise) pending = null;
  }
}
