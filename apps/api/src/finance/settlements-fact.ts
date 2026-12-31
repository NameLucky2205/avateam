// Расчёты и счета из 1С:УНФ по запросу — снимком, как в fact-cache.ts: 5 минут,
// со сбоем — 30 секунд, «Обновить из 1С» не чаще раза в 30 секунд. Сбой одного
// регистра не роняет отчёт: что прочитано — показываем, что нет — пишем в
// `error`. В 1С одновременно не больше трёх запросов.

import { i18n, t } from '@avateam/shared';
import type {
  OnecInvoiceDocument, OnecInvoiceKind, OnecSettlementBalance, OnecSettlementKind, OnecSettlementRecord,
} from '../integrations/onec.js';
import { addDays } from './age.js';
import { errorText as message, openReader, RefreshGuard, SnapshotCache } from './fact-cache.js';
import { mapLimited } from './map-limited.js';
import { moneyPartyTitles, type MoneyReadOptions } from './money-fact.js';
import { log } from '../logger.js';

const lg = log('finance-settlements');

const CONCURRENCY = 3;
/** Записи за год с запасом: давность считается до «старше года». */
const RECORD_DAYS = 370;
const KINDS: readonly OnecSettlementKind[] = ['customers', 'suppliers', 'other'];
const KIND_TITLE: Record<OnecSettlementKind, string> = {
  customers: i18n('Расчёты с покупателями'), suppliers: i18n('Расчёты с поставщиками'), other: i18n('Расчёты с прочими контрагентами'),
};
const INVOICE_TITLE: Record<OnecInvoiceKind, string> = { customer: i18n('Счета покупателям'), supplier: i18n('Счета поставщиков') };

type Settlement = { balances: OnecSettlementBalance[]; records: OnecSettlementRecord[] };
export interface DebtsSnapshot { settlements: Partial<Record<OnecSettlementKind, Settlement>>; fetchedAt: string }
export interface InvoicesSnapshot { invoices: Array<{ doc: OnecInvoiceDocument; rest: number }>; fetchedAt: string }
export interface Fact<T> { snapshot: T; titles: Map<string, string>; error: string | null }

const debtsCache = new SnapshotCache<DebtsSnapshot>();
const invoicesCache = new SnapshotCache<InvoicesSnapshot>();
const guard = new RefreshGuard();

/** Только для тестов: кэш живёт в памяти процесса. */
export function resetSettlementsCache(): void {
  debtsCache.clear();
  invoicesCache.clear();
  guard.clear();
}

function refresh(accountId: number, now: number): void {
  if (!guard.allow(accountId, now)) return;
  debtsCache.drop(accountId);
  invoicesCache.drop(accountId);
}

/** Названия контрагентов — общим кэшем «Денег», только по нужным ссылкам. */
async function partyTitles(accountId: number, refs: ReadonlyArray<string | null>, opts: MoneyReadOptions, problems: string[]) {
  const parties = [...new Set(refs.filter((r): r is string => r !== null))].map((ref) => ({ ref, catalog: 'Catalog_Контрагенты' as const }));
  const got = await moneyPartyTitles(accountId, parties, opts);
  if (got.error) problems.push(got.error);
  return got.titles;
}

/** Текст ошибки; в журнал — только сбои свежего чтения, а не каждое открытие из кэша. */
const joined = (problems: string[], fresh: boolean) => {
  if (fresh) for (const p of problems) lg.warn({ err: p }, 'Расчёты: часть данных 1С не получена');
  return problems.length ? problems.join('. ') : null;
};

