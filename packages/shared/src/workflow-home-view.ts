/**
 * Подписи, столбцы и сортировка входного экрана. Отдельно от модели: здесь
 * то, как строки показываются, а не что в них лежит. Столбцы и виды — как в
 * согласованном макете v4 («Единое окно сделки»).
 */
import { ONEC_LEGACY_INVOICE_NOTE, ONEC_LEGACY_INVOICE_YEAR, onecLegacyInvoiceNote } from './document-workflows.js';
import { getLocale, i18n, t, tp } from './i18n/core.js';
import { defaultCurrency, formatDate, formatMoney, formatNumber, intlLocale } from './i18n/format.js';
import { LEGACY_PAY, PAY_RANK, caseParts, caseWaiting, clientParts, currencyOf, daysBetween, localDate, plural, type CaseRow, type ClientRow, type FilterKey, type Filters, type HomeRow, type HomeTab, type InvoiceRow, type PayState } from './workflow-home-model.js';

/**
 * Первая вкладка — сделки и договоры вместе (вид записи — фильтр). Называлась
 * «Сделки 947» при 117 записях в разделе «Сделка» — одно слово для разных
 * множеств (жучок №144).
 */
export const TAB_LABELS: Array<[HomeTab, string]> = [
  ['deal', i18n('Сделки и договоры')], ['invoices', i18n('Счета')], ['clients', i18n('Клиенты')], ['today', i18n('Дела на сегодня')],
];

export const FILTER_LABELS: Record<FilterKey, string> = {
  kind: i18n('Запись'), life: i18n('Этап'), stage: i18n('Этап'), pay: i18n('Оплата'), due: i18n('Срок оплаты'),
  created: i18n('Создана'), type: i18n('Тип'), region: i18n('Регион'), city: i18n('Город'), mgr: i18n('Менеджер'),
  min: i18n('Сумма от'), max: i18n('Сумма до'), inn: i18n('ИНН'), text: i18n('Текст'),
};

/** Подписи в таблице — строчными, как в макете: «ждём», «счёта нет». */
export const PAY_LABELS: Record<PayState, string> = {
  written_off: i18n('списано в ERP'), overdue: i18n('просрочено'), wait: i18n('ждём'), partial: i18n('ждём остаток'),
  paid: i18n('оплачено'), none: i18n('счёта нет'), unknown: i18n('нет данных'), closed: i18n('сверить с 1С'),
};
export const PAY_TONE: Record<PayState, 'bad' | 'pri' | 'ok' | 'off'> = {
  written_off: 'off', overdue: 'bad', wait: 'pri', partial: 'pri', paid: 'ok', none: 'off', unknown: 'off', closed: 'off',
};
/** Подсказка к состоянию «сверить с 1С» — в строке и у клиента. */
export const CLOSED_HINT = i18n('Договор не в работе, срок оплаты прошёл, а 1С оплату не видит: в «Ждём» не входит. Сверьте с 1С — оплату без ссылки на счёт, взаимозачёт или списание');

/**
 * Подсказка к «сверить с 1С» у счёта до 2023 года без договора ERP (решение
 * владельца 21.10.2026): по нему не звонят — его оплатили без ссылки на счёт,
 * зачли или списали, и это знает 1С.
 */
export const LEGACY_HINT = `${ONEC_LEGACY_INVOICE_NOTE.charAt(0).toUpperCase()}${ONEC_LEGACY_INVOICE_NOTE.slice(1)}: в «Ждём» и просрочку не входит. Сверьте с 1С`;
/** Короткая подпись такого счёта под сроком, в строке клиента и в фильтре. */
export const LEGACY_LABEL = `до ${ONEC_LEGACY_INVOICE_YEAR} г., без договора ERP`;

export function legacyLabel(): string {
  return t('до {year} г., без договора ERP', { year: ONEC_LEGACY_INVOICE_YEAR });
}
export function legacyHint(): string {
  const note = onecLegacyInvoiceNote();
  return t('{note}: в «Ждём» и просрочку не входит. Сверьте с 1С', {
    note: `${note.charAt(0).toUpperCase()}${note.slice(1)}`,
  });
}
export function legacyFilterLabel(): string {
  return t('Сверить с 1С: {label}', { label: legacyLabel() });
}
/** Подсказка к состоянию «сверить с 1С» строки: старый счёт без договора — своя. */
export const reconcileHint = (legacy: boolean): string => legacy ? legacyHint() : t(CLOSED_HINT);

