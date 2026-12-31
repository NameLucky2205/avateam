// Колонки списка записей: состав, ширина, порядок и сортировка.
//
// Набор колонок собирается из системных полей записи и полей метамодели
// конкретного типа, поэтому у договора и у задачи он разный. Всё, что выбрал
// пользователь, хранится ПО ТИПУ ОБЪЕКТА: в договорах нужна сумма и срок,
// в задачах — исполнитель и приоритет, и переключение раздела не должно
// сбрасывать настройку.

import type { FieldRow, RecordFull } from '../api';
import { reactionSeconds } from '@avateam/shared';
import { assigneeNames, statusName } from './list-model';
import { waitingSince } from './ticket-list';
import { i18n, intlLocale, t } from '@/i18n';

/** Колонка списка. `key` уникален в пределах типа объекта. */
export interface ListColumn {
  key: string;
  title: string;
  width: number;             // px
  minWidth: number;
  align: 'left' | 'right';
  kind: 'system' | 'field';  // системное поле записи или поле метамодели
  fieldKey?: string;         // для kind='field'
}

export type SortDir = 'asc' | 'desc';
export interface SortState { key: string; dir: SortDir }

/** Системные колонки — одинаковы для всех типов. */
const SYSTEM: ReadonlyArray<Omit<ListColumn, 'kind'>> = [
  // Номер — это номер заявки или договора, по нему ищут и называют документ,
  // поэтому колонка шире обычного и служит точкой входа в запись.
  { key: 'id', title: i18n('№'), width: 104, minWidth: 84, align: 'left' },
  { key: 'title', title: i18n('Название'), width: 320, minWidth: 160, align: 'left' },
  { key: 'counterparty', title: i18n('Контрагент'), width: 200, minWidth: 120, align: 'left' },
  { key: 'project', title: i18n('Проект'), width: 170, minWidth: 110, align: 'left' },
  { key: 'status', title: i18n('Статус'), width: 160, minWidth: 110, align: 'left' },
  { key: 'assignees', title: i18n('Исполнители'), width: 160, minWidth: 110, align: 'left' },
  { key: 'due', title: i18n('Срок'), width: 112, minWidth: 108, align: 'left' },
  { key: 'team', title: i18n('Команда'), width: 140, minWidth: 100, align: 'left' },
  { key: 'created', title: i18n('Создано'), width: 120, minWidth: 100, align: 'left' },
];

/*
 * Обращение — очередь: оператору нужно видеть, кто пишет, до какого времени
 * ответить (срок SLA статуса) и как быстро обращение взяли. Срок задачи у
 * обращения пуст, а этих колонок не было вовсе (аудит 12.10.2026).
 */
const TICKET: ReadonlyArray<Omit<ListColumn, 'kind'>> = [
  { key: 'client', title: i18n('Клиент'), width: 180, minWidth: 110, align: 'left' },
  // Сколько клиент ждёт ответа: раньше это было только во всплывающей
  // подсказке над синей точкой (AVA-61414).
  { key: 'waiting', title: i18n('Ждёт'), width: 120, minWidth: 90, align: 'left' },
  { key: 'answerBy', title: i18n('Ответить до'), width: 150, minWidth: 110, align: 'left' },
  { key: 'reaction', title: i18n('Время реакции'), width: 130, minWidth: 100, align: 'left' },
];

/**
 * Колонки обращения по умолчанию: очередь, а не сроки задач.
 * «Время реакции» уступило место «Ждёт»: у ничьего обращения оно пустое, а
 * таблица и так не помещалась в экран. Включить его можно в «Колонках», а
 * сводно оно есть в «Настройки → Обращения».
 */
