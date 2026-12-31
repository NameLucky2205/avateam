// Деньги из 1С:УНФ по запросу — как факт БДР: текущий месяц и остатки живут в
// кэше 5 минут, прошлые месяцы и справочники — час, «Обновить из 1С» сбрасывает
// всё по аккаунту, но в 1С ходит не чаще раза в 30 секунд. Сбой одного месяца
// или справочника не роняет отчёт: что получено — показываем, что нет — пишем
// в `error`. В 1С одновременно не больше трёх запросов: сессии Фреша не бесконечны.

import { t } from '@avateam/shared';
import { onecReaderFor } from '../integrations/onec-documents.js';
import { localizeOnecConfigError } from './fact-cache.js';
import type {
  OnecCashMethodTurnover, OnecCatalogItem, OnecMoneyBalance, OnecMoneyMovement, OnecMoneyParty, OnecMoneyPlace, OnecMoneyRecord,
  OnecPartyCatalog, OnecReader,
} from '../integrations/onec.js';
import { monthPeriod } from './bdr-model.js';
import { mapLimited } from './map-limited.js';
import { isElapsed, type MonthKey } from './money-periods.js';
import { factFilter, isTransferItem, type MoneyMonth, type MoneySource } from './money-model.js';
import { log } from '../logger.js';

const lg = log('finance-money');

const CURRENT_MONTH_TTL_MS = 5 * 60_000;
const PAST_MONTH_TTL_MS = 60 * 60_000;
const BALANCE_TTL_MS = 5 * 60_000;
const REFERENCE_TTL_MS = 60 * 60_000;
/** «Обновить» и дочитывание новых статей — не чаще раза в 30 с. */
const REFRESH_MIN_INTERVAL_MS = 30_000;
const CONCURRENCY = 3;

interface Cached<T> { at: number; value: T }
interface Catalogs { items: Map<string, OnecCatalogItem>; scenarios: OnecCatalogItem[] }
export interface MoneyReference extends Catalogs {
  /** Названия счетов и касс по ссылке; пустая строка — 1С названия не вернула. */
  placeTitles: Map<string, string>;
  /** Названия контрагентов, сотрудников, налогов — только тех, что понадобились. */
  partyTitles: Map<string, string>;
}
export interface MoneyFact {
  months: MoneyMonth[];
  /** null — остатки не прочитаны (не путать с «денег нет»). */
  balances: OnecMoneyBalance[] | null;
  reference: MoneyReference;
  error: string | null;
}
export interface MoneyPaymentsFact { records: Array<OnecMoneyRecord & { key: string }>; reference: MoneyReference; error: string | null }
type ReaderFor = (accountId: number) => OnecReader;
export interface MoneyReadOptions { fresh?: boolean; now?: () => number; readerFor?: ReaderFor }
/** Кассовый метод — те же статьи ДДС, но без счёта и контрагента: строка оборотов становится движением «без счёта». */
const cashMovement = (t: OnecCashMethodTurnover): OnecMoneyMovement => ({
  itemRef: t.itemRef, place: { ref: null, kind: 'other' }, party: { ref: null, catalog: null }, scenarioRef: null,
  income: t.income, outcome: t.outcome,
});
type Options = MoneyReadOptions;
const defaultReader: ReaderFor = (accountId) => onecReaderFor(accountId);

const monthCache = new Map<string, Cached<MoneyMonth>>();
const recordCache = new Map<string, Cached<OnecMoneyRecord[]>>();
const balanceCache = new Map<number, Cached<OnecMoneyBalance[]>>();
const catalogCache = new Map<number, Cached<Catalogs>>();
const titleCache = new Map<number, Cached<Map<string, string>>>();
const partyCache = new Map<number, Cached<Map<string, string>>>();
const lastRefresh = new Map<number, number>();

/** Только для тестов: кэш живёт в памяти процесса. */
export function resetMoneyCache(): void {
  for (const c of [monthCache, recordCache, balanceCache, catalogCache, titleCache, partyCache, lastRefresh]) c.clear();
}

