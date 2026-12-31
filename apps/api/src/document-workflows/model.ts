import { writtenOffByInvoice } from '../crm/collection-store.js';
import {
  GONE_INVOICE_STATES, UNISSUED_INVOICE_STATES, isIssuedInvoice, templateTypesFor,
  type WorkflowCaseDetail, type WorkflowCaseSummary, type WorkflowContact, type WorkflowDocument, type WorkflowEvent, type WorkflowInvoice,
  type WorkflowPatch, type WorkflowPayment, type WorkflowRef, type WorkflowStage, type WorkflowTerms,
} from '@avateam/shared';
import type { QueryResultRow } from 'pg';
import { defaultServerCurrency } from '../client-locale.js';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord, isRecordAuditor, recordReadScopeSql, setStatusInTransaction, type Viewer } from '../records.js';
import { withRecordActor } from '../records/scope.js';
import { can, fieldRuleCache, type FieldRuleMap } from '../permissions.js';
import { allocatePayments, planAmount, receivedMoney, type AllocInvoice, type ContractPayments } from './home-calc.js';
import { onecContractsOf } from './onec-contracts.js';
import { dateOnly, withInvoiceDue } from './invoice-due.js';
import { archivePayments, withoutArchived } from './invoice-archive-rule.js';
import { paymentsForCases, type CasePayments } from './case-payments.js';
import { closedContracts } from './deal-contracts.js';
import { changedTermKeys, type TermKey } from './terms-diff.js';

const termColumns: Record<TermKey, string> = {
  amount: 'amount', currency: 'currency', contactId: 'contact_id', notes: 'notes',
  paymentTerms: 'payment_terms', plannedDueAt: 'planned_due_at', actualCompletedAt: 'actual_completed_at',
};