// Шесть колонок вместо восьми (AVA-61416): восемь занимали около 1444 px при
// рабочей ширине около 1190 px на 1440 px, и «Ответить до» уезжало за край.
// Номер стоит внутри «Обращения» рядом со значком канала, организация — под
// клиентом. Колонки «№» и «Организация» остались в «Колонках» для тех, кому
// они нужны отдельно; тогда в соседних ячейках их не повторяем.
export const TICKET_DEFAULT_VISIBLE: readonly string[] =
  ['title', 'waiting', 'client', 'status', 'assignees', 'answerBy'];

/** Одно поле — одно название: в карточке обращения контрагент назван «Организацией». */
const TICKET_TITLES: Readonly<Record<string, string>> = { counterparty: i18n('Организация'), title: i18n('Обращение') };

/**
 * Ширины колонок обращения: статус короткий («Новое»), а клиент несёт ещё и
 * организацию. «Ответить до» — 150 px: остаток срока жирным («просрочен
 * 59 мин», AVA-61419) в 140 px обрезался, а у закрытых там дата с годом
 * («20.11.2026 16:35», правило владельца 12.10.2026). Сумма шести — 990 px:
 * столько остаётся таблице на экране 1280 px рядом с левой панелью (около 998 px).
 */
const TICKET_WIDTHS: Readonly<Record<string, number>> = {
  title: 244, waiting: 94, client: 200, status: 152, assignees: 150, answerBy: 150,
};
const TICKET_MIN_WIDTHS: Readonly<Record<string, number>> = {
  status: 148,
};

/**
 * Ширины колонок сделок: компактнее базовых, чтобы на 1440 px при показе
 * «№», «Название», денежных/вероятностных/источника полей, «Контрагент»,
 * «Статус», «Исполнители» и «Срок» правый край «Срок» и статус не обрезались.
 */
const DEAL_WIDTHS: Readonly<Record<string, number>> = {
  id: 84, title: 176, counterparty: 146, status: 144, assignees: 126, due: 112,
};
const DEAL_MIN_WIDTHS: Readonly<Record<string, number>> = {
  status: 142, due: 108,
};

/** Ширина колонки поля метамодели зависит от типа значения. */
function widthForField(type: string, typeKey?: string): number {
  const deal = typeKey === 'deal';
  if (type === 'money') return deal ? 110 : 130;
  if (type === 'number') return deal ? 92 : 130;
  if (type === 'date') return deal ? 112 : 120;
  if (type === 'checkbox') return 100;
  return deal ? 110 : 170;
}

/** Полный набор доступных колонок для типа объекта. */
export function allColumns(fields: readonly FieldRow[], typeKey?: string): ListColumn[] {
  const ticket = typeKey === 'ticket';
  const deal = typeKey === 'deal';
  const system = [...SYSTEM, ...(ticket ? TICKET : [])]
    .map((c): ListColumn => ({
      ...c,
      title: t((ticket && TICKET_TITLES[c.key]) || c.title),
      width: (ticket && TICKET_WIDTHS[c.key]) || (deal && DEAL_WIDTHS[c.key]) || c.width,
      minWidth: (ticket && TICKET_MIN_WIDTHS[c.key]) || (deal && DEAL_MIN_WIDTHS[c.key]) || c.minWidth,
      kind: 'system',
    }));
  const custom = fields.map((f): ListColumn => ({
    key: `f:${f.key}`,
    title: f.name,
    width: widthForField(f.type, typeKey),
    minWidth: f.type === 'date' ? 108 : 90,
    align: f.type === 'money' || f.type === 'number' ? 'right' : 'left',
    kind: 'field',
    fieldKey: f.key,
  }));
  return [...system, ...custom];
}

/** Колонки по умолчанию, когда пользователь ещё ничего не выбирал. */
// Название теперь показывает предмет продажи, поэтому контрагент обязан быть
// на виду — иначе из строки не понять, чей это договор.
export const DEFAULT_VISIBLE: readonly string[] = ['id', 'title', 'counterparty', 'status', 'assignees', 'due'];

