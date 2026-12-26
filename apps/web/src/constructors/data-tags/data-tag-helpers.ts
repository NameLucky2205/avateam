// Вспомогательные константы и утилиты конструктора меток данных (Data Tags).
// Держим здесь подмножество типов подполей и slug-генерацию, чтобы UI-компоненты
// оставались тонкими.
import type { DataTagField, DataTagSummaryFn } from '../../api';
import { i18n, t as tr } from '@/i18n';

export interface SubFieldTypeDef {
  key: string;
  name: string;
  /** true — значение числовое, подходит как поле для агрегаций sum/avg/min/max */
  numeric: boolean;
}

// Подмножество типов полей метамодели, разрешённое для подполей метки.
export const SUBFIELD_TYPES: readonly SubFieldTypeDef[] = [
  { key: 'string', name: i18n('Строка'), numeric: false },
  { key: 'text', name: i18n('Текст'), numeric: false },
  { key: 'number', name: i18n('Число'), numeric: true },
  { key: 'money', name: i18n('Деньги'), numeric: true },
  { key: 'date', name: i18n('Дата'), numeric: false },
  { key: 'datetime', name: i18n('Дата и время'), numeric: false },
  { key: 'list', name: i18n('Список'), numeric: false },
  { key: 'checkbox', name: i18n('Чекбокс'), numeric: false },
] as const;

export const SUMMARY_FNS: readonly { key: DataTagSummaryFn; name: string }[] = [
  { key: 'sum', name: i18n('Сумма') },
  { key: 'avg', name: i18n('Среднее') },
  { key: 'min', name: i18n('Минимум') },
  { key: 'max', name: i18n('Максимум') },
  { key: 'count', name: i18n('Количество') },
] as const;

const SUBFIELD_TYPE_BY_KEY: Record<string, SubFieldTypeDef> = Object.fromEntries(
  SUBFIELD_TYPES.map((t) => [t.key, t]),
);

export function subFieldTypeName(key: string): string {
  const raw = SUBFIELD_TYPE_BY_KEY[key]?.name;
  return raw ? tr(raw) : key;
}

export function isNumericSubField(field: DataTagField): boolean {
  return SUBFIELD_TYPE_BY_KEY[field.type]?.numeric ?? false;
}

/** Агрегации, кроме count, требуют выбранного поля. */
export function summaryFnNeedsField(fn: DataTagSummaryFn): boolean {
  return fn !== 'count';
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
};

/** Машинный ключ из произвольной строки: [a-z0-9_]. */
export function slugifyKey(input: string): string {
  return input
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

const KEY_PATTERN = /^[a-z0-9_]+$/;

export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}
