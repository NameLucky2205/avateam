import { z } from 'zod';
import { financeEntityNames, financeMonthQuery, type FinanceKind } from './onec-finance.js';
import { readPayrollLedger } from './onec-payroll-ledger.js';
import { readPayrollPeople, readPayrollTypes, readUniqueRecipients, type PayrollTypeInfo } from './onec-payroll-types.js';
import {
  cashMethodSchema, dayOrNull, invoiceDocumentSchema, invoicePaymentSchema, keyedBalanceSchema, loanBalanceSchema,
  settlementBalanceSchema, settlementRecordSchema,
  type OnecCashMethodTurnover, type OnecInvoiceDocument, type OnecInvoiceKind, type OnecInvoiceRest, type OnecKeyedBalance,
  type OnecLoanBalance, type OnecSettlementBalance, type OnecSettlementRecord,
} from './onec-settlement-types.js';

export type {
  OnecCashMethodTurnover, OnecInvoiceDocument, OnecInvoiceKind, OnecInvoiceRest, OnecKeyedBalance, OnecLoanBalance,
  OnecSettlementBalance, OnecSettlementRecord,
} from './onec-settlement-types.js';

const configSchema = z.object({
  baseUrl: z.string().url(), username: z.string().min(1), password: z.string().min(1),
});
export const onecPartySchema = z.object({
  Ref_Key: z.string().uuid(), DataVersion: z.string(), DeletionMark: z.boolean(),
  IsFolder: z.boolean(), Description: z.string(), НаименованиеПолное: z.string(),
  ИНН: z.string(), КПП: z.string(), РегистрационныйНомер: z.string(),
  Недействителен: z.boolean(), ЮридическоеФизическоеЛицо: z.string(),
  БанковскийСчетПоУмолчанию_Key: z.string().optional(),
});
export type OnecParty = z.infer<typeof onecPartySchema>;
const documentSourceSchema = z.object({
  Ref_Key: z.string().uuid(), DeletionMark: z.boolean(),
  DataVersion: z.string().optional(), IsFolder: z.boolean().optional(),
}).passthrough();
export type OnecDocumentSource = z.infer<typeof documentSourceSchema>;
const pageSchema = z.object({ value: z.array(z.unknown()), 'odata.nextLink': z.string().optional() });
export const onecEntities = {
  counterparties: 'Catalog_Контрагенты', contracts: 'Catalog_ДоговорыКонтрагентов',
  invoices: 'Document_СчетНаОплату', incomingPayments: 'Document_ПоступлениеНаСчет',
  outgoingPayments: 'Document_РасходСоСчета', currencies: 'Catalog_Валюты',
  bankAccounts: 'Catalog_БанковскиеСчета', banks: 'Catalog_Банки',
} as const;
/**
 * БДР (GitLab #208): статья — счёт управленческого плана счетов. Факт —
 * проводки управленческого регистра бухгалтерии: в них видно, откуда затрата
 * пришла на 20, 25, 26, и закрытие месяца не путает картину. Регистр «Доходы
 * и расходы» — запасной путь: затраты 20 и 25 попадают в него только после
 * закрытия месяца.
 */
const INCOME_EXPENSE_REGISTER = 'AccumulationRegister_ДоходыИРасходы';
const MANAGEMENT_ACCOUNTS = 'ChartOfAccounts_Управленческий';
/** Записи регистра бухгалтерии — так их публикует стандартный интерфейс OData (проверено на БП 3.0). */
const MANAGEMENT_POSTINGS = 'AccountingRegister_Управленческий_RecordType';
/**
 * Деньги («Финансы»): движение по статьям ДДС и остатки по счетам и кассам.
 * Плановые сценарии лежат в том же регистре движения, что и факт, — поэтому
 * сценарий читается измерением, а отбор факта делает вызывающий.
 */
const MONEY_MOVEMENTS = 'AccumulationRegister_ДвиженияДенежныхСредств';
const MONEY_BALANCES = 'AccumulationRegister_ДенежныеСредства';
const CASHFLOW_ITEMS = 'Catalog_СтатьиДвиженияДенежныхСредств';
const PLANNING_SCENARIOS = 'Catalog_СценарииПланирования';
const CASH_DESKS = 'Catalog_Кассы';
/** Записи движения денег — для расшифровки до платежа: дата, документ, контрагент, сумма. */
const MONEY_RECORDS = 'AccumulationRegister_ДвиженияДенежныхСредств_RecordType';
/**
 * «Аналитика» движения денег — с кем оно: контрагент, сотрудник (зарплата), вид
 * налога, свой банковский счёт (перевод) или счёт учёта. Названия читаем только
 * из этих справочников и только по ссылкам: контрагентов в базе тысячи.
 */
export const MONEY_PARTY_CATALOGS = [
  'Catalog_Контрагенты', 'Catalog_Сотрудники', 'Catalog_ВидыНалогов', 'Catalog_БанковскиеСчета', 'ChartOfAccounts_Управленческий',
] as const;
export type OnecPartyCatalog = typeof MONEY_PARTY_CATALOGS[number];
/**
 * Расчёты («Финансы», долги): остаток — по контрагенту, записи — для давности.
 * У покупателей и поставщиков «Долг» растёт актами и накладными, «Аванс» —
 * оплатами без них (с минусом); у прочих контрагентов типа расчётов нет.
 */
export type OnecSettlementKind = 'customers' | 'suppliers' | 'other';
const SETTLEMENT_REGISTERS: Record<OnecSettlementKind, string> = {
  customers: 'AccumulationRegister_РасчетыСПокупателями',
  suppliers: 'AccumulationRegister_РасчетыСПоставщиками',
  other: 'AccumulationRegister_РасчетыСПрочимиКонтрагентами',
};
/** Оплата счетов (платёжный календарь): по каждому счёту — сумма, оплата и зачтённый аванс. */
const INVOICE_PAYMENTS = 'AccumulationRegister_ОплатаСчетовИЗаказов';
const INVOICE_DOCUMENTS: Record<OnecInvoiceKind, string> = {
  customer: 'Document_СчетНаОплату', supplier: 'Document_СчетНаОплатуПоставщика',
};
/**
 * «Хватит ли денег» и «Не закрыто в 1С»: остатки на сегодня, свёрнутые по одному
 * измерению. Регистр бухгалтерии «Управленческий» остатков через OData не отдаёт
 * (500 «Неверные параметры» на любые параметры) — поэтому регистры накопления.
 */