/*
 * Поля-двойники: показывают то же, что соседняя колонка.
 *
 * Было (жучок №138): у контактов по умолчанию стояли рядом «Телефон» и «Все
 * телефоны», «Организация» и «Контрагент» — одно и то же значение дважды, а
 * на третье полезное поле места не оставалось. Двойник по умолчанию не
 * показываем, если есть его главная колонка; выбрать его руками можно.
 */
const TWIN_OF: Readonly<Record<string, string>> = {
  'f:phones': 'f:phone',
  'f:emails': 'f:email',
  'f:organization': 'counterparty',
};

/**
 * Колонки полей по умолчанию: заполненные поля по порядку, без двойников
 * главных колонок (своих или системных), не больше limit.
 */
export function defaultFieldColumns(filled: readonly string[], base: readonly string[], limit = 3): string[] {
  const has = new Set([...filled, ...base]);
  return filled.filter((key) => {
    const main = TWIN_OF[key];
    return !main || !has.has(main);
  }).slice(0, limit);
}

// ─── Сохранение выбора ────────────────────────────────────────────────────────

const PREFIX = 'avateam:records:';

export interface ColumnPrefs {
  visible: string[] | null;            // null — пользователь не выбирал
  widths: Record<string, number>;
  sort: SortState | null;
}

function readRaw(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;   // запрет хранилища или мусор — работаем без памяти
  }
}

/** Прочитать настройку колонок. Содержимое хранилища не считаем доверенным. */
export function loadColumnPrefs(typeKey: string, known: readonly ListColumn[]): ColumnPrefs {
  const raw = readRaw(`${PREFIX}${typeKey}:columns`) as Record<string, unknown> | null;
  const keys = new Set(known.map((c) => c.key));

  const visibleRaw = raw?.visible;
  const visible = Array.isArray(visibleRaw)
    ? visibleRaw.filter((k): k is string => typeof k === 'string' && keys.has(k))
    : null;

  const widthsRaw = raw?.widths;
  const widths: Record<string, number> = {};
  if (widthsRaw && typeof widthsRaw === 'object') {
    for (const [k, v] of Object.entries(widthsRaw as Record<string, unknown>)) {
      const n = Number(v);
      if (keys.has(k) && Number.isFinite(n) && n >= 60 && n <= 900) widths[k] = Math.round(n);
    }
  }

  const sortRaw = raw?.sort as Record<string, unknown> | undefined;
  const sortKey = typeof sortRaw?.key === 'string' && keys.has(sortRaw.key) ? sortRaw.key : null;
  const sortDir = sortRaw?.dir === 'asc' || sortRaw?.dir === 'desc' ? sortRaw.dir : 'asc';

  return {
    visible: visible && visible.length ? visible : null,
    widths,
    sort: sortKey ? { key: sortKey, dir: sortDir } : null,
  };
}

export function saveColumnPrefs(typeKey: string, prefs: ColumnPrefs): void {
  try {
    localStorage.setItem(`${PREFIX}${typeKey}:columns`, JSON.stringify(prefs));
  } catch {
    // не смогли запомнить — не повод ломать работу списка
  }
}

// ─── Значения и сортировка ────────────────────────────────────────────────────

export interface SortOptions {
  /** Использовать название контрагента в колонке «Клиент», когда нет имени контакта (по умолчанию да, #775). */
  clientFallbackToCounterparty?: boolean;
}

