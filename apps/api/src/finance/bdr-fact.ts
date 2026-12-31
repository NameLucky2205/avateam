// Факт БДР из 1С:УНФ (GitLab #208): проводки управленческого учёта по месяцам
// и статьи управленческого плана счетов. «Реальное время» — запрос в 1С при
// открытии отчёта: текущий месяц кэшируется на 5 минут, прошлые — на час (их
// перепроводят редко), «Обновить из 1С» сбрасывает кэш года. Не прочитались
// проводки — месяц берётся из регистра «Доходы и расходы», и отчёт об этом
// говорит: там нет затрат 20 и 25, пока месяц не закрыт. Плановые проводки
// (сценарий не «Фактический») в факт не входят: план и факт лежат в одном регистре.

import { t } from '@avateam/shared';
import { onecReaderFor } from '../integrations/onec-documents.js';
import { localizeOnecConfigError } from './fact-cache.js';
import type { OnecIncomeExpense, OnecPeriod, OnecReader } from '../integrations/onec.js';
import { elapsedMonths, monthPeriod, type BdrArticle, type BdrFactMonth } from './bdr-model.js';
import { classifyChart, factFromPostings, type AccountClass } from './bdr-postings.js';
import { mapLimited } from './map-limited.js';
import { factScenarioRefs, isFactScenario } from './scenarios.js';
import { log } from '../logger.js';

const lg = log('finance-bdr');

const CURRENT_MONTH_TTL_MS = 5 * 60_000;
const PAST_MONTH_TTL_MS = 60 * 60_000;
const ARTICLES_TTL_MS = 60 * 60_000;
/** Кнопку «Обновить» можно жать часто — в 1С идём не чаще раза в 30 с. */
const REFRESH_MIN_INTERVAL_MS = 30_000;
/** Сессии 1С:Фреш не бесконечны: не больше трёх месяцев одновременно. */
const CONCURRENCY = 3;

interface Cached<T> { at: number; value: T }
/** Месяц и почему в нём нет затрат 20, 25, 26 (null — проводки прочитаны). */
/** unsorted — в проводках есть сценарии, а отличить план от факта нечем: справочника или «Фактического» нет. */
interface FactMonth { month: BdrFactMonth; costsMissing: string | null; unsorted: boolean }
const monthCache = new Map<string, Cached<FactMonth>>();
const articleCache = new Map<number, Cached<Map<string, BdrArticle>>>();
/** Сценарии факта; null — справочник не прочитался, проводки не отбираем. */
const scenarioCache = new Map<number, Cached<Set<string> | null>>();
const lastRefresh = new Map<string, number>();
const lastArticlesRefresh = new Map<number, number>();

/** Только для тестов: кэш живёт в памяти процесса. */
export function resetBdrCache(): void {
  monthCache.clear(); articleCache.clear(); scenarioCache.clear(); lastRefresh.clear(); lastArticlesRefresh.clear();
}

export interface BdrFactResult { months: BdrFactMonth[]; error: string | null }
type ReaderFor = (accountId: number) => OnecReader;
const defaultReader: ReaderFor = (accountId) => onecReaderFor(accountId);

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('ошибка чтения 1С');
}

const monthLabel = (year: number, month: number) => `${String(month).padStart(2, '0')}.${year}`;

/**
 * Строки месяца: из проводок, а если их не прочитать — из «Доходов и расходов»
 * с причиной. Ни одной проводки за прошедший месяц у работающей фирмы не бывает:
 * пустой ответ — сбой публикации, а не нулевой месяц.
 */
async function monthRows(
  reader: OnecReader, period: OnecPeriod, classes: ReadonlyMap<string, AccountClass>, isCurrent: boolean,
  fact: ReadonlySet<string> | null,
): Promise<{ rows: OnecIncomeExpense[]; costsMissing: string | null; unsorted: boolean }> {
  let costsMissing = t('в плане счетов 1С нет счетов выручки 90.01, 91.01');
  if (classes.size === 0) costsMissing = t('план счетов 1С не получен');
  else if ([...classes.values()].includes('income')) {
    try {
      const all = await reader.managementPostings(period);
      const postings = all.filter((p) => fact ? isFactScenario(p.scenario, fact) : p.scenario === null);
      const unsorted = !fact && all.some((p) => p.scenario !== null);
      if (all.length > 0 || isCurrent) return { rows: factFromPostings(postings, classes), costsMissing: null, unsorted };
      costsMissing = t('1С не вернула ни одной проводки за месяц');
    } catch (e) {
      costsMissing = message(e);
    }
  }
  return { rows: await reader.incomeExpenseTurnovers(period), costsMissing, unsorted: false };
}

/**
 * Факт за наступившие месяцы года. Сбой одного месяца не роняет отчёт:
 * полученные месяцы возвращаются, текст ошибки — в `error`. План счетов нужен,
 * чтобы разобрать проводки: какой счёт доход, какой расход.
 */
