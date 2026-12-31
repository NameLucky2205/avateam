/**
 * Цифры под вкладкой, как в макете v4: четыре плитки, каждая — кнопка, которая
 * включает свой фильтр или ведёт туда, где эти деньги. Здесь только расчёт;
 * что делает нажатие, решает экран по полю act.
 */
import { getLocale, t, tp } from './i18n/core.js';
import { defaultCurrency } from './i18n/format.js';
import { caseInvoices, clientParts, collectible, currencyOf, dueBucketMatch, localDate, moneyCountedInDeals, shortParty, type CaseRow, type ClientRow, type FilterKey, type Filters, type HomeRows, type HomeTab, type InvoiceRow, type PayState } from './workflow-home-model.js';
import { caseCountLabel, compactMoney, legacyLabel, uniformCaseKind } from './workflow-home-view.js';

export type KpiAct =
  | { kind: 'filter'; key: FilterKey; value: string | null }
  | { kind: 'tab'; tab: HomeTab }
  | { kind: 'map' }
  | { kind: 'sort-debt' }
  | { kind: 'record'; id: number };

export interface Kpi {
  label: string; value: string; sub: string; tone?: 'bad' | 'warn' | 'ok';
  stack?: Array<{ tone: string; part: number }>; act?: KpiAct; pressed?: boolean; title?: string;
}

const INVOICES: [string, string, string] = ['счёт', 'счёта', 'счетов'];
const CLIENTS: [string, string, string] = ['клиент', 'клиента', 'клиентов'];
const invoiceCount = (n: number): string => `${n} ${tp(n, INVOICES, ['invoice', 'invoices'])}`;
const clientCount = (n: number): string => `${n} ${tp(n, CLIENTS, ['client', 'clients'])}`;

function stackOf(parts: Array<[string, number]>): Kpi['stack'] {
  const total = parts.reduce((sum, [, n]) => sum + n, 0);
  return total > 0 ? parts.filter(([, n]) => n > 0).map(([tone, n]) => ({ tone, part: n / total })) : undefined;
}
function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
function daysTo(date: string, today: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}
const MONTHS_OF = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const EN_SHORT_MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

/**
 * «12–18 октября 2026» или «28 сентября – 4 октября 2026»: до воскресенья этой
 * недели. Год — всегда, кроме случая, когда неделя — это один сегодняшний день
 * (правило владельца 12.10.2026: без года — только сегодня). Было (L3, аудит
 * 16.10.2026): «12–18 октября» без года. Неделя через Новый год — год у обеих дат.
 */
export function weekLabel(today: string): string {
  const end = addDays(today, (7 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7);
  const day = (date: string) => Number(date.slice(8, 10));
  const year = (date: string) => date.slice(0, 4);
  if (getLocale() === 'en') {
    const enMonth = (date: string) => EN_SHORT_MONTH.format(new Date(`${date}T00:00:00Z`));
    if (end === today) return `${enMonth(today)} ${day(today)}`;
    if (today.slice(0, 7) === end.slice(0, 7)) return `${enMonth(end)} ${day(today)}–${day(end)}, ${year(end)}`;
    const from = year(today) === year(end)
      ? `${enMonth(today)} ${day(today)}`
      : `${enMonth(today)} ${day(today)}, ${year(today)}`;
    return `${from} – ${enMonth(end)} ${day(end)}, ${year(end)}`;
  }
  const month = (date: string) => MONTHS_OF[Number(date.slice(5, 7)) - 1];
  if (end === today) return `${day(today)} ${month(today)}`;
  if (today.slice(0, 7) === end.slice(0, 7)) return `${day(today)}–${day(end)} ${month(end)} ${year(end)}`;
  const from = year(today) === year(end) ? `${day(today)} ${month(today)}` : `${day(today)} ${month(today)} ${year(today)}`;
  return `${from} – ${day(end)} ${month(end)} ${year(end)}`;
}
/** Суммы в разных валютах показываем рядом. Единый процент или график допустим только в одной валюте. */
function amounts<T extends InvoiceRow | CaseRow>(rows: T[], value: (row: T) => number, fallback = defaultCurrency()): string {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const currency = currencyOf(row.type === 'case' ? row.c.currency : row.inv.currency);
    sums.set(currency, (sums.get(currency) ?? 0) + value(row));
  }
  return [...sums].map(([currency, sum]) => compactMoney(sum, currency)).join(' · ') || compactMoney(0, fallback);
}
const restOf = (row: InvoiceRow) => row.rest ?? 0;
const sumRest = (items: InvoiceRow[]) => items.reduce((total, row) => total + restOf(row), 0);

