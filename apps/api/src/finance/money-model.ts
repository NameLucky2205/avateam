// Деньги из 1С:УНФ («Финансы»): движение по статьям ДДС или по контрагентам за
// ряд месяцев и остатки по счетам. Здесь только сборка отчёта из уже
// прочитанного — без 1С и базы, поэтому проверяется тестами целиком.

import { i18n, intlLocale, t } from '@avateam/shared';
import type {
  OnecCatalogItem, OnecMoneyBalance, OnecMoneyMovement, OnecMoneyParty, OnecMoneyPlace, OnecMoneyPlaceKind, OnecPartyCatalog,
} from '../integrations/onec.js';
import { factScenarioRefs, isFactScenario } from './scenarios.js';

export type MoneySection = 'income' | 'outcome' | 'transfer';
/** Разрез таблицы: по статьям ДДС или по тем, с кем движение (контрагент, сотрудник, налог). */
export type MoneyCut = 'item' | 'party';
/**
 * Источник: движение денег или доходы и расходы по оплате (кассовый метод 1С) —
 * то, что 1С при оплате относит к доходам и расходам, по тем же статьям ДДС.
 */
export type MoneySource = 'money' | 'cash';
export interface MoneyMonth { key: string; movements: OnecMoneyMovement[]; fetchedAt: string }
export interface MoneyRow<Value extends number | null = number | null> {
  section: MoneySection;
  ref: string | null;
  /** Справочник контрагента в разрезе «party»; у статей — null. */
  catalog: OnecPartyCatalog | null;
  title: string;
  /** Папка статьи или вид контрагента («Сотрудник», «Налог») — чтобы одноимённые не путались. */
  group: string | null;
  /** null — не удалось отделить внутренние переводы. */
  byMonth: Value[];
  total: Value;
}
export interface MoneyAccount {
  ref: string | null;
  kind: OnecMoneyPlaceKind;
  title: string;
  /** null — остатки из 1С не прочитаны. */
  balance: number | null;
  /** Последний месяц периода с движением по счёту, ГГГГ-ММ: отстаёт — выписки сюда не приходят. */
  lastMonth: string | null;
  /** Приход и расход по счёту по колонкам периода, переводы между своими счетами включены. */
  income: number[];
  outcome: number[];
}
export interface MoneyReport {
  source: MoneySource;
  /** Колонки — месяцы периода, ГГГГ-ММ. */
  columns: string[];
  /** Месяцы, прочитанные из 1С (будущие и несчитанные — нет). */
  months: string[];
  by: MoneyCut;
  asOf: string | null;
  accounts: MoneyAccount[];
  balanceTotal: number | null;
  rows: MoneyRow[];
  /** Месяцы с неразрешёнными ссылками на статьи ДДС. */
  incompleteMonths?: string[];
  income: Array<number | null>;
  outcome: Array<number | null>;
  /** null — из-за пропавшей статьи невозможно проверить чистый поток. */
  net: Array<number | null>;
  /** Переводы между своими счетами: приход минус расход. Не ноль — статья перевода размечена не везде. */
  transfers: number[];
  /** Плановые сценарии, отброшенные из факта: название и оборот за период. */
  planExcluded: Array<{ title: string; amount: number }>;
  error: string | null;
}
export interface BuildMoneyInput {
  /** По умолчанию — движение денег. */
  source?: MoneySource;
  columns: readonly string[];
  by: MoneyCut;
  months: readonly MoneyMonth[];
  items: ReadonlyMap<string, OnecCatalogItem>;
  scenarios: readonly OnecCatalogItem[];
  /** null — остатки не прочитаны. */
  balances: readonly OnecMoneyBalance[] | null;
  placeTitles: ReadonlyMap<string, string>;
  /** Названия контрагентов, сотрудников, налогов по ссылке; нужны только в разрезе «party». */
  partyTitles: ReadonlyMap<string, string>;
  error: string | null;
}

