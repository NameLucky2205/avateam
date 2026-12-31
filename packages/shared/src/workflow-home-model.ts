/**
 * Модель входного экрана Документооборота: строки вкладок, состояние оплаты,
 * фильтры, их счётчики и разбор поиска обычными словами. Без Vue — чтобы
 * проверялось тестами и не зависело от разметки.
 */
import { isLegacyOnecInvoice, type WorkflowHome, type WorkflowHomeCase, type WorkflowHomeInvoice, type WorkflowHomeParty } from './document-workflows.js';
import { getLocale, t, tp } from './i18n/core.js';
import { formatMoney, formatNumber } from './i18n/format.js';
import { isValidTimezone, zonedParts } from './timezone.js';

/** Вкладки как в макете: сделки и договоры — одна вкладка «Сделки», вид записи — фильтр. */
export type WorkflowHomeData = Pick<WorkflowHome, 'cases' | 'invoices' | 'parties' | 'stages'>
  & Partial<Pick<WorkflowHome, 'truncated' | 'limit'>>;

export type HomeTab = 'deal' | 'invoices' | 'clients' | 'today';
/**
 * closed — договор не в работе (этап «Завершён», «Черновик»), срок оплаты
 * прошёл, а счёт 1С не оплачен. Это не долг, по которому звонят клиенту (окно сделки
 * «Сейчас нужно» для закрытой карточки молчит, закрыть с долгом можно только
 * подтвердив «Закрыть всё равно?»), а расхождение, которое сверяют с 1С. Было:
 * договоры 2019 г. в этапе «Завершён» стояли в «Ждём» с «просрочка 2816 дн» и
 * делали «Просрочено» равным «Ждём денег» (жучки №110, №144).
 * Только договор: у сделки нерабочий этап — и «Успешно», а деньги выигранной
 * сделки как раз ждут — по её договору.
 * То же состояние — у неоплаченного счёта 1С до 2023 года без договора ERP
 * (isLegacyOnecInvoice, решение владельца 21.10.2026): у строки счёта это
 * признак legacy, у клиента — debtLegacy.
 */
export type PayState = 'written_off' | 'none' | 'wait' | 'overdue' | 'paid' | 'partial' | 'closed' | 'unknown';
export const FILTER_KEYS = ['kind', 'life', 'stage', 'pay', 'due', 'created', 'type', 'region', 'city', 'mgr', 'min', 'max', 'inn', 'text'] as const;
export type FilterKey = typeof FILTER_KEYS[number];
export type Filters = Partial<Record<FilterKey, string>>;

/**
 * Значение фильтра «Оплата» для счетов до 2023 года без договора ERP: часть
 * «сверить с 1С», которую сверяют отдельно (решение владельца 21.10.2026).
 */
export const LEGACY_PAY = 'legacy';

/** Копейки не в счёт: остаток меньше рубля — счёт оплачен. */
const EPS = 0.5;

/** Скалярные поля клиентов хранят рубли для обратной совместимости.
 * Если есть другие валюты, currencies содержит полную разбивку, включая рубли. */
export interface CurrencyPart {
  currency: string;
  sum: number;
  debt: number;
  debtClosed: number;
  debtLegacy: number;
  debtOutside: number;
  overdue: number;
}
export function currencyOf(code: string | null): string {
  const value = code?.trim();
  return value && value !== 'без валюты' ? value.toUpperCase() : 'без валюты';
}
function partFor(parts: Map<string, CurrencyPart>, code: string | null): CurrencyPart {
  const currency = currencyOf(code);
  let part = parts.get(currency);
  if (!part) {
    part = { currency, sum: 0, debt: 0, debtClosed: 0, debtLegacy: 0, debtOutside: 0, overdue: 0 };
    parts.set(currency, part);
  }
  return part;
}
export interface CaseRow {
  /** При разных валютах или неизвестном итоге карточки показываем известные остатки счетов. */
  currencies?: CurrencyPart[];
  type: 'case';
  id: number;
  c: WorkflowHomeCase;
  party: WorkflowHomeParty | null;
  pay: PayState;
  overdue: number | null;
  /** Часть долга по счетам закрытых договоров: в «Ждём» не входит (PayState closed). */
  closedDebt: number;
  nextDue: string | null;
  managers: string[];
  managerIds: number[];
}
export interface InvoiceRow {
  type: 'invoice';
  id: number;
  inv: WorkflowHomeInvoice;
  party: WorkflowHomeParty | null;
  c: WorkflowHomeCase | null;
  rest: number | null;
  pay: PayState;
  /** «Сверить с 1С» потому, что счёт до 2023 года без договора ERP, а не из-за закрытого договора. */
  legacy: boolean;
  managers: string[];
  managerIds: number[];
}
export interface ClientRow {
  currencies?: CurrencyPart[];
  type: 'client';
  id: number;
  party: WorkflowHomeParty;
  deals: number;
  contracts: number;
  active: number;
  /** Сумма сделок и договоров клиента, только рублёвых: валюты не складываем. */
  sum: number;
  debt: number;
  /**
   * Часть долга по счетам без сделки или договора ERP (договор 1С не привязан).
   * Долг клиента считается по всем его счетам, а «Сумма сделок» — только по
   * карточкам ERP: без этой части «ждём 354 тыс при сделках на 29 тыс» читалось
   * как ошибка (жучок №145).
   */
  debtOutside: number;
  /** Не оплачено по закрытым договорам: в debt не входит, это сверка с 1С. */
  debtClosed: number;
  /** Не оплачено по счетам до 2023 года без договора ERP: в debt не входит, это сверка с 1С. */
  debtLegacy: number;
  overdue: number;
  nextDue: string | null;
  /** Худшее состояние оплаты среди его сделок и счетов — то, что видно в столбце «Состояние». */
  worst: PayState;
  managers: string[];
  managerIds: number[];
}
/** Просрочка дольше этого — уже не напоминание, а звонок человека. */
export const CALL_AFTER_DAYS = 14;
export type TodayGroup = 'overdue' | 'soon' | 'plan' | 'call';
export interface TodayItem {
  id: string;
  group: TodayGroup;
  title: string;
  sub: string;
  amount: number | null;
  currency: string;
  date: string | null;
  caseId: number | null;
  partyId: number | null;
  party: WorkflowHomeParty | null;
  managers: string[];
  managerIds: number[];
}
export type HomeRow = CaseRow | InvoiceRow | ClientRow;
export function clientParts(row: ClientRow): CurrencyPart[] {
  return row.currencies ?? [{ currency: 'RUB', sum: row.sum, debt: row.debt, debtClosed: row.debtClosed,
    debtOutside: row.debtOutside, debtLegacy: row.debtLegacy, overdue: row.overdue }];
}
export function caseParts(row: CaseRow): CurrencyPart[] {
  return row.currencies ?? [{ currency: currencyOf(row.c.currency), sum: row.c.amount ?? 0, debt: caseWaiting(row) ?? 0,
    debtClosed: row.closedDebt, debtOutside: 0, debtLegacy: 0, overdue: row.overdue ?? 0 }];
}