/**
 * Из чего сложилось «Ждём» клиента: его счета 1С, в том числе без договора ERP
 * (поэтому долг бывает больше «Суммы сделок» — жучок №145), а неоплаченное по
 * закрытым договорам и по счетам до 2023 года без договора ERP — отдельно и в
 * «Ждём» не входит.
 */
export function clientDebtHint(row: Pick<ClientRow, 'debtOutside' | 'debtClosed'> & Partial<Pick<ClientRow, 'debtLegacy' | 'currencies'>>): string | undefined {
  const lower = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  const amounts = row.currencies ?? [row];
  const parts = [
    amounts.some(part => part.debtOutside >= 0.5)
      ? t('Часть долга — по счетам 1С, договор которых не привязан к договору ERP: в «Сумме сделок» их нет.')
      : '',
    amounts.some(part => part.debtClosed >= 0.5)
      ? t('«По закрытым» — {hint}.', { hint: lower(t(CLOSED_HINT)) })
      : '',
    amounts.some(part => (part.debtLegacy ?? 0) >= 0.5)
      ? t('«{label}» — {hint}.', { label: capital(legacyLabel()), hint: lower(legacyHint()) })
      : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' ') : undefined;
}

export const KIND_OPTIONS: Array<[string, string]> = [['deal', i18n('Сделки')], ['contract', i18n('Договоры')]];
export const LIFE_OPTIONS: Array<[string, string]> = [['active', i18n('В работе')], ['closed', i18n('Закрытые')]];
export const DUE_OPTIONS: Array<[string, string]> = [
  ['past', i18n('Прошёл')], ['today', i18n('Сегодня')], ['week', i18n('Эта неделя')], ['month', i18n('Этот месяц')],
  ['next', i18n('Следующий месяц')], ['none', i18n('Без срока')],
];
/** В панели фильтров вместо «этот/следующий месяц» — названия месяцев из данных. */
export const DUE_FIXED: Array<[string, string]> = [['past', i18n('Прошёл')], ['today', i18n('Сегодня')], ['week', i18n('Эта неделя')]];
export const CREATED_OPTIONS: Array<[string, string]> = [
  ['30', i18n('За 30 дней')], ['month', i18n('Этот месяц')], ['prev', i18n('Прошлый месяц')], ['year', i18n('Этот год')],
];

/** Фильтр по счетам до 2023 года без договора ERP — часть «Сверить с 1С», которую сверяют отдельно. */
export const LEGACY_FILTER_LABEL = `Сверить с 1С: ${LEGACY_LABEL}`;
export function payOptions(tab: HomeTab): Array<[string, string]> {
  // Старый счёт без договора ERP бывает только у счетов и клиентов: у сделки и договора договор есть.
  const legacy: Array<[string, string]> = tab === 'invoices' || tab === 'clients' ? [[LEGACY_PAY, legacyFilterLabel()]] : [];
  if (tab === 'invoices') {
    return [
      ['overdue', t('Просрочено')], ['wait', t('Ждём')], ['paid', t('Оплачено')],
      ['closed', t('Сверить с 1С')], ...legacy, ['unknown', t('Нет данных')],
    ];
  }
  return [
    ['none', t('Счёта нет')], ['wait', t('Ждём')], ['overdue', t('Просрочено')],
    ['paid', t('Оплачено')], ['closed', t('Сверить с 1С')], ...legacy, ['unknown', t('Нет данных')],
  ];
}

export const DEAL_NOUNS: [string, string, string] = [i18n('сделка'), i18n('сделки'), i18n('сделок')];
export const CONTRACT_NOUNS: [string, string, string] = [i18n('договор'), i18n('договора'), i18n('договоров')];
export const MIXED_CASE_NOUNS: [string, string, string] = [i18n('договор / сделка'), i18n('договоров и сделок'), i18n('договоров и сделок')];