const message = (e: unknown) => (e instanceof Error ? e.message : t('ошибка чтения 1С'));
const label = (m: MonthKey) => `${String(m.month).padStart(2, '0')}.${m.year}`;
const alive = <T>(hit: Cached<T> | undefined, ttl: number, now: number): hit is Cached<T> => !!hit && now - hit.at < ttl;
/** Справочник неполон, но моложе 30 с — не перечитываем: битую ссылку не тянем на каждом запросе. */
const tooSoon = (hit: Cached<unknown>, now: number) => now - hit.at < REFRESH_MIN_INTERVAL_MS;
const monthTtl = (m: MonthKey, today: { year: number; month: number }) =>
  (m.year === today.year && m.month === today.month ? CURRENT_MONTH_TTL_MS : PAST_MONTH_TTL_MS);

/** «Обновить из 1С»: сбросить всё по аккаунту, но не чаще раза в 30 секунд. */
function refresh(accountId: number, now: number): void {
  if (now - (lastRefresh.get(accountId) ?? 0) < REFRESH_MIN_INTERVAL_MS) return;
  lastRefresh.set(accountId, now);
  for (const cache of [monthCache, recordCache]) {
    for (const key of [...cache.keys()]) if (key.startsWith(`${accountId}:`)) cache.delete(key);
  }
  for (const cache of [balanceCache, catalogCache, titleCache, partyCache]) cache.delete(accountId);
}

/** Месяцы по одному через общий лимит: сбой месяца пишется в errors, остальные читаются. */
async function perMonth<T>(
  periods: readonly MonthKey[], today: { year: number; month: number }, errors: string[],
  read: (m: MonthKey) => Promise<T>,
): Promise<Array<{ m: MonthKey; value: T }>> {
  const got = await mapLimited(periods.filter((m) => isElapsed(m, today)), CONCURRENCY, async (m): Promise<{ m: MonthKey; value: T } | null> => {
    try { return { m, value: await read(m) }; } catch (e) {
      lg.warn({ err: message(e), month: m.key }, 'Деньги: месяц из 1С не получен');
      errors.push(`${label(m)}: ${message(e)}`);
      return null;
    }
  });
  return got.filter((x): x is { m: MonthKey; value: T } => x !== null);
}

async function cachedMonth<T>(cache: Map<string, Cached<T>>, key: string, ttl: number, now: () => number, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (alive(hit, ttl, now())) return hit.value;
  const value = await read();
  cache.set(key, { at: now(), value });
  return value;
}

/** Статьи ДДС и сценарии: перечитываются, если в движении есть ссылка, которой в кэше нет. */
async function catalogs(reader: OnecReader, accountId: number, now: () => number, rows: ReadonlyArray<{ itemRef: string | null; scenarioRef: string | null }>): Promise<Catalogs> {
  const items = new Set(rows.map((r) => r.itemRef).filter((r): r is string => r !== null));
  const scenarios = new Set(rows.map((r) => r.scenarioRef).filter((r): r is string => r !== null));
  const hit = catalogCache.get(accountId);
  const complete = (c: Catalogs) => [...items].every((r) => c.items.has(r)) && [...scenarios].every((r) => c.scenarios.some((s) => s.ref === r));
  if (alive(hit, REFERENCE_TTL_MS, now()) && (complete(hit.value) || tooSoon(hit, now()))) return hit.value;
  const [list, scenarioList] = await Promise.all([reader.cashflowItems(), reader.planningScenarios()]);
  const value = { items: new Map(list.map((i) => [i.ref, i])), scenarios: scenarioList };
  catalogCache.set(accountId, { at: now(), value });
  return value;
}

async function balances(reader: OnecReader, accountId: number, now: () => number): Promise<OnecMoneyBalance[]> {
  const hit = balanceCache.get(accountId);
  if (alive(hit, BALANCE_TTL_MS, now())) return hit.value;
  const value = await reader.moneyBalances();
  balanceCache.set(accountId, { at: now(), value });
  return value;
}

/**
 * Названия по ссылкам с дочитыванием недостающих: кэш живёт час от полного
 * чтения, ссылка, которую 1С не вернула, помечается пустой строкой — поэтому
 * битая ссылка не перечитывается, а новая дочитывается сразу.
 */