/** Только счета, видимые в этой проекции. Один владелец может входить в несколько сделок. */
export type InvoicesByCase = ReadonlyMap<number, readonly InvoiceRow[]>;
export function caseInvoices(rows: readonly CaseRow[], byCase: InvoicesByCase): InvoiceRow[] {
  const owners = moneyCountedInDeals(rows);
  for (const row of rows) owners.add(row.id);
  return [...owners].flatMap(id => byCase.get(id) ?? []);
}

export function collectible(row: InvoiceRow): number {
  return row.pay === 'closed' || (row.rest ?? 0) < EPS ? 0 : row.rest ?? 0;
}

export interface HomeRows {
  byCase: InvoicesByCase;
  /** Сделки и договоры вместе: вкладка «Сделки». */
  deal: CaseRow[];
  invoices: InvoiceRow[];
  clients: ClientRow[];
  today: TodayItem[];
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
export function localToday(now = new Date(), timeZone?: string): string {
  if (timeZone && isValidTimezone(timeZone)) {
    const p = zonedParts(now, timeZone);
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  }
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
/** Календарная дата YYYY-MM-DD: дата без времени остаётся как есть, момент времени переводится в пояс пользователя. */
export function localDate(value: string | null | undefined, timeZone?: string): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return localToday(parsed, timeZone);
}

function invoiceRest(inv: WorkflowHomeInvoice): number | null {
  return inv.amount == null || inv.paid == null ? null : Math.max(0, inv.amount - inv.paid - (inv.writtenOffAmount ?? 0));
}
/**
 * Остаток счёта — «сверить с 1С»: договор счёта не в работе, а срок оплаты
 * прошёл (или его нет). Счёт, срок которого не наступил, ждём и у закрытого
 * договора: договор закрывают, когда работа сдана, а последний счёт ещё в сроке.
 * Признак договора — от сервера (ownerClosed): договора в выдаче может и не
 * быть; без признака — по карточке из списка.
 */
function closedRest(inv: WorkflowHomeInvoice, today: string, cases: ReadonlyMap<number, WorkflowHomeCase>): boolean {
  const owner = inv.ownerClosed ?? (inv.caseId != null && closedContract(cases.get(inv.caseId)));
  return owner && (!inv.dueAt || inv.dueAt < today);
}
function invoicePay(inv: WorkflowHomeInvoice, today: string, closed: boolean): PayState {
  const rest = invoiceRest(inv);
  if (rest == null) return 'unknown';
  if (rest < EPS) return (inv.writtenOffAmount ?? 0) > 0 && (inv.amount ?? 0) - (inv.paid ?? 0) >= EPS ? 'written_off' : 'paid';
  if (closed) return 'closed';
  if (inv.dueAt && inv.dueAt < today) return 'overdue';
  return (inv.paid ?? 0) >= EPS ? 'partial' : 'wait';
}

/** «Ждём» карточки в её валюте: долг без неоплаченного по закрытым договорам; null — долг неизвестен. */
export function caseWaiting(row: CaseRow): number | null {
  return row.c.debt == null ? null : Math.max(0, row.c.debt - row.closedDebt);
}

/** Договор закрыт (этап не рабочий). Сделку правило не трогает: «Успешно» — тоже нерабочий этап. */
function closedContract(c: WorkflowHomeCase | undefined): boolean {
  return c?.kind === 'contract' && !c.stageActive;
}

/**
 * Сколько по строке ждём денег, в рублях: остаток счёта, долг карточки или
 * клиента. Неоплаченное по закрытым договорам (closed) не в счёт: это сверка с
 * 1С, а не ожидание. Одно правило для итогов под таблицей, групп и карты.
 */
export function waitingOf(row: HomeRow): number {
  if (row.type === 'case') return row.c.currency !== 'RUB' ? 0 : caseWaiting(row) ?? 0;
  if (row.type === 'invoice') return row.inv.currency === 'RUB' ? collectible(row) : 0;
  return row.debt;
}

/**
 * Сделка, в чьи деньги входит договор ERP (moneyOfContracts): его счёт без
 * своей строки в списке относится к ней.
 */
function dealsOfContracts(cases: WorkflowHomeCase[]): Map<number, WorkflowHomeCase> {
  const map = new Map<number, WorkflowHomeCase>();
  for (const c of cases) for (const id of c.moneyOfContracts ?? []) if (!map.has(id)) map.set(id, c);
  return map;
}

export function buildRows(data: WorkflowHomeData, today: string): HomeRows {
  const parties = new Map(data.parties.map(party => [party.id, party]));
  const cases = new Map(data.cases.map(item => [item.id, item]));
  const dealOf = dealsOfContracts(data.cases);
  const openByCase = new Map<number, WorkflowHomeInvoice[]>();
  const writtenOffCases = new Set<number>();
  for (const inv of data.invoices) {
    if (inv.caseId != null && (inv.writtenOffAmount ?? 0) > 0) writtenOffCases.add(inv.caseId);
    const rest = invoiceRest(inv);
    if (inv.caseId == null || rest == null || rest < EPS) continue;
    const bucket = openByCase.get(inv.caseId) ?? [];
    bucket.push(inv);
    openByCase.set(inv.caseId, bucket);
  }
  const caseRow = (c: WorkflowHomeCase): CaseRow => {
    // Открытые счета — и свои, и договоров, чьи деньги считает сделка. Было (L1,
    // аудит 16.10.2026): только свои, и просрочка связанного договора терялась —
    // долг сделки её учитывал, а «просрочено», срок и состояние оплаты нет.
    const owners = [...new Set([c.id, ...(c.moneyOfContracts ?? [])])];
    const open = owners.flatMap(id => openByCase.get(id) ?? []);
    // Счета закрытых договоров со сроком в прошлом — свои у договора, у сделки —
    // связанных с ней: не просрочка, а сверка с 1С (PayState closed).
    const isClosed = (inv: WorkflowHomeInvoice) => closedRest(inv, today, cases);
    const working = open.filter(inv => !isClosed(inv));
    // Оплаченный валютный счёт может уже не входить в список, но он всё ещё
    // исключает единый итог карточки. Показываем только видимые известные остатки.
    const byInvoice = open.length > 0 && (c.debt == null || open.some(inv => currencyOf(inv.currency) !== currencyOf(c.currency)));
    const parts = new Map<string, CurrencyPart>();
    if (byInvoice) {
      partFor(parts, c.currency).sum = c.amount ?? 0;
      for (const inv of open) {
        const part = partFor(parts, inv.currency);
        const rest = invoiceRest(inv) ?? 0;
        if (isClosed(inv)) part.debtClosed += rest;
        else {
          part.debt += rest;
          if (inv.dueAt && inv.dueAt < today) part.overdue += rest;
        }
      }
    }
    const closedDebt = byInvoice || c.debt == null ? 0
      : Math.min(Math.max(0, c.debt), open.filter(isClosed).reduce((sum, inv) => sum + (invoiceRest(inv) ?? 0), 0));
    const overdue = byInvoice ? 0 : working.filter(inv => inv.dueAt && inv.dueAt < today).reduce((sum, inv) => sum + (invoiceRest(inv) ?? 0), 0);
    const nextDue = (working.length ? working : open).map(inv => inv.dueAt).filter((d): d is string => !!d).sort()[0] ?? null;
    let pay: PayState = 'none';
    if (byInvoice) {
      pay = working.some(inv => inv.dueAt && inv.dueAt < today) ? 'overdue' : working.length ? 'wait' : 'closed';
    } else if (c.invoiceCount) {
      pay = c.debt == null ? 'unknown' : c.debt < EPS ? (owners.some(id => writtenOffCases.has(id)) ? 'written_off' : 'paid') : c.debt - closedDebt < EPS ? 'closed' : overdue >= EPS ? 'overdue' : 'wait';
    }
    return { type: 'case', id: c.id, c, party: c.partyId == null ? null : parties.get(c.partyId) ?? null, pay,
      overdue: !byInvoice && c.invoiceCount && c.debt != null ? overdue : null, closedDebt, nextDue,
      ...(byInvoice ? { currencies: [...parts.values()] } : {}),
      managers: c.assignees.map(a => a.name), managerIds: c.assignees.map(a => a.id) };
  };
  const deal = data.cases.map(caseRow);
  const invoices: InvoiceRow[] = data.invoices.map(inv => {
    const c = inv.caseId == null ? null : cases.get(inv.caseId) ?? dealOf.get(inv.caseId) ?? null;
    const partyId = inv.partyId ?? c?.partyId ?? null;
    // Счёт до 2023 года без договора ERP — тоже «сверить с 1С», со своим пояснением.
    const legacy = isLegacyOnecInvoice(inv);
    const pay = invoicePay(inv, today, legacy || closedRest(inv, today, cases));
    return { type: 'invoice', id: inv.id, inv, c, party: partyId == null ? null : parties.get(partyId) ?? null,
      rest: invoiceRest(inv), pay, legacy: legacy && pay === 'closed',
      managers: c?.assignees.map(a => a.name) ?? [], managerIds: c?.assignees.map(a => a.id) ?? [] };
  });

  const byCase = new Map<number, InvoiceRow[]>();
  for (const row of invoices) {
    if (row.inv.caseId == null) continue;
    const owner = row.inv.caseId;
    const group = byCase.get(owner) ?? [];
    group.push(row);
    byCase.set(owner, group);
  }

  const clientMap = new Map<number, ClientRow>();
  const money = new Map<number, Map<string, CurrencyPart>>();
  const clientPart = (id: number, currency: string | null) => {
    const parts = money.get(id) ?? new Map<string, CurrencyPart>();
    money.set(id, parts);
    return partFor(parts, currency);
  };
  const client = (party: WorkflowHomeParty): ClientRow => {
    let row = clientMap.get(party.id);
    if (!row) clientMap.set(party.id, row = { type: 'client', id: party.id, party, deals: 0, contracts: 0, active: 0, sum: 0, debt: 0, debtOutside: 0, debtClosed: 0,
      debtLegacy: 0, overdue: 0, nextDue: null, worst: 'paid', managers: [], managerIds: [] });
    return row;
  };
  const caseStates = new Map<number, PayState[]>();
  for (const row of deal) {
    if (!row.party) continue;
    const item = client(row.party);
    if (row.c.kind === 'deal') item.deals += 1; else item.contracts += 1;
    if (row.c.stageActive) item.active += 1;
    clientPart(item.id, row.c.currency).sum += row.c.amount ?? 0;
    const states = caseStates.get(item.id) ?? [];
    states.push(row.pay);
    caseStates.set(item.id, states);
    addManagers(item, row);
  }
  for (const row of invoices) {
    if (!row.party || row.rest == null || row.rest < EPS) continue;
    const item = client(row.party);
    const part = clientPart(item.id, row.inv.currency);
    // Счёт закрытой карточки или старый без договора ERP — сверка с 1С: в долг
    // и просрочку клиента не идёт, но и не пропадает — отдельной строкой в
    // «Ждём» (debtClosed, debtLegacy).
    if (row.pay === 'closed') {
      if (row.legacy) part.debtLegacy += row.rest; else part.debtClosed += row.rest;
      addManagers(item, row);
      continue;
    }
    part.debt += row.rest;
    if (!row.c) part.debtOutside += row.rest;
    if (row.pay === 'overdue') part.overdue += row.rest;
    if (row.inv.dueAt && (!item.nextDue || row.inv.dueAt < item.nextDue)) item.nextDue = row.inv.dueAt;
    addManagers(item, row);
  }
  for (const item of clientMap.values()) {
    const states: PayState[] = [...(caseStates.get(item.id) ?? [])];
    const parts = [...(money.get(item.id)?.values() ?? [])];
    if (parts.some(part => part.currency !== 'RUB')) item.currencies = parts;
    for (const part of parts) {
      if (part.currency === 'RUB') {
        item.sum = part.sum;
        item.debt = part.debt;
        item.debtOutside = part.debtOutside;
        item.debtClosed = part.debtClosed;
        item.debtLegacy = part.debtLegacy;
        item.overdue = part.overdue;
      }
      if (part.overdue >= EPS) states.push('overdue'); else if (part.debt >= EPS) states.push('wait');
      if (part.debtClosed >= EPS || part.debtLegacy >= EPS) states.push('closed');
    }
    item.worst = states.reduce<PayState>((worst, state) => PAY_RANK[state] < PAY_RANK[worst] ? state : worst, states.length ? states[0]! : 'none');
  }

  const todayItems: TodayItem[] = [];
  const soonUntil = addDays(today, 3);
  for (const row of invoices) {
    // Счёт закрытой карточки — не напоминание клиенту, а сверка с 1С.
    if (row.pay === 'closed' || row.rest == null || row.rest < EPS || !row.inv.dueAt || row.inv.dueAt > soonUntil) continue;
    const late = daysBetween(row.inv.dueAt, today);
    const who = row.party ? shortParty(row.party.title) : row.c?.title ?? onecPartyTitle(row.inv) ?? t('Клиент не указан');
    todayItems.push({ id: `inv-${row.id}`, group: late > CALL_AFTER_DAYS ? 'call' : late > 0 ? 'overdue' : 'soon', title: who,
      sub: [
        moneyText(row.rest, currencyOf(row.inv.currency)),
        t('счёт № {number}', { number: row.inv.number || '—' }),
        late > 0 ? t('просрочка {days} дн', { days: late }) : dueWord(row.inv.dueAt, today),
      ].join(' · '),
      amount: row.rest, currency: currencyOf(row.inv.currency), date: row.inv.dueAt, caseId: row.c?.id ?? null,
      partyId: row.party?.id ?? null, party: row.party, managers: row.managers, managerIds: row.managerIds });
  }
  for (const row of deal) {
    const due = row.c.plannedDueAt;
    if (!row.c.stageActive || !due || due > today) continue;
    const late = daysBetween(due, today);
    const kindLabel = row.c.kind === 'deal' ? t('Сделка') : t('Договор');
    const dueText = late === 0
      ? t('плановый срок сегодня')
      : t('плановый срок прошёл {days} дн назад', { days: late });
    todayItems.push({ id: `plan-${row.id}`, group: 'plan', title: row.party ? shortParty(row.party.title) : row.c.title,
      sub: `${kindLabel} #${row.id} · ${dueText}`,
      amount: null, currency: row.c.currency, date: due, caseId: row.id, partyId: row.party?.id ?? null, party: row.party, managers: row.managers, managerIds: row.managerIds });
  }
  // Сначала самое старое: чем дольше висит, тем важнее.
  todayItems.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { deal, invoices, byCase, clients: [...clientMap.values()], today: todayItems };
}

/**
 * Клиент счёта, которого нет в ERP (видит администратор): название и ИНН из
 * выгрузки 1С. null — счёт не из этой группы.
 */
export function onecPartyTitle(inv: WorkflowHomeInvoice): string | null {
  if (!inv.onecParty) return null;
  const { name, inn } = inv.onecParty;
  return name ? shortParty(name) : inn ? t('ИНН {inn}', { inn }) : t('Клиент из 1С без названия');
}
/** Счёт клиента, которого нет в ERP: отдельная группа во вкладке «Счета». */
export const isOrphanInvoice = (row: HomeRow): boolean => row.type === 'invoice' && !!row.inv.onecParty;

/** Сводка по счетам клиентов, которых нет в ERP: полоса над таблицей «Счета» и «Клиенты». */
export interface OrphanSummary {
  currencies?: Array<{ currency: string; debt: number }>;
  invoices: number;
  /** Разных клиентов 1С: по ИНН, без ИНН — по названию. */
  clients: number;
  /** Не оплачено по рублёвым счетам, кроме «сверить с 1С», — та же часть «Ждём», что debtSplit().noClient. */
  debt: number;
}

/**
 * Жучок №222: группа «Клиента нет в ERP» стояла под всеми счетами, а таблица
 * показывает первые 100 строк из сотен — ни группы, ни её кнопок QA не нашёл.
 * Сводка считается по всем счетам вкладки, без фильтров и постраничности.
 * null — таких счетов нет (или зритель не администратор: сервер их не отдаёт).
 */
export function orphanSummary(invoices: readonly InvoiceRow[]): OrphanSummary | null {
  const orphans = invoices.filter(isOrphanInvoice);
  if (!orphans.length) return null;
  const clients = new Set(orphans.map(row => {
    const party = row.inv.onecParty!;
    return party.inn ? `inn:${party.inn}` : `name:${(party.name ?? '').trim().toLowerCase()}`;
  }));
  // «Сверить с 1С» (старый счёт без договора ERP) в «ждём» не входит — как в debtSplit().noClient.
  const amounts = new Map<string, number>();
  for (const row of orphans) {
    const currency = currencyOf(row.inv.currency);
    const debt = collectible(row);
    if (debt) amounts.set(currency, (amounts.get(currency) ?? 0) + debt);
  }
  const currencies = [...amounts].map(([currency, debt]) => ({ currency, debt }));
  return { invoices: orphans.length, clients: clients.size, debt: amounts.get('RUB') ?? 0,
    ...(currencies.some(part => part.currency !== 'RUB') ? { currencies } : {}) };
}

/** Чем меньше, тем тревожнее: так сортируется столбец «Оплата» и выбирается худшее у клиента. */
export const PAY_RANK: Record<PayState, number> = { overdue: 0, wait: 1, partial: 2, closed: 3, unknown: 4, none: 5, written_off: 6, paid: 7 };

/** «ООО «Северный терминал»» → «Северный терминал»: для коротких подписей. */
export function shortParty(title: string): string {
  const quoted = /[«"„“]([^«»"„“]+)[»"“”]/.exec(title);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  return title.replace(/^(?:ООО|ОАО|ЗАО|ПАО|АО|ИП|ГБУ|ГАУ|ГКУ|МКУ|МБУ|МБОУ|МАУ|ФГБУ|ФГУП|МУП|ГУП|НКО|АНО)\s+/u, '').trim() || title;
}

function moneyText(value: number, currency: string): string {
  const noCurrency = currency === 'без валюты';
  if (getLocale() === 'en') {
    if (noCurrency) return `${formatNumber(value, { maximumFractionDigits: 0 })} ${t('без валюты')}`;
    return formatMoney(value, { currency, maximumFractionDigits: 0 });
  }
  const label = noCurrency ? 'без валюты' : currency === 'RUB' ? '₽' : currency;
  return `${formatNumber(value, { maximumFractionDigits: 0, locale: 'ru' })} ${label}`;
}

function addManagers(target: ClientRow, source: { managers: string[]; managerIds: number[] }): void {
  source.managerIds.forEach((id, index) => {
    if (target.managerIds.includes(id)) return;
    target.managerIds.push(id);
    target.managers.push(source.managers[index] ?? '');
  });
}

export function plural(n: number, one: string, few: string, many: string): string {
  if (getLocale() === 'en') {
    const word = Math.abs(n) === 1 ? t(one) : t(many);
    return `${n} ${word}`;
  }
  return `${n} ${tp(n, [one, few, many], [one, many], 'ru')}`;
}

export function dueWord(date: string, today: string): string {
  const days = daysBetween(today, date);
  if (days < 0) {
    const count = `${-days} ${tp(-days, ['день', 'дня', 'дней'], ['day', 'days'])}`;
    return t('просрочка {count}', { count });
  }
  if (days === 0) return t('сегодня');
  if (days === 1) return t('завтра');
  const count = `${days} ${tp(days, ['день', 'дня', 'дней'], ['day', 'days'])}`;
  return t('через {count}', { count });
}

/* ---------------- фильтры ---------------- */

function weekEnd(today: string): string {
  const day = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, (7 - day) % 7);
}
export function dueBucketMatch(value: string, date: string | null, today: string): boolean {
  if (value === 'none') return !date;
  if (!date) return false;
  if (value === 'past') return date < today;
  if (value === 'today') return date === today;
  if (value === 'week') return date >= today && date <= weekEnd(today);
  if (value === 'month') return date.slice(0, 7) === today.slice(0, 7);
  if (value === 'next') {
    const [y, m] = today.split('-').map(Number) as [number, number];
    return date.slice(0, 7) === (m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`);
  }
  if (value.startsWith('m:')) return date.slice(0, 7) === value.slice(2);
  return true;
}
function createdMatch(value: string, created: string, today: string, timeZone?: string): boolean {
  const date = localDate(created, timeZone);
  if (!date) return false;
  if (value === '30') return date >= addDays(today, -30);
  if (value === 'month') return date.slice(0, 7) === today.slice(0, 7);
  if (value === 'prev') {
    const [y, m] = today.split('-').map(Number) as [number, number];
    return date.slice(0, 7) === (m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`);
  }
  if (value === 'year') return date.slice(0, 4) === today.slice(0, 4);
  if (value.startsWith('m:')) return date.slice(0, 7) === value.slice(2);
  return true;
}
export function norm(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
}