const EN_DEAL_NOUNS: [string, string, string] = ['deal', 'deals', 'deals'];
const EN_CONTRACT_NOUNS: [string, string, string] = ['contract', 'contracts', 'contracts'];
const EN_MIXED_CASE_NOUNS: [string, string, string] = ['contract / deal', 'contracts & deals', 'contracts & deals'];

/** Если в списке только договоры или только сделки, вернуть этот вид; иначе null. */
export function uniformCaseKind(rows: ReadonlyArray<{ c: { kind: string } }>): 'deal' | 'contract' | null {
  const kinds = new Set(rows.map(row => row.c.kind));
  if (kinds.size === 1 && kinds.has('deal')) return 'deal';
  if (kinds.size === 1 && kinds.has('contract')) return 'contract';
  return null;
}

/**
 * Существительное для счётчиков вкладки «Сделки и договоры»: сделки, договоры
 * или «договоров и сделок», если в списке оба вида (GitLab #23: без безликого
 * «записей»). Активный фильтр по виду (kind) задаёт слово даже при пустой выдаче.
 */
export function caseNouns(
  rows: ReadonlyArray<{ c: { kind: string } }>,
  kind?: string | null,
): [string, string, string] {
  const en = getLocale() === 'en';
  if (kind === 'deal') return en ? EN_DEAL_NOUNS : DEAL_NOUNS;
  if (kind === 'contract') return en ? EN_CONTRACT_NOUNS : CONTRACT_NOUNS;
  const single = uniformCaseKind(rows);
  if (single === 'deal') return en ? EN_DEAL_NOUNS : DEAL_NOUNS;
  if (single === 'contract') return en ? EN_CONTRACT_NOUNS : CONTRACT_NOUNS;
  return en ? EN_MIXED_CASE_NOUNS : MIXED_CASE_NOUNS;
}

/**
 * Подпись счётчика на KPI-плитках вкладки «Сделки и договоры» (GitLab #23).
 * При фильтре или однородном списке — «311 договоров» / «27 сделок»; когда в
 * выборке и договоры, и сделки — точная разбивка «280 договоров, 31 сделка».
 */
export function caseCountLabel(
  rows: ReadonlyArray<{ c: { kind: string } }>,
  kind?: string | null,
): string {
  const fmt = (n: number, ru: [string, string, string], en: [string, string]) => `${n} ${tp(n, ru, en)}`;
  if (kind === 'contract') return fmt(rows.length, CONTRACT_NOUNS, ['contract', 'contracts']);
  if (kind === 'deal') return fmt(rows.length, DEAL_NOUNS, ['deal', 'deals']);
  let contracts = 0;
  let deals = 0;
  for (const row of rows) {
    if (row.c.kind === 'contract') contracts += 1;
    else if (row.c.kind === 'deal') deals += 1;
  }
  if (contracts > 0 && deals === 0) return fmt(contracts, CONTRACT_NOUNS, ['contract', 'contracts']);
  if (deals > 0 && contracts === 0) return fmt(deals, DEAL_NOUNS, ['deal', 'deals']);
  if (contracts > 0 && deals > 0) {
    return `${fmt(contracts, CONTRACT_NOUNS, ['contract', 'contracts'])}, ${fmt(deals, DEAL_NOUNS, ['deal', 'deals'])}`;
  }
  return fmt(rows.length, MIXED_CASE_NOUNS, ['contract / deal', 'contracts & deals']);
}

const MONTH_NAMES = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const EN_MONTH_YEAR = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function formatMonthTag(ym: string, capitalized: boolean): string {
  const year = Number(ym.slice(0, 4));
  const monthIdx = Number(ym.slice(5, 7)) - 1;
  if (getLocale() === 'en') {
    return EN_MONTH_YEAR.format(new Date(Date.UTC(year, monthIdx, 1)));
  }
  const name = MONTH_NAMES[monthIdx]!;
  return `${capitalized ? capital(name) : name} ${ym.slice(0, 4)}`;
}