async function titles(
  cache: Map<number, Cached<Map<string, string>>>, accountId: number, wanted: readonly string[], now: () => number,
  read: (missing: string[], full: boolean) => Promise<OnecCatalogItem[]>,
): Promise<Map<string, string>> {
  const hit = cache.get(accountId);
  const known = alive(hit, REFERENCE_TTL_MS, now()) ? hit : null;
  if (known && wanted.every((r) => known.value.has(r))) return known.value;
  const missing = wanted.filter((r) => !known?.value.has(r));
  const found = new Map((await read(missing, !known)).map((c): [string, string] => [c.ref, c.title]));
  const value = new Map([...(known?.value ?? []), ...missing.map((r): [string, string] => [r, found.get(r) ?? '']), ...found]);
  cache.set(accountId, { at: known?.at ?? now(), value });
  return value;
}

/** Счета и кассы: кассы — справочником целиком, банковские счета — только свои, по ссылкам. */
function placeTitles(reader: OnecReader, accountId: number, places: readonly OnecMoneyPlace[], now: () => number) {
  const banks = [...new Set(places.filter((p) => p.kind === 'bank' && p.ref).map((p) => p.ref as string))];
  return titles(titleCache, accountId, banks, now, async (missing, full) => {
    const [desks, accounts] = await Promise.all([full ? reader.cashDesks() : [], reader.bankAccountTitles(missing)]);
    return [...desks, ...accounts];
  });
}

/** Контрагенты, сотрудники, налоги: по справочникам и только нужные ссылки. */
function partyTitles(reader: OnecReader, accountId: number, parties: readonly OnecMoneyParty[], now: () => number) {
  const wanted = parties.filter((p): p is { ref: string; catalog: OnecPartyCatalog } => !!p.ref && !!p.catalog);
  return titles(partyCache, accountId, [...new Set(wanted.map((p) => p.ref))], now, async (missing) => {
    const byCatalog = new Map<OnecPartyCatalog, string[]>();
    for (const p of wanted) if (missing.includes(p.ref)) byCatalog.set(p.catalog, [...new Set([...(byCatalog.get(p.catalog) ?? []), p.ref])]);
    const out: OnecCatalogItem[] = [];
    for (const [catalog, refs] of byCatalog) out.push(...await reader.partyTitles(catalog, refs));
    return out;
  });
}

/** Справочники для отчёта; сбой каждого — в problems, отчёт собирается с тем, что есть. */
async function reference(
  reader: OnecReader, accountId: number, now: () => number, problems: string[],
  rows: ReadonlyArray<{ itemRef: string | null; scenarioRef: string | null; place: OnecMoneyPlace; party: OnecMoneyParty }>,
  parties: boolean, extraPlaces: readonly OnecMoneyPlace[] = [],
): Promise<MoneyReference> {
  const cat = await catalogs(reader, accountId, now, rows).catch((e: unknown): Catalogs => {
    problems.push(t('Статьи ДДС и сценарии из 1С не получены: {v0}', { v0: message(e) }));
    return { items: new Map(), scenarios: [] };
  });
  const places = await placeTitles(reader, accountId, [...extraPlaces, ...rows.map((r) => r.place)], now).catch((e: unknown) => {
    problems.push(t('Названия счетов и касс из 1С не получены: {v0}', { v0: message(e) }));
    return new Map<string, string>();
  });
  // Названия — только тех, кто попадёт в таблицу: без плановых движений и переводов между своими счетами.
  const isFact = factFilter(cat.scenarios);
  const shown = rows.filter((r) => isFact(r.scenarioRef) && !isTransferItem(r.itemRef ? cat.items.get(r.itemRef) : undefined));
  const party = parties
    ? await partyTitles(reader, accountId, shown.map((r) => r.party), now).catch((e: unknown) => {
      problems.push(t('Названия контрагентов из 1С не получены: {v0}', { v0: message(e) }));
      return new Map<string, string>();
    })
    : new Map<string, string>();
  return { ...cat, placeTitles: places, partyTitles: party };
}