const LIQUIDITY_REGISTERS = {
  payroll: { name: 'AccumulationRegister_РасчетыСПерсоналом', key: 'Сотрудник' },
  taxes: { name: 'AccumulationRegister_РасчетыПоНалогам', key: 'ВидНалога' },
  accountable: { name: 'AccumulationRegister_РасчетыСПодотчетниками', key: 'Сотрудник' },
  inventory: { name: 'AccumulationRegister_Запасы', key: 'СчетУчета' },
} as const;
export type OnecLiquidityRegister = keyof typeof LIQUIDITY_REGISTERS;
const LOANS = 'AccumulationRegister_РасчетыПоКредитамИЗаймам';
/** Доходы и расходы по оплате (кассовый метод): обороты по статье ДДС. */
const CASH_METHOD = 'AccumulationRegister_ДоходыИРасходыКассовыйМетод';
const allowedEntities = new Set<string>([
  ...financeEntityNames,
  ...Object.values(onecEntities), MANAGEMENT_ACCOUNTS, MANAGEMENT_POSTINGS, CASHFLOW_ITEMS, PLANNING_SCENARIOS, CASH_DESKS,
  MONEY_RECORDS, ...MONEY_PARTY_CATALOGS,
  ...Object.values(SETTLEMENT_REGISTERS).map((r) => `${r}_RecordType`), ...Object.values(INVOICE_DOCUMENTS),
]);
const turnoverRowSchema = z.object({
  СчетУчета_Key: z.string().uuid(),
  СуммаДоходовTurnover: z.number().finite().optional(),
  СуммаРасходовTurnover: z.number().finite().optional(),
}).passthrough();
export interface OnecIncomeExpense { accountRef: string; income: number; expense: number }
const managementAccountSchema = z.object({
  Ref_Key: z.string().uuid(), Code: z.string(), Description: z.string(),
  DeletionMark: z.boolean().optional(), Parent_Key: z.string().optional(),
}).passthrough();
export interface OnecManagementAccount { ref: string; code: string; title: string; parentRef: string | null; deleted: boolean }
const postingRowSchema = z.object({
  AccountDr_Key: z.string().uuid(), AccountCr_Key: z.string().uuid(), Сумма: z.number().finite(),
  Active: z.boolean().optional(), СценарийПланирования_Key: z.string().optional(),
}).passthrough();
/** Обороты месяца по паре «счёт дебета — счёт кредита» и сценарию (null — сценарий не указан). */
export interface OnecPosting { dr: string; cr: string; scenario: string | null; amount: number }
/** Месяц небольшой фирмы — сотни-тысячи проводок; больше — читать по частям, а не одним ответом. */
const MAX_POSTING_ROWS = 20_000;
const MAX_TURNOVER_ROWS = 50_000;
const MAX_ACCOUNTS = 5_000;
const EMPTY_KEY = '00000000-0000-0000-0000-000000000000';
const round2 = (v: number) => Math.round(v * 100) / 100;
/**
 * Остатки регистра «Расчёты с покупателями» (УНФ) по клиенту и типу расчётов:
 * «Долг» — акты и накладные без оплаты, «Аванс» — оплаты без актов (обычно
 * с минусом). Виртуальная таблица Balance отдаёт всё одной страницей.
 */
const CUSTOMER_BALANCES = "AccumulationRegister_РасчетыСПокупателями/Balance(Dimensions='Контрагент,ТипРасчетов')";
const balanceRowSchema = z.object({
  Контрагент_Key: z.string().uuid(), ТипРасчетов: z.string(), СуммаBalance: z.number().finite(),
}).passthrough();
export interface OnecCustomerBalance { partyRef: string; kind: 'debt' | 'advance'; amount: number }
const MAX_BALANCE_ROWS = 50_000;
/** Счёт или касса движения денег — составной тип: ссылка и вид объекта отдельными полями. */
const moneyPlaceFields = { БанковскийСчетКасса: z.string().optional(), БанковскийСчетКасса_Type: z.string().optional() };
const moneyPartyFields = { Аналитика: z.string().optional(), Аналитика_Type: z.string().optional() };
const moneyMovementSchema = z.object({
  ...moneyPlaceFields, ...moneyPartyFields,
  Статья_Key: z.string().optional(), СценарийПланирования_Key: z.string().optional(),
  СуммаПриходTurnover: z.number().finite().optional(), СуммаРасходTurnover: z.number().finite().optional(),
}).passthrough();
const moneyRecordSchema = z.object({
  ...moneyPlaceFields, ...moneyPartyFields,
  Period: z.string(), Recorder: z.string().optional(), Recorder_Type: z.string().optional(), Active: z.boolean().optional(),
  Статья_Key: z.string().optional(), СценарийПланирования_Key: z.string().optional(),
  СуммаПриход: z.number().finite().optional(), СуммаРасход: z.number().finite().optional(),
}).passthrough();
/** Записей движения денег за месяц у небольшой фирмы — сотни; больше — читать по частям. */
const MAX_RECORD_ROWS = 5_000;
const PARTY_CHUNK = 40;
const moneyBalanceSchema = z.object({ ...moneyPlaceFields, СуммаBalance: z.number().finite().optional() }).passthrough();
const catalogRowSchema = z.object({
  Ref_Key: z.string().uuid(), Description: z.string(), Parent_Key: z.string().optional(),
  IsFolder: z.boolean().optional(), DeletionMark: z.boolean().optional(), PredefinedDataName: z.string().optional(),
}).passthrough();
export type OnecMoneyPlaceKind = 'bank' | 'cash' | 'other';
export interface OnecMoneyPlace { ref: string | null; kind: OnecMoneyPlaceKind }
/** С кем движение: ссылка и справочник (null — справочник не из списка или аналитика пуста). */
export interface OnecMoneyParty { ref: string | null; catalog: OnecPartyCatalog | null }
/** Обороты месяца по статье ДДС, счёту или кассе, контрагенту и сценарию (null — сценарий не указан). */
export interface OnecMoneyMovement {
  itemRef: string | null; place: OnecMoneyPlace; party: OnecMoneyParty; scenarioRef: string | null; income: number; outcome: number;
}
/** Один платёж: запись регистра с датой и документом-регистратором. */
export interface OnecMoneyRecord {
  date: string; document: { ref: string | null; type: string };
  itemRef: string | null; place: OnecMoneyPlace; party: OnecMoneyParty; scenarioRef: string | null; income: number; outcome: number;
}
export interface OnecMoneyBalance { place: OnecMoneyPlace; amount: number }
export interface OnecCatalogItem { ref: string; title: string; parentRef: string | null; isFolder: boolean; predefined: string | null }
const MAX_CATALOG_ROWS = 5_000;
/** Записей расчётов за год у небольшой фирмы — тысячи; больше — читать по частям. */
const MAX_SETTLEMENT_RECORDS = 20_000;
const MAX_INVOICE_REFS = 3_000;
function invoiceKind(type: string | undefined): OnecInvoiceKind | null {
  const t = (type ?? '').replace(/^StandardODATA\./, '');
  return t === INVOICE_DOCUMENTS.customer ? 'customer' : t === INVOICE_DOCUMENTS.supplier ? 'supplier' : null;
}
/** Одна страница ответа целиком: неполная (nextLink) или больше лимита — ошибка, а не обрезанные данные. */
function wholePage(raw: string, max: number, label: string): unknown[] {
  let page: z.infer<typeof pageSchema>;
  try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error(`Invalid 1C page (${label})`); }
  if (page['odata.nextLink'] || page.value.length > max) throw new Error(`1C safety limit exceeded (${label})`);
  return page.value;
}
/** Ссылка или null: пустой GUID и не-GUID 1С отдаёт там, где значение не заполнено. */
function refOrNull(value: string | undefined): string | null {
  const v = value?.trim().toLowerCase() ?? '';
  return z.string().uuid().safeParse(v).success && v !== EMPTY_KEY ? v : null;
}
function moneyParty(row: { Аналитика?: string; Аналитика_Type?: string }): OnecMoneyParty {
  const type = (row.Аналитика_Type ?? '').replace(/^StandardODATA\./, '');
  const catalog = (MONEY_PARTY_CATALOGS as readonly string[]).includes(type) ? type as OnecPartyCatalog : null;
  return { ref: refOrNull(row.Аналитика), catalog };
}
function moneyPlace(row: { БанковскийСчетКасса?: string; БанковскийСчетКасса_Type?: string }): OnecMoneyPlace {
  const type = row.БанковскийСчетКасса_Type ?? '';
  const kind: OnecMoneyPlaceKind = type.endsWith('Catalog_БанковскиеСчета') ? 'bank' : type.endsWith('Catalog_Кассы') ? 'cash' : 'other';
  return { ref: refOrNull(row.БанковскийСчетКасса), kind };
}
/**
 * Корень стандартного интерфейса OData — сервисный документ: список наборов,
 * которые администратор базы опубликовал. По нему видно, что из 1С вообще
 * можно читать, не угадывая имена регистров (их состав меняется от настройки
 * публикации и от версии УНФ).
 */