/**
 * Месяцы, которые есть в данных: «Октябрь 2026», «Январь 2027». Для срока — от
 * текущего месяца вперёд, для даты сделки — назад. Год — всегда: было (L3, аудит
 * 16.10.2026) «Октябрь» без года, а правило владельца — без года только сегодня.
 */
export function monthOptions(dates: Array<string | null | undefined>, today: string, dir: 1 | -1, limit: number, timeZone?: string): Array<[string, string]> {
  const now = today.slice(0, 7);
  const months = [...new Set(dates.map(d => localDate(d, timeZone)).filter((d): d is string => !!d).map(d => d.slice(0, 7)))]
    .filter(month => dir === 1 ? month >= now : month <= now)
    .sort((a, b) => dir === 1 ? a.localeCompare(b) : b.localeCompare(a))
    .slice(0, limit);
  return months.map(month => [`m:${month}`, formatMonthTag(month, true)]);
}

export function filterValueLabel(key: FilterKey, value: string, stageName: (key: string) => string): string {
  const find = (options: Array<[string, string]>) => {
    const hit = options.find(([v]) => v === value)?.[1];
    return hit ? t(hit).toLowerCase() : value;
  };
  switch (key) {
    case 'kind': return find(KIND_OPTIONS);
    case 'life': return find(LIFE_OPTIONS);
    case 'stage': return stageName(value);
    case 'pay':
      if (value === LEGACY_PAY) return `${t(PAY_LABELS.closed)}: ${legacyLabel()}`;
      return PAY_LABELS[value as PayState] ? t(PAY_LABELS[value as PayState]) : value;
    case 'due': return value.startsWith('m:') ? formatMonthTag(value.slice(2), false) : find(DUE_OPTIONS);
    case 'created': return value.startsWith('m:') ? formatMonthTag(value.slice(2), false) : find(CREATED_OPTIONS);
    case 'mgr': return value === 'me' ? t('мои') : value;
    case 'min': case 'max': return compactMoney(Number(value));
    default: return value;
  }
}

/* ---------------- числа и даты ---------------- */

