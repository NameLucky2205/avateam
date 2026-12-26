import { getLocale, i18n, t, type Locale } from './i18n/core.js';
import { formatMoney, formatNumber } from './i18n/format.js';
import type { InvoiceDueSource } from './invoice-due.js';
/** The workflow is a view of existing ERP records, not a second CRM. */
export type DocumentWorkflowKind = 'deal' | 'contract';
export interface WorkflowStage {
  key: string; name: string; color: string;
  /** Карточек на этапе — во входном экране; окну сделки число не нужно, его там нет. */
  count?: number;
  /** false — завершающий этап (сделка закрыта): при переходе на него проверяем долг. */
  active?: boolean;
}
export interface WorkflowRef { id: number; title: string }
export interface WorkflowCaseSummary {
  id: number;
  kind: DocumentWorkflowKind;
  title: string;
  stage: string | null;
  stageName: string | null;
  stageColor: string | null;
  party: WorkflowRef | null;
  assignees: Array<{ id: number; name: string }>;
  amount: number | null;
  currency: string;
  invoicedAmount: number | null;
  /** Получено — оплата, разнесённая по выставленным счетам карточки (как в «Деньгах»). */
  paidAmount: number | null;
  /** Поступления сверх разнесённого по счетам: аванс или оплата без счёта; null — неизвестно. */
  unallocatedAmount?: number | null;
  dueAt: string | null;
  updatedAt: string;
}
export interface WorkflowTerms {
  revision: number;
  amount: number | null;
  currency: string;
  contactId: number | null;
  notes: string;
  paymentTerms: string;
  plannedDueAt: string | null;
  actualCompletedAt: string | null;
  updatedAt: string | null;
}
export interface WorkflowParty extends WorkflowRef { fields: Record<string, unknown> }
export interface WorkflowContact extends WorkflowRef { email: string | null; phone: string | null }
export interface WorkflowDocument {
  id: number; name: string; format: string; createdAt: string;
  attachmentId: number | null; sha256: string | null;
  workflowRevision: number | null; isCurrent: boolean;
}
export interface WorkflowInvoice {
  writtenOffAmount?: number;
  id: number; provider: string; number: string; externalId: string;
  externalContractId: string | null; issuedAt: string | null; dueAt: string | null;
  amount: number | null; paidAmount: number | null; currency: string | null; state: string;
  syncedAt: string;
  /**
   * Откуда срок dueAt: onec — «Оплата до» из 1С; contract — дата счёта + рабочие
   * дни из договора ERP; default — + 5 рабочих дней; null — срока нет.
   */
  dueSource?: InvoiceDueSource | null;
  /** Рабочих дней, по которым вычислен срок (у срока из 1С — null). */
  dueDays?: number | null;
  /**
   * contract — счёт по договору этой карточки (у сделки — и по договорам ERP,
   * связанным с ней); client — другой счёт того же контрагента.
   */
  match: 'contract' | 'client';
  /** Карточка ERP, к которой привязан договор 1С счёта; null — ни к какой. */
  caseId: number | null;
  /** Эта карточка — договор в нерабочем этапе: прошедший срок — «сверить с 1С», не просрочка (жучки №110, №144). */
  ownerClosed?: boolean;
}
/**
 * Привязка договора 1С к карточке ERP: manual — человек привязал, unlinked —
 * человек отвязал (синхронизация не привяжет снова), auto — совпали номер и
 * ИНН, none — карточки нет.
 */
