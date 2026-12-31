import { req } from '../http';

// --- Собственный БДР (GitLab #208) ---
export type BdrSection = 'income' | 'expense';
export interface BdrArticle { ref: string; code: string; title: string }
export interface BdrRow {
  section: BdrSection;
  ref: string;
  code: string;
  title: string;
  /** Факт по месяцам (индекс 0 — январь). */
  fact: number[];
  /** План по месяцам; null — план не вводили. */
  plan: Array<number | null>;
  versions: Array<string | null>;
  factTotal: number;
  planTotal: number;
}
export interface BdrTotals { fact: number[]; plan: number[]; factTotal: number; planTotal: number }
export interface BdrReport {
  canEdit?: boolean;
  canFill?: boolean;
  planControl?: boolean;
  year: number;
  rows: BdrRow[];
  income: BdrTotals;
  expense: BdrTotals;
  profit: BdrTotals;
  factMonths: number[];
  incompleteMonths?: string[];
  factAsOf: string | null;
  factError: string | null;
}
export type PlanControlAction = 'submit' | 'approve' | 'return' | 'revise' | 'close' | 'requestReopen' | 'reopen' | 'denyReopen';
export interface PlanControlMonth {
  month: number;
  state: 'draft' | 'submitted' | 'approved' | 'closed' | 'reopening';
  version: number;
  revision: number;
  token: string;
  actions: PlanControlAction[];
  hasOtherApprover: boolean;
  income: string;
  expense: string;
  cells: number;
  versions: Array<{ ref: string; section: BdrSection; version: string }>;
  history: Array<{ action: PlanControlAction; at: string; userId: number; reason: string; revision: number }>;
}
export interface PlanControlReport {
  kind: 'bdr' | 'money';
  year: number;
  months: PlanControlMonth[];
}
export interface PlanControlCommand {
  kind: PlanControlReport['kind'];
  year: number;
  month: number;
  action: PlanControlAction;
  version: number;
  token: string;
  reason: string;
}
export type MoneySection = 'income' | 'outcome' | 'transfer';
/** Разрез таблицы денег: по статьям ДДС или по контрагентам (сотрудникам, налогам). */
export type MoneyCut = 'item' | 'party';
export type MoneySource = 'money' | 'cash';
export type MoneyPartyCatalog =
  'Catalog_Контрагенты' | 'Catalog_Сотрудники' | 'Catalog_ВидыНалогов' | 'Catalog_БанковскиеСчета' | 'ChartOfAccounts_Управленческий';
export interface MoneyRow {
  section: MoneySection; ref: string | null; catalog: MoneyPartyCatalog | null;
  title: string; group: string | null; byMonth: Array<number | null>; total: number | null;
}
/** balance: null — остатки из 1С не прочитаны; lastMonth — ГГГГ-ММ последнего движения. */
export interface MoneyAccount {
  ref: string | null; kind: 'bank' | 'cash' | 'other'; title: string; balance: number | null; lastMonth: string | null;
  income: number[]; outcome: number[];
}
/** Деньги из 1С:УНФ — зеркало MoneyReport из apps/api/src/finance/money-model.ts. */
export interface MoneyReport {
  /** money — движение денег, cash — доходы и расходы по оплате (кассовый метод 1С). */
  source: MoneySource;
  /** Колонки — месяцы периода, ГГГГ-ММ; months — какие из них прочитаны из 1С. */
  columns: string[];
  months: string[];
  by: MoneyCut;
  asOf: string | null;
  accounts: MoneyAccount[];
  balanceTotal: number | null;
  rows: MoneyRow[];
  incompleteMonths?: string[];
  income: Array<number | null>;
  outcome: Array<number | null>;
  net: Array<number | null>;
  transfers: number[];
  planExcluded: Array<{ title: string; amount: number }>;
  error: string | null;
}
export interface MoneyPeriod { from: string; to: string }
export interface MoneyDetailsQuery extends MoneyPeriod {
  by: MoneyCut; section: MoneySection; ref: string | null; catalog: MoneyPartyCatalog | null; month: string | null;
}
export interface MoneyPayment {
  date: string; month: string; document: string; party: string; partyKind: string | null; account: string; item: string; amount: number;
  counterpartyId?: number | null;
  caseId?: number | null;
}
export interface MoneyDetails { payments: MoneyPayment[]; count: number; total: number; truncated: boolean; error: string | null }
/** Ячейка плана денег: статья ДДС, раздел expense — выплата; amount null — стереть. */
export interface MoneyPlanCellInput {
  revision?: number;
  version: string | null;
  year: number; month: number; section: BdrSection; itemRef: string; itemTitle: string; amount: number | null;
}
export interface BdrPlanCellInput {
  revision?: number;
  version: string | null;
  year: number;
  month: number;
  section: BdrSection;
  articleRef: string;
  articleTitle: string;
  amount: number | null;
}

