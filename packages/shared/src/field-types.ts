// Реестр типов полей метамодели (подмножество из 26 типов Planfix, Приложение A).
// carrier: где применим тип (запись/справочник/аналитика).

import { getLocale, type Locale } from './i18n/core.js';
import { SYSTEM_FIELD_TYPES, localizeSystemName } from './i18n/metamodel.js';

export type FieldCarrier = 'record' | 'directory' | 'data_tag';

export interface FieldTypeDef {
  key: string;
  name: string;
  group: 'text' | 'datetime' | 'choice' | 'relation' | 'file' | 'computed' | 'composite';
  /** JS-репрезентация значения в records.data (JSONB) */
  json: 'string' | 'number' | 'boolean' | 'string[]' | 'number[]' | 'object';
  carriers: FieldCarrier[];
  /** Поддерживаемые опции поля */
  options?: string[];
}

export const FIELD_TYPES: FieldTypeDef[] = [
  { key: 'string', name: 'Строка', group: 'text', json: 'string', carriers: ['record', 'directory', 'data_tag'], options: ['required', 'noDup', 'asLink'] },
  { key: 'text', name: 'Текст', group: 'text', json: 'string', carriers: ['record', 'directory', 'data_tag'], options: ['required'] },
  { key: 'number', name: 'Число', group: 'text', json: 'number', carriers: ['record', 'directory', 'data_tag'], options: ['required', 'noDup', 'autoNumber', 'decimals', 'group'] },
  { key: 'money', name: 'Деньги', group: 'text', json: 'number', carriers: ['record', 'data_tag'], options: ['currency', 'decimals'] },
  { key: 'checkbox', name: 'Чекбокс', group: 'choice', json: 'boolean', carriers: ['record', 'directory', 'data_tag'] },
  { key: 'date', name: 'Дата', group: 'datetime', json: 'string', carriers: ['record', 'directory', 'data_tag'], options: ['required', 'autoNow'] },
  { key: 'datetime', name: 'Дата и время', group: 'datetime', json: 'string', carriers: ['record', 'data_tag'] },
  { key: 'period', name: 'Период времени', group: 'datetime', json: 'object', carriers: ['record', 'data_tag'] },
  { key: 'list', name: 'Список', group: 'choice', json: 'string', carriers: ['record', 'directory', 'data_tag'], options: ['values'] },
  { key: 'multilist', name: 'Набор значений', group: 'choice', json: 'string[]', carriers: ['record', 'directory', 'data_tag'], options: ['values'] },
  { key: 'directory', name: 'Запись справочника', group: 'relation', json: 'number', carriers: ['record', 'data_tag'], options: ['directoryId'] },
  { key: 'contact', name: 'Контакт', group: 'relation', json: 'number', carriers: ['record', 'data_tag'] },
  { key: 'employee', name: 'Сотрудник', group: 'relation', json: 'number', carriers: ['record', 'data_tag'] },
  { key: 'task', name: 'Задача', group: 'relation', json: 'number', carriers: ['record'] },
  { key: 'project', name: 'Проект', group: 'relation', json: 'number', carriers: ['record'] },
  { key: 'phone', name: 'Телефон', group: 'text', json: 'string', carriers: ['record', 'directory'] },
  { key: 'email', name: 'Email', group: 'text', json: 'string', carriers: ['record', 'directory'] },
  { key: 'file', name: 'Файлы', group: 'file', json: 'object', carriers: ['record', 'data_tag'] },
  { key: 'location', name: 'Местоположение', group: 'text', json: 'object', carriers: ['record', 'data_tag'] },
  { key: 'calc', name: 'Вычисляемое поле', group: 'computed', json: 'string', carriers: ['record', 'data_tag'], options: ['formula', 'output'] },
  // COMPOSITE-поля (значение — вложенный объект подполей в records.data JSONB).
  // Схемы значений и форматтеры — в ./composite-fields.
  { key: 'address', name: 'Адрес', group: 'composite', json: 'object', carriers: ['record', 'directory', 'data_tag'] },
  { key: 'currency', name: 'Сумма с валютой', group: 'composite', json: 'object', carriers: ['record', 'data_tag'], options: ['currency'] },
  { key: 'phone_field', name: 'Телефон (с меткой)', group: 'composite', json: 'object', carriers: ['record', 'directory'] },
  { key: 'email_field', name: 'Email (с меткой)', group: 'composite', json: 'object', carriers: ['record', 'directory'] },
  { key: 'fullname', name: 'ФИО', group: 'composite', json: 'object', carriers: ['record', 'directory', 'data_tag'] }
];

export const FIELD_TYPE_BY_KEY: Record<string, FieldTypeDef> = Object.fromEntries(
  FIELD_TYPES.map((t) => [t.key, t])
);

export function isFieldType(key: string): boolean {
  return key in FIELD_TYPE_BY_KEY;
}

export function fieldTypeLabel(key: string, locale: Locale = getLocale()): string {
  const def = FIELD_TYPE_BY_KEY[key];
  const fallback = def?.name ?? key;
  return localizeSystemName(SYSTEM_FIELD_TYPES[key], fallback, locale);
}

export function getLocalizedFieldTypes(locale: Locale = getLocale()): FieldTypeDef[] {
  return FIELD_TYPES.map((ft) => ({
    ...ft,
    name: localizeSystemName(SYSTEM_FIELD_TYPES[ft.key], ft.name, locale),
  }));
}

/**
 * Поле выведено из употребления (options.retired = true): его заменил расчёт.
 * В отличие от options.hidden («Скрыть в карточке», жучок №113) не
 * показывается нигде и с заполненным значением: ни в карточке, ни в форме, ни
 * в колонках, фильтрах и отчётах; ввод в него сервер не принимает, как у calc.
 * Значения в records.data остаются — удалить их может только владелец.
 * Первое такое поле — «Прогресс, %» проекта: теперь это доля закрытых задач
 * (решение владельца 21.10.2026, миграция 0212).
 */
export function isRetiredField(field: { options?: unknown }): boolean {
  const options = field.options;
  return !!options && typeof options === 'object' && (options as Record<string, unknown>).retired === true;
}

/** Описание типа без выведенных из употребления полей. Возвращает НОВЫЙ объект, если что-то убрано. */
export function withoutRetiredFields<T extends { fields: readonly { options?: unknown }[] }>(ot: T): T {
  return ot.fields.some(isRetiredField) ? { ...ot, fields: ot.fields.filter((f) => !isRetiredField(f)) } : ot;
}