export function workflowError(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
export function iso(value: unknown): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
export function money(value: unknown): number | null {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
/** Поле без строки прав видно; скрытое правилом роли не уходит наружу ни значением, ни признаком. */
export const fieldVisible = (rules: FieldRuleMap, key: string) => rules.get(key)?.canView !== false;

export async function requireCase(id: number, viewer: Viewer, edit = false) {
  const record = await getRecord(id, viewer);
  if (!record || !['deal', 'contract'].includes(record.objectTypeKey)) workflowError('Сделка или договор не найдены', 404);
  if (edit && (!(await can(record.objectTypeKey, viewer.role, 'edit')) || await isRecordAuditor(id, viewer.userId))) {
    workflowError('Редактирование этой записи запрещено', 403);
  }
  return record;
}

function terms(row: Record<string, unknown> | undefined): WorkflowTerms {
  return { revision: Number(row?.revision ?? 0), amount: money(row?.amount), currency: String(row?.currency ?? defaultServerCurrency()),
    contactId: row?.contact_id == null ? null : Number(row.contact_id), notes: String(row?.notes ?? ''),
    paymentTerms: String(row?.payment_terms ?? ''), plannedDueAt: dateOnly(row?.planned_due_at),
    actualCompletedAt: dateOnly(row?.actual_completed_at), updatedAt: iso(row?.updated_at) };
}
export async function getTerms(id: number, db: Db = pool): Promise<WorkflowTerms> {
  return terms((await db.query('SELECT * FROM document_workflow_cases WHERE record_id=$1', [id])).rows[0]);
}

function summary(row: Record<string, any>): WorkflowCaseSummary {
  const invoicesSameCurrency = Number(row.invoice_currency_count ?? 0) <= 1
    && Number(row.invoice_count ?? 0) === Number(row.known_currency_count ?? 0)
    && (!row.invoice_currency || row.invoice_currency === row.currency);
  return { id: Number(row.id), kind: row.kind, title: row.title, stage: row.stage ?? null,
    stageName: row.stage_name ?? null, stageColor: row.stage_color ?? null,
    party: row.party_id == null ? null : { id: Number(row.party_id), title: row.party_title },
    assignees: row.assignees ?? [], amount: money(row.amount), currency: row.currency,
    invoicedAmount: invoicesSameCurrency ? money(row.invoiced) : null,
    paidAmount: invoicesSameCurrency ? money(row.paid) : null,
    unallocatedAmount: invoicesSameCurrency ? money(row.unallocated) : null,
    dueAt: iso(row.due_at), updatedAt: iso(row.updated_at)! };
}

/**
 * Этапы типа карточки для окна сделки: названия, цвета и рабочий ли этап.
 * Было (аудит 16.10.2026, M3): этапы считались с числом карточек по всей
 * выборке участника — запрос с правами видимости на каждую запись, 0,65 с без
 * JIT и до 4 с с ним; окну число не нужно вовсе.
 */
async function stagesOf(kind: string): Promise<WorkflowStage[]> {
  return (await pool.query(`SELECT s.key,s.name,s.color,COALESCE(s.active,true) AS active
    FROM object_types ot JOIN statuses s ON s.status_set_id=ot.status_set_id WHERE ot.key=$1 ORDER BY s.position,s.id`, [kind])).rows;
}

/**
 * Сколько уже оплаченных счетов клиента по другим договорам отдаёт окно сделки:
 * неоплаченные (по данным 1С) идут все.
 * Было (аудит 16.10.2026, M4): предел 50 стоял до отбора неоплаченных — у
 * клиентов с 65–89 счетами старый неоплаченный выпадал, и «Клиент должен по
 * другим договорам» занижался.
 */
const CLIENT_PAID_INVOICE_LIMIT = 50;
/** Предохранитель от безразмерного ответа: столько счетов у одного клиента на проде нет (максимум 89). */
const CLIENT_INVOICE_HARD_LIMIT = 1000;

/** Один и тот же номер договора у разных источников не объединяет их поступления. */
function contractKey(row: QueryResultRow): string {
  return JSON.stringify([row.account_id, row.provider, row.source_key, row.external_contract_id]);
}

function contractParams(rows: QueryResultRow[]) {
  const contracts = [...new Map(rows.map(row => [contractKey(row), row])).values()];
  return [contracts.map(row => row.source_key), contracts.map(row => row.external_contract_id),
    contracts.map(row => row.account_id), contracts.map(row => row.provider)];
}

/**
 * Поступления по договорам 1С этих счетов — для разнесения по счетам без явной
 * ссылки. linked — строки со ссылкой на счёт, который есть в выгрузке: 1С уже
 * засчитала их тому счёту (paid_amount), в чьём бы договоре он ни был. Ссылка
 * на счёт, удалённый в 1С, ни к чему не привязывает: такие деньги остаются
 * деньгами договора, иначе они молча выпали бы из расчёта долга.
 */
export async function contractReceipts(invoiceRows: QueryResultRow[]): Promise<Map<string, ContractPayments>> {
  const rowsWithContract = invoiceRows.filter(row => row.external_contract_id);
  if (!rowsWithContract.length) return new Map();
  // Договор — по полям ключа, без склейки строк: склейку база
  // считала для каждого платежа и сортировала по правилам языка — 80 мс из
  // 130 на входном экране (жучок №221). Группировка — побайтно (COLLATE "C"):
  // равенство строк от этого не меняется.
  const rows = (await pool.query(`SELECT p.source_key COLLATE "C" AS source_key,p.external_contract_id COLLATE "C" AS contract_id,
      p.account_id,p.provider,
      SUM(p.amount) AS total,SUM(p.amount) FILTER (WHERE i.id IS NOT NULL) AS linked,
      array_agg(DISTINCT COALESCE(p.currency,'?')) FILTER (WHERE i.id IS NULL) AS currencies
    FROM document_workflow_external_documents p
    LEFT JOIN document_workflow_external_documents i ON i.account_id=p.account_id AND i.provider=p.provider
      AND i.source_key=p.source_key AND i.kind='invoice' AND i.external_id=p.payload->>'invoiceRef'
      AND NOT (i.state = ANY($5::text[]))
    WHERE p.kind='payment' AND p.state<>'not_in_latest_sync' AND p.external_contract_id IS NOT NULL
      AND (p.source_key,p.external_contract_id,p.account_id,p.provider) IN (SELECT * FROM unnest($1::text[],$2::text[],$3::bigint[],$4::text[]))
    GROUP BY 1,2,3,4`, [...contractParams(rowsWithContract), GONE_INVOICE_STATES])).rows;
  return new Map(rows.map(row => [contractKey({ ...row, external_contract_id: row.contract_id }),
    { total: money(row.total) ?? 0, linked: money(row.linked) ?? 0, currencies: row.currencies ?? [] }]));
}

function allocInvoice(row: QueryResultRow): AllocInvoice {
  return { id: Number(row.id), contractKey: row.external_contract_id ? contractKey(row) : null,
    amount: money(row.amount), explicitPaid: money(row.paid_amount), currency: row.currency ?? null,
    dueAt: dateOnly(row.due_at), issuedAt: dateOnly(row.issued_at) };
}

/**
 * Оплачено по каждому выставленному счёту: явная ссылка из 1С, иначе деньги
 * договора без ссылки — по порядку сроков. Один расчёт для входного экрана и
 * окна сделки, иначе долг в них разойдётся. Невыставленные (черновик 1С,
 * отменённые) в разнесении не участвуют и денег договора на себя не забирают.
 */
export async function paidByInvoice(rows: QueryResultRow[]): Promise<Map<number, number | null>> {
  const issued = rows.filter(row => isIssuedInvoice(String(row.state)));
  const payments = await contractReceipts(issued);
  const pooled = issued.filter(row => {
    const receipt = payments.get(contractKey(row));
    return receipt && receipt.total > receipt.linked;
  });
  if (!pooled.length) return allocatePayments(issued.map(allocInvoice), payments);

  // Выборка клиента или страницы может содержать лишь часть счетов договора.
  // Очерёдность определяем по всем, наружу отдаём только запрошенные суммы.
  const other = (await pool.query(`SELECT id,account_id,provider,source_key,external_contract_id,record_id,
      amount,paid_amount,currency,due_at,issued_at
    FROM document_workflow_external_documents
    WHERE kind='invoice' AND NOT (state = ANY($5::text[])) AND NOT (id = ANY($6::bigint[]))
      AND (source_key,external_contract_id,account_id,provider) IN (SELECT * FROM unnest($1::text[],$2::text[],$3::bigint[],$4::text[]))`,
  [...contractParams(pooled), UNISSUED_INVOICE_STATES, pooled.map(row => row.id)])).rows;
  const paid = allocatePayments([...issued, ...await withInvoiceDue(other)].map(allocInvoice), payments);
  for (const row of other) paid.delete(Number(row.id));
  return paid;
}

/**
 * Счета договоров карточек ids (сама карточка, у сделки — и связанные с ней
 * договоры ERP) и счета клиента по другим договорам: все неоплаченные и
 * последние оплаченные. counterpartyId — только видимый зрителю контрагент;
 * счёт чужого договора показываем, если зритель видит и сам договор. Входной
 * экран не показывает счета невидимых карточек — и окно сделки не раскрывает
 * их номер и сумму. Счёт привязан к одной карточке (record_id), поэтому в
 * своих он один раз, сколькими путями ни был бы связан его договор со сделкой.
 *
 * Права на чужие карточки — одним отбором видимых id (seen), а не EXISTS с
 * правами на каждую строку (M3): у участника было 0,84 с без JIT и 3,9 с с ним,
 * стало 0,2 с; выдача та же (сверено по md5 строк на проде).
 * «Оплачен» здесь — по данным 1С (paid_amount): разнесение поступлений по
 * договору только добавляет оплату, поэтому полностью оплаченный по 1С счёт
 * не может оказаться неоплаченным.
 */
async function invoiceProjection(ids: number[], counterpartyId: number | null, viewer: Viewer) {
  const params: unknown[] = [ids, counterpartyId];
  const caseScope = recordReadScopeSql(viewer, params);
  const cols = 'id,account_id,record_id,provider,source_key,number,external_id,external_contract_id,issued_at,due_at,amount,paid_amount,currency,state,synced_at,archived_at';
  const raw = (await pool.query(`WITH client AS (
      SELECT ${cols},row_number() OVER (ORDER BY issued_at DESC NULLS LAST,id DESC) AS n
      FROM document_workflow_external_documents
      WHERE $2::bigint IS NOT NULL AND counterparty_id=$2 AND kind='invoice' AND (record_id IS NULL OR NOT record_id=ANY($1::bigint[]))
        AND state<>'not_in_latest_sync'),
    seen AS (SELECT r.id FROM records r
      WHERE r.id=ANY(ARRAY(SELECT DISTINCT record_id FROM client WHERE record_id IS NOT NULL)) AND r.deleted_at IS NULL ${caseScope})
    (SELECT ${cols},'contract' AS match FROM document_workflow_external_documents WHERE record_id=ANY($1::bigint[]) AND kind='invoice')
    UNION ALL
    (SELECT ${cols},'client' FROM client
      WHERE (record_id IS NULL OR record_id IN (SELECT id FROM seen))
        AND (n<=${CLIENT_PAID_INVOICE_LIMIT} OR amount IS NULL OR paid_amount IS NULL OR paid_amount<amount)
      ORDER BY issued_at DESC NULLS LAST,id DESC LIMIT ${CLIENT_INVOICE_HARD_LIMIT})
    ORDER BY match DESC,issued_at DESC NULLS LAST,id DESC`, params)).rows;
  // Срок — действующий (явный из 1С или по договору): по нему и разнесение оплат, и просрочка.
  const rows = await withInvoiceDue(raw);
  const writtenOff = await writtenOffByInvoice(rows.map(row => Number(row.id)));
  // Договор счёта закрыт — прошедший срок «сверить с 1С», как во входном экране (жучки №110, №144).
  const [paidOf, closedOwners] = await Promise.all([paidByInvoice(rows),
    closedContracts(rows.flatMap(r => (r.record_id == null ? [] : [Number(r.record_id)])))]);
  // В выдаче нет архивных счетов. Их оплату учтём при расчёте остатка.
  const invoices: WorkflowInvoice[] = withoutArchived(rows).map(r => ({ id: r.id, provider: r.provider, number: r.number, externalId: r.external_id,
    externalContractId: r.external_contract_id, issuedAt: dateOnly(r.issued_at), dueAt: r.due_at,
    dueSource: r.due_source, dueDays: r.due_days,
    writtenOffAmount: writtenOff.get(Number(r.id)) ?? 0,
    amount: money(r.amount), paidAmount: paidOf.has(Number(r.id)) ? paidOf.get(Number(r.id)) ?? null : money(r.paid_amount),
    currency: r.currency, state: r.state, syncedAt: iso(r.synced_at)!, match: r.match,
    caseId: r.record_id == null ? null : Number(r.record_id), ownerClosed: r.record_id != null && closedOwners.has(Number(r.record_id)) }));
  return { invoices, paidInArchive: archivePayments(rows, paidOf) };
}

export async function invoicesOf(ids: number[], counterpartyId: number | null, viewer: Viewer): Promise<WorkflowInvoice[]> {
  return (await invoiceProjection(ids, counterpartyId, viewer)).invoices;
}

/**
 * Строки поступлений 1С по договорам карточек ids, новые сверху; номер счёта —
 * из расшифровки платежа, только если счёт относится к доступной зрителю
 * карточке (договору/сделке, а без неё — к видимому контрагенту).
 */
export async function paymentLinesOf(ids: number[], viewer: Viewer): Promise<WorkflowPayment[]> {
  return withRecordActor(viewer.userId, async () => {
    const params: unknown[] = [ids];
    const caseScope = recordReadScopeSql(viewer, params);
    const rows = (await pool.query(`WITH lines AS (
        SELECT p.id,p.account_id,p.number,p.issued_at AS sort_at,to_char(p.issued_at,'YYYY-MM-DD') AS paid_at,p.amount,p.currency,
          i.number AS invoice_number,i.id AS invoice_id,COALESCE(i.record_id,i.counterparty_id) AS invoice_owner_id
        FROM document_workflow_external_documents p
        LEFT JOIN document_workflow_external_documents i ON i.account_id=p.account_id AND i.provider=p.provider AND i.source_key=p.source_key
          AND i.kind='invoice' AND lower(i.external_id)=lower(p.payload->>'invoiceRef')
        WHERE p.record_id=ANY($1::bigint[]) AND p.kind='payment' AND p.state<>'not_in_latest_sync'
        ORDER BY p.issued_at DESC NULLS LAST,p.id DESC LIMIT 200),
      seen AS (SELECT r.id FROM records r
        JOIN (SELECT DISTINCT invoice_owner_id,account_id FROM lines WHERE invoice_owner_id IS NOT NULL) l
          ON l.invoice_owner_id=r.id AND r.account_id=l.account_id
        WHERE r.deleted_at IS NULL ${caseScope})
      SELECT l.id,l.number,l.paid_at,l.amount,l.currency,
        CASE WHEN l.invoice_owner_id IN (SELECT id FROM seen) THEN l.invoice_number END AS invoice_number,
        CASE WHEN l.invoice_owner_id IN (SELECT id FROM seen) THEN l.invoice_id END AS invoice_id
      FROM lines l
      ORDER BY l.sort_at DESC NULLS LAST,l.id DESC`, params)).rows;
    return rows.map(r => ({ id: Number(r.id), number: r.number ?? '', paidAt: r.paid_at ?? null, amount: money(r.amount),
      currency: r.currency ?? null, invoiceNumber: r.invoice_number || null, invoiceId: r.invoice_id == null ? null : Number(r.invoice_id) }));
  });
}

interface CaseRelated { contacts: WorkflowContact[]; contracts: WorkflowRef[] }
/**
 * Контакты клиента и связанные договоры — одним запросом, с той же видимостью,
 * что у карточки. Связанный договор — дочерний (parent_id) или связанный в
 * record_links в любую сторону; то же правило берут деньги сделки во входном
 * экране (deal-contracts.ts). Раньше каждый контакт перечитывался getRecord целиком, с
 * лентой: у клиентов до 115 контактов, и окно сделки делало сотни запросов.
 * Почту и телефон прячут те же правила полей, что и в карточке контакта.
 * Нет видимого контрагента — нет и его контактов: они выдали бы клиента.
 */
async function relatedOf(id: number, partyId: number | null, viewer: Viewer): Promise<CaseRelated> {
  const params: unknown[] = [id, partyId];
  const scope = recordReadScopeSql(viewer, params);
  // Кандидаты — объединением выборок по индексам (parent_id, record_links в обе
  // стороны, counterparty_id), права — один раз на найденные id. Было (M3): OR
  // с EXISTS по record_links на каждую запись — 0,25 с без JIT и 2,1 с с ним,
  // стало 0,2 с; выдача та же (сверено по md5 строк на проде).
  const rows = (await pool.query(`WITH linked AS MATERIALIZED (
      SELECT r.id FROM records r WHERE r.parent_id=$1
      UNION SELECT l.to_id FROM record_links l WHERE l.from_id=$1
      UNION SELECT l.from_id FROM record_links l WHERE l.to_id=$1),
    people AS MATERIALIZED (SELECT r.id FROM records r WHERE $2::bigint IS NOT NULL AND r.counterparty_id=$2)
    SELECT r.id,r.title,ot.key,r.object_type_id,
      CASE WHEN jsonb_typeof(r.data->'email')='string' THEN r.data->>'email' END AS email,
      CASE WHEN jsonb_typeof(r.data->'phone')='string' THEN r.data->>'phone' END AS phone
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id
    WHERE r.id=ANY(ARRAY(SELECT id FROM linked UNION SELECT id FROM people)) AND r.deleted_at IS NULL ${scope}
      AND ((ot.key='contact' AND r.counterparty_id=$2) OR (ot.key='contract' AND r.id<>$1 AND r.id IN (SELECT id FROM linked)))
    ORDER BY (ot.key='contract') DESC,r.title,r.id LIMIT 200`, params)).rows;
  // Договоры — первыми: у клиентов до 115 контактов, и общий предел отрезал бы
  // договоры, а с ними и деньги сделки.
  const people = rows.filter(row => row.key === 'contact');
  // Правила полей грузятся по разу на тип, а не на каждого контакта.
  const rulesOf = fieldRuleCache(viewer.role);
  const types = [...new Set(people.map(row => Number(row.object_type_id)))];
  const rules = new Map(await Promise.all(types.map(async type => [type, await rulesOf(type)] as const)));
  const shown = (row: QueryResultRow, key: 'email' | 'phone') => fieldVisible(rules.get(Number(row.object_type_id)) ?? new Map(), key) ? row[key] ?? null : null;
  return {
    contacts: people.map(row => ({ id: Number(row.id), title: row.title, email: shown(row, 'email'), phone: shown(row, 'phone') })),
    contracts: rows.filter(row => row.key === 'contract').map(row => ({ id: Number(row.id), title: row.title })),
  };
}

/**
 * Действующие шаблоны, подходящие типу карточки (тот же отбор, что у
 * генераторов): текстовые — своего типа, Word — ещё и договорные у сделки
 * (templateTypesFor, жучок №202).
 */
async function templateCount(objectTypeKey: string): Promise<number> {
  const row = (await pool.query(`SELECT count(*)::int AS count FROM document_templates t
    LEFT JOIN object_types ot ON ot.id=t.object_type_id
    WHERE t.is_active=true AND (t.object_type_id IS NULL OR ot.key=$1 OR (t.format='docx' AND ot.key=ANY($2::text[])))`,
  [objectTypeKey, templateTypesFor(objectTypeKey)])).rows[0];
  return Number(row?.count ?? 0);
}

async function canEditCase(id: number, objectTypeKey: string, viewer: Viewer): Promise<boolean> {
  return await can(objectTypeKey, viewer.role, 'edit') && !(await isRecordAuditor(id, viewer.userId));
}

async function stageIsActive(statusId: number | null | undefined): Promise<boolean> {
  if (!statusId) return true;
  return (await pool.query('SELECT COALESCE(active,true) AS active FROM statuses WHERE id=$1', [statusId])).rows[0]?.active !== false;
}

interface CaseMoney { invoiced: number | null; paid: number | null; unallocated: number | null; known: boolean }
/**
 * Выставлено и получено по договору карточки. Счета других договоров клиента
 * показываем, но в план/факт не считаем; невыставленные (черновик 1С,
 * отменённые) не считаем вовсе. Другая валюта — «нет данных», а не ноль.
 * Получено — оплата, разнесённая по счетам (receivedMoney): та же сумма, что в
 * «Деньгах» и во входном экране; поступления сверх неё — unallocated.
 */
function caseMoney(currency: string, invoices: WorkflowInvoice[], payments: CasePayments, archivedPaid: number | null): CaseMoney {
  const issued = invoices.filter(row => row.match === 'contract' && isIssuedInvoice(row.state));
  const compatible = issued.every(row => row.currency === currency);
  const known = compatible && payments.currencies.every(item => item === currency) && (payments.count > 0 || issued.length > 0);
  const invoiced = compatible && issued.every(row => row.amount !== null) ? issued.reduce((sum, row) => sum + (row.amount ?? 0), 0) : null;
  const got = receivedMoney(issued.map(row => row.paidAmount), payments.received, known, archivedPaid);
  return { invoiced, paid: known ? got.paid ?? 0 : null, unallocated: got.unallocated, known };
}

/** Документ актуален, если собран по нынешним условиям и нынешним карточкам сделки и клиента. */
function documentsOf(rows: QueryResultRow[], revision: number, recordUpdatedAt: unknown, partyUpdatedAt: unknown): WorkflowDocument[] {
  return rows.map(row => ({ id: row.id, name: row.name, format: row.format, createdAt: iso(row.created_at)!, attachmentId: row.attachment_id,
    sha256: row.sha256, workflowRevision: row.workflow_revision,
    isCurrent: row.workflow_revision === revision && row.snapshot?.record?.updatedAt === iso(recordUpdatedAt)
      && (row.snapshot?.party?.updatedAt ?? null) === iso(partyUpdatedAt) }));
}

/** Действие ленты записи — ровно то, что из него берёт окно сделки. */
interface RecordAction {
  id: number; type: string; text?: string | null; createdAt: unknown; payload?: Record<string, unknown> | null; isDeleted?: boolean;
  authorName?: string | null; channel?: string | null; direction?: string | null;
}
function eventsOf(actions: RecordAction[] | undefined): WorkflowEvent[] {
  return (actions ?? []).filter(action => !action.isDeleted).map(action => ({
    id: action.id, type: action.type, text: action.text ?? null, createdAt: iso(action.createdAt)!, payload: action.payload ?? {},
    author: action.authorName ?? null, channel: action.channel ?? null, direction: action.direction ?? null }));
}

/**
 * Чьи деньги считает карточка. Сделка — свои и связанных с ней договоров ERP:
 * у сделок не было ни одного договора 1С, и «Деньги» в окне были пусты.
 * Договор денег связанных с ним договоров себе не берёт. Повтор (договор и
 * дочерний, и связан ссылкой) — один раз.
 */
export function moneyCaseIds(id: number, kind: string, related: WorkflowRef[]): number[] {
  return kind === 'deal' ? [...new Set([id, ...related.map(item => item.id)])] : [id];
}

export async function caseDetail(id: number, viewer: Viewer): Promise<WorkflowCaseDetail> {
  return withRecordActor(viewer.userId, async () => {
    const record = await requireCase(id, viewer);
    // Контрагент, которого зритель не видит, не проступает ни названием, ни счетами
    // по другим договорам, ни контактами — как во входном экране. Раньше счета
    // клиента отдавались по одному counterparty_id карточки.
    const partyRecord = record.counterpartyId ? await getRecord(record.counterpartyId, viewer) : null;
    const partyId: number | null = partyRecord ? Number(partyRecord.id) : null;
    const related = await relatedOf(id, partyId, viewer);
    const ids = moneyCaseIds(id, record.objectTypeKey, related.contracts);
    const [workflow, { invoices, paidInArchive }, documents, editable, templates, onecContracts] = await Promise.all([
      getTerms(id), invoiceProjection(ids, partyId, viewer),
      pool.query('SELECT id,name,format,created_at,attachment_id,sha256,workflow_revision,snapshot FROM documents WHERE record_id=$1 ORDER BY id DESC', [id]),
      canEditCase(id, record.objectTypeKey, viewer), templateCount(record.objectTypeKey), onecContractsOf(ids, partyId),
    ]);
    const [paymentsOf, paymentLines, stageActive, stages] = await Promise.all([paymentsForCases(ids), paymentLinesOf(ids, viewer),
      stageIsActive(record.statusId), stagesOf(record.objectTypeKey)]);
    const sums = caseMoney(workflow.currency, invoices, paymentsOf(ids), paidInArchive(ids, workflow.currency));
    const item = summary({ id, kind: record.objectTypeKey, title: record.title, stage: record.statusKey, stage_name: record.statusName,
      stage_color: record.statusColor, party_id: partyRecord?.id, party_title: partyRecord?.title, assignees: record.assignees,
      amount: planAmount(workflow.amount, record.data?.amount).amount, currency: workflow.currency, invoiced: sums.invoiced, paid: sums.paid, unallocated: sums.unallocated,
      due_at: record.dueAt, updated_at: record.updatedAt });
    return { record: item, workflow, party: partyRecord ? { id: partyRecord.id, title: partyRecord.title, fields: partyRecord.data ?? {} } : null,
      contacts: related.contacts, contracts: [...new Map(related.contracts.map(item => [item.id, item])).values()], invoices, payments: paymentLines, onecContracts,
      documents: documentsOf(documents.rows, workflow.revision, record.updatedAt, partyRecord?.updatedAt),
      events: eventsOf(record.actions), stages, stageActive,
      capabilities: { canEdit: editable, canGenerate: editable, canSendEdo: false, edoReason: 'Оператор ЭДО ещё не подключён',
        paymentDataComplete: sums.known, templates, canEditTemplates: viewer.role === 'owner' || viewer.role === 'admin' },
    };
  });
}

export async function patchCase(id: number, viewer: Viewer, patch: WorkflowPatch): Promise<WorkflowCaseDetail> {
  const record = await requireCase(id, viewer, true);
  if (patch.contactId != null) {
    const contact = await getRecord(patch.contactId, viewer);
    if (!contact || contact.objectTypeKey !== 'contact' || !record.counterpartyId || contact.counterpartyId !== record.counterpartyId) {
      workflowError('Выберите доступное контактное лицо этого контрагента');
    }
  }
  const acc = await accountId();
  await tx(async c => {
    await c.query(
      'INSERT INTO document_workflow_cases(record_id,account_id,currency) VALUES($1,$2,$3) ON CONFLICT(record_id) DO NOTHING',
      [id, acc, defaultServerCurrency()],
    );
    const before = terms((await c.query('SELECT * FROM document_workflow_cases WHERE record_id=$1 FOR UPDATE', [id])).rows[0]);
    if (before.revision !== patch.revision) workflowError('Карточка уже изменена. Обновите её перед сохранением.', 409);
    // Ревизия и запись в ленте — только при настоящем изменении условий
    // (GitLab #125): иначе смена этапа «меняла условия» и старила документы.
    const changed = changedTermKeys(before, patch);
    if (changed.length) {
      // Имена колонок — только из фиксированного списка. Поля вне патча не перезаписываем.
      const assignments = changed.map((key, index) => `${termColumns[key]}=$${index + 3}`);
      await c.query(`UPDATE document_workflow_cases SET revision=revision+1,updated_by=$2,updated_at=now(),
        ${assignments.join(',')} WHERE record_id=$1`, [id, viewer.userId, ...changed.map(key => patch[key])]);
      await c.query(`INSERT INTO record_actions(record_id,author_id,type,payload) VALUES($1,$2,'system',$3)`,
        [id,viewer.userId,JSON.stringify({ kind:'document_workflow_updated',revision:before.revision+1,changed })]);
    }
    if (patch.stage && patch.stage !== record.statusKey) await setStatusInTransaction(c,id,patch.stage,viewer.userId,{ role:viewer.role,comment:patch.stageComment });
  });
  return caseDetail(id,viewer);
}
