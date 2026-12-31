// Расшифровка строки или ячейки отчёта о деньгах до платежа: дата, документ,
// с кем, счёт, статья, сумма. Отбор — по тем же правилам, что и таблица: только
// факт, переводы между своими счетами отдельно, разрез «статья» или «контрагент».

import { t } from '@avateam/shared';
import type { OnecCatalogItem, OnecMoneyRecord, OnecPartyCatalog } from '../integrations/onec.js';
import { enrichMoneyPayments } from './erp-links.js';
import { moneyPartyTitles, moneyPayments, type MoneyReadOptions, type MoneyReference } from './money-fact.js';
import { factFilter, isTransferItem, PARTY_KIND, partyTitle, placeTitle, type MoneyCut, type MoneySection } from './money-model.js';
import type { MonthKey } from './money-periods.js';

export interface MoneyPayment {
  date: string;
  /** Месяц платежа, ГГГГ-ММ. */
  month: string;
  document: string;
  party: string;
  partyKind: string | null;
  account: string;
  item: string;
  amount: number;
  /** Карточка контрагента в ERP (если сопоставлена). */
  counterpartyId?: number | null;
  /** Сделка или договор в ERP (если платёж однозначно привязан). */
  caseId?: number | null;
}
export interface MoneyDetails { payments: MoneyPayment[]; count: number; total: number; truncated: boolean; error: string | null }
export interface DetailsFilter {
  section: MoneySection;
  by: MoneyCut;
  /** Ссылка статьи или контрагента строки; null — «Без статьи» / «Без контрагента». */
  ref: string | null;
  catalog: OnecPartyCatalog | null;
  /** Только этот месяц (клик по ячейке); null — весь период. */
  month: string | null;
}
type Rec = OnecMoneyRecord & { key: string };

/** Больше 500 строк человек всё равно не прочтёт; итог и число считаются по всем. */
export const MAX_PAYMENTS = 500;
const round2 = (v: number) => Math.round(v * 100) / 100;

/** «Document_РасходСоСчета» → «Расход со счета»: имя вида документа 1С — то, что видит бухгалтер. */
export function documentLabel(type: string): string {
  const words = type.replace(/^Document_/, '').split(/(?=[А-ЯЁ])/u).filter(Boolean);
  if (words.length === 0) return t('Документ');
  return [words[0], ...words.slice(1).map((w) => w.toLowerCase())].join(' ');
}

/** Платежи строки: сумма — приход или расход по разделу, у перевода — приход минус расход. */
export function selectPayments(
  records: readonly Rec[], ref: Pick<MoneyReference, 'items' | 'scenarios'>, filter: DetailsFilter,
): Array<{ record: Rec; amount: number }> {
  const isFact = factFilter(ref.scenarios);
  const transfer = (r: Rec) => isTransferItem(r.itemRef ? ref.items.get(r.itemRef) : undefined);
  return records.flatMap((r) => {
    if (!isFact(r.scenarioRef) || (filter.month && r.key !== filter.month)) return [];
    if ((filter.section === 'transfer') !== transfer(r)) return [];
    const own = filter.by === 'party' && filter.section !== 'transfer'
      ? r.party.ref === filter.ref && r.party.catalog === filter.catalog
      : r.itemRef === filter.ref;
    if (!own) return [];
    const amount = filter.section === 'income' ? r.income : filter.section === 'outcome' ? r.outcome : round2(r.income - r.outcome);
    return amount === 0 ? [] : [{ record: r, amount }];
  });
}

function itemTitle(items: ReadonlyMap<string, OnecCatalogItem>, itemRef: string | null): string {
  return itemRef ? items.get(itemRef)?.title ?? t('Статья не найдена в 1С') : t('Без статьи');
}

export async function moneyDetails(
  accountId: number, periods: readonly MonthKey[], today: { year: number; month: number }, filter: DetailsFilter,
  opts: MoneyReadOptions = {},
): Promise<MoneyDetails> {
  // Клик по ячейке — платежи одного месяца: остальные месяцы периода не читаем.
  const scope = filter.month ? periods.filter((p) => p.key === filter.month) : periods;
  const fact = await moneyPayments(accountId, scope, today, opts);
  const selected = selectPayments(fact.records, fact.reference, filter)
    .sort((a, b) => b.record.date.localeCompare(a.record.date));
  const shown = selected.slice(0, MAX_PAYMENTS);
  const names = await moneyPartyTitles(accountId, shown.map((s) => s.record.party), opts);
  const rawPayments = shown.map(({ record: r, amount }) => ({
    record: r,
    payment: {
      date: r.date.slice(0, 10), month: r.key, document: documentLabel(r.document.type),
      party: partyTitle(r.party, names.titles), partyKind: r.party.catalog ? t(PARTY_KIND[r.party.catalog]) : null,
      account: placeTitle(r.place, fact.reference.placeTitles), item: itemTitle(fact.reference.items, r.itemRef), amount,
    },
  }));
  const payments = await enrichMoneyPayments(accountId, rawPayments);
  return {
    payments,
    count: selected.length,
    total: round2(selected.reduce((s, x) => s + x.amount, 0)),
    truncated: selected.length > MAX_PAYMENTS,
    error: [fact.error, names.error].filter(Boolean).join('. ') || null,
  };
}