const serviceDocumentSchema = z.object({
  value: z.array(z.object({ name: z.string().optional(), url: z.string().optional() }).passthrough()),
});
/** Имя набора 1С: вид объекта латиницей, подчёркивание, имя объекта. Ничего, что сломало бы путь. */
const ENTITY_SET_NAME = /^(Catalog|Document|DocumentJournal|AccumulationRegister|AccountingRegister|InformationRegister|ChartOfAccounts|ChartOfCharacteristicTypes|ChartOfCalculationTypes|CalculationRegister|ExchangePlan|BusinessProcess|Task|Enum|Constant)_[\p{L}\p{N}_]+$/u;
const MAX_ENTITY_SETS = 5_000;
/** Регистры накопления читаются виртуальной таблицей оборотов за период, а не построчно. */
const TURNOVER_REGISTER = /^AccumulationRegister_/;
export interface OnecPeriod { from: Date; to: Date }
const onecDateTime = (d: Date) => `datetime'${d.toISOString().slice(0, 19)}'`;
/** Только поля, которые разбирает импорт: полная строка УНФ в десятки раз тяжелее. */
const documentFields = {
  contracts: 'Ref_Key,DeletionMark,DataVersion,Owner,Description,НомерДоговора,ДатаДоговора,Сумма',
  invoices: 'Ref_Key,DeletionMark,DataVersion,Number,Date,Posted,Договор_Key,Контрагент_Key,ВалютаДокумента_Key,СуммаДокумента,ОплатаДо',
  payments: 'Ref_Key,DeletionMark,DataVersion,Number,Date,Posted,Контрагент_Key,ВалютаДенежныхСредств_Key,СуммаДокумента,'
    + 'РасшифровкаПлатежа/LineNumber,РасшифровкаПлатежа/Договор_Key,РасшифровкаПлатежа/СчетНаОплату,РасшифровкаПлатежа/СуммаПлатежа',
  bankAccounts: 'Ref_Key,DeletionMark,DataVersion,Owner,Owner_Type,НомерСчета,Банк_Key,Недействителен',
  banks: 'Ref_Key,DeletionMark,DataVersion,Code,Description,КоррСчет',
} as const;
const documentEntity = {
  contracts: onecEntities.contracts, invoices: onecEntities.invoices, payments: onecEntities.incomingPayments,
  bankAccounts: onecEntities.bankAccounts, banks: onecEntities.banks,
} as const;
// УНФ: у договоров нет групп (фильтр по IsFolder 1С отвергает), а из поступлений
// берём только проведённые оплаты покупателей — не возвраты, не займы.
const documentFilter = {
  contracts: 'DeletionMark eq false', invoices: 'DeletionMark eq false',
  payments: "DeletionMark eq false and Posted eq true and ВидОперации eq 'ОтПокупателя'",
  bankAccounts: 'DeletionMark eq false', banks: 'DeletionMark eq false and IsFolder eq false',
} as const;
type DocumentKind = keyof typeof documentFields;
const DOCUMENT_PAGE = 500;
const partyFields = Object.keys(onecPartySchema.shape).join(',');