/** Значение колонки для сортировки: число, дата или строка. */
export function sortValue(row: RecordFull, column: ListColumn, opts?: SortOptions): number | string {
  if (column.kind === 'field') {
    const v = (row.data as Record<string, unknown>)[column.fieldKey ?? ''];
    if (v == null || v === '') return '';
    const n = Number(v);
    return Number.isFinite(n) && typeof v !== 'boolean' ? n : String(v).toLowerCase();
  }
  switch (column.key) {
    case 'id': return row.id;
    case 'title': return (row.title ?? '').toLowerCase();
    case 'counterparty': return (row.counterpartyName ?? '').toLowerCase();
    case 'project': return (row.projectName ?? '').toLowerCase();
    case 'status': return (statusName(row) ?? '').toLowerCase();
    case 'assignees': return (assigneeNames(row)[0] ?? '').toLowerCase();
    case 'team': return (row.teamName ?? '').toLowerCase();
    case 'due': return row.dueAt ? new Date(row.dueAt).getTime() : Number.POSITIVE_INFINITY;
    case 'created': return row.createdAt ? new Date(row.createdAt).getTime() : 0;
    case 'client': {
      const contact = row.contactName?.trim();
      if (contact) return contact.toLowerCase();
      if (opts?.clientFallbackToCounterparty === false) return '';
      return (row.counterpartyName?.trim() ?? '').toLowerCase();
    }
    case 'answerBy': return row.slaDeadlineAt ? new Date(row.slaDeadlineAt).getTime() : Number.POSITIVE_INFINITY;
    case 'reaction': return reactionSeconds(row.createdAt, row.takenAt) ?? Number.POSITIVE_INFINITY;
    // Момент, с которого клиент ждёт: по возрастанию — дольше ждущие первыми.
    case 'waiting': {
      const since = waitingSince(row);
      return since ? new Date(since).getTime() : Number.POSITIVE_INFINITY;
    }
    default: return '';
  }
}

/**
 * Колонка списка → поле сортировки на сервере. Ключ колонки — имя для экрана,
 * а не для API: колонку «Срок» отправляли как `due`, сервер отвечал 400
 * «Неизвестное поле фильтра», и запомненная сортировка ломала список при каждом
 * открытии. Имена (контрагент, проект, исполнители, команда) сервер сортирует
 * только по номеру, поэтому их порядок остаётся браузеру: null.
 */
// «Ответить до» сортирует сервер по всей базе (AVA-61420): в браузере был порядок только загруженной части.
const SERVER_SORT: Readonly<Record<string, string>> = { id: 'id', title: 'title', status: 'status', due: 'dueAt', created: 'createdAt', answerBy: 'slaDeadlineAt' };
export function serverSortField(key: string): string | null {
  if (key.startsWith('f:')) return /^[a-zA-Z0-9_]+$/.test(key.slice(2)) ? `data.${key.slice(2)}` : null;
  return SERVER_SORT[key] ?? null;
}

/**
 * Отсортировать строки. Пустые значения всегда в конце независимо от направления:
 * список, где сверху десяток прочерков, бесполезен.
 */
// Сравнение строк с учётом активной локали. Сборщик правил сравнения кэшируется
// на локаль: localeCompare строит его заново на каждый вызов, а при сортировке
// тысячи записей вызовов десятки тысяч.
const COLLATORS = new Map<string, Intl.Collator>();
function localeCollator(): Intl.Collator {
  const tag = intlLocale();
  let col = COLLATORS.get(tag);
  if (!col) {
    col = new Intl.Collator(tag, { sensitivity: 'base', numeric: true });
    COLLATORS.set(tag, col);
  }
  return col;
}

export function sortRows(rows: readonly RecordFull[], column: ListColumn | null, dir: SortDir, opts?: SortOptions): RecordFull[] {
  if (!column) return [...rows];
  const sign = dir === 'asc' ? 1 : -1;
  const collator = localeCollator();
  const isEmpty = (v: number | string): boolean =>
    v === '' || v === Number.POSITIVE_INFINITY;

  return [...rows].sort((a, b) => {
    const va = sortValue(a, column, opts);
    const vb = sortValue(b, column, opts);
    const ea = isEmpty(va);
    const eb = isEmpty(vb);
    if (ea !== eb) return ea ? 1 : -1;      // пустые — всегда вниз
    if (ea && eb) return 0;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
    return collator.compare(String(va), String(vb)) * sign;
  });
}
