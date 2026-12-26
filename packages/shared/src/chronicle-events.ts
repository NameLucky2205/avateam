// Группы событий «Хроники»: одна таблица соответствий для сервера и интерфейса.
//
// Фильтр по типу события в левой панели оперирует ГРУППАМИ («Статусы»,
// «Письма»), а в record_actions лежат конкретные type. Раньше сопоставление
// жило только во фронте — и фильтровать приходилось по уже загруженной
// странице. Держим таблицу здесь, чтобы SQL и панель фильтров понимали
// одни и те же ключи.

import { i18n, t, type Locale } from './i18n/core.js';

/** Имена значков ДС (@/components/icons), используемые группами (резолвятся в компоненте). */
export type ChronicleEventIcon =
  | 'MessageSquare'
  | 'GitBranch'
  | 'Send'
  | 'Mail'
  | 'Phone'
  | 'PencilLine'
  | 'Tag'
  | 'Cog';

export interface ChronicleEventGroup {
  /** Стабильный ключ группы (приходит с фронта в запросе). */
  key: string;
  /** Подпись группы в интерфейсе. */
  label: string;
  icon: ChronicleEventIcon;
  /** Значения record_actions.type, попадающие в группу. */
  types: readonly string[];
}

/** Группы типов событий. Порядок = порядок в панели фильтров. */
export const CHRONICLE_EVENT_GROUPS: readonly ChronicleEventGroup[] = [
  { key: 'comment', label: i18n('Комментарии'), icon: 'MessageSquare', types: ['comment'] },
  // Исторически статус писался двумя разными типами — обе формы в одной группе.
  { key: 'status_change', label: i18n('Статусы'), icon: 'GitBranch', types: ['status_change', 'status_changed'] },
  { key: 'message', label: i18n('Сообщения'), icon: 'Send', types: ['message'] },
  { key: 'email', label: i18n('Письма'), icon: 'Mail', types: ['email'] },
  { key: 'call', label: i18n('Звонки'), icon: 'Phone', types: ['call'] },
  { key: 'field_change', label: i18n('Изменения полей'), icon: 'PencilLine', types: ['field_change'] },
  // Метки данных пишутся типом data_tag: без своей группы такие события
  // выпадали из ленты при любом выбранном чипе и показывались сырым словом.
  { key: 'data_tag', label: i18n('Метки данных'), icon: 'Tag', types: ['data_tag'] },
  { key: 'system', label: i18n('Системные'), icon: 'Cog', types: ['system'] },
] as const;

const GROUP_BY_KEY: ReadonlyMap<string, ChronicleEventGroup> = new Map(
  CHRONICLE_EVENT_GROUPS.map((g) => [g.key, g] as const),
);

/** Локализованная подпись группы событий хроники по ключу. */
export function chronicleGroupLabel(key: string, locale?: Locale): string {
  const group = GROUP_BY_KEY.get(key);
  return group ? t(group.label, undefined, locale) : key;
}

/** Группы событий хроники с локализованными подписями. */
export function getLocalizedChronicleGroups(locale?: Locale): ChronicleEventGroup[] {
  return CHRONICLE_EVENT_GROUPS.map((g) => ({
    ...g,
    label: t(g.label, undefined, locale),
  }));
}

/**
 * Развернуть ключи групп в значения record_actions.type для SQL-фильтра.
 * Неизвестные ключи отбрасываются: запрос с опечаткой не должен превращаться
 * в «показать всё».
 */
export function chronicleTypesOfGroups(keys: Iterable<string>): string[] {
  const types = new Set<string>();
  for (const key of keys) {
    const group = GROUP_BY_KEY.get(key);
    if (!group) continue;
    for (const t of group.types) types.add(t);
  }
  return [...types];
}

/** Группы, которым принадлежит конкретный type (для счётчиков панели). */
export function chronicleGroupsOfType(type: string): string[] {
  return CHRONICLE_EVENT_GROUPS.filter((g) => g.types.includes(type)).map((g) => g.key);
}