export function amount(value: number | null | undefined, currency?: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const cur = currency ?? defaultCurrency();
  if (getLocale() === 'en') {
    if (cur === 'без валюты') return `${formatNumber(value, { maximumFractionDigits: 2 })} ${t('без валюты')}`;
    return formatMoney(value, { currency: cur, minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }
  return `${formatNumber(value, { maximumFractionDigits: 2, locale: 'ru' })} ${cur === 'RUB' ? '₽' : cur}`;
}
/** «7,78 млн ₽», «657 тыс ₽» (ru) / «$7.78M», «$657K» (en): как в цифрах макета. */
export function compactMoney(value: number | null | undefined, currency?: string): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const cur = currency ?? defaultCurrency();
  const abs = Math.abs(value);
  if (getLocale() === 'en') {
    const isCompact = abs >= 10_000;
    const maxDigits = isCompact ? (abs >= 1_000_000 ? 2 : 0) : 2;
    if (cur === 'без валюты') {
      const formatted = formatNumber(value, isCompact
        ? { notation: 'compact', maximumFractionDigits: maxDigits }
        : { maximumFractionDigits: maxDigits });
      return `${formatted} ${t('без валюты')}`;
    }
    return formatMoney(value, {
      currency: cur,
      compact: isCompact,
      minimumFractionDigits: 0,
      maximumFractionDigits: maxDigits,
    });
  }
  const sign = cur === 'RUB' ? '₽' : cur;
  const fmt2 = (v: number) => formatNumber(v, { maximumFractionDigits: 2, locale: 'ru' });
  const fmt0 = (v: number) => formatNumber(v, { maximumFractionDigits: 0, locale: 'ru' });
  if (abs >= 1_000_000_000_000) return `${fmt2(value / 1_000_000_000_000)} трлн ${sign}`;
  if (abs >= 1_000_000_000) return `${fmt2(value / 1_000_000_000)} млрд ${sign}`;
  if (abs >= 1_000_000) return `${fmt2(value / 1_000_000)} млн ${sign}`;
  if (abs >= 10_000) return `${fmt0(value / 1000)} тыс ${sign}`;
  return `${fmt2(value)} ${sign}`;
}
/** Дата в списке — всегда с полным годом: «12.12» без года не читается через полгода. */
export function shortDate(value: string | null | undefined, _today: string, timeZone?: string): string {
  const iso = localDate(value, timeZone);
  if (!iso) return '—';
  if (getLocale() === 'en') {
    const formatted = formatDate(iso, { locale: 'en' });
    if (formatted !== '—') return formatted;
  }
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}
/** Подпись под сроком: «просрочка 3 дн», «сегодня», «через 4 дн». */
export function dueNote(date: string, today: string): { text: string; tone: '' | 'bad' | 'warn' } {
  const days = daysBetween(today, date);
  if (days < 0) return { text: t('просрочка {days} дн', { days: -days }), tone: 'bad' };
  if (days === 0) return { text: t('сегодня'), tone: 'warn' };
  return { text: t('через {days} дн', { days }), tone: '' };
}
/**
 * Подпись под сроком с учётом состояния: у закрытого договора дни просрочки не
 * считаем (жучок №110), у счёта до 2023 года без договора ERP — тоже.
 */
export function payDueNote(date: string, today: string, pay: PayState, legacy = false): { text: string; tone: '' | 'bad' | 'warn' } {
  if (pay !== 'closed') return dueNote(date, today);
  return { text: legacy ? legacyLabel() : t('договор не в работе'), tone: '' };
}
export function initials(name: string): string {
  const parts = name.replace(/[^А-ЯЁа-яёA-Za-z\s-]/g, ' ').split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '·';
}
function squash(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');
}
/** Название договора часто просто повторяет клиента — тогда второй строкой его не показываем. */
export function titleAddsInfo(title: string, client: string | null | undefined): boolean {
  const a = squash(title), b = squash(client ?? '');
  return !!a && !(b && (a === b || a.includes(b) || b.includes(a)));
}

/* ---------------- столбцы и сортировка ---------------- */

export interface Column {
  key: string;
  label: string;
  numeric?: boolean;
  /** Столбец можно спрятать в меню «Вид». */
  optional?: boolean;
}

export const COLUMNS: Record<'case' | 'invoices' | 'clients', Column[]> = {
  case: [
    { key: 'cl', label: i18n('Клиент') },
    { key: 'type', label: i18n('Тип · продукт'), optional: true },
    { key: 'stage', label: i18n('Этап'), optional: true },
    { key: 'amount', label: i18n('Сумма и оплачено'), numeric: true },
    { key: 'debt', label: i18n('Ждём'), numeric: true },
    { key: 'due', label: i18n('Срок оплаты') },
    { key: 'pay', label: i18n('Оплата') },
    { key: 'mgr', label: i18n('Менеджер'), optional: true },
    // Дата карточки в ERP: у перенесённых договоров она позже счетов 1С, и срок
    // оплаты «раньше создания» — не ошибка срока (жучок №144).
    { key: 'created', label: i18n('Создана в ERP'), optional: true },
  ],
  invoices: [
    { key: 'num', label: i18n('Счёт') },
    { key: 'cl', label: i18n('Клиент · сделка') },
    { key: 'rest', label: i18n('К оплате'), numeric: true },
    { key: 'due', label: i18n('Срок') },
    { key: 'pay', label: i18n('Состояние') },
    { key: 'mgr', label: i18n('Менеджер') },
  ],
  clients: [
    { key: 'cl', label: i18n('Клиент') },
    { key: 'city', label: i18n('Город') },
    { key: 'cases', label: i18n('Сделок'), numeric: true },
    { key: 'sum', label: i18n('Сумма сделок'), numeric: true },
    { key: 'debt', label: i18n('Ждём'), numeric: true },
    { key: 'pay', label: i18n('Состояние') },
    { key: 'mgr', label: i18n('Менеджер') },
  ],
};

/** С какой стороны начинать сортировку: суммы и даты создания — с больших, сроки и состояние — с самых срочных. */
export const DEFAULT_DIR: Record<string, 1 | -1> = {
  amount: -1, debt: -1, rest: -1, sum: -1, cases: -1, created: -1, num: -1,
};
/** По умолчанию сверху то, что требует внимания: как в макете, сортировка по оплате. */
export const DEFAULT_SORT = { key: 'pay', dir: 1 as 1 | -1 };

type SortValue = string | number | null;
/** Состояние, а внутри него — сначала самый ранний срок: давняя просрочка выше свежей. */
function stateValue(state: PayState, due: string | null, today: string): number {
  return PAY_RANK[state] * 1e6 + (due ? daysBetween(today, due) + 5e5 : 9e5);
}
export function sortValue(row: HomeRow, key: string, today: string): SortValue {
  if (row.type === 'case') return caseValue(row, key, today);
  if (row.type === 'invoice') return invoiceValue(row, key, today);
  return clientValue(row, key, today);
}
function caseValue(row: CaseRow, key: string, today: string): SortValue {
  switch (key) {
    case 'cl': return row.party?.title ?? null;
    case 'type': return `${row.c.contractKind ?? ''} ${row.c.title}`;
    case 'stage': return row.c.stageName;
    case 'amount': return row.c.amount;
    // Неоплаченное по закрытым договорам не «ждём» — при сортировке по «Ждём» такая строка внизу.
    case 'debt': return (caseWaiting(row) ?? 0) >= 0.5 ? caseWaiting(row) : null;
    case 'due': return row.nextDue;
    case 'pay': return stateValue(row.pay, row.nextDue, today);
    case 'mgr': return row.managers[0] ?? null;
    case 'created': return row.c.createdAt;
    default: return null;
  }
}
function invoiceValue(row: InvoiceRow, key: string, today: string): SortValue {
  switch (key) {
    case 'num': return row.inv.issuedAt;
    case 'cl': return row.party?.title ?? row.inv.onecParty?.name ?? null;
    case 'rest': return row.pay !== 'closed' && row.rest != null && row.rest >= 0.5 ? row.rest : null;
    case 'due': return row.inv.dueAt;
    case 'pay': return stateValue(row.pay, row.pay === 'paid' ? null : row.inv.dueAt, today);
    case 'mgr': return row.managers[0] ?? null;
    default: return null;
  }
}
function clientValue(row: ClientRow, key: string, today: string): SortValue {
  switch (key) {
    case 'cl': return row.party.title;
    case 'city': return row.party.city;
    case 'cases': return row.deals + row.contracts;
    case 'sum': return row.sum || null;
    case 'debt': return row.debt >= 0.5 ? row.debt : null;
    case 'pay': return stateValue(row.worst, row.nextDue, today);
    case 'mgr': return row.managers[0] ?? null;
    default: return null;
  }
}

const collators = {
  'ru-RU': new Intl.Collator('ru-RU', { numeric: true, sensitivity: 'base' }),
  'en-US': new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' }),
};
const activeCollator = (): Intl.Collator => collators[intlLocale()];

/** Суммы для числового экспорта и сравнения внутри одной валюты. */
export function moneyCells(row: HomeRow, key: string): Array<{ currency: string; value: number }> {
  if (row.type === 'invoice') {
    return key === 'rest' && row.rest != null && row.rest >= 0.5 ? [{ currency: currencyOf(row.inv.currency), value: row.rest }] : [];
  }
  if (row.type === 'case' && key === 'amount') {
    return row.c.amount == null ? [] : [{ currency: currencyOf(row.c.currency), value: row.c.amount }];
  }
  if (key !== 'debt' && key !== 'sum') return [];
  return (row.type === 'case' ? caseParts(row) : clientParts(row))
    .filter(part => key === 'debt' ? part.debt >= 0.5 : part.sum !== 0)
    .map(part => ({ currency: part.currency, value: part[key] }));
}

function moneySort(row: HomeRow, key: string) {
  if (row.type === 'invoice' && row.pay === 'closed') return undefined;
  const coll = activeCollator();
  return moneyCells(row, key).sort((a, b) => coll.compare(a.currency, b.currency))[0];
}

/** Пустые значения всегда внизу, в какую сторону ни сортируй. */
export function sortRows<T extends HomeRow>(rows: T[], key: string, dir: 1 | -1, today: string): T[] {
  const coll = activeCollator();
  if (['debt', 'rest', 'sum', 'amount'].includes(key)) {
    const values = new Map(rows.map(row => [row, moneySort(row, key)]));
    return [...rows].sort((a, b) => {
      const x = values.get(a), y = values.get(b);
      if (!x || !y) return x ? -1 : y ? 1 : a.id - b.id;
      return coll.compare(x.currency, y.currency) || (x.value - y.value || a.id - b.id) * dir;
    });
  }
  return [...rows].sort((a, b) => {
    const x = sortValue(a, key, today), y = sortValue(b, key, today);
    if (x == null || x === '') return y == null || y === '' ? a.id - b.id : 1;
    if (y == null || y === '') return -1;
    const result = typeof x === 'number' && typeof y === 'number' ? x - y : coll.compare(String(x), String(y));
    return (result || a.id - b.id) * dir;
  });
}

export const GROUPS: Array<[string, string]> = [
  ['', i18n('Нет')], ['region', i18n('Регион')], ['city', i18n('Город')], ['type', i18n('Тип')],
  ['mgr', i18n('Менеджер')], ['stage', i18n('Этап')], ['pay', i18n('Оплата')],
  ['erp', i18n('Клиент в ERP')],
];
/** Группа счетов клиентов, которых нет в ERP (жучок №222). */
export const ORPHAN_GROUP = i18n('Клиента нет в ERP');
/**
 * Какие группировки у таблицы: этап и тип — у сделок; «Клиент в ERP» — у
 * счетов (клиенты во вкладке «Клиенты» все из ERP).
 */
export function groupsFor(kind: 'case' | 'invoices' | 'clients'): Array<[string, string]> {
  return GROUPS.filter(([key]) => (kind === 'case' || !['stage', 'type'].includes(key)) && (key !== 'erp' || kind === 'invoices'));
}
export function groupValue(row: HomeRow, key: string): string {
  const party = row.party;
  switch (key) {
    case 'stage': return row.type === 'case' ? row.c.stageName ?? t('Без этапа') : '';
    // Старые счета без договора ERP — своей группой: их сверяют с 1С отдельно.
    case 'pay':
      return row.type === 'invoice' && row.legacy
        ? legacyFilterLabel()
        : capital(t(PAY_LABELS[row.type === 'client' ? row.worst : row.pay]));
    case 'mgr': return row.managers[0] ?? t('Без менеджера');
    case 'region': return party?.region ?? t('Регион не указан');
    case 'city': return party?.city ?? t('Город не указан');
    case 'type': return row.type === 'case' ? row.c.contractKind ?? (row.c.kind === 'deal' ? t('Сделка') : t('Договор без типа')) : '';
    case 'erp': return row.type === 'invoice' && row.inv.onecParty ? t(ORPHAN_GROUP) : party ? t('Клиент в ERP') : t('Клиент не указан');
    default: return '';
  }
}
function capital(text: string): string { return text.charAt(0).toUpperCase() + text.slice(1); }

/**
 * Счётчик под таблицей. Было «946 из 946 сделок» рядом с «Показать ещё 200»:
 * читалось как «всё показано», хотя на экране первые 100 (жучок №110).
 */
export function footCountLabel(shown: number, found: number, total: number, nouns: [string, string, string]): string {
  const all = plural(total, ...nouns);
  if (found >= total) return shown < found ? t('показаны {shown} из {all}', { shown, all }) : all;
  return shown < found
    ? t('показаны {shown} из {found} найденных · всего {all}', { shown, found, all })
    : t('найдено {found} из {all}', { found, all });
}

/* ---------------- сохранённые виды ---------------- */

export interface SavedView { id: string; name: string; filters: Filters; builtIn?: boolean; sort?: { key: string; dir: 1 | -1 } }
/** Готовые виды из макета, переложенные на то, что есть в ERP: «Позвонить» появится вместе с напоминаниями. */
export const BUILT_IN_VIEWS: SavedView[] = [
  { id: 'all', name: i18n('Все'), filters: {}, builtIn: true },
  { id: 'mine', name: i18n('Мои просрочки'), filters: { mgr: 'me', pay: 'overdue' }, builtIn: true },
  { id: 'overdue', name: i18n('Просрочки'), filters: { pay: 'overdue' }, builtIn: true },
  { id: 'work', name: i18n('В работе'), filters: { life: 'active' }, builtIn: true },
  { id: 'week', name: i18n('Срок на этой неделе'), filters: { due: 'week' }, builtIn: true },
  { id: 'big', name: i18n('Крупные, от 1 млн'), filters: { min: '1000000' }, builtIn: true, sort: { key: 'amount', dir: -1 } },
];
export function sameFilters(a: Filters, b: Filters): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as FilterKey[]);
  return [...keys].every(key => (a[key] ?? '') === (b[key] ?? ''));
}