export type WorkflowOnecLink = 'manual' | 'unlinked' | 'auto' | 'none';
/** Договор 1С в окне сделки: привязанный к ней (или к связанному договору) либо свободный договор клиента. */
export interface WorkflowOnecContract {
  id: number;
  number: string;
  issuedAt: string | null;
  amount: number | null;
  currency: string | null;
  /** Карточка ERP, к которой привязан; null — свободный договор клиента. */
  caseId: number | null;
  link: WorkflowOnecLink;
  /** Кто и когда решил вручную. */
  linkedBy: string | null;
  linkedAt: string | null;
  /** Счетов по нему в последней выгрузке 1С. */
  invoices: number;
}
/** Строка поступления из 1С по договору карточки: из них путь сделки и лента берут даты оплат. */
export interface WorkflowPayment {
  id: number; number: string; paidAt: string | null; amount: number | null; currency: string | null;
  /** Номер счёта, если 1С указала его в расшифровке платежа. */
  invoiceNumber: string | null;
  /**
   * Сам счёт (id документа 1С в ERP). Сопоставлять платёж со счётом — по нему:
   * номера счетов 1С повторяются по годам (на проде 706 повторов).
   */
  invoiceId: number | null;
}
export interface WorkflowOnecSync {
  at: string; contracts: number; linkedContracts: number;
  invoices: number; linkedInvoices: number; clientInvoices: number;
}
/** Попытки загрузки: без них экран не отличит свежие данные от упавшей загрузки. */
export interface WorkflowOnecAttempts {
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}
export interface WorkflowOnecStatus extends Partial<WorkflowOnecAttempts> {
  configured: boolean;
  status: 'configured' | 'not_configured' | 'account_mismatch' | 'invalid_configuration';
  lastSync: WorkflowOnecSync | null;
  /** Как часто фоновая загрузка ходит в 1С, минуты. */
  intervalMinutes?: number;
}
export interface WorkflowEvent {
  id: number; type: string; text: string | null; createdAt: string;
  payload: Record<string, unknown>;
  /** Кто сделал: имя пользователя или автора из переписки. */
  author: string | null;
  /** Для писем и звонков в ленте карточки: канал и направление. */
  channel: string | null; direction: string | null;
}
export interface WorkflowCaseDetail {
  record: WorkflowCaseSummary;
  workflow: WorkflowTerms;
  party: WorkflowParty | null;
  contacts: WorkflowContact[];
  contracts: WorkflowRef[];
  documents: WorkflowDocument[];
  invoices: WorkflowInvoice[];
  payments: WorkflowPayment[];
  /** Договоры 1С: привязанные к карточке (у сделки — и к связанным договорам) и свободные договоры клиента. */
  onecContracts: WorkflowOnecContract[];
  events: WorkflowEvent[];
  stages: WorkflowStage[];
  /** Этап рабочий (не закрытый): от него зависит последняя точка пути сделки. */
  stageActive: boolean;
  capabilities: {
    canEdit: boolean; canGenerate: boolean; canSendEdo: boolean;
    edoReason: string; paymentDataComplete: boolean;
    /** Действующих шаблонов, подходящих карточке: без них «Сформировать договор» вести некуда. */
    templates: number;
    /** Зритель вправе править шаблоны (владелец, администратор) — ему можно предложить добавить шаблон. */
    canEditTemplates: boolean;
  };
}

/** Счёт пропал: отменён, удалён или его нет в последней выгрузке 1С. */
export const GONE_INVOICE_STATES: readonly string[] = ['cancelled', 'deleted', 'not_in_latest_sync'];
/**
 * Счёт клиенту не выставлен: пропал или так и остался черновиком — в 1С не
 * проведён. Черновик раньше шёл в долг и «ждём» и во входном экране, и в окне
 * сделки. Список один для сервера и браузера, иначе долг в них разойдётся.
 */
export const UNISSUED_INVOICE_STATES: readonly string[] = [...GONE_INVOICE_STATES, 'draft'];
export function isIssuedInvoice(state: string): boolean {
  return !UNISSUED_INVOICE_STATES.includes(state);
}

/**
 * Счета 1С, выставленные раньше этой даты без договора ERP, — не долг, а
 * «сверить с 1С» (решение владельца 21.10.2026). Было: 261 неоплаченный по
 * данным 1С счёт 2019–2022 гг. (~16 млн ₽) сидел в «Ждём денег», просрочке и
 * долгах клиентов, хотя по ним годами не звонят: их оплатили без ссылки на
 * счёт, зачли или списали — это знает 1С, а не ERP. Порог — здесь и только здесь.
 */
export const ONEC_LEGACY_INVOICE_BEFORE = '2023-01-01';
/** Год порога — для подписей: «до 2023 года». */
export const ONEC_LEGACY_INVOICE_YEAR = Number(ONEC_LEGACY_INVOICE_BEFORE.slice(0, 4));
/** Пояснение к «сверить с 1С» у такого счёта — одно на списки, окно сделки и подсказки. */
export const ONEC_LEGACY_INVOICE_NOTE = `счёт до ${ONEC_LEGACY_INVOICE_YEAR} года без договора в ERP — оплачен или списан, знает 1С`;