// --- Финансы: «Хватит ли денег» (зеркало apps/api/src/finance/liquidity-model.ts) ---
export interface LiquidityLine { key: string; title: string; amount: number; hint: string }
export interface LiquidityIssue { key: string; title: string; amount: number; action: string }
export interface LiquidityReport {
  today: string; asOf: string | null;
  assets: LiquidityLine[]; liabilities: LiquidityLine[];
  /** quick — деньги и долги покупателей и прочих до года; current — плюс авансы поставщикам; debts — отдать в течение года. */
  /** cash: null — остатки денег не прочитаны. */
  totals: { cash: number | null; quick: number; current: number; debts: number; workingCapital: number };
  /** Абсолютная, быстрая и текущая ликвидность; null — долгов нет или прочитано не всё. */
  ratios: { absolute: number | null; quick: number | null; current: number | null };
  /** Зарплата и налоги прочитаны, а к уплате там ничего: в 1С их не начисляют. */
  noAccruals: boolean;
  issues: LiquidityIssue[]; issuesTotal: number;
  dividends: Array<{ year: number; amount: number }> | null;
  /** Что не прочитано из 1С. */
  missing: string[]; error: string | null;
}

// --- Финансы: долги и платёжный календарь (зеркало apps/api/src/finance/debts-model.ts и calendar-model.ts) ---
export type DebtSide = 'receivable' | 'payable';
export type DebtGroup = 'customers' | 'suppliers' | 'other';
/** byAge — до 30 дней, 31–90, 91–365, старше года; вместе — amount. */
export interface DebtRow {
  side: DebtSide; group: DebtGroup; ref: string | null; title: string; amount: number; byAge: number[];
  counterpartyId?: number | null;
  caseId?: number | null;
}
export interface DebtTotal { amount: number; byAge: number[]; byGroup: Record<DebtGroup, number>; count: number }
export interface DebtsReport {
  today: string; asOf: string | null; receivable: DebtTotal; payable: DebtTotal; rows: DebtRow[];
  /** Регистры, которые не прочитаны: их долгов в отчёте нет. */
  missing: DebtGroup[]; error: string | null;
}
export interface CalendarItem {
  ref: string; kind: 'income' | 'outcome'; number: string; date: string; partyRef: string | null; party: string;
  due: string; amount: number; overdueDays: number;
  /** Срока в счёте нет — взята дата счёта. */
  undated: boolean;
  /** У контрагента аванс без зачёта: возможно, оплата уже пришла. */
  prepaid: boolean;
  counterpartyId?: number | null;
  caseId?: number | null;
}
export interface CalendarWeek {
  from: string; to: string; income: number; outcome: number;
  /** Поступления и выплаты сверх счетов недели — по плану денег, а где его нет — оценка по факту прошлых месяцев. */
  usualIncome: number; usualOutcome: number;
  /** Откуда они: план, оценка, то и другое или ничего. */
  basis: 'plan' | 'usual' | 'mixed' | null;
  closing: number | null; closingWithUsual: number | null;
}
export interface CalendarUsualSide { weekly: number; items: Array<{ title: string; weekly: number }> }
export interface CalendarReport {
  today: string; asOf: string | null; opening: number | null; weeks: CalendarWeek[];
  firstDeficit: { day: string; opening: number; income: number; outcome: number; amount: number } | null;
  deficitUnavailable: 'opening' | 'invoices' | null;
  later: { income: number; outcome: number };
  overdue: { income: number[]; outcome: number[] };
  /** null — факт прошлых месяцев не прочитан, оценки нет. */
  usual: { months: string[]; income: CalendarUsualSide; outcome: CalendarUsualSide } | null;
  /** Месяцы горизонта, на которые есть план денег, ГГГГ-ММ. */
  planMonths: string[];
  invoicesIncomplete?: boolean;
  planCoverage?: Array<{
    month: string; side: 'income' | 'outcome'; planned: number;
    actual: number | null; open: number | null; remaining: number | null; included: number | null;
  }>;
  /** План месяца заметно меньше обычного — похоже, спланированы не все статьи. */
  planWarnings: Array<{ month: string; side: 'income' | 'outcome'; plan: number; usual: number }>;
  /** Ожидаемое в горизонте у контрагентов с авансом без зачёта; в остатке не вычтено. null — расчёты не прочитаны. */
  prepaid: { income: number; outcome: number; parties: number } | null;
  items: CalendarItem[]; undated: number; error: string | null;
}