/* ---------------- выгрузка в Excel ---------------- */

/**
 * CSV для Excel: точка с запятой и запятая в числах для RU, запятая и точка для EN;
 * BOM — чтобы кириллица открылась без вопросов о кодировке.
 */
/** Значение ячейки для выгрузки: числа остаются числами, чтобы Excel их складывал. */
export function exportCell(row: HomeRow, key: string, timeZone?: string): string | number | null {
  if (row.type === 'case') {
    switch (key) {
      case 'cl': return `${row.party?.title ?? t('Клиент не указан')}`;
      case 'type': return [row.c.contractKind, row.c.title].filter(Boolean).join(' · ');
      case 'stage': return row.c.stageName ?? '';
      case 'amount': return row.c.amount;
      case 'debt': return (caseWaiting(row) ?? 0) >= 0.5 ? caseWaiting(row) : null;
      case 'due': return row.nextDue ? shortDate(row.nextDue, '') : '';
      case 'pay': return t(PAY_LABELS[row.pay]);
      case 'mgr': return row.managers.join(', ');
      case 'created': return shortDate(row.c.createdAt, '', timeZone);
    }
  } else if (row.type === 'invoice') {
    switch (key) {
      case 'num': return t('№ {number} от {date}', { number: row.inv.number || '—', date: shortDate(row.inv.issuedAt, '') });
      case 'cl': return row.inv.onecParty
        ? [row.inv.onecParty.name ?? t('Клиент из 1С без названия'), row.inv.onecParty.inn ? t('ИНН {inn}', { inn: row.inv.onecParty.inn }) : null, t('клиента нет в ERP')].filter(Boolean).join(' · ')
        : [row.party?.title, row.c ? `#${row.c.id}` : null].filter(Boolean).join(' · ');
      case 'rest': return row.rest != null && row.rest >= 0.5 ? row.rest : null;
      case 'due': return row.inv.dueAt ? shortDate(row.inv.dueAt, '') : '';
      case 'pay': return t(PAY_LABELS[row.pay]);
      case 'mgr': return row.managers.join(', ');
    }
  } else {
    switch (key) {
      case 'cl': return row.party.title;
      case 'city': return [row.party.city, row.party.region].filter(Boolean).join(', ');
      case 'cases': return row.deals + row.contracts;
      case 'sum': return row.sum || null;
      case 'debt': return row.debt >= 0.5 ? row.debt : null;
      case 'pay': return t(PAY_LABELS[row.worst]);
      case 'mgr': return row.managers.join(', ');
    }
  }
  return null;
}
export function toCsv(header: string[], lines: Array<Array<string | number | null>>): string {
  const isEn = getLocale() === 'en';
  const sep = isEn ? ',' : ';';
  const dec = isEn ? '.' : ',';
  const needsQuote = isEn ? /[",\n\r]/ : /[";\n\r]/;
  const cell = (value: string | number | null) => {
    if (value == null) return '';
    const text = typeof value === 'number' ? String(Math.round(value * 100) / 100).replace('.', dec) : value;
    return needsQuote.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `\uFEFF${[header, ...lines].map(line => line.map(cell).join(sep)).join('\r\n')}\r\n`;
}