function openReader(accountId: number, opts: Options): OnecReader | string {
  try { return (opts.readerFor ?? defaultReader)(accountId); } catch (e) { return localizeOnecConfigError(e); }
}
const emptyReference = (): MoneyReference => ({ items: new Map(), scenarios: [], placeTitles: new Map(), partyTitles: new Map() });
const joinErrors = (monthErrors: string[], problems: string[]) => {
  const all = [...(monthErrors.length ? [t('Не получены месяцы из 1С — {v0}', { v0: [...monthErrors].sort().join('; ') })] : []), ...problems];
  for (const p of problems) lg.warn({ err: p }, 'Деньги: часть данных 1С не получена');
  return all.length ? all.join('. ') : null;
};

/**
 * Обороты за месяцы периода, остатки и справочники. parties — читать названия
 * контрагентов; source 'cash' — доходы и расходы по оплате вместо движения денег.
 */
export async function moneyFact(
  accountId: number, periods: readonly MonthKey[], today: { year: number; month: number },
  opts: Options & { parties?: boolean; source?: MoneySource } = {},
): Promise<MoneyFact> {
  const now = opts.now ?? Date.now;
  if (opts.fresh) refresh(accountId, now());
  const reader = openReader(accountId, opts);
  if (typeof reader === 'string') return { months: [], balances: null, reference: emptyReference(), error: reader };
  const monthErrors: string[] = [], problems: string[] = [];
  // По шагам, чтобы в 1С не уходило больше трёх запросов сразу: месяцы, остатки, справочники, названия.
  const cash = opts.source === 'cash';
  const movements = async (m: MonthKey) => (cash
    ? (await reader.cashMethodTurnovers(monthPeriod(m.year, m.month))).map(cashMovement)
    : reader.moneyMovements(monthPeriod(m.year, m.month)));
  const got = await perMonth(periods, today, monthErrors, (m) => cachedMonth(monthCache, `${accountId}:${cash ? 'cash:' : ''}${m.key}`, monthTtl(m, today), now,
    async (): Promise<MoneyMonth> => ({ key: m.key, movements: await movements(m), fetchedAt: new Date(now()).toISOString() })));
  const months = got.map((g) => g.value);
  const bal = await balances(reader, accountId, now).catch((e: unknown) => {
    problems.push(t('Остатки денег из 1С не получены: {v0}', { v0: message(e) }));
    return null;
  });
  const rows = months.flatMap((m) => m.movements);
  const ref = await reference(reader, accountId, now, problems, rows, opts.parties === true, (bal ?? []).map((b) => b.place));
  return { months, balances: bal, reference: ref, error: joinErrors(monthErrors, problems) };
}

/** Платежи за месяцы периода — для расшифровки строки до документа. */
export async function moneyPayments(
  accountId: number, periods: readonly MonthKey[], today: { year: number; month: number }, opts: Options = {},
): Promise<MoneyPaymentsFact> {
  const now = opts.now ?? Date.now;
  const reader = openReader(accountId, opts);
  if (typeof reader === 'string') return { records: [], reference: emptyReference(), error: reader };
  const monthErrors: string[] = [], problems: string[] = [];
  const got = await perMonth(periods, today, monthErrors, (m) => cachedMonth(recordCache, `${accountId}:${m.key}`, monthTtl(m, today), now,
    () => reader.moneyRecords(monthPeriod(m.year, m.month))));
  const records = got.flatMap((g) => g.value.map((r) => ({ ...r, key: g.m.key })));
  // Названия контрагентов — потом и только для отобранных платежей: за год их сотни.
  const ref = await reference(reader, accountId, now, problems, records, false);
  return { records, reference: ref, error: joinErrors(monthErrors, problems) };
}

/** Названия контрагентов, сотрудников, налогов для отобранных строк; сбой — пустая карта и текст ошибки. */
export async function moneyPartyTitles(
  accountId: number, parties: readonly OnecMoneyParty[], opts: Options = {},
): Promise<{ titles: Map<string, string>; error: string | null }> {
  const now = opts.now ?? Date.now;
  const reader = openReader(accountId, opts);
  if (typeof reader === 'string') return { titles: new Map(), error: reader };
  try { return { titles: await partyTitles(reader, accountId, parties, now), error: null }; } catch (e) {
    lg.warn({ err: message(e) }, 'Деньги: названия контрагентов из 1С не получены');
    return { titles: new Map(), error: t('Названия контрагентов из 1С не получены: {v0}', { v0: message(e) }) };
  }
}