export function onecLegacyInvoiceNote(locale?: Locale): string {
  return t('счёт до {year} года без договора в ERP — оплачен или списан, знает 1С', {
    year: ONEC_LEGACY_INVOICE_YEAR,
  }, locale);
}
/**
 * Старый счёт без договора ERP: выставлен до порога, к карточке ERP не
 * привязан (caseId — record_id счёта). Оплачен ли он — решает вызывающий:
 * правило касается только неоплаченного остатка. Без даты счёта — не старый.
 */
export function isLegacyOnecInvoice(inv: { issuedAt: string | null; caseId: number | null }): boolean {
  return inv.caseId == null && !!inv.issuedAt && inv.issuedAt.slice(0, 10) < ONEC_LEGACY_INVOICE_BEFORE;
}

/**
 * Плейсхолдеры, которые договор Word из «Документооборота» подставляет сверх
 * полей самой записи, и откуда берётся значение. Один список для генератора
 * (его тест проверяет, что каждый заполняется) и подсказки конструктора
 * шаблонов: подсказка не должна обещать того, чего генератор не заполнит, —
 * так было с корр. счётом, который генератор искал не под тем ключом.
 */
export const WORKFLOW_TEMPLATE_FIELDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'data.party_name', label: i18n('название клиента из карточки контрагента') },
  { key: 'data.party_inn', label: i18n('ИНН клиента') },
  { key: 'data.party_kpp', label: i18n('КПП клиента') },
  { key: 'data.party_address', label: i18n('юридический адрес клиента') },
  { key: 'data.bank_name', label: i18n('банк клиента') },
  { key: 'data.bank_bik', label: i18n('БИК банка клиента') },
  { key: 'data.bank_account', label: i18n('расчётный счёт клиента') },
  { key: 'data.bank_corr_account', label: i18n('корр. счёт банка клиента') },
  { key: 'data.contact_name', label: i18n('контактное лицо, выбранное при формировании') },
  { key: 'data.contact_email', label: i18n('почта контактного лица') },
  { key: 'data.amount', label: i18n('сумма из условий сделки, иначе поле «Сумма» карточки') },
  { key: 'data.currency', label: i18n('валюта из условий сделки') },
  { key: 'data.payment_terms', label: i18n('условия оплаты из окна сделки') },
];

export function getLocalizedWorkflowTemplateFields(locale?: Locale): Array<{ key: string; label: string }> {
  return WORKFLOW_TEMPLATE_FIELDS.map((item) => ({
    key: item.key,
    label: t(item.label, undefined, locale),
  }));
}
export interface WorkflowPatch {
  revision: number;
  stage?: string;
  stageComment?: string;
  amount?: number | null;
  currency?: string;
  contactId?: number | null;
  notes?: string;
  paymentTerms?: string;
  plannedDueAt?: string | null;
  actualCompletedAt?: string | null;
}