/** Перевод — по началу названия: «Комиссия за снятие наличных» и «Услуги инкассации» — это расходы. */
const TRANSFER_TITLE = /^\s*(перемещени|перевод\s+(между|на\s+другой|с\s+другого)|снятие\s+наличн|взнос\s+наличн|сдача\s+наличн|инкассаци)/i;
const NOT_TRANSFER = /комисси|услуг|процент|штраф/i;
const SECTION_ORDER: Record<MoneySection, number> = { income: 0, outcome: 1, transfer: 2 };
export const PARTY_KIND: Record<OnecPartyCatalog, string> = {
  Catalog_Контрагенты: i18n('Контрагент'), Catalog_Сотрудники: i18n('Сотрудник'), Catalog_ВидыНалогов: i18n('Налог'),
  Catalog_БанковскиеСчета: i18n('Свой счёт'), ChartOfAccounts_Управленческий: i18n('Счёт учёта'),
};
const round2 = (v: number) => Math.round(v * 100) / 100;

/** Статья перевода между своими счетами: не доход и не расход, а перекладывание денег. */
export function isTransferItem(item: Pick<OnecCatalogItem, 'title' | 'predefined'> | undefined): boolean {
  if (!item || NOT_TRANSFER.test(item.title)) return false;
  return TRANSFER_TITLE.test(item.title) || /^Перемещени/i.test(item.predefined ?? '');
}

const placeKey = (p: OnecMoneyPlace) => `${p.kind}:${p.ref ?? ''}`;

export function placeTitle(p: OnecMoneyPlace, titles: ReadonlyMap<string, string>): string {
  const title = p.ref ? titles.get(p.ref) : undefined;
  if (title) return title;
  return p.kind === 'cash' ? t('Касса без названия') : p.kind === 'bank' ? t('Счёт без названия') : t('Без счёта');
}

export function partyTitle(p: OnecMoneyParty, titles: ReadonlyMap<string, string>): string {
  const title = p.ref ? titles.get(p.ref) : undefined;
  if (title) return title;
  if (!p.ref) return t('Без контрагента');
  return p.catalog ? t('{v0} без названия', { v0: t(PARTY_KIND[p.catalog]) }) : t('Не из справочника контрагентов');
}

/** Правило факта, общее с БДР: при сбое справочника подтверждены только строки без сценария. */
export function factFilter(scenarios: readonly OnecCatalogItem[]): (scenarioRef: string | null) => boolean {
  const fact = factScenarioRefs(scenarios);
  return (ref) => isFactScenario(ref, fact);
}

/** Пустая статья допустима. У пропавших статей проверяем каждую ссылку в каждом месяце отдельно. */
function unknownItemBalances(
  months: readonly MoneyMonth[], items: ReadonlyMap<string, OnecCatalogItem>, isFact: (ref: string | null) => boolean,
): Map<string, Map<string, number>> {
  const balances = new Map<string, Map<string, number>>();
  for (const month of months) {
    for (const mv of month.movements) {
      if (mv.itemRef === null || items.has(mv.itemRef) || !isFact(mv.scenarioRef)) continue;
      const byItem = balances.get(month.key) ?? new Map<string, number>();
      byItem.set(mv.itemRef, (byItem.get(mv.itemRef) ?? 0) + mv.income - mv.outcome);
      balances.set(month.key, byItem);
    }
  }
  return balances;
}

export function monthsWithUnknownItems(
  months: readonly MoneyMonth[], items: ReadonlyMap<string, OnecCatalogItem>, isFact: (ref: string | null) => boolean,
): string[] {
  return [...unknownItemBalances(months, items, isFact).keys()];
}

interface Context { input: BuildMoneyInput; column: Map<string, number>; isFact: (m: OnecMoneyMovement) => boolean; zeros: () => number[] }