/** list — уже отфильтрованные строки текущей вкладки; all — все строки, нужны счета для сделок. */
export function buildKpis(tab: HomeTab, list: unknown[], all: HomeRows, active: Filters, today: string, timeZone?: string): Kpi[] {
  if (tab === 'today') return [];
  if (tab === 'deal') {
    const cases = list as CaseRow[];
    const work = cases.filter(row => row.c.stageActive);
    const count = (states: PayState[]) => work.filter(row => states.includes(row.pay)).length;
    const n = { overdue: count(['overdue']), wait: count(['wait', 'partial', 'unknown']), closed: count(['closed']), none: count(['none']), paid: count(['paid']) };
    const invoices = caseInvoices(cases, all.byCase);
    const lateInvoices = invoices.filter(row => row.pay === 'overdue');
    const closed = invoices.filter(row => row.pay === 'closed');
    const open = invoices.filter(row => collectible(row) > 0);
    // Старые полностью оплаченные счета в выборку не попадают. Сохраняем базу процента
    // из карточек, только когда она известна и не включает общие договоры дважды.
    const linked = moneyCountedInDeals(cases);
    const money = cases.filter(row => !linked.has(row.c.id) && row.c.invoiceCount > 0);
    const shared = money.reduce((count, row) => count + (row.c.moneyOfContracts?.length ?? 0), 0) > linked.size;
    const currency = invoices.length ? currencyOf(invoices[0]!.inv.currency) : money[0]?.c.currency || defaultCurrency();
    const comparable = invoices.every(row => row.inv.currency === currency && row.rest != null)
      && money.every(row => row.c.currency === currency && row.c.invoiced != null);
    const invoiced = !comparable || shared ? 0 : money.reduce((sum, row) => sum + (row.c.invoiced ?? 0), 0);
    // Списание уменьшает долг, но не является поступлением. Учитываем его
    // только в пределах неоплаченной суммы конкретного уникального счёта.
    const writtenOff = !invoiced ? 0 : invoices.reduce((sum, { inv }) => sum + Math.max(0,
      Math.min(inv.writtenOffAmount ?? 0, (inv.amount ?? 0) - (inv.paid ?? 0))), 0);
    const unpaid = !invoiced ? 0 : Math.min(invoiced, sumRest(open) + sumRest(closed) + writtenOff);
    const since = addDays(today, -30);
    const fresh = cases.filter(row => {
      const date = localDate(row.c.createdAt, timeZone);
      return date != null && date >= since;
    });
    const freshAmounts = fresh.filter(row => row.c.amount != null);
    const withInvoices = cases.some(row => row.c.invoiceCount > 0);
    const waitSub = [
      invoiced
        ? t('оплачено {pct}% выставленного', { pct: Math.round(((invoiced - unpaid) / invoiced) * 100) })
        : withInvoices ? t('по уникальным счетам') : t('счетов из 1С нет'),
      invoiced && writtenOff > 0 ? t('списано {amount}', { amount: compactMoney(writtenOff, currency) }) : null,
      invoices.some(row => row.rest == null || !row.inv.currency) ? t('неполные данные') : null,
      closed.length ? t('ещё {amount} по закрытым — сверить с 1С', { amount: amounts(closed, restOf) }) : null,
    ].filter(Boolean).join(' · ');
    const scopeKind = active.kind ?? uniformCaseKind(cases);
    return [
      { label: t('В работе'), value: caseCountLabel(work, scopeKind),
        // «Сверить с 1С» — своей долей: у сделки в работе весь долг бывает по закрытому договору.
        stack: stackOf([['bad', n.overdue], ['pri', n.wait], ['off', n.closed], ['off', n.none], ['ok', n.paid]]),
        sub: ([[n.overdue, t('с просрочкой')], [n.wait, t('ждём')], [n.closed, t('сверить с 1С')], [n.none, t('без счёта')], [n.paid, t('оплачено')]] as Array<[number, string]>)
          .filter(([k]) => k).map(([k, w]) => `${k} ${w}`).join(' · ') || t('в работе ничего нет'),
        act: { kind: 'filter', key: 'life', value: 'active' }, pressed: active.life === 'active', title: t('Показать только те, что в работе') },
      // Без счетов «0 ₽» было бы утверждением, что долгов нет; на деле данных нет.
      { label: t('Ждём денег'), value: withInvoices ? amounts(open, restOf, currency) : '—',
        stack: invoiced ? [{ tone: 'ok', part: (invoiced - unpaid) / invoiced }, { tone: 'rest', part: unpaid / invoiced }] : undefined,
        sub: waitSub,
        act: { kind: 'tab', tab: 'invoices' }, title: t('Открыть счета') },
      // «Из них»: просроченное — часть того, что ждём, а не вторая сумма. При
      // сроке «дата счёта + 5 рабочих дней» (#60690) почти весь старый долг
      // просрочен, и две равные плитки без этого слова читались как ошибка (№110).
      { label: t('Из них просрочено'), value: withInvoices ? amounts(lateInvoices, restOf, currency) : '—', tone: lateInvoices.length ? 'bad' : undefined,
        sub: lateInvoices.length ? invoiceCount(lateInvoices.length) : withInvoices ? t('просрочек нет') : t('счетов из 1С нет'),
        act: { kind: 'filter', key: 'pay', value: 'overdue' }, pressed: active.pay === 'overdue', title: t('Показать просрочки') },
      // Сумма — по известным валютам: без суммы «на 0 ₽» утверждало бы, что сделки бесплатные.
      { label: t('Новые за 30 дней'), value: caseCountLabel(fresh, scopeKind),
        sub: !fresh.length ? t('новых нет') : freshAmounts.length
          ? t('на {amount}', { amount: amounts(freshAmounts, row => row.c.amount ?? 0) }) : t('сумма не указана'),
        act: { kind: 'filter', key: 'created', value: '30' }, pressed: active.created === '30', title: t('Показать новые') },
    ];
  }
  if (tab === 'invoices') {
    const invoices = list as InvoiceRow[];
    // Счёт закрытого договора (closed) — сверка с 1С, в «Ждём» не входит.
    const open = invoices.filter(row => row.pay !== 'closed' && (row.rest ?? 0) >= 0.5);
    const overdue = open.filter(row => row.pay === 'overdue');
    const week = open.filter(row => row.pay !== 'overdue' && dueBucketMatch('week', row.inv.dueAt, today));
    const later = open.filter(row => row.pay !== 'overdue' && !dueBucketMatch('week', row.inv.dueAt, today));
    const oldest = overdue.reduce((max, row) => Math.max(max, row.inv.dueAt ? -daysTo(row.inv.dueAt, today) : 0), 0);
    const paid = invoices.filter(row => row.pay === 'paid');
    const currency = invoices.length ? currencyOf(invoices[0]!.inv.currency) : defaultCurrency();
    const comparable = open.every(row => row.inv.currency === currency);
    return [
      { label: t('Ждём по счетам'), value: amounts(open, restOf, currency),
        stack: comparable ? stackOf([['pri', sumRest(later)], ['warn', sumRest(week)], ['bad', sumRest(overdue)]]) : undefined,
        sub: t('{count}: позже, на этой неделе, просрочено', { count: invoiceCount(open.length) }),
        act: { kind: 'filter', key: 'pay', value: null }, title: t('Показать все счета') },
      { label: t('Срок на этой неделе'), value: amounts(week, restOf, currency), sub: `${invoiceCount(week.length)}, ${weekLabel(today)}`,
        act: { kind: 'filter', key: 'due', value: 'week' }, pressed: active.due === 'week', title: t('Показать срок на этой неделе') },
      { label: t('Из них просрочено'), value: amounts(overdue, restOf, currency), tone: overdue.length ? 'bad' : undefined,
        sub: overdue.length ? t('{count}, до {days} дн', { count: invoiceCount(overdue.length), days: oldest }) : t('просрочек нет'),
        act: { kind: 'filter', key: 'pay', value: 'overdue' }, pressed: active.pay === 'overdue', title: t('Показать просрочки') },
      { label: t('Оплачено'), value: amounts(paid, row => row.inv.amount ?? 0, currency), tone: paid.length ? 'ok' : undefined,
        sub: paid.length ? t('{count} целиком', { count: invoiceCount(paid.length) }) : t('оплаченных нет'),
        act: { kind: 'filter', key: 'pay', value: 'paid' }, pressed: active.pay === 'paid', title: t('Показать оплаченные') },
    ];
  }
  const clients = list as ClientRow[];
  const debtors = clients.filter(row => clientParts(row).some(part => part.debt >= 0.5));
  const late = debtors.filter(row => clientParts(row).some(part => part.overdue >= 0.5));
  const amountsFor = (field: 'debt' | 'overdue') => {
    const totals = new Map<string, number>();
    for (const row of debtors) for (const part of clientParts(row)) {
      if (part[field] >= 0.5) totals.set(part.currency, (totals.get(part.currency) ?? 0) + part[field]);
    }
    return [...totals].map(([currency, value]) => compactMoney(value, currency)).join(' · ');
  };
  const debts = debtors.flatMap(row => clientParts(row).filter(part => part.debt >= 0.5).map(part => ({ row, part })));
  const comparable = debts.every(({ part }) => part.currency === debts[0]?.part.currency && part.currency !== 'без валюты');
  const top = comparable ? debts.sort((a, b) => b.part.debt - a.part.debt)[0] : undefined;
  const cities = new Set(clients.map(row => row.party.city).filter(Boolean));
  const cityCount = `${cities.size} ${tp(cities.size, ['городе', 'городах', 'городах'], ['city', 'cities'])}`;
  return [
    { label: t('Клиентов'), value: String(clients.length),
      sub: t('в {cities} · открыть на карте', { cities: cityCount }), act: { kind: 'map' }, title: t('Открыть карту') },
    { label: t('С долгом'), value: String(debtors.length),
      sub: debtors.length ? t('ждём {amount}', { amount: amountsFor('debt') }) : t('долгов нет'),
      act: { kind: 'sort-debt' }, title: t('Отсортировать по долгу') },
    { label: t('С просрочкой'), value: clientCount(late.length), tone: late.length ? 'bad' : undefined,
      sub: late.length ? t('просрочено {amount}', { amount: amountsFor('overdue') }) : t('просрочек нет'),
      act: { kind: 'filter', key: 'pay', value: 'overdue' }, pressed: active.pay === 'overdue', title: t('Показать клиентов с просрочкой') },
    { label: t('Самый большой долг'), value: top ? shortParty(top.row.party.title) : '—',
      sub: top ? compactMoney(top.part.debt, top.part.currency) : comparable ? t('долгов нет') : t('Нет единой валюты для сравнения'),
      act: top ? { kind: 'record', id: top.row.party.id } : undefined, title: top ? t('Открыть клиента') : undefined },
  ];
}