/** Значение фильтра, которое строка «имеет» по ключу: для счётчиков и группировки. */
export interface RowAccess {
  amount: number | null;
  due: string | null;
  managers: string[];
  managerIds: number[];
  party: WorkflowHomeParty | null;
  haystack: string;
  pay: PayState;
  /** Есть неоплаченное по закрытым договорам: фильтр «Оплата: сверить с 1С» находит и строку, где это лишь часть долга. */
  closedPart: boolean;
  /** Есть неоплаченное по счетам до 2023 года без договора ERP: фильтр «Оплата: до 2023 — сверить с 1С». */
  legacyPart: boolean;
  c: WorkflowHomeCase | null;
  created: string | null;
}
export function access(row: HomeRow | TodayItem): RowAccess {
  if ('group' in row) {
    return { amount: row.currency === 'RUB' ? row.amount : null, due: row.date, managers: row.managers, managerIds: row.managerIds, party: row.party, pay: row.group === 'overdue' || row.group === 'call' ? 'overdue' : 'wait', closedPart: false, legacyPart: false,
      haystack: norm(`${row.title} ${row.sub} ${row.party?.title ?? ''} ${row.party?.inn ?? ''} ${row.party?.city ?? ''}`), c: null, created: null };
  }
  if (row.type === 'case') {
    return { amount: currencyOf(row.c.currency) === 'RUB' ? row.c.amount : null, due: row.pay === 'closed' ? null : row.nextDue, managers: row.managers, managerIds: row.managerIds, party: row.party, pay: row.pay,
      c: row.c, created: row.c.createdAt,
      closedPart: caseParts(row).some(part => part.debtClosed >= EPS), legacyPart: false,
      // Номер договора — в поиске: «120/26» не находился (GitLab #126).
      haystack: norm(`${row.id} ${row.c.title} ${row.c.contractNumber ?? ''} ${row.party?.title ?? ''} ${row.party?.inn ?? ''} ${row.party?.city ?? ''} ${row.c.contractKind ?? ''}`) };
  }
  if (row.type === 'invoice') {
    // Срок счёта закрытого договора — не срок ожидания: в «Срок оплаты» он не попадает, как и в плитку «Срок на этой неделе».
    return { amount: currencyOf(row.inv.currency) === 'RUB' ? row.inv.amount : null, due: row.rest != null && row.rest >= EPS && row.pay !== 'closed' ? row.inv.dueAt : null, managers: row.managers,
      managerIds: row.managerIds, party: row.party, pay: row.pay, closedPart: row.pay === 'closed', legacyPart: row.legacy, c: row.c, created: row.inv.issuedAt,
      haystack: norm(`${row.inv.number} ${row.c?.title ?? ''} ${row.party?.title ?? ''} ${row.party?.inn ?? ''} ${row.party?.city ?? ''} ${row.inv.onecParty?.name ?? ''} ${row.inv.onecParty?.inn ?? ''}`) };
  }
  const parts = clientParts(row);
  return { amount: parts.find(part => part.currency === 'RUB')?.sum ?? null, due: row.nextDue, managers: row.managers, managerIds: row.managerIds, party: row.party, c: null, created: null,
    pay: row.worst, closedPart: parts.some(part => part.debtClosed >= EPS || part.debtLegacy >= EPS), legacyPart: parts.some(part => part.debtLegacy >= EPS),
    haystack: norm(`${row.party.title} ${row.party.inn ?? ''} ${row.party.city ?? ''} ${row.party.region ?? ''}`) };
}