/** Строки разреза: приход — в поступления, расход — в выплаты; переводы — отдельно и только у статей. */
function rowsOf(ctx: Context): MoneyRow<number>[] {
  const { input } = ctx;
  const rows = new Map<string, MoneyRow<number>>();
  const add = (section: MoneySection, mv: OnecMoneyMovement, col: number, value: number) => {
    if (value === 0) return;
    const byParty = input.by === 'party' && section !== 'transfer';
    const key = byParty ? `${section}:${mv.party.catalog}:${mv.party.ref}` : `${section}:${mv.itemRef ?? ''}`;
    const item = mv.itemRef ? input.items.get(mv.itemRef) : undefined;
    const parent = item?.parentRef ? input.items.get(item.parentRef) : undefined;
    const row = rows.get(key) ?? (byParty
      ? { section, ref: mv.party.ref, catalog: mv.party.catalog, title: partyTitle(mv.party, input.partyTitles),
          group: mv.party.catalog ? t(PARTY_KIND[mv.party.catalog]) : null, byMonth: ctx.zeros(), total: 0 }
      : { section, ref: mv.itemRef, catalog: null, title: item?.title ?? (mv.itemRef ? t('Статья не найдена в 1С') : t('Без статьи')),
          group: parent?.title ?? null, byMonth: ctx.zeros(), total: 0 });
    rows.set(key, { ...row, byMonth: row.byMonth.map((v, i) => (i === col ? v + value : v)) });
  };
  for (const m of input.months) {
    const col = ctx.column.get(m.key);
    if (col === undefined) continue;
    for (const mv of m.movements) {
      if (!ctx.isFact(mv)) continue;
      if (isTransferItem(mv.itemRef ? input.items.get(mv.itemRef) : undefined)) {
        add('transfer', mv, col, mv.income - mv.outcome);
      } else {
        add('income', mv, col, mv.income);
        add('outcome', mv, col, mv.outcome);
      }
    }
  }
  return [...rows.values()]
    .map((r) => {
      const byMonth = r.byMonth.map(round2);
      return { ...r, byMonth, total: round2(byMonth.reduce((s, v) => s + v, 0)) };
    })
    .sort((a, b) => SECTION_ORDER[a.section] - SECTION_ORDER[b.section] || Math.abs(b.total) - Math.abs(a.total));
}

function sumBy(ctx: Context, rows: readonly MoneyRow[], section: MoneySection): number[] {
  return ctx.zeros().map((_, i) => round2(rows.filter((r) => r.section === section).reduce((s, r) => s + (r.byMonth[i] ?? 0), 0)));
}

/** Счета и кассы: все, у кого есть остаток или движение за период, крупные остатки — сверху. */
function accountRows(ctx: Context): MoneyAccount[] {
  const { input } = ctx;
  const accounts = new Map<string, MoneyAccount>();
  const noBalance = input.balances === null;
  const touch = (place: OnecMoneyPlace): MoneyAccount => accounts.get(placeKey(place)) ?? {
    ...place, title: placeTitle(place, input.placeTitles), balance: noBalance ? null : 0, lastMonth: null,
    income: ctx.zeros(), outcome: ctx.zeros(),
  };
  for (const b of input.balances ?? []) {
    const cur = touch(b.place);
    accounts.set(placeKey(b.place), { ...cur, balance: round2((cur.balance ?? 0) + b.amount) });
  }
  for (const m of input.months) {
    const col = ctx.column.get(m.key);
    if (col === undefined) continue;
    for (const mv of m.movements) {
      if (!ctx.isFact(mv) || (mv.income === 0 && mv.outcome === 0)) continue;
      const cur = touch(mv.place);
      const at = (values: number[], add: number) => values.map((v, i) => (i === col ? round2(v + add) : v));
      const lastMonth = cur.lastMonth && cur.lastMonth > m.key ? cur.lastMonth : m.key;
      accounts.set(placeKey(mv.place), { ...cur, lastMonth, income: at(cur.income, mv.income), outcome: at(cur.outcome, mv.outcome) });
    }
  }
  return [...accounts.values()].sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0) || a.title.localeCompare(b.title, intlLocale()));
}

