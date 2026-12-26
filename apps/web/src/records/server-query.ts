// Серверная выборка записей для экранов списка, доски, диаграммы и календаря.
//
// Раньше каждый экран тянул api.records(..., { limit: 1000 }) и фильтровал в
// браузере. На базе с десятками тысяч записей это значит, что и список, и все
// счётчики поверх него описывают случайную тысячу строк, а не положение дел.
//
// Здесь собирается тело запроса к POST /api/records/search (условие — тем же
// транслятором, что и счётчики папок) и делается постраничная догрузка. Экран
// получает не только строки, но и total с сервера: даже когда показан не весь
// набор, цифра остаётся настоящей.

import { api, type FilterGroup, type RecordFull, type RecordSearchInput, type SortItem } from '../api';
import type { FilterConditions } from '../filters';
import { andGroups, filterToDsl, type DslContext } from '../filters-to-dsl';
import { taskScopeParams } from '../tasks/task-view-scope';

/** Максимум записей на страницу, который принимает сервер (searchRecordsByFilter). */
export const SERVER_PAGE_LIMIT = 200;

/**
 * Потолок догрузки для экранов, которым нужен весь набор сразу (доска, диаграмма,
 * календарь). Это не «сколько есть», а «сколько имеет смысл рисовать»: дальше
 * страдает не сервер, а браузер. Превышение честно помечается флагом truncated,
 * чтобы экран мог сказать «показаны первые N из M», а не молча соврать.
 */
export const FETCH_ALL_CAP = 2000;

export interface RecordQueryOpts {
  objectTypeKey?: string;
  teamId?: number | null;
  /** Условия панель-фильтра слева. */
  filter?: FilterConditions;
  ctx: DslContext;
  /** Дополнительное условие экрана (например, окно месяца в календаре). */
  extra?: FilterGroup | null;
  sort?: SortItem[];
}

/**
 * «Мои» у обращения — только где я исполнитель.
 *
 * Было (аудит 16.10.2026): «Мои в работе» у владельца показывали 1 432 чужих
 * обращения — общий mine это «исполнитель ИЛИ постановщик», а у перенесённых
 * из Planfix постановщик (author_id) у всех — владелец аккаунта. Обращение
 * ведёт исполнитель; постановщика у него по смыслу нет, его ставит импорт.
 */
function ticketMine(opts: RecordQueryOpts): FilterGroup | null {
  if (opts.objectTypeKey !== 'ticket' || !opts.filter?.mine) return null;
  return { logic: 'AND', items: [{ field: 'assignee', op: 'eq', value: opts.ctx.userId }] };
}

/** Тело запроса к /records/search: панель-фильтр + команда + условие экрана. */
export function recordQuery(opts: RecordQueryOpts): RecordSearchInput {
  const team: FilterGroup | null = opts.teamId != null
    ? { logic: 'AND', items: [{ field: 'teamId', op: 'eq', value: opts.teamId }] }
    : null;

  // У задач «мои» означает только назначение исполнителем. Старый DSL mine
  // включал автора и участников; персональный срез теперь задаёт сервер.
  const personal = (opts.objectTypeKey === 'task' || opts.objectTypeKey === 'ticket') && opts.filter?.mine;
  const filter = personal ? { ...opts.filter, mine: false } : opts.filter;
  return {
    ...(opts.objectTypeKey ? { objectTypeKey: opts.objectTypeKey } : {}),
    ...(opts.objectTypeKey === 'task' ? taskScopeParams() : {}),
    filter: andGroups(filterToDsl(filter, opts.ctx), team, ticketMine(opts), opts.extra ?? null),
    ...(opts.sort?.length ? { sort: opts.sort } : {}),
  };
}

export interface FetchAllResult {
  rows: RecordFull[];
  /** Сколько записей подходит под условие ВСЕГО — цифра с сервера, не длина rows. */
  total: number;
  /** true — упёрлись в потолок, показано меньше, чем есть. */
  truncated: boolean;
}

/** Сколько страниц тянем одновременно. */
const FETCH_CONCURRENCY = 4;