/** GET-only client. Credentials never follow a redirect or a server-provided nextLink. */
export class OnecReader {
  private base: URL;
  private auth: string;
  /** База не знает поля сценария в проводках: после первого 400 больше его не спрашиваем. */
  private postingsWithoutScenario = false;
  constructor(config: unknown, private transport: typeof fetch = fetch) {
    const c = configSchema.parse(config);
    this.base = new URL(c.baseUrl.replace(/\/$/, '') + '/');
    if (this.base.protocol !== 'https:' || this.base.hostname !== '1cfresh.com'
      || this.base.port || this.base.username || this.base.password || this.base.search || this.base.hash
      || !/^\/a\/(sbm|ea)\/\d+\/odata\/standard\.odata\/$/.test(this.base.pathname)
      || /[:\r\n]/.test(c.username) || /[\r\n]/.test(c.password)) {
      throw new Error('Invalid 1C Fresh connection configuration');
    }
    this.auth = 'Basic ' + Buffer.from(`${c.username}:${c.password}`).toString('base64');
  }
  get source() { return this.base.href; }

  private async request(entity: string, query: Record<string, string>, count = false): Promise<string> {
    // Остатки — не набор сущностей, а виртуальная таблица: путь со скобками,
    // кодировать его целиком нельзя. Он единственный и задан константой.
    const isBalances = entity === CUSTOMER_BALANCES;
    if (!allowedEntities.has(entity) && !isBalances) throw new Error('Unsupported 1C entity');
    const path = isBalances ? entity : encodeURIComponent(entity) + (count ? '/$count' : '');
    return this.fetchText(path, query, entity);
  }