export async function bdrFact(
  accountId: number,
  year: number,
  today: { year: number; month: number },
  chart: ReadonlyMap<string, BdrArticle>,
  opts: { fresh?: boolean; now?: () => number; readerFor?: ReaderFor } = {},
): Promise<BdrFactResult> {
  const now = opts.now ?? Date.now;
  const yearKey = `${accountId}:${year}`;
  if (opts.fresh && now() - (lastRefresh.get(yearKey) ?? -Infinity) >= REFRESH_MIN_INTERVAL_MS) {
    lastRefresh.set(yearKey, now());
    for (const key of [...monthCache.keys()]) if (key.startsWith(`${yearKey}-`)) monthCache.delete(key);
    scenarioCache.delete(accountId);
    // План счетов тоже устаревает при добавлении новых субсчетов в 1С (#577);
    // если bdrArticles только что обновил его в рамках этого же refresh, сохраняем свежий снимок.
    const hitArticles = articleCache.get(accountId);
    if (!hitArticles || now() - hitArticles.at >= REFRESH_MIN_INTERVAL_MS) {
      articleCache.delete(accountId);
    }
  }
  const months = elapsedMonths(year, today);
  if (months.length === 0) return { months: [], error: null };
  let reader: OnecReader;
  try { reader = (opts.readerFor ?? defaultReader)(accountId); } catch (e) {
    return { months: [], error: localizeOnecConfigError(e) };
  }
  const classes = classifyChart(chart);
  const fact = await factScenarios(reader, accountId, now);
  const errors: string[] = [];
  const results = await mapLimited(months, CONCURRENCY, async (month): Promise<FactMonth | null> => {
    const key = `${yearKey}-${month}`;
    const isCurrent = year === today.year && month === today.month;
    const hit = monthCache.get(key);
    // Месяц из запасного пути или без отбора по сценарию держим недолго: 1С могла починиться.
    const ttl = isCurrent || hit?.value.costsMissing || hit?.value.unsorted ? CURRENT_MONTH_TTL_MS : PAST_MONTH_TTL_MS;
    if (hit && now() - hit.at < ttl) return hit.value;
    try {
      const { rows, costsMissing, unsorted } = await monthRows(reader, monthPeriod(year, month), classes, isCurrent, fact);
      if (costsMissing) lg.warn({ err: costsMissing, year, month }, 'БДР: проводки месяца из 1С не прочитаны');
      const value: FactMonth = { month: { month, rows, fetchedAt: new Date(now()).toISOString() }, costsMissing, unsorted };
      monthCache.set(key, { at: now(), value });
      return value;
    } catch (e) {
      lg.warn({ err: message(e), year, month }, 'БДР: факт месяца из 1С не получен');
      errors.push(`${monthLabel(year, month)}: ${message(e)}`);
      return null;
    }
  });
  const got = results.filter((m): m is FactMonth => m !== null);
  const missing = got.filter((m) => m.costsMissing)
    .map((m) => `${monthLabel(year, m.month.month)}: ${m.costsMissing}`).sort();
  const unsorted = got.filter((m) => m.unsorted).map((m) => monthLabel(year, m.month.month)).sort();
  const problems = [
    errors.length ? t('Не получены месяцы из 1С — {v0}', { v0: errors.sort().join('; ') }) : '',
    missing.length ? t('Затраты на счетах 20, 25, 26 до закрытия месяца не учтены — проводки 1С не прочитаны: {v0}', { v0: missing.join('; ') }) : '',
    unsorted.length ? t('Проводки 1С со сценарием исключены из факта — нет справочника сценариев или в нём нет «Фактического»: {v0}', { v0: unsorted.join(', ') }) : '',
  ].filter(Boolean);
  return { months: got.map((m) => m.month), error: problems.length ? problems.join('. ') : null };
}

/**
 * Сценарии факта из справочника 1С, час в кэше. Без справочника
 * оставляем только проводки без сценария.
 */
async function factScenarios(reader: OnecReader, accountId: number, now: () => number): Promise<Set<string> | null> {
  const hit = scenarioCache.get(accountId);
  if (hit && now() - hit.at < (hit.value ? ARTICLES_TTL_MS : CURRENT_MONTH_TTL_MS)) return hit.value;
  let value: Set<string> | null = null;
  try {
    const refs = factScenarioRefs(await reader.planningScenarios());
    // Без «Фактического» в справочнике отбор выбросил бы все проводки со сценарием — считаем это «неизвестно».
    value = refs.size > 0 ? refs : null;
  } catch (e) {
    lg.warn({ err: message(e) }, 'БДР: сценарии планирования из 1С не получены — учтены только проводки без сценария');
  }
  scenarioCache.set(accountId, { at: now(), value });
  return value;
}

/** Статьи — управленческий план счетов 1С: код и название по ссылке. Час в кэше; fresh сбрасывает (не чаще раза в 30 с). */
export async function bdrArticles(
  accountId: number,
  opts: { fresh?: boolean; now?: () => number; readerFor?: ReaderFor } = {},
): Promise<Map<string, BdrArticle>> {
  const now = opts.now ?? Date.now;
  if (opts.fresh && now() - (lastArticlesRefresh.get(accountId) ?? -Infinity) >= REFRESH_MIN_INTERVAL_MS) {
    lastArticlesRefresh.set(accountId, now());
    articleCache.delete(accountId);
  }
  const hit = articleCache.get(accountId);
  if (hit && now() - hit.at < ARTICLES_TTL_MS) return hit.value;
  const list = await (opts.readerFor ?? defaultReader)(accountId).managementAccounts();
  const value = new Map(list.map((a) => [a.ref, {
    ref: a.ref, code: a.code, title: a.title, parentRef: a.parentRef, deleted: a.deleted,
  }]));
  articleCache.set(accountId, { at: now(), value });
  return value;
}
