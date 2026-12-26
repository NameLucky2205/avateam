// Константы фильтрации общей «Хроники» аккаунта для панели фильтров.
//
// Сами фильтры теперь считает сервер (см. apps/api/src/chronicle.ts): фильтрация
// поверх загруженной страницы врала — поиск и автор не находили ничего старше
// отсечки лимита, хотя период был выбран шире. Здесь остался только словарь
// групп событий для отрисовки чипов; он общий с сервером и живёт в @avateam/shared.
import {
  CHRONICLE_EVENT_GROUPS,
  chronicleGroupsOfType,
  type ChronicleEventGroup,
  type ChronicleEventIcon,
} from '@avateam/shared';

/** Имена значков ДС (@/components/icons), используемые группами событий. */
export type EventTypeIcon = ChronicleEventIcon;

/** Группа типов событий для UI-фильтра по типу (левая панель). */
export type EventTypeGroup = ChronicleEventGroup;

/** Группы типов событий для фильтра. Порядок = порядок в UI. */
export const EVENT_TYPES: readonly EventTypeGroup[] = CHRONICLE_EVENT_GROUPS;

/**
 * Счётчики по группам из серверных счётчиков по record_actions.type.
 * Один type может входить в несколько групп — тогда он считается в каждой.
 */
export function groupCounts(typeCounts: Record<string, number>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [type, n] of Object.entries(typeCounts)) {
    for (const key of chronicleGroupsOfType(type)) {
      counts.set(key, (counts.get(key) ?? 0) + n);
    }
  }
  return counts;
}

/** Счётчики по типам объектов: серверный словарь как Map для шаблона. */
export function objectTypeCounts(counts: Record<string, number>): Map<string, number> {
  return new Map(Object.entries(counts));
}