/** Какие фильтры имеют смысл на вкладке: остальные не показываются и не применяются. */
export const TAB_FILTERS: Record<HomeTab, FilterKey[]> = {
  deal: ['kind', 'life', 'stage', 'pay', 'due', 'created', 'type', 'region', 'city', 'mgr', 'min', 'max', 'inn', 'text'],
  invoices: ['pay', 'due', 'created', 'region', 'city', 'mgr', 'min', 'max', 'inn', 'text'],
  clients: ['pay', 'due', 'region', 'city', 'mgr', 'min', 'max', 'inn', 'text'],
  today: ['region', 'city', 'mgr', 'inn', 'text'],
};

export function matches(row: HomeRow | TodayItem, filters: Filters, tab: HomeTab, today: string, me: number | null, skip?: FilterKey, timeZone?: string): boolean {
  const a = access(row);
  for (const key of TAB_FILTERS[tab]) {
    const value = filters[key];
    if (!value || key === skip) continue;
    switch (key) {
      case 'kind': if (a.c && a.c.kind !== value) return false; break;
      case 'life': if (a.c && (value === 'active') !== a.c.stageActive) return false; break;
      case 'stage': if ((a.c?.stage ?? '') !== value) return false; break;
      case 'type': if ((a.c?.contractKind ?? '') !== value) return false; break;
      case 'pay': if (value === LEGACY_PAY ? !a.legacyPart : value === 'closed' ? !a.closedPart : value === 'wait' ? !['wait', 'partial'].includes(a.pay) : a.pay !== value) return false; break;
      case 'due': if (!dueBucketMatch(value, a.due, today)) return false; break;
      case 'created': if (!a.created || !createdMatch(value, a.created, today, timeZone)) return false; break;
      case 'region': if ((a.party?.region ?? '') !== value) return false; break;
      case 'city': if ((a.party?.city ?? '') !== value) return false; break;
      case 'mgr': if (value === 'me' ? me == null || !a.managerIds.includes(me) : !a.managers.includes(value)) return false; break;
      case 'min': if (a.amount == null || a.amount < Number(value)) return false; break;
      case 'max': if (a.amount == null || a.amount > Number(value)) return false; break;
      case 'inn': if (a.party?.inn !== value) return false; break;
      case 'text': if (!norm(value).split(' ').every(word => a.haystack.includes(word))) return false; break;
    }
  }
  return true;
}

