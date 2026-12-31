// Валидация значений ПРОСТЫХ полей records.data относительно метамодели: текст в
// поле даты или буквы в числовом поле не должны доезжать до БД. Дыра была именно
// в API: формы шлют типизированные инпуты, но PATCH мимо формы принимал что угодно.
//
// Разделение слоёв:
//   • composite-типы (адрес/валюта/ФИО/…) — validateCompositeData (zod-схемы подполей);
//   • calc-поля — вычисляемые, stripCalcKeys отрезает их из ввода ДО валидации;
//   • здесь — все остальные типы из FIELD_TYPES.
//
// Проверяются только ключи, ПРИСУТСТВУЮЩИЕ в патче и ОПИСАННЫЕ в метамодели:
// служебные ключи импорта (_planfix*, _weeek*) полями не являются и проходят как
// есть, а старые записи с битыми значениями остаются редактируемыми, пока не
// трогают само битое поле. null/undefined/'' — очистка значения, допустима всегда
// (обязательность — отдельная механика, не задача проверки типов).

import {
  dateRangeProblem, decimalOrNull, isEmail, normalizeDateFieldValue, numberFieldError, phoneError, requisiteError, REQUISITE_KEYS, t,
} from '@avateam/shared';
import type { FieldRow } from './metamodel.js';
import { isValidRecordDateString } from './record-dates.js';

type SimpleField = Pick<FieldRow, 'key' | 'name' | 'type' | 'options'>;

function fail(msg: string): never {
  throw Object.assign(new Error(msg), { status: 400 });
}

/** Помечено ли поле обязательным в конструкторе (options.required). */
function isRequired(options: unknown): boolean {
  return !!options && typeof options === 'object'
    && (options as { required?: unknown }).required === true;
}

/** Пустое значение: и «не передали», и «очистили». */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.values(value).every((v) => isEmpty(v));
  return false;
}

/**
 * Обязательные поля: галочка в конструкторе наконец что-то значит.
 *
 * Поле можно было пометить обязательным, интерфейс рисовал звёздочку — а
 * сервер эту пометку не читал вовсе. На боевом одно такое поле оказалось
 * заполнено у одной записи из 28 289: обязательным оно было только на вид.
 *
 * mode='create' — требуем все обязательные поля: новая запись обязана быть
 * полной. mode='update' — ругаемся только на попытку ОЧИСТИТЬ обязательное
 * поле: иначе унаследованные неполные записи стало бы нельзя даже
 * переименовать (ровно так уже обожглись на задачах без исполнителя).
 */
export function validateRequiredFields(
  fields: ReadonlyArray<SimpleField>,
  data: Record<string, unknown> | undefined,
  mode: 'create' | 'update'
): void {
  for (const f of fields) {
    if (!isRequired(f.options)) continue;
    const label = f.name || f.key;
    if (mode === 'create') {
      if (isEmpty(data?.[f.key])) fail(`Поле «${label}» обязательно`);
      continue;
    }
    if (data && f.key in data && isEmpty(data[f.key])) {
      fail(`Поле «${label}» обязательно — его нельзя очистить`);
    }
  }
}

function hasDirectoryBinding(options: unknown): boolean {
  if (!options || typeof options !== 'object') return false;
  const raw = (options as { directoryId?: unknown }).directoryId;
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0;
}

/**
 * Разрешённые значения list/multilist из options.values; null — свободный список
 * без заданных вариантов. Если поле привязано к справочнику (options.directoryId),
 * пустой список значений означает пустой/удалённый справочник — возвращаем `[]`,
 * а не `null`, чтобы API не принимал произвольные строки (#610).
 */
function allowedListValues(options: unknown): string[] | null {
  if (!options || typeof options !== 'object') return null;
  const vals = (options as { values?: unknown }).values;
  if (hasDirectoryBinding(options)) {
    return Array.isArray(vals) ? vals.map(String) : [];
  }
  if (!Array.isArray(vals) || vals.length === 0) return null;
  return vals.map(String);
}

function isParsableDate(v: unknown): boolean {
  return typeof v === 'string' && v.trim() !== '' && isValidRecordDateString(v);
}

const isDateField = (f: SimpleField): boolean => f.type === 'date' || f.type === 'datetime';

/**
 * Копия данных, где даты «ДД.ММ.ГГГГ» приведены к YYYY-MM-DD.
 *
 * Было (GitLab #100): карточка показывает даты как «20.10.2026», а сервер
 * такую же строку из формы создания отвергал «Поле «Начало» должно быть
 * датой». Стало: принимаем оба вида, храним один — день без времени.
 * Чужие ключи и недаты не трогаем: их судьбу решает проверка типа.
 */
export function normalizeDateFields<T extends Record<string, unknown> | undefined>(
  fields: ReadonlyArray<SimpleField>, data: T,
): T {
  if (!data) return data;
  const dateKeys = fields.filter((f) => isDateField(f) && f.key in data).map((f) => f.key);
  if (!dateKeys.length) return data;
  return { ...data, ...Object.fromEntries(dateKeys.map((key) => [key, normalizeDateFieldValue(data[key])])) } as T;
}

/**
 * Конец периода не раньше начала (поля start/end, GitLab #100: договор с
 * Окончанием раньше Начала создавался молча). Проверяем итог — прежние данные
 * с правкой поверх, — но только когда правка трогает саму пару: старую запись
 * с перепутанными датами всё ещё можно переименовать.
 */