/** Контрагент для входного экрана: только то, по чему ищут и фильтруют. */
export interface WorkflowHomeParty {
  id: number;
  title: string;
  inn: string | null;
  city: string | null;
  region: string | null;
  /** Координаты адреса из DaData: для карты клиентов. Нет сверки — нет точки. */
  lat: number | null;
  lon: number | null;
}
export interface WorkflowHomeCase {
  id: number;
  kind: DocumentWorkflowKind;
  title: string;
  stage: string | null;
  stageName: string | null;
  stageColor: string | null;
  /** Этап рабочий, а не итоговый («Успешно», «Завершён»). Без этапа — рабочая. */
  stageActive: boolean;
  partyId: number | null;
  assignees: Array<{ id: number; name: string }>;
  amount: number | null;
  /** Сумма взята из поля карточки, а не из условий сделки. */
  amountFromField: boolean;
  currency: string;
  /** «Вид договора» карточки. */
  contractKind: string | null;
  /** Номер договора из карточки (поле «Номер»): по нему ищут во входном экране. */
  contractNumber?: string | null;
  invoiced: number | null;
  /** Получено — оплата, разнесённая по счетам карточки: та же сумма, что в окне сделки и в долге. */
  paid: number | null;
  /** Поступления по договорам карточки сверх разнесённого по счетам: аванс или оплата без счёта. */
  unallocated: number | null;
  /** Не оплачено по счетам карточки; null — суммы неизвестны или валюты разные. */
  debt: number | null;
  invoiceCount: number;
  /** У сделки — договоры ERP, чьи счета уже вошли в её деньги: итог не считает их второй раз. */
  moneyOfContracts?: number[];
  plannedDueAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface WorkflowHomeInvoice {
  writtenOffAmount?: number;
  id: number;
  number: string;
  issuedAt: string | null;
  dueAt: string | null;
  /**
   * Откуда срок dueAt: onec — «Оплата до» из 1С; contract — дата счёта + рабочие
   * дни из договора ERP; default — + 5 рабочих дней; null — срока нет.
   */
  dueSource?: InvoiceDueSource | null;
  /** Рабочих дней, по которым вычислен срок (у срока из 1С — null). */
  dueDays?: number | null;
  amount: number | null;
  /** Оплачено с учётом поступлений по договору без ссылки на счёт. */
  paid: number | null;
  currency: string | null;
  partyId: number | null;
  caseId: number | null;
  /** Договор 1С счёта: из списка его привязывают к сделке или заводят по нему договор ERP. */
  onecContract: { id: number; number: string; issuedAt: string | null; link: WorkflowOnecLink } | null;
  /** Клиент из выгрузки 1С, когда в ERP его нет (или у ИНН несколько карточек); только администратору. */
  onecParty?: { inn: string | null; name: string | null } | null;
  /**
   * Счёт привязан к договору ERP в нерабочем этапе («Завершён»): прошедший
   * срок по нему — не просрочка, а «сверить с 1С» (жучки №110, №144). Признак
   * счёта, а не списка карточек: договора в выдаче может и не быть.
   */
  ownerClosed?: boolean;
}
export interface WorkflowHome {
  cases: WorkflowHomeCase[];
  /** Счета без оплаты целиком и все выставленные за последние 120 дней. */
  invoices: WorkflowHomeInvoice[];
  parties: WorkflowHomeParty[];
  stages: Record<DocumentWorkflowKind, WorkflowStage[]>;
  /** Сколько карточек каждого вида не поместилось в выдачу. */
  truncated: Record<DocumentWorkflowKind, number>;
  limit: number;
}

/** Клиент из 1С, которого нет в справочнике контрагентов ERP: «Завести клиентов из 1С». */
export interface OnecPartyCandidate {
  inn: string;
  title: string;
  kpp: string | null;
  /** Полное наименование, если оно отличается от краткого. */
  legalName: string | null;
  contracts: number;
  invoices: number;
  /** Сумма счетов за период; null — сумм нет. */
  invoiced: number | null;
  lastAt: string | null;
}
export interface OnecPartiesPreview {
  months: number;
  /** Будут заведены после подтверждения. */
  create: OnecPartyCandidate[];
  /** У ИНН уже две карточки и больше: не трогаем, разбирают руками. */
  duplicates: Array<{ inn: string; title: string | null; cards: number }>;
  /** ИНН без названия в выгрузке 1С: заведутся после обновления из 1С. */
  unnamed: string[];
  /** ИНН, у которых карточка уже есть. */
  existing: number;
}
export interface OnecPartiesResult {
  created: number;
  /** Подтверждённые ИНН, которые заводить не пришлось: карточка появилась или ИНН выпал из плана. */
  skipped: number;
  preview: OnecPartiesPreview;
}

/**
 * Сколько по карточке выставлено, но не оплачено. null — долга нет или
 * данных нет (другая валюта, счета без сумм): тогда не пугаем.
 * Нужна при закрытии сделки или договора: закрыть с долгом можно, но
 * осознанно — иначе долг пропадает из рабочих списков вместе с карточкой.
 */
export function unpaidAmount(summary: Pick<WorkflowCaseSummary, 'invoicedAmount' | 'paidAmount'>): number | null {
  const { invoicedAmount: invoiced, paidAmount: paid } = summary;
  if (invoiced == null || paid == null) return null;
  const rest = Math.round((invoiced - paid) * 100) / 100;
  return rest > 0 ? rest : null;
}

/** Текст предупреждения при закрытии карточки с долгом; null — предупреждать не о чем. */
export function closeDebtWarning(summary: Pick<WorkflowCaseSummary, 'invoicedAmount' | 'paidAmount' | 'currency'>): string | null {
  const rest = unpaidAmount(summary);
  if (rest == null) return null;
  const money = getLocale() === 'en'
    ? formatMoney(rest, { currency: summary.currency, minimumFractionDigits: 0, maximumFractionDigits: 2 })
    : `${formatNumber(rest, { maximumFractionDigits: 2, locale: 'ru' })} ${summary.currency === 'RUB' ? '₽' : summary.currency}`;
  return t('По счетам не оплачено {money}. Закрыть всё равно?', { money });
}

/** Карточка контрагента в группе дублей одного ИНН. */
export interface InnDuplicateCard {
  id: number;
  title: string;
  kpp: string | null;
  /** Сделок, договоров, обращений и людей, где эта карточка — клиент. */
  references: number;
  createdAt: string;
}
export interface InnDuplicateGroup {
  inn: string;
  /** У карточек разные КПП — возможно, это филиалы, а не дубли. */
  kppConflict: boolean;
  /** Какую карточку оставить: больше всего ссылок, затем с кодом клиента, затем старейшая. */
  suggestedTargetId: number;
  cards: InnDuplicateCard[];
}
export interface InnMergeRequest { targetId: number; sourceIds: number[] }
export interface InnMergeResult { merged: number; failed: Array<{ sourceId: number; error: string }>; groups: InnDuplicateGroup[] }

/** Код клиента в начале названия («A0001 ООО …») — карточка из учёта, её и оставляем. */
const CLIENT_CODE = /^[AА]\d{3,}/u;

/** Группы дублей ИНН из плоского списка карточек (только группы из двух и более). */
export function innDuplicateGroups(cards: Array<InnDuplicateCard & { inn: string }>): InnDuplicateGroup[] {
  const byInn = new Map<string, InnDuplicateCard[]>();
  for (const { inn, ...card } of cards) byInn.set(inn, [...(byInn.get(inn) ?? []), card]);
  return [...byInn].filter(([, list]) => list.length > 1).map(([inn, list]) => {
    const kpps = new Set(list.map(card => card.kpp).filter((kpp): kpp is string => !!kpp));
    const best = [...list].sort((a, b) =>
      b.references - a.references
      || Number(CLIENT_CODE.test(b.title.trim())) - Number(CLIENT_CODE.test(a.title.trim()))
      || a.id - b.id)[0]!;
    return { inn, kppConflict: kpps.size > 1, suggestedTargetId: best.id, cards: list };
  });
}

/**
 * Сверка с 1С по клиенту (ИНН). ERP: выставленные счета минус оплаты — долг,
 * который видят сделки. 1С (УНФ): остаток регистра «Расчёты с покупателями» —
 * акты минус оплаты («Долг» плюс «Аванс», аванс с минусом). Разница — что
 * разошлось: счёт без акта, акт без счёта, оплата другому клиенту.
 */
export interface OnecReconciliationSide {
  inn: string;
  partyId: number | null;
  title: string | null;
  erpInvoiced: number;
  erpPaid: number;
  onecDebt: number;
  onecAdvance: number;
}
export interface OnecReconciliationRow extends OnecReconciliationSide {
  erpDebt: number;
  onecBalance: number;
  /** erpDebt − onecBalance: плюс — по счетам ERP клиент должен больше, чем по 1С. */
  difference: number;
}
export interface OnecReconciliation {
  syncedAt: string | null;
  rows: OnecReconciliationRow[];
  totals: { erpDebt: number; onecBalance: number; difference: number };
  /** Клиентов, у которых долги совпали (в пределах рубля). */
  matched: number;
}

const kopecks = (value: number): number => Math.round(value * 100) / 100;
/** Расхождение меньше рубля — округления 1С, не показываем. */
export const RECONCILIATION_TOLERANCE = 1;

export function reconcileBalances(sides: OnecReconciliationSide[], syncedAt: string | null): OnecReconciliation {
  const all = sides.map(side => {
    const erpDebt = kopecks(side.erpInvoiced - side.erpPaid);
    const onecBalance = kopecks(side.onecDebt + side.onecAdvance);
    return { ...side, erpDebt, onecBalance, difference: kopecks(erpDebt - onecBalance) };
  });
  const rows = all.filter(row => Math.abs(row.difference) >= RECONCILIATION_TOLERANCE)
    .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.inn.localeCompare(b.inn));
  const sum = (pick: (row: OnecReconciliationRow) => number) => kopecks(all.reduce((total, row) => total + pick(row), 0));
  return {
    syncedAt, rows, matched: all.length - rows.length,
    totals: { erpDebt: sum(row => row.erpDebt), onecBalance: sum(row => row.onecBalance), difference: sum(row => row.difference) },
  };
}