/**
 * Догрузить все страницы (до потолка). Первая страница даёт total, поэтому
 * количество последующих запросов известно сразу и не приходится опрашивать
 * сервер «а есть ли ещё».
 *
 * Остальные страницы идут пачками по FETCH_CONCURRENCY, а не по одной:
 * запросы независимы, и выстраивать их в очередь означало складывать задержки.
 * На полном потолке это десять последовательных походов — около пяти секунд
 * ожидания при переключении фильтра; пачками получается три захода.
 *
 * onPage вызывается после каждой пачки — чтобы показать первые строки сразу,
 * а не ждать все десять. У контактов ожидание доходило до тридцати секунд, и
 * всё это время список выглядел пустым.
 */
export async function fetchAllRecords(
  body: RecordSearchInput,
  cap: number = FETCH_ALL_CAP,
  onPage?: (partial: FetchAllResult) => void,
): Promise<FetchAllResult> {
  const limit = Math.min(SERVER_PAGE_LIMIT, cap);
  const first = await api.searchRecords({ ...body, page: 1, limit });
  const total = first.meta.total ?? first.data.length;
  const want = Math.min(total, cap);

  // Страницы держим по номерам, а не сваливаем в один массив: пачка приходит
  // вразнобой, а список обязан идти в том же порядке, что и на сервере.
  const byPage: RecordFull[][] = [first.data];
  const flat = (): RecordFull[] => byPage.flat();
  onPage?.({ rows: flat(), total, truncated: total > cap });

  const pages = Math.ceil(want / limit);
  for (let from = 2; from <= pages; from += FETCH_CONCURRENCY) {
    const batch: number[] = [];
    for (let page = from; page < from + FETCH_CONCURRENCY && page <= pages; page += 1) batch.push(page);

    // total уже есть с первой страницы: count(*) на сервере — полный проход
    // по набору, и пересчитывать его на каждой из десяти страниц незачем.
    const results = await Promise.all(
      batch.map((page) => api.searchRecords({ ...body, page, limit, withTotal: false }))
    );
    batch.forEach((page, i) => { byPage[page - 1] = results[i]?.data ?? []; });
    onPage?.({ rows: flat(), total, truncated: total > cap });

    // Записи могли исчезнуть между страницами — тогда сервер отдаёт пусто, и
    // крутиться дальше незачем.
    if (results.some((r) => r.data.length === 0)) break;
  }

  return { rows: flat().slice(0, cap), total, truncated: total > cap };
}

/**
 * Следующая порция списка после потолка: с записи `from` ещё `count` штук.
 * Контакты (3248) и обращения (16 тыс.) упирались в FETCH_ALL_CAP, и остальное
 * было не открыть (жучок №85). `from` кратен SERVER_PAGE_LIMIT — так его
 * выдаёт fetchAllRecords.
 */
export async function fetchMoreRecords(body: RecordSearchInput, from: number, count: number = FETCH_ALL_CAP): Promise<FetchAllResult> {
  const limit = SERVER_PAGE_LIMIT;
  const firstPage = Math.floor(from / limit) + 1;
  const lastPage = firstPage + Math.ceil(count / limit) - 1;
  const rows: RecordFull[] = [];
  let total = 0;
  for (let start = firstPage; start <= lastPage; start += FETCH_CONCURRENCY) {
    const pages: number[] = [];
    for (let page = start; page < start + FETCH_CONCURRENCY && page <= lastPage; page += 1) pages.push(page);
    // Число записей считает только первая страница порции — см. fetchAllRecords.
    const results = await Promise.all(pages.map((page) =>
      api.searchRecords({ ...body, page, limit, ...(page === firstPage ? {} : { withTotal: false }) })));
    for (const r of results) { rows.push(...r.data); if (r.meta.total != null) total = r.meta.total; }
    if (results.some((r) => r.data.length < limit)) break;
  }
  return { rows, total, truncated: from + rows.length < total };
}

/** Контекст транслятора из того, что есть у экрана. */
export function dslContextOf(
  userId: number | undefined,
  statuses: readonly { key: string; active: boolean }[]
): DslContext {
  return { userId: userId ?? 0, statuses, now: new Date() };
}