// --- Финансы: «Обзор» на данных 1С (зеркало FinanceOverview из apps/api/src/finance/overview-model.ts) ---
export interface FinAccount { ref: string | null; kind: 'bank' | 'cash' | 'other'; title: string; balance: number | null; lastMonth: string | null }
export interface FinMonthPoint { month: string; income: number | null; outcome: number | null; net: number | null; }
export interface FinCategoryPoint { title: string; value: number; }
export interface FinPayrollPoint { month: string; salary: number | null; taxes: number | null; }
export interface FinPayroll { salaryTotal: number | null; taxTotal: number | null; byMonth: FinPayrollPoint[]; }
export interface FinProfit { year: number; income: number; expense: number; profit: number; months: number[] }
export interface FinanceOverview {
  /** Время данных 1С — по самому старому прочитанному месяцу. */
  asOf: string | null;
  error: string | null;
  currency: string;
  /** null — остатки из 1С не прочитаны. */
  totalBalance: number | null;
  accounts: FinAccount[];
  /** Текущий месяц, YYYY-MM. */
  month: string;
  monthIncome: number | null;
  monthOutcome: number | null;
  cashflow: FinMonthPoint[];
  topIncomeCategories: FinCategoryPoint[];
  topOutcomeCategories: FinCategoryPoint[];
  payroll: FinPayroll;
  /** Прибыль с начала года по начислению — из БДР. */
  profit: FinProfit | null;
}

/** Проведённые банковские документы Бухгалтерии, отдельно от движения денег УНФ. */
export interface AccountingBankReport {
  configured?: boolean;
  message?: string;
  source: 'accounting';
  partyNamesIncomplete: boolean;
  month: string;
  asOf: string;
  totals: Array<{ currency: string; income: number; outcome: number; net: number; count: number }>;
  rows: Array<{
    id: string; date: string; number: string; direction: 'income' | 'outcome'; amount: number;
    currency: string; party: string; purpose: string; operation: string;
  }>;
}

/** Сверка по физлицам. У одного получателя может быть несколько карточек сотрудника. */
export interface PayrollReconciliation {
  through: string;
  bankTotal: number | null;
  matched: number | null;
  unallocated: number | null;
  documents: number;
  matchedDocuments: number;
  statementDocuments: number;
  statements: number;
  direct: number | null;
  byStatement: number | null;
  employerOwes: number | null;
  employeeOwes: number | null;
  rows: Array<{
    id: string;
    employee: string;
    net: number | null;
    opening: number | null;
    credit: number | null;
    debit: number | null;
    closing: number | null;
    direct: number | null;
    byStatement: number | null;
    paid: number | null;
    payments: Array<{ date: string; kind: 'direct' | 'statement'; amount: number; statements: number }>;
  }>;
}