/**
 * Чем отличаются «ждём» на трёх вкладках (жучки №110, №144, №145). База одна —
 * неоплаченный остаток выставленных счетов 1С в каждой валюте, — а вкладки берут из
 * неё разное: «Сделки» — счета, привязанные к сделкам и договорам ERP;
 * «Клиенты» — все счета клиентов, которые есть в ERP, в том числе без договора
 * ERP; «Счета» — все, в том числе клиентов, которых в ERP нет. Без подписи
 * 675 тыс, 4,86 млн и 20,3 млн на соседних вкладках выглядели тремя разными
 * дебиторками. Считается по всем счетам, без фильтров, — это сверка вкладок.
 * Неоплаченное по закрытым договорам в «Ждём» ни одной вкладки не входит
 * (PayState closed) — подпись называет его отдельно.
 */
export interface DebtSplit {
  /** По счетам сделок и договоров ERP, кроме «сверить с 1С». */
  cases: number;
  /** По закрытым договорам: в «Ждём» не входит, сверка с 1С. */
  closed: number;
  /** По счетам до 2023 года без договора ERP: в «Ждём» не входит, сверка с 1С (решение владельца 21.10.2026). */
  legacy: number;
  /** Клиент есть в ERP, а договора ERP у счёта нет. */
  noCase: number;
  /** Клиента в ERP нет (видит администратор). */
  noClient: number;
}
function emptySplit(): DebtSplit {
  return { cases: 0, closed: 0, legacy: 0, noCase: 0, noClient: 0 };
}
function splitByCurrency(all: HomeRows): Map<string, DebtSplit> {
  const totals = new Map<string, DebtSplit>();
  for (const row of all.invoices) {
    const rest = row.rest ?? 0;
    if (rest < 0.5) continue;
    const currency = currencyOf(row.inv.currency);
    const split = totals.get(currency) ?? emptySplit();
    totals.set(currency, split);
    if (row.pay === 'closed' && row.legacy) split.legacy += rest;
    else if (row.pay === 'closed') split.closed += rest;
    else if (row.c) split.cases += rest;
    else if (row.party) split.noCase += rest;
    else split.noClient += rest;
  }
  return totals;
}
export function debtSplit(all: HomeRows): DebtSplit {
  return splitByCurrency(all).get('RUB') ?? emptySplit();
}