/** Остатки расчётов по контрагентам и записи за год — по трём регистрам. today — ГГГГ-ММ-ДД. */
export async function debtsFact(accountId: number, today: string, opts: MoneyReadOptions = {}): Promise<Fact<DebtsSnapshot>> {
  const now = opts.now ?? Date.now;
  if (opts.fresh) refresh(accountId, now());
  const reader = openReader(accountId, opts);
  if (typeof reader === 'string') return { snapshot: { settlements: {}, fetchedAt: '' }, titles: new Map(), error: reader };
  const since = new Date(`${addDays(today, -RECORD_DAYS)}T00:00:00Z`);
  const { value, problems, fresh } = await debtsCache.get(accountId, now, async (problems) => {
    const got = await mapLimited(KINDS, CONCURRENCY, async (kind): Promise<[OnecSettlementKind, Settlement] | null> => {
      try {
        // Остаток и записи — вместе: без записей давность долга не посчитать.
        return [kind, { balances: await reader.settlementBalances(kind), records: await reader.settlementRecords(kind, since) }];
      } catch (e) {
        problems.push(t('{v0} из 1С не получены: {v1}', { v0: t(KIND_TITLE[kind]), v1: message(e) }));
        return null;
      }
    });
    return { settlements: Object.fromEntries(got.filter((x) => x !== null)), fetchedAt: new Date(now()).toISOString() };
  });
  const refs = Object.values(value.settlements).flatMap((s) => s.balances.filter((b) => Math.abs(b.amount) >= 1).map((b) => b.partyRef));
  const titleProblems: string[] = [];
  const titles = await partyTitles(accountId, refs, opts, titleProblems);
  return { snapshot: value, titles, error: joined([...problems, ...titleProblems], fresh || titleProblems.length > 0) };
}

/** Неоплаченные счета покупателям и поставщиков: остаток по регистру оплаты, шапка и этапы — из документов. */
export async function invoicesFact(accountId: number, opts: MoneyReadOptions = {}): Promise<Fact<InvoicesSnapshot> & { incomplete: boolean }> {
  const now = opts.now ?? Date.now;
  if (opts.fresh) refresh(accountId, now());
  const reader = openReader(accountId, opts);
  if (typeof reader === 'string') return { snapshot: { invoices: [], fetchedAt: '' }, titles: new Map(), error: reader, incomplete: true };
  const { value, problems, fresh } = await invoicesCache.get(accountId, now, async (problems) => {
    let rests;
    try { rests = (await reader.invoiceRests()).filter((r) => r.rest >= 0.5); } catch (e) {
      problems.push(t('Оплата счетов из 1С не получена: {v0}', { v0: message(e) }));
      return { invoices: [], fetchedAt: new Date(now()).toISOString() };
    }
    const kinds: OnecInvoiceKind[] = ['customer', 'supplier'];
    const docs = await mapLimited(kinds, CONCURRENCY, async (kind) => {
      const pending = new Map(rests.filter((r) => r.kind === kind).map((r) => [r.ref.toLowerCase(), r.rest]));
      try {
        const received = await reader.invoiceDocuments(kind, [...pending.keys()]);
        // Регистр и документы читаются раздельно. Даже успешный ответ может быть неполным.
        const matched = received.flatMap((doc) => {
          const ref = doc.ref.toLowerCase();
          const rest = pending.get(ref);
          if (doc.kind !== kind || rest === undefined) return [];
          pending.delete(ref);
          return [{ doc, rest }];
        });
        if (pending.size || matched.length !== received.length) {
          problems.push(t('{v0} из 1С расходятся с регистром оплаты. Обновите календарь.', { v0: t(INVOICE_TITLE[kind]) }));
        }
        return matched;
      } catch (e) {
        problems.push(t('{v0} из 1С не получены: {v1}', { v0: t(INVOICE_TITLE[kind]), v1: message(e) }));
        return [];
      }
    });
    return {
      invoices: docs.flat(),
      fetchedAt: new Date(now()).toISOString(),
    };
  });
  const titleProblems: string[] = [];
  const titles = await partyTitles(accountId, value.invoices.map((i) => i.doc.partyRef), opts, titleProblems);
  return {
    snapshot: value, titles, incomplete: problems.length > 0,
    error: joined([...problems, ...titleProblems], fresh || titleProblems.length > 0),
  };
}