export interface PayrollReport {
  configured?: boolean;
  message?: string;
  source: 'accounting';
  month: string;
  from?: string;
  previousMonth: string;
  previousFrom?: string;
  trend?: Array<{ month: string; accrued: number | null; bonus: number | null; cost: number | null }>;
  bankPaid?: number | null;
  reconciliation?: PayrollReconciliation | null;
  asOf: string;
  documents: { payroll: number; bonus: number };
  totals: PayrollFigures & { documentBonus: number | null };
  canClassify: boolean;
  types: PayrollType[];
  rows: Array<PayrollFigures & { id: string; employee: string }>;
  warnings: string[];
}
interface PayrollFigures {
  accrued: number | null;
  bonus: number | null;
  salary?: number | null;
  allowances?: number | null;
  compensation?: number | null;
  other?: number | null;
  incomeTax?: number | null;
  withheld?: number | null;
  net?: number | null;
  paid?: number | null;
  contributions?: number | null;
  cost?: number | null;
  previous: number | null;
  previousBonus?: number | null;
  previousCost?: number | null;
  delta: number | null;
}
export interface PayrollType {
  code: string;
  exampleMonth?: string;
  kind: 'payroll' | 'contract';
  classification: 'bonus' | 'other' | null;
  title?: string | null;
  archived?: boolean;
  incomeCode?: string | null;
  origin?: 'automatic' | 'manual' | 'unknown' | 'contract';
  reason?: string;
  manual?: 'bonus' | 'other' | null;
  lines: number;
  amount: number;
}

export interface ControlFinding {
  id: string;
  kind: 'reconciliation' | 'duplicate' | 'closing' | 'agreement' | 'recurring';
  severity: 'high' | 'normal';
  label: string;
  description: string;
  source: 'accounting' | 'unf';
  direction: 'income' | 'outcome';
  party: string;
  date: string;
  amount: number;
  currency: string;
  document: string;
  purpose: string;
}
export interface FinanceReview {
  status: 'open' | 'in_progress' | 'done';
  comment: string;
  version: string;
  updatedAt: string;
  taskId: number | null;
  hasTask: boolean;
}
export interface FinanceReviewInput {
  month: string; id: string; status: FinanceReview['status']; comment: string; version: string | null; taskId?: number;
}
export interface FinanceControlReport {
  configured?: boolean;
  month: string;
  asOf: string;
  warnings: string[];
  summary: {
    accounting: number; unf: number | null; matched: number | null; exactPayments?: number | null;
    accountingOnly: number | null; unfOnly: number | null;
  };
  findings: ControlFinding[];
  recurring: Array<{
    id: string; party: string; label: string; currency: string; status: 'paid' | 'expected' | 'missing' | 'check';
    history: Array<{ month: string; amount: number | null }>;
  }>;
  canReview: boolean;
  reviews: Record<string, FinanceReview>;
}

const periodQuery = (month?: string, from?: string) => month
  ? '?' + new URLSearchParams(from ? { month, from } : { month })
  : '';