  /** Сам запрос: путь уже проверен вызывающим, учётные данные идут только на базовый адрес. */
  private async fetchText(path: string, query: Record<string, string>, label: string): Promise<string> {
    const url = new URL(path, this.base);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    // Fresh's OData parser does not interpret form-encoded '+' as a space.
    // Sending it silently changes filtered results on the live service.
    const requestUrl = new URL(url.href.replace(/\+/g, '%20'));
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response;
      try {
        response = await this.transport(requestUrl, {
          method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
          // 1C rejects Accept: text/plain even though $count returns plain digits.
          headers: { Authorization: this.auth, Accept: 'application/json' },
        });
      } catch { throw new Error('1C request failed (network, timeout or redirect)'); }
      if ([429, 502, 503, 504].includes(response.status) && attempt < 2) {
        await response.body?.cancel();
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) { await response.body?.cancel(); throw new Error(`1C returned HTTP ${response.status} (${label})`); }
      try { return await response.text(); } catch { throw new Error('1C response could not be read'); }
    }
    throw new Error('1C retry limit exceeded');
  }

  async count(entity: string, filter = 'DeletionMark eq false'): Promise<number> {
    const value = (await this.request(entity, { '$filter': filter }, true)).trim();
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid 1C count');
    return Number(value);
  }

  async counterparties(): Promise<OnecParty[]> {
    const entity = onecEntities.counterparties;
    const filter = 'DeletionMark eq false and IsFolder eq false';
    const expected = await this.count(entity, filter);
    if (expected > 100_000) throw new Error('1C counterparty safety limit exceeded');
    const rows: OnecParty[] = [], seen = new Set<string>();
    while (rows.length < expected) {
      const raw = await this.request(entity, {
        '$format': 'json', '$filter': filter, '$select': partyFields,
        '$orderby': 'Ref_Key', '$top': String(Math.min(500, expected - rows.length)), '$skip': String(rows.length),
      });
      let page: z.infer<typeof pageSchema>;
      try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C page'); }
      if (page.value.length === 0) throw new Error('Incomplete 1C snapshot');
      // Ignore nextLink: derive every request from the configured base and actual rows read.
      for (const value of page.value) {
        const parsed = onecPartySchema.safeParse(value);
        if (!parsed.success) throw new Error('Invalid 1C counterparty');
        const party = parsed.data;
        party.Ref_Key = party.Ref_Key.toLowerCase();
        if (party.IsFolder || party.DeletionMark || seen.has(party.Ref_Key)) throw new Error('Inconsistent 1C page');
        seen.add(party.Ref_Key); rows.push(party);
      }
      if (rows.length > expected) throw new Error('1C snapshot count changed');
    }
    if (await this.count(entity, filter) !== expected) throw new Error('1C snapshot count changed');
    return rows;
  }

  /** A complete, bounded snapshot; an incomplete read must never become an import. */
  private async documentSnapshot(entity: string, filter: string, select: string): Promise<OnecDocumentSource[]> {
    const expected = await this.count(entity, filter);
    if (expected > 20_000) throw new Error('1C document safety limit exceeded');
    const rows: OnecDocumentSource[] = [], seen = new Set<string>();
    while (rows.length < expected) {
      const raw = await this.request(entity, {
        '$format': 'json', '$filter': filter, '$orderby': 'Ref_Key', '$select': select,
        '$top': String(Math.min(DOCUMENT_PAGE, expected - rows.length)), '$skip': String(rows.length),
      });
      let page: z.infer<typeof pageSchema>;
      try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C document page'); }
      if (page.value.length === 0) throw new Error('Incomplete 1C document snapshot');
      for (const value of page.value) {
        const parsed = documentSourceSchema.safeParse(value);
        if (!parsed.success) throw new Error('Invalid 1C document');
        const row = parsed.data;
        row.Ref_Key = row.Ref_Key.toLowerCase();
        if (row.DeletionMark || row.IsFolder || seen.has(row.Ref_Key)) throw new Error('Inconsistent 1C document page');
        seen.add(row.Ref_Key); rows.push(row);
      }
      if (rows.length > expected) throw new Error('1C document snapshot count changed');
    }
    if (await this.count(entity, filter) !== expected) throw new Error('1C document snapshot count changed');
    return rows;
  }

  private documents(kind: DocumentKind): Promise<OnecDocumentSource[]> {
    return this.documentSnapshot(documentEntity[kind], documentFilter[kind], documentFields[kind]);
  }

  contracts(): Promise<OnecDocumentSource[]> { return this.documents('contracts'); }
  invoices(): Promise<OnecDocumentSource[]> { return this.documents('invoices'); }
  payments(): Promise<OnecDocumentSource[]> { return this.documents('payments'); }
  bankAccounts(): Promise<OnecDocumentSource[]> { return this.documents('bankAccounts'); }
  banks(): Promise<OnecDocumentSource[]> { return this.documents('banks'); }

  financeDocuments(kind: FinanceKind, month: string, from = month): Promise<OnecDocumentSource[]> {
    const query = financeMonthQuery(this.base, kind, month, from);
    return this.documentSnapshot(query.entity, query.filter, query.fields).then(query.verify);
  }

  payrollTypes(refs: readonly string[]): Promise<{ types: Map<string, PayrollTypeInfo>; taxUnavailable: boolean }> {
    return readPayrollTypes(this.base, refs, (entity, query) => this.fetchText(encodeURIComponent(entity), query, entity));
  }

  payrollPeople(refs: readonly string[]) {
    return readPayrollPeople(this.base, refs, (entity, query) => this.fetchText(encodeURIComponent(entity), query, entity));
  }

  payrollRecipients(refs: readonly string[]) {
    return readUniqueRecipients(this.base, refs, (entity, query) => this.fetchText(encodeURIComponent(entity), query, entity));
  }
  payrollLedger(start: string, through: string) {
    return readPayrollLedger(this.base, start, through, this.fetchText.bind(this));
  }
  accountingBankDocuments(direction: 'income' | 'outcome', month: string): Promise<OnecDocumentSource[]> {
    return this.financeDocuments(direction === 'income' ? 'bankIncome' : 'bankOutcome', month);
  }

  /** Остатки расчётов с покупателями: только «Долг» и «Аванс», прочие типы отброшены. */
  async customerBalances(): Promise<OnecCustomerBalance[]> {
    const raw = await this.request(CUSTOMER_BALANCES, { '$format': 'json' });
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C balance page'); }
    if (page.value.length > MAX_BALANCE_ROWS) throw new Error('1C balance safety limit exceeded');
    return page.value.flatMap(value => {
      const parsed = balanceRowSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C balance row');
      const kind = parsed.data.ТипРасчетов === 'Долг' ? 'debt' : parsed.data.ТипРасчетов === 'Аванс' ? 'advance' : null;
      return kind ? [{ partyRef: parsed.data.Контрагент_Key.toLowerCase(), kind, amount: parsed.data.СуммаBalance }] : [];
    });
  }

  /** Какие наборы опубликованы в OData этой базы — только имена, отсортированные. */
  async publishedEntitySets(): Promise<string[]> {
    const raw = await this.fetchText('', { '$format': 'json' }, 'service document');
    let doc: z.infer<typeof serviceDocumentSchema>;
    try { doc = serviceDocumentSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C service document'); }
    if (doc.value.length > MAX_ENTITY_SETS) throw new Error('1C service document safety limit exceeded');
    const names = new Set<string>();
    for (const entry of doc.value) {
      const name = entry.name ?? entry.url ?? '';
      if (ENTITY_SET_NAME.test(name)) names.add(name);
    }
    return [...names].sort();
  }

  /**
   * Имена полей одной строки опубликованного набора — без значений: по ним строится
   * отчёт под настоящую схему базы. Регистр накопления — обороты за период; у
   * табличных частей (массивов) — поля первой строки через «/». Неопубликованное
   * имя не запрашивается вовсе.
   */
  async sampleFields(name: string, published: ReadonlySet<string>, period: OnecPeriod): Promise<string[] | null> {
    if (!published.has(name) || !ENTITY_SET_NAME.test(name)) throw new Error('Unsupported 1C entity');
    const path = TURNOVER_REGISTER.test(name)
      ? `${name}/Turnovers(StartPeriod=${onecDateTime(period.from)},EndPeriod=${onecDateTime(period.to)})`
      : name;
    const raw = await this.fetchText(path, { '$format': 'json', '$top': '1' }, name);
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C sample page'); }
    const row = page.value[0];
    if (row == null || typeof row !== 'object' || Array.isArray(row)) return null;
    return Object.entries(row as Record<string, unknown>).flatMap(([key, value]) => {
      if (!Array.isArray(value)) return [key];
      const first = value[0];
      return first && typeof first === 'object' && !Array.isArray(first)
        ? Object.keys(first as Record<string, unknown>).map(sub => `${key}/${sub}`)
        : [`${key}[]`];
    });
  }

  /**
   * Обороты «Доходов и расходов» за период по счёту учёта — одна строка на счёт.
   * Измерения сворачивает сама 1С (Dimensions); если база этот параметр не
   * примет (400), читаем без него и сворачиваем здесь — итог тот же.
   */
  async incomeExpenseTurnovers(period: OnecPeriod): Promise<OnecIncomeExpense[]> {
    const base = `${INCOME_EXPENSE_REGISTER}/Turnovers(StartPeriod=${onecDateTime(period.from)},EndPeriod=${onecDateTime(period.to)}`;
    let raw: string;
    try {
      raw = await this.fetchText(`${base},Dimensions='СчетУчета')`, { '$format': 'json' }, INCOME_EXPENSE_REGISTER);
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes('HTTP 400')) throw e;
      raw = await this.fetchText(`${base})`, { '$format': 'json' }, INCOME_EXPENSE_REGISTER);
    }
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C turnover page'); }
    if (page.value.length > MAX_TURNOVER_ROWS) throw new Error('1C turnover safety limit exceeded');
    const byAccount = new Map<string, { income: number; expense: number }>();
    for (const value of page.value) {
      const parsed = turnoverRowSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C turnover row');
      const ref = parsed.data.СчетУчета_Key.toLowerCase();
      const cur = byAccount.get(ref) ?? { income: 0, expense: 0 };
      byAccount.set(ref, {
        income: cur.income + (parsed.data.СуммаДоходовTurnover ?? 0),
        expense: cur.expense + (parsed.data.СуммаРасходовTurnover ?? 0),
      });
    }
    return [...byAccount].map(([accountRef, s]) => ({ accountRef, income: round2(s.income), expense: round2(s.expense) }));
  }

  /**
   * Проводки управленческого учёта за период, свёрнутые по паре счетов и
   * сценарию: план и факт лежат в одном регистре. Одним ответом: если 1С отдала
   * не всё (nextLink) — ошибка, а не заниженные затраты. Если база не знает поля
   * сценария (400), читаем без него — как раньше, всё считается фактом.
   */
  async managementPostings(period: OnecPeriod): Promise<OnecPosting[]> {
    const filter = `Period ge ${onecDateTime(period.from)} and Period le ${onecDateTime(period.to)}`;
    const query = (select: string) => ({ '$format': 'json', '$filter': filter, '$select': select, '$top': String(MAX_POSTING_ROWS + 1) });
    const plain = 'AccountDr_Key,AccountCr_Key,Сумма,Active';
    let raw: string;
    try {
      raw = await this.request(MANAGEMENT_POSTINGS, query(this.postingsWithoutScenario ? plain : `${plain},СценарийПланирования_Key`));
    } catch (e) {
      if (this.postingsWithoutScenario || !(e instanceof Error) || !e.message.includes('HTTP 400')) throw e;
      this.postingsWithoutScenario = true;
      raw = await this.request(MANAGEMENT_POSTINGS, query(plain));
    }
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C postings page'); }
    if (page['odata.nextLink']) throw new Error('Incomplete 1C postings page');
    if (page.value.length > MAX_POSTING_ROWS) throw new Error('1C postings safety limit exceeded');
    const folded = new Map<string, OnecPosting>();
    for (const value of page.value) {
      const parsed = postingRowSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C posting');
      if (parsed.data.Active === false) continue;
      const dr = parsed.data.AccountDr_Key.toLowerCase(), cr = parsed.data.AccountCr_Key.toLowerCase();
      const scenario = refOrNull(parsed.data.СценарийПланирования_Key);
      const key = `${dr}|${cr}|${scenario}`;
      folded.set(key, { dr, cr, scenario, amount: (folded.get(key)?.amount ?? 0) + parsed.data.Сумма });
    }
    return [...folded.values()].map((p) => ({ ...p, amount: round2(p.amount) }));
  }

  /**
   * Управленческий план счетов — статьи БДР: код, название, родитель. Маленький,
   * одна страница. Помеченные на удаление тоже: по ним могут быть проводки, и без
   * них затраты такого счёта выпали бы из факта.
   */
  async managementAccounts(): Promise<OnecManagementAccount[]> {
    const raw = await this.request(MANAGEMENT_ACCOUNTS, { '$format': 'json', '$top': String(MAX_ACCOUNTS + 1) });
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C chart of accounts page'); }
    if (page.value.length > MAX_ACCOUNTS) throw new Error('1C chart of accounts safety limit exceeded');
    return page.value.map((value) => {
      const parsed = managementAccountSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C account');
      const parent = parsed.data.Parent_Key?.toLowerCase() ?? null;
      return {
        ref: parsed.data.Ref_Key.toLowerCase(), code: parsed.data.Code.trim(), title: parsed.data.Description.trim(),
        parentRef: parent && parent !== EMPTY_KEY ? parent : null, deleted: parsed.data.DeletionMark === true,
      };
    });
  }

  /**
   * Виртуальная таблица регистра одним ответом: сначала со свёрткой по
   * измерениям, а если база параметр не примет (400) — без неё; сворачивает
   * тогда вызывающий. Неполный ответ — ошибка, а не заниженные деньги.
   */
  private async virtualTable(base: string, args: string, dims: string, label: string): Promise<unknown[]> {
    let raw: string;
    try {
      raw = await this.fetchText(`${base}(${args ? `${args},` : ''}Dimensions='${dims}')`, { '$format': 'json' }, label);
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes('HTTP 400')) throw e;
      raw = await this.fetchText(`${base}(${args})`, { '$format': 'json' }, label);
    }
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error(`Invalid 1C page (${label})`); }
    if (page['odata.nextLink']) throw new Error(`Incomplete 1C page (${label})`);
    if (page.value.length > MAX_TURNOVER_ROWS) throw new Error(`1C safety limit exceeded (${label})`);
    return page.value;
  }

  /** Движение денег за период: приход и расход по статье ДДС, счёту или кассе, контрагенту и сценарию. */
  async moneyMovements(period: OnecPeriod): Promise<OnecMoneyMovement[]> {
    const rows = await this.virtualTable(`${MONEY_MOVEMENTS}/Turnovers`,
      `StartPeriod=${onecDateTime(period.from)},EndPeriod=${onecDateTime(period.to)}`,
      'Статья,БанковскийСчетКасса,Аналитика,СценарийПланирования', MONEY_MOVEMENTS);
    const folded = new Map<string, OnecMoneyMovement>();
    for (const value of rows) {
      const parsed = moneyMovementSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C money movement');
      const r = parsed.data;
      const itemRef = refOrNull(r.Статья_Key), place = moneyPlace(r), party = moneyParty(r), scenarioRef = refOrNull(r.СценарийПланирования_Key);
      const key = `${itemRef}|${place.kind}:${place.ref}|${party.catalog}:${party.ref}|${scenarioRef}`;
      const cur = folded.get(key);
      folded.set(key, {
        itemRef, place, party, scenarioRef,
        income: (cur?.income ?? 0) + (r.СуммаПриходTurnover ?? 0),
        outcome: (cur?.outcome ?? 0) + (r.СуммаРасходTurnover ?? 0),
      });
    }
    return [...folded.values()].map((m) => ({ ...m, income: round2(m.income), outcome: round2(m.outcome) }));
  }

  /**
   * Платежи за период — записи регистра движения денег с датой и документом.
   * Одним ответом: неполный (nextLink) или слишком большой — ошибка, а не обрезанный список.
   */
  async moneyRecords(period: OnecPeriod): Promise<OnecMoneyRecord[]> {
    const raw = await this.request(MONEY_RECORDS, {
      '$format': 'json', '$top': String(MAX_RECORD_ROWS + 1),
      '$filter': `Period ge ${onecDateTime(period.from)} and Period le ${onecDateTime(period.to)}`,
    });
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C money records page'); }
    if (page['odata.nextLink'] || page.value.length > MAX_RECORD_ROWS) throw new Error('1C money records safety limit exceeded');
    return page.value.flatMap((value): OnecMoneyRecord[] => {
      const parsed = moneyRecordSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C money record');
      const r = parsed.data;
      if (r.Active === false) return [];
      return [{
        date: r.Period, document: { ref: refOrNull(r.Recorder), type: (r.Recorder_Type ?? '').replace(/^StandardODATA\./, '') },
        itemRef: refOrNull(r.Статья_Key), place: moneyPlace(r), party: moneyParty(r), scenarioRef: refOrNull(r.СценарийПланирования_Key),
        income: round2(r.СуммаПриход ?? 0), outcome: round2(r.СуммаРасход ?? 0),
      }];
    });
  }

  /** Остатки денег сейчас — по каждому счёту и кассе, в валюте управленческого учёта. */
  async moneyBalances(): Promise<OnecMoneyBalance[]> {
    const rows = await this.virtualTable(`${MONEY_BALANCES}/Balance`, '', 'БанковскийСчетКасса', MONEY_BALANCES);
    const folded = new Map<string, OnecMoneyBalance>();
    for (const value of rows) {
      const parsed = moneyBalanceSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C money balance');
      const place = moneyPlace(parsed.data);
      const key = `${place.kind}:${place.ref}`;
      folded.set(key, { place, amount: (folded.get(key)?.amount ?? 0) + (parsed.data.СуммаBalance ?? 0) });
    }
    return [...folded.values()].map((b) => ({ ...b, amount: round2(b.amount) }));
  }

  /** Небольшой справочник одной страницей; помеченное на удаление тоже — по нему могли быть движения. */
  private async catalog(entity: string, query: Record<string, string> = {}): Promise<OnecCatalogItem[]> {
    const raw = await this.request(entity, { '$format': 'json', '$top': String(MAX_CATALOG_ROWS + 1), ...query });
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error(`Invalid 1C page (${entity})`); }
    if (page['odata.nextLink'] || page.value.length > MAX_CATALOG_ROWS) throw new Error(`1C safety limit exceeded (${entity})`);
    return page.value.map((value) => {
      const parsed = catalogRowSchema.safeParse(value);
      if (!parsed.success) throw new Error(`Invalid 1C catalog row (${entity})`);
      const r = parsed.data;
      return {
        ref: r.Ref_Key.toLowerCase(), title: r.Description.trim(), parentRef: refOrNull(r.Parent_Key),
        isFolder: r.IsFolder === true, predefined: r.PredefinedDataName?.trim() || null,
      };
    });
  }

  cashflowItems(): Promise<OnecCatalogItem[]> { return this.catalog(CASHFLOW_ITEMS); }
  planningScenarios(): Promise<OnecCatalogItem[]> { return this.catalog(PLANNING_SCENARIOS); }
  cashDesks(): Promise<OnecCatalogItem[]> { return this.catalog(CASH_DESKS); }

  /** Названия своих банковских счетов. Справочник общий со счетами контрагентов — читаем только по ссылкам. */
  async bankAccountTitles(refs: readonly string[]): Promise<OnecCatalogItem[]> {
    const wanted = [...new Set(refs.map((r) => refOrNull(r)).filter((r): r is string => r !== null))];
    if (wanted.length === 0) return [];
    if (wanted.length > 100) throw new Error('1C bank account safety limit exceeded');
    return this.catalog(onecEntities.bankAccounts, { '$filter': wanted.map((r) => `Ref_Key eq guid'${r}'`).join(' or ') });
  }

  /** Названия контрагентов, сотрудников, налогов и счетов — только по ссылкам и порциями: справочники большие. */
  async partyTitles(catalog: OnecPartyCatalog, refs: readonly string[]): Promise<OnecCatalogItem[]> {
    if (!(MONEY_PARTY_CATALOGS as readonly string[]).includes(catalog)) throw new Error('Unsupported 1C entity');
    const wanted = [...new Set(refs.map((r) => refOrNull(r)).filter((r): r is string => r !== null))];
    if (wanted.length > 2_000) throw new Error('1C party safety limit exceeded');
    const out: OnecCatalogItem[] = [];
    for (let i = 0; i < wanted.length; i += PARTY_CHUNK) {
      const chunk = wanted.slice(i, i + PARTY_CHUNK);
      out.push(...await this.catalog(catalog, {
        '$filter': chunk.map((r) => `Ref_Key eq guid'${r}'`).join(' or '), '$select': 'Ref_Key,Description',
      }));
    }
    return out;
  }

  /** Остатки расчётов сейчас — по контрагенту, долги и авансы всех договоров свёрнуты. */
  async settlementBalances(kind: OnecSettlementKind): Promise<OnecSettlementBalance[]> {
    const register = SETTLEMENT_REGISTERS[kind];
    const rows = await this.virtualTable(`${register}/Balance`, '', 'Контрагент', register);
    const folded = new Map<string | null, number>();
    for (const value of rows) {
      const parsed = settlementBalanceSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C settlement balance');
      const ref = refOrNull(parsed.data.Контрагент_Key);
      folded.set(ref, (folded.get(ref) ?? 0) + (parsed.data.СуммаBalance ?? 0));
    }
    return [...folded].map(([partyRef, amount]) => ({ partyRef, amount: round2(amount) }));
  }

  /** Записи расчётов с даты — когда возник долг или пришёл аванс. Одним ответом. */
  async settlementRecords(kind: OnecSettlementKind, since: Date): Promise<OnecSettlementRecord[]> {
    const register = `${SETTLEMENT_REGISTERS[kind]}_RecordType`;
    const rows = wholePage(await this.request(register, {
      '$format': 'json', '$top': String(MAX_SETTLEMENT_RECORDS + 1), '$filter': `Period ge ${onecDateTime(since)}`,
      '$select': `Period,RecordType,Active,Контрагент_Key,Сумма${kind === 'other' ? '' : ',ТипРасчетов'}`,
    }), MAX_SETTLEMENT_RECORDS, register);
    return rows.flatMap((value): OnecSettlementRecord[] => {
      const parsed = settlementRecordSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C settlement record');
      const r = parsed.data, date = dayOrNull(r.Period);
      if (r.Active === false || !date) return [];
      const type = r.ТипРасчетов === 'Долг' ? 'debt' : r.ТипРасчетов === 'Аванс' ? 'advance' : null;
      return [{ date, partyRef: refOrNull(r.Контрагент_Key), receipt: r.RecordType === 'Receipt', type, amount: round2(r.Сумма) }];
    });
  }

  /** Сколько не оплачено по каждому счёту покупателю и поставщика — за всё время. */
  async invoiceRests(): Promise<OnecInvoiceRest[]> {
    const rows = await this.virtualTable(`${INVOICE_PAYMENTS}/Turnovers`, '', 'СчетНаОплату', INVOICE_PAYMENTS);
    const folded = new Map<string, OnecInvoiceRest>();
    for (const value of rows) {
      const parsed = invoicePaymentSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C invoice payment');
      const r = parsed.data, ref = refOrNull(r.СчетНаОплату), kind = invoiceKind(r.СчетНаОплату_Type);
      if (!ref || !kind) continue;
      const rest = (r.СуммаTurnover ?? 0) - (r.СуммаОплатыTurnover ?? 0) - (r.СуммаАвансаTurnover ?? 0);
      const key = `${kind}:${ref}`;
      folded.set(key, { ref, kind, rest: (folded.get(key)?.rest ?? 0) + rest });
    }
    return [...folded.values()].map((x) => ({ ...x, rest: round2(x.rest) }));
  }

  /** Счета по ссылкам, порциями: шапка и этапы оплаты. Счетов в базе тысячи — читаем только нужные. */
  async invoiceDocuments(kind: OnecInvoiceKind, refs: readonly string[]): Promise<OnecInvoiceDocument[]> {
    const entity = INVOICE_DOCUMENTS[kind];
    const wanted = [...new Set(refs.map((r) => refOrNull(r)).filter((r): r is string => r !== null))];
    if (wanted.length > MAX_INVOICE_REFS) throw new Error('1C invoice safety limit exceeded');
    const select = ['Ref_Key,Number,Date,Posted,DeletionMark,Контрагент_Key,СуммаДокумента', ...(kind === 'customer' ? ['ОплатаДо'] : []),
      'ПлатежныйКалендарь/ДатаОплаты,ПлатежныйКалендарь/СуммаОплаты'].join(',');
    const out: OnecInvoiceDocument[] = [];
    for (let i = 0; i < wanted.length; i += PARTY_CHUNK) {
      const filter = wanted.slice(i, i + PARTY_CHUNK).map((r) => `Ref_Key eq guid'${r}'`).join(' or ');
      const rows = wholePage(await this.request(entity, { '$format': 'json', '$select': select, '$filter': filter }), PARTY_CHUNK, entity);
      for (const value of rows) {
        const parsed = invoiceDocumentSchema.safeParse(value);
        if (!parsed.success) throw new Error('Invalid 1C invoice');
        const r = parsed.data;
        out.push({
          ref: r.Ref_Key.toLowerCase(), kind, number: r.Number.trim(), date: dayOrNull(r.Date) ?? '', partyRef: refOrNull(r.Контрагент_Key),
          dueDate: dayOrNull(r.ОплатаДо), posted: r.Posted, deleted: r.DeletionMark, total: round2(r.СуммаДокумента ?? 0),
          stages: (r.ПлатежныйКалендарь ?? []).flatMap((s) => {
            const date = dayOrNull(s.ДатаОплаты);
            return date ? [{ date, amount: round2(s.СуммаОплаты) }] : [];
          }),
        });
      }
    }
    return out;
  }

  /** Остаток регистра на сегодня по его главному измерению: сотрудник, вид налога, счёт учёта запасов. */
  async registerBalances(register: OnecLiquidityRegister): Promise<OnecKeyedBalance[]> {
    const spec = LIQUIDITY_REGISTERS[register];
    if (!spec) throw new Error('Unsupported 1C entity');
    const rows = await this.virtualTable(`${spec.name}/Balance`, '', spec.key, spec.name);
    const folded = new Map<string | null, number>();
    for (const value of rows) {
      const parsed = keyedBalanceSchema.safeParse(value);
      if (!parsed.success) throw new Error(`Invalid 1C balance (${spec.name})`);
      const raw = (value as Record<string, unknown>)[`${spec.key}_Key`];
      const ref = refOrNull(typeof raw === 'string' ? raw : undefined);
      folded.set(ref, (folded.get(ref) ?? 0) + (parsed.data.СуммаBalance ?? 0));
    }
    return [...folded].map(([ref, amount]) => ({ ref, amount: round2(amount) }));
  }

  /** Кредиты и займы на сегодня — по договору: основной долг и проценты. */
  async loanBalances(): Promise<OnecLoanBalance[]> {
    const rows = await this.virtualTable(`${LOANS}/Balance`, '', 'ДоговорКредитаЗайма,ВидДоговора', LOANS);
    const folded = new Map<string, OnecLoanBalance>();
    for (const value of rows) {
      const parsed = loanBalanceSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C loan balance');
      const r = parsed.data, contractRef = refOrNull(r.ДоговорКредитаЗайма_Key), kind = r.ВидДоговора ?? '';
      const key = `${contractRef}|${kind}`, cur = folded.get(key);
      folded.set(key, {
        contractRef, kind,
        principal: (cur?.principal ?? 0) + (r.ОсновнойДолгBalance ?? 0), interest: (cur?.interest ?? 0) + (r.ПроцентыBalance ?? 0),
      });
    }
    return [...folded.values()].map((l) => ({ ...l, principal: round2(l.principal), interest: round2(l.interest) }));
  }

  /** Доходы и расходы по оплате (кассовый метод) за период — по статье ДДС. */
  async cashMethodTurnovers(period: OnecPeriod): Promise<OnecCashMethodTurnover[]> {
    const rows = await this.virtualTable(`${CASH_METHOD}/Turnovers`,
      `StartPeriod=${onecDateTime(period.from)},EndPeriod=${onecDateTime(period.to)}`, 'Статья', CASH_METHOD);
    const folded = new Map<string | null, OnecCashMethodTurnover>();
    for (const value of rows) {
      const parsed = cashMethodSchema.safeParse(value);
      if (!parsed.success) throw new Error('Invalid 1C cash method turnover');
      const itemRef = refOrNull(parsed.data.Статья_Key), cur = folded.get(itemRef);
      folded.set(itemRef, {
        itemRef, income: (cur?.income ?? 0) + (parsed.data.СуммаДоходовTurnover ?? 0),
        outcome: (cur?.outcome ?? 0) + (parsed.data.СуммаРасходовTurnover ?? 0),
      });
    }
    return [...folded.values()].map((t) => ({ ...t, income: round2(t.income), outcome: round2(t.outcome) }));
  }

  /** Справочник валют маленький: одна страница, только ссылка и цифровой код. */
  async currencies(): Promise<Array<{ Ref_Key: string; Code: string }>> {
    const raw = await this.request(onecEntities.currencies, { '$format': 'json', '$select': 'Ref_Key,Code', '$top': '500' });
    let page: z.infer<typeof pageSchema>;
    try { page = pageSchema.parse(JSON.parse(raw)); } catch { throw new Error('Invalid 1C currency page'); }
    return page.value.flatMap(value => {
      const parsed = z.object({ Ref_Key: z.string().uuid(), Code: z.string() }).safeParse(value);
      return parsed.success ? [{ Ref_Key: parsed.data.Ref_Key.toLowerCase(), Code: parsed.data.Code.trim() }] : [];
    });
  }
}
