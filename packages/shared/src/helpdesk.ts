import { t } from './i18n/core.js';

/**
 * Время реакции на обращение: от поступления до взятия в работу.
 *
 * Одна функция на сервер (текст в истории обращения) и на интерфейс (строка в
 * карточке): иначе одно и то же время выглядело бы в двух местах по-разному.
 */

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** «12 мин», «2 ч 5 мин», «3 дн 4 ч»; две старшие единицы, без нулевых хвостов. */
export function formatReaction(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < MINUTE) return t('меньше минуты');
  const days = Math.floor(seconds / DAY);
  const hours = Math.floor((seconds % DAY) / HOUR);
  const minutes = Math.floor((seconds % HOUR) / MINUTE);
  if (days > 0) return hours > 0 ? t('{days} дн {hours} ч', { days, hours }) : t('{days} дн', { days });
  if (hours > 0) return minutes > 0 ? t('{hours} ч {minutes} мин', { hours, minutes }) : t('{hours} ч', { hours });
  return t('{minutes} мин', { minutes });
}

/** Секунды от поступления до взятия; null — не взято или даты нечитаемы. */
export function reactionSeconds(createdAt: string | Date, takenAt: string | Date | null | undefined): number | null {
  if (takenAt == null) return null;
  const from = new Date(createdAt).getTime();
  const to = new Date(takenAt).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 1000);
}