export function validateDateRange(
  fields: ReadonlyArray<SimpleField>,
  before: Record<string, unknown> | null | undefined,
  patch: Record<string, unknown> | undefined,
): void {
  if (!patch || !('start' in patch || 'end' in patch)) return;
  const problem = dateRangeProblem(fields, { ...(before ?? {}), ...patch });
  if (problem) fail(problem.message);
}

/** Ссылка на запись/пользователя: положительный целый id. */
function isRecordId(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

export function validateFieldData(
  fields: ReadonlyArray<SimpleField>,
  data: Record<string, unknown> | undefined
): void {
  if (!data) return;
  for (const f of fields) {
    if (!(f.key in data)) continue; // поле не передано в патче
    const value = data[f.key];
    if (value === null || value === undefined || value === '') continue; // очистка
    const label = f.name || f.key;

    switch (f.type) {
      case 'string':
      case 'text':
        if (typeof value !== 'string') fail(`Поле «${label}» должно быть строкой`);
        break;
      case 'phone': {
        if (typeof value !== 'string') fail(`Поле «${label}» должно быть строкой`);
        if (value.length > 500) fail(`Поле «${label}» слишком длинное (максимум 500 символов)`);
        const phone = phoneError(value);
        if (phone) fail(phone);
        break;
      }
      case 'email':
        if (typeof value !== 'string' || !isEmail(value)) {
          fail(`Поле «${label}» должно быть корректным email`);
        }
        break;
      case 'number':
      case 'money': {
        // Одно правило с формой, импортом и агрегатами (@avateam/shared, decimal.ts):
        // «1e5», «0x1F» и 16-значные суммы больше не проходят (GitLab #92), у
        // денег по умолчанию 0…10¹² (GitLab #93).
        const numberError = numberFieldError(f, value);
        if (numberError) fail(numberError);
        break;
      }
      case 'checkbox':
        if (typeof value !== 'boolean') fail(`Поле «${label}» должно быть значением да/нет`);
        break;
      case 'date':
      case 'datetime':
        if (!isParsableDate(value)) fail(`Поле «${label}» должно быть датой`);
        break;
      case 'list': {
        if (typeof value !== 'string') fail(`Поле «${label}» должно быть значением из списка`);
        const allowed = allowedListValues(f.options);
        if (allowed && !allowed.includes(value)) {
          if (allowed.length === 0) {
            fail(t('Недопустимое значение поля «{v0}»: в справочнике нет значений', { v0: label }));
          }
          fail(`Недопустимое значение поля «${label}»`);
        }
        break;
      }
      case 'multilist': {
        if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) {
          fail(`Поле «${label}» должно быть набором значений`);
        }
        const allowed = allowedListValues(f.options);
        const outsider = allowed ? (value as string[]).find((x) => !allowed.includes(x)) : undefined;
        if (outsider !== undefined) {
          if (allowed && allowed.length === 0) {
            fail(t('Недопустимое значение поля «{v0}»: в справочнике нет значений', { v0: label }));
          }
          fail(`Недопустимое значение поля «${label}»: ${outsider}`);
        }
        break;
      }
      case 'directory':
      case 'contact':
      case 'employee':
      case 'task':
      case 'project':
        if (!isRecordId(value)) fail(`Поле «${label}» должно быть ссылкой (id записи)`);
        break;
      case 'period':
      case 'file':
      case 'location':
        if (typeof value !== 'object' || Array.isArray(value)) {
          fail(`Поле «${label}» должно быть объектом`);
        }
        break;
      default:
        // composite — validateCompositeData; calc — stripCalcKeys; будущие
        // неизвестные типы не блокируем (fail-open по типу, не по данным).
        break;
    }
  }
}

/**
 * Реквизиты контрагента (ИНН, КПП, ОГРН, БИК, счета) — по ключу, а не по типу
 * поля: в метамодели это обычные строки, и сервер пропускал «ИНН 12345, КПП 1»
 * (жучок №118). Ключ, а не набор полей типа, — потому что в тестовой базе
 * реквизиты у контрагента есть, а полей под них может не быть (миграция 0097
 * идёт раньше сида). Проверяются только переданные непустые значения:
 * старые карточки с битым ИНН остаются редактируемыми, пока ИНН не трогают.
 */
export function validateRequisiteData(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  for (const key of REQUISITE_KEYS) {
    if (!(key in data)) continue;
    const message = requisiteError(key, data[key]);
    if (message) fail(message);
  }
}

/**
 * Числовые поля — числом в JSON, а не строкой, как её прислали.
 *
 * API принимает и «1 234,50», и 1234.5 (инпуты и импорт шлют строки), но
 * хранить надо одно: строку «1 234,50» карточка показывала бы как NaN ₽, а
 * сравнения и сортировка по data->>'amount' шли бы текстом. Зовётся после
 * validateFieldData — сюда приходят только годные значения. Новый объект,
 * входной не меняется.
 */
export function normalizeNumberFields(
  fields: ReadonlyArray<SimpleField>,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const numeric = fields.filter((f) => (f.type === 'number' || f.type === 'money') && typeof data[f.key] === 'string');
  if (!numeric.length) return data;
  const next = { ...data };
  for (const f of numeric) {
    const text = data[f.key] as string;
    next[f.key] = text.trim() === '' ? null : decimalOrNull(text) ?? text;
  }
  return next;
}