export function debtNotes(tab: HomeTab, all: HomeRows): string | null {
  return [...splitByCurrency(all)].map(([currency, split]) => debtBaseNote(tab, split, currency)).filter(Boolean).join(' ') || null;
}

/** Подпись под цифрами: что входит в «ждём» на этой вкладке и где остальное. null — счетов нет. */
export function debtBaseNote(tab: HomeTab, split: DebtSplit, currency = defaultCurrency()): string | null {
  const outside = split.noCase + split.noClient;
  if (split.cases + split.closed + split.legacy + outside < 0.5) return null;
  const money = (value: number) => compactMoney(value, currency);
  const closed = (split.closed >= 0.5
    ? ` ${t('Ещё {amount} не оплачено по закрытым договорам со сроком в прошлом — в «Ждём» не входят: договор не в работе, а счёт в 1С открыт, сверьте с 1С.', { amount: money(split.closed) })}`
    : '')
    + (split.legacy >= 0.5
      ? ` ${t('И {amount} — по счетам {label}: в «Ждём» не входят — оплачены или списаны, это знает 1С; фильтр «Оплата» покажет их для сверки.', { amount: money(split.legacy), label: legacyLabel() })}`
      : '');
  if (tab === 'deal') {
    const rest = outside >= 0.5 ? ` ${t('По счетам без договора ERP — {amount}, они во вкладке «Счета».', { amount: money(outside) })}` : '';
    return `${t('«Ждём» — счета 1С сделок и договоров ERP: {amount}.', { amount: money(split.cases) })}${closed}${rest}`;
  }
  if (tab === 'clients') {
    const noCase = split.noCase >= 0.5
      ? `, ${t('в том числе без договора ERP — {amount}: поэтому долг бывает больше суммы сделок', { amount: money(split.noCase) })}`
      : '';
    const noClient = split.noClient >= 0.5
      ? ` ${t('Счета клиентов, которых нет в ERP ({amount}), — во вкладке «Счета».', { amount: money(split.noClient) })}`
      : '';
    return `${t('«Ждём» у клиента — его счета 1С на {amount}', { amount: money(split.cases + split.noCase) })}${noCase}.${closed}${noClient}`;
  }
  if (tab === 'invoices') {
    const parts = [
      t('по сделкам и договорам ERP — {amount}', { amount: money(split.cases) }),
      t('клиентов ERP без договора — {amount}', { amount: money(split.noCase) }),
    ];
    if (split.noClient >= 0.5) parts.push(t('клиентов, которых нет в ERP, — {amount}', { amount: money(split.noClient) }));
    return `${t('«Ждём» по счетам 1С: {parts}.', { parts: parts.join(', ') })}${closed}`;
  }
  return null;
}