/* ---------------- поиск обычными словами ---------------- */

export interface SearchDict {
  stages: Array<{ key: string; name: string }>;
  types: string[];
  regions: string[];
  cities: string[];
  managers: string[];
  caseIds: Set<number>;
}
export interface ParsedSearch {
  filters: Filters;
  /** Что именно из фразы стало каким фильтром — показывается до Enter. */
  understood: Array<{ key: FilterKey; value: string }>;
  rest: string;
  openId: number | null;
  tab: HomeTab | null;
}

const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const STOP = new Set(['и', 'в', 'во', 'на', 'по', 'с', 'со', 'за', 'к', 'у', 'о', 'об', 'для', 'все', 'всё', 'срок', 'сроки', 'сроком',
  'оплата', 'оплаты', 'оплате', 'клиент', 'клиенты', 'клиента', 'сделка', 'сделки', 'сделок', 'договор', 'договоры', 'договоров',
  'покажи', 'найди', 'найти', 'где', 'который', 'которые', 'тыс', 'млн', 'руб', 'рублей', 'р']);

function amountValue(number: string, unit: string | undefined): number {
  const base = Number(number.replace(/\s/g, '').replace(',', '.'));
  const u = (unit ?? '').toLowerCase();
  if (/^(млн|м)/.test(u)) return base * 1_000_000;
  if (/^(тыс|т|к|k)/.test(u)) return base * 1000;
  return base;
}
function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