export const financeApi = {
  access: () => req<{ canReadPayroll: boolean; canReview: boolean }>('/api/finance/access', { cache: 'no-store' }),
  payroll: (month?: string, from?: string) =>
    req<PayrollReport>('/api/finance/payroll' + periodQuery(month, from), { cache: 'no-store' }),
  payrollXlsx: (month: string, from: string, signal?: AbortSignal) =>
    req<Blob>('/api/finance/payroll.xlsx' + periodQuery(month, from), { cache: 'no-store', signal }, undefined, 'blob'),
  classifyPayroll: (input: {
    month: string; code: string; classification: PayrollType['classification']; previous: PayrollType['classification'];
  }) => req<{ ok: true }>('/api/finance/payroll/classification', {
    method: 'PUT', cache: 'no-store', body: JSON.stringify(input),
  }),
  control: (month?: string) =>
    req<FinanceControlReport>('/api/finance/control' + periodQuery(month), { cache: 'no-store' }),
  saveReview: (input: FinanceReviewInput) => req<FinanceReview>('/api/finance/control/review', {
    method: 'PUT', cache: 'no-store', body: JSON.stringify(input),
  }),
  accountingBank: (month?: string) =>
    req<AccountingBankReport>(`/api/finance/accounting-bank${month ? '?month=' + encodeURIComponent(month) : ''}`, { cache: 'no-store' }),
  /** «Обзор» на 1С. fresh — «Обновить из 1С». */
  overview: (fresh = false) => req<FinanceOverview>(`/api/finance/overview${fresh ? '?fresh=1' : ''}`),
  /** Собственный БДР: факт из 1С по запросу, план владельца. fresh — «Обновить из 1С». */
  bdr: (year: number, fresh = false) =>
    req<BdrReport>(`/api/finance/bdr?year=${year}${fresh ? '&fresh=1' : ''}`),
  planControl: (kind: PlanControlReport['kind'], year: number) =>
    req<PlanControlReport>(`/api/finance/plan-control?kind=${kind}&year=${year}`, { cache: 'no-store' }),
  changePlanControl: (command: PlanControlCommand) =>
    req<PlanControlReport>('/api/finance/plan-control', { method: 'POST', body: JSON.stringify(command) }),
  savePlan: (cell: BdrPlanCellInput) =>
    req<{ amount: number | null; version: string | null }>('/api/finance/bdr/plan', { method: 'PUT', body: JSON.stringify(cell) }),
  bdrArticles: () => req<{ configured?: boolean; articles: BdrArticle[]; message?: string }>('/api/finance/bdr/articles'),
  /** «План денег»: план владельца по статьям ДДС рядом с фактом движения денег из 1С — в виде БДР. */
  moneyPlan: (year: number, fresh = false) =>
    req<BdrReport>(`/api/finance/money-plan?year=${year}${fresh ? '&fresh=1' : ''}`),
  saveMoneyPlan: (cell: MoneyPlanCellInput) =>
    req<{ amount: number | null; version: string | null }>('/api/finance/money-plan/cell', { method: 'PUT', body: JSON.stringify(cell) }),
  /** Статьи ДДС из 1С для «Добавить статью» (code — папка статьи). */
  moneyPlanItems: () => req<{ configured?: boolean; items: BdrArticle[]; message?: string }>('/api/finance/money-plan/items'),
  /** Факт прошлого года — в пустые ячейки плана года: БДР или денег. */
  fillPlan: (kind: 'bdr' | 'money', year: number, revisions?: number[]) =>
    req<{ filled: number; error: string | null }>(kind === 'bdr' ? '/api/finance/bdr/plan/fill' : '/api/finance/money-plan/fill', {
      method: 'POST', body: JSON.stringify({ year, revisions }),
    }),
  /** Деньги из 1С за период: по статьям ДДС или по контрагентам, остатки по счетам. */
  money: (q: MoneyPeriod & { by: MoneyCut; source?: MoneySource }, fresh = false) => {
    const params = new URLSearchParams({ from: q.from, to: q.to, by: q.by, source: q.source ?? 'money', ...(fresh ? { fresh: '1' } : {}) });
    return req<MoneyReport>(`/api/finance/money?${params}`);
  },
  /** Платежи строки или ячейки таблицы денег. */
  moneyDetails: (q: MoneyDetailsQuery) => {
    const params = new URLSearchParams({ from: q.from, to: q.to, by: q.by, section: q.section });
    if (q.ref) params.set('ref', q.ref);
    if (q.catalog) params.set('catalog', q.catalog);
    if (q.month) params.set('month', q.month);
    return req<MoneyDetails>(`/api/finance/money/details?${params}`);
  },
  /** Долги из 1С: кто должен нам и кому должны мы, по контрагентам и давности. */
  debts: (fresh = false) => req<DebtsReport>(`/api/finance/debts${fresh ? '?fresh=1' : ''}`),
  /** Платёжный календарь: неоплаченные счета 1С по неделям вперёд и остаток на конец недели. */
  calendar: (weeks: number, fresh = false) =>
    req<CalendarReport>(`/api/finance/calendar?weeks=${weeks}${fresh ? '&fresh=1' : ''}`),
  /** «Хватит ли денег»: деньги и расчёты не старше года против ближайших долгов, и что не закрыто в 1С. */
  liquidity: (fresh = false) => req<LiquidityReport>(`/api/finance/liquidity${fresh ? '?fresh=1' : ''}`),
};