function plannedExcluded(ctx: Context): MoneyReport['planExcluded'] {
  const titles = new Map(ctx.input.scenarios.map((s) => [s.ref, s.title]));
  const byScenario = new Map<string, number>();
  for (const m of ctx.input.months) {
    if (!ctx.column.has(m.key)) continue;
    for (const mv of m.movements) {
      if (ctx.isFact(mv)) continue;
      const title = titles.get(mv.scenarioRef ?? '') ?? t('Сценарий не найден в 1С');
      byScenario.set(title, (byScenario.get(title) ?? 0) + mv.income + mv.outcome);
    }
  }
  return [...byScenario].map(([title, amount]) => ({ title, amount: round2(amount) }));
}

export function buildMoneyReport(input: BuildMoneyInput): MoneyReport {
  const isFactRef = factFilter(input.scenarios);
  const known = factScenarioRefs(input.scenarios).size > 0;
  const ctx: Context = {
    input, column: new Map(input.columns.map((c, i) => [c, i])),
    isFact: (m) => isFactRef(m.scenarioRef), zeros: () => input.columns.map(() => 0),
  };
  const read = input.months.filter((m) => ctx.column.has(m.key));
  const unsorted = !known && read.some((m) => m.movements.some((mv) => mv.scenarioRef !== null));
  const rows = rowsOf(ctx);
  const income = sumBy(ctx, rows, 'income');
  const outcome = sumBy(ctx, rows, 'outcome');
  // Кассовый метод не включает переводы. Обороты счетов доступны при любом состоянии справочника.
  const missing = unknownItemBalances(input.source === 'cash' ? [] : read, input.items, isFactRef);
  const incompleteMonths = [...missing.keys()];
  const verified = (values: number[]) => missing.size
    ? values.map((value, i) => missing.has(input.columns[i]!) ? null : value) : values;
  const transfers = sumBy(ctx, rows.filter((r) => r.section === 'transfer'), 'transfer');
  // Классификация пропавшей статьи не меняет поток, только если её приход равен расходу.
  const unverifiedNet = input.columns.filter((month, i) => {
    const balances = missing.get(month);
    return balances && (transfers[i] !== 0 || [...balances.values()].some((value) => round2(value) !== 0));
  });
  const differences = transfers.flatMap((amount, i) => amount === 0 ? [] : [input.columns[i] + ' — ' + amount.toLocaleString(intlLocale())]);
  const notes = [
    input.error ? t(input.error) : null,
    differences.length ? t('Переводы между своими счетами требуют сверки. Разница по месяцам (₽) — {v0}', { v0: differences.join(', ') }) : null,
    missing.size ? t('В 1С не найдена часть статей ДДС за {v0}. Внутренние переводы неотличимы от других платежей. Поступления и выплаты за эти месяцы и итоги периода неполные', { v0: incompleteMonths.join(', ') }) : null,
    unverifiedNet.length ? t('Чистый поток за {v0} и итог за период скрыты до сверки переводов', { v0: unverifiedNet.join(', ') }) : null,
    unsorted ? t('Движения 1С со сценарием исключены из факта — нет справочника сценариев или в нём нет «Фактического»') : null,
  ].filter(Boolean);
  return {
    source: input.source ?? 'money',
    columns: [...input.columns],
    months: read.map((m) => m.key).sort(),
    by: input.by,
    // Как у БДР — по самому старому месяцу: прошлые месяцы живут в кэше дольше текущего.
    asOf: read.map((m) => m.fetchedAt).sort()[0] ?? null,
    accounts: accountRows(ctx),
    balanceTotal: input.balances === null ? null : round2((input.balances ?? []).reduce((s, b) => s + b.amount, 0)),
    rows: missing.size ? rows.map((r) => r.section === 'transfer' ? r : { ...r, byMonth: verified(r.byMonth), total: null }) : rows,
    incompleteMonths,
    income: verified(income),
    outcome: verified(outcome),
    net: income.map((v, i) => unverifiedNet.includes(input.columns[i]!) ? null : round2(v - (outcome[i] ?? 0))),
    transfers,
    planExcluded: plannedExcluded(ctx),
    error: notes.length ? notes.join('. ') : null,
  };
}