export function parseSearch(input: string, dict: SearchDict, today: string): ParsedSearch {
  const filters: Filters = {};
  const understood: ParsedSearch['understood'] = [];
  const set = (key: FilterKey, value: string) => { if (!filters[key]) { filters[key] = value; understood.push({ key, value }); } };
  let text = ` ${norm(input)} `;
  let openId: number | null = null;
  let tab: HomeTab | null = null;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(text);
    if (m) { fn(m); text = text.replace(m[0], ' '); }
  };
  // Порядок важен: сначала фразы из нескольких слов, потом одиночные слова.
  // \w и \b в JS не знают кириллицу, поэтому окончания слов — явным классом W,
  // а границы — пробелами: строка заранее обёрнута пробелами.
  const W = '[а-яa-z0-9-]*';
  const UNIT = `(млн|миллион${W}|тыс${W}|т|к|k)?(?=\\s)`;
  const re = (source: string) => new RegExp(source.replace(/W/g, W));
  take(re('\\s(?:сч[е]т|сч\\.?)\\s*№?\\s*([а-яa-z0-9/-]*\\d[а-яa-z0-9/-]*)'), m => { tab = 'invoices'; set('text', m[1]!); });
  take(new RegExp(`(?:больше|свыше|более|от|>)\\s*(\\d[\\d\\s]*(?:[.,]\\d+)?)\\s*${UNIT}`), m => set('min', String(amountValue(m[1]!, m[2]))));
  take(new RegExp(`(?:меньше|менее|до|<)\\s*(\\d[\\d\\s]*(?:[.,]\\d+)?)\\s*${UNIT}`), m => set('max', String(amountValue(m[1]!, m[2]))));
  take(re('\\sне\\s*оплачW'), () => set('pay', 'wait'));
  take(re('\\sбез\\s*счетW|\\sсчетW\\s+нет(?=\\s)'), () => set('pay', 'none'));
  take(re('\\sпросрочW|\\sдолгW'), () => set('pay', 'overdue'));
  take(re('\\s(?:оплаченW|оплатилW)'), () => set('pay', 'paid'));
  take(re('\\sждемW|\\sждуW|\\sожидаW'), () => set('pay', 'wait'));
  take(re('\\s(?:срок\\s+)?(?:прошел|истекW)'), () => set('due', 'past'));
  take(re('\\s(?:на\\s+)?(?:этой\\s+)?недел[еиюя](?=\\s)'), () => set('due', 'week'));
  take(re('\\sсегодня(?=\\s)'), () => set('due', 'today'));
  take(re('\\sследующW\\s+месяцW'), () => set('due', 'next'));
  take(re('\\s(?:в\\s+)?(?:этом\\s+)?месяцW'), () => set('due', 'month'));
  take(re('\\s(?:в\\s+)?(январW|февралW|мартW|апрелW|ма[йея]|июнW|июлW|августW|сентябрW|октябрW|ноябрW|декабрW)(?=\\s)'), m => {
    const index = MONTHS.findIndex(stem => m[1]!.startsWith(stem));
    const [year, month] = today.split('-').map(Number) as [number, number];
    // «В феврале» в октябре — это следующий февраль, а не прошедший.
    const y = index + 1 < month - 6 ? year + 1 : year;
    set('due', `m:${y}-${String(index + 1).padStart(2, '0')}`);
  });
  take(re('\\sнов(?:ые|ых|ая)(?=\\s)|\\sза\\s+30\\s+дней'), () => set('created', '30'));
  take(re('\\sзакрытW|\\sзавершенW'), () => set('life', 'closed'));
  take(re('\\sв\\s+работе(?=\\s)'), () => set('life', 'active'));
  take(re('\\s(?:мои|моих|мой|мне|мое)(?=\\s)'), () => set('mgr', 'me'));
  take(/\s(\d{10}|\d{12})(?=\s)/, m => set('inn', m[1]!));
  take(/\s#?(\d{2,7})(?=\s)/, m => {
    const id = Number(m[1]);
    if (dict.caseIds.has(id)) openId = id; else set('text', m[1]!);
  });

  // Слова-справочники: город, регион, менеджер, вид договора, этап.
  type Entry = { key: FilterKey; value: string; words: string[]; rank: number };
  const entries: Entry[] = [];
  const add = (key: FilterKey, value: string, label: string, rank: number) => {
    const words = norm(label).split(/[\s.,()/-]+/).filter(word => word.length >= 4 && !['край', 'обл.', 'область', 'республика'].includes(word));
    if (words.length) entries.push({ key, value, words, rank });
  };
  dict.cities.forEach(city => add('city', city, city, 0));
  dict.regions.forEach(region => add('region', region, region, 1));
  dict.managers.forEach(name => add('mgr', name, name, 2));
  dict.types.forEach(type => add('type', type, type, 3));
  dict.stages.forEach(stage => add('stage', stage.key, stage.name, 4));
  const words = text.split(' ').filter(Boolean);
  const rest: string[] = [];
  for (const word of words) {
    let best: { entry: Entry; score: number } | null = null;
    if (word.length >= 4) {
      for (const entry of entries) {
        if (filters[entry.key]) continue;
        for (const key of entry.words) {
          const score = commonPrefix(word, key);
          if (score < Math.max(4, key.length - 2) || word.length > key.length + 3) continue;
          if (!best || score > best.score || (score === best.score && entry.rank < best.entry.rank)) best = { entry, score };
        }
      }
    }
    if (best) set(best.entry.key, best.entry.value);
    else if (!STOP.has(word)) rest.push(word);
  }
  if (rest.length) {
    const joined = rest.join(' ');
    filters.text = filters.text ? `${filters.text} ${joined}` : joined;
    understood.push({ key: 'text', value: joined });
  }
  return { filters, understood, rest: rest.join(' '), openId, tab };
}

/**
 * Карточки, чьи деньги уже посчитаны в другой строке списка: договор ERP,
 * связанный со сделкой, — в деньгах сделки. В итогах их счета и долг второй
 * раз не складываем.
 */
export function moneyCountedInDeals(rows: ReadonlyArray<{ c: WorkflowHomeCase | null }>): Set<number> {
  return new Set(rows.flatMap(row => row.c?.kind === 'deal' ? row.c.moneyOfContracts ?? [] : []));
}
