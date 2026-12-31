import { writtenOffByInvoice } from '../crm/collection-store.js';
import { hasPermissionRole, runWithActorPermissions } from '../permission-context.js';
import {
  UNISSUED_INVOICE_STATES,
  type DocumentWorkflowKind, type WorkflowHome, type WorkflowHomeCase, type WorkflowHomeInvoice, type WorkflowHomeParty, type WorkflowStage,
} from '@avateam/shared';
import type { QueryResultRow } from 'pg';
import { defaultServerCurrency } from '../client-locale.js';
import { pool } from '../db.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { hiddenProjectRecordIds } from '../dev/project-access.js';
import { fieldRuleCache, type FieldRuleMap } from '../permissions.js';
import { fieldVisible as visible, iso, money, paidByInvoice, workflowError } from './model.js';
import { partyGeo, partyPlace, planAmount, receivedMoney } from './home-calc.js';
import { closedContracts, contractsOfDeals } from './deal-contracts.js';
import { linkState } from './onec-contracts.js';
import { dateOnly, withInvoiceDue } from './invoice-due.js';
import { archivePayments, withoutArchived } from './invoice-archive-rule.js';
import { paymentsForCases } from './case-payments.js';

/**
 * Входной экран фильтрует, сортирует и считает цифры у себя: так фильтр и
 * сортировка откликаются сразу, без запроса на каждый клик. Поэтому выдача
 * лёгкая и ограничена: самые свежие карточки каждого вида, а счета — только
 * неоплаченные и недавние.
 */
const CASE_LIMIT = 2500;
const INVOICE_LIMIT = 4000;
const RECENT_INVOICE_DAYS = 120;

type ReadScope = { hiddenIds: readonly number[] };
export type WorkflowHomeSnapshot = Pick<WorkflowHome, 'cases' | 'invoices' | 'parties' | 'stages'>;
interface HomeLimits { cases: number | null; invoices: number | null }
interface HomeProjection { data: WorkflowHomeSnapshot; truncated: Record<DocumentWorkflowKind, number> }

export async function workflowHome(viewer: Viewer, scopeKind: 'mine' | 'all'): Promise<WorkflowHome> {
  return runWithActorPermissions(viewer.userId, async () => {
    const projection = await workflowHomeInPermissionContext(viewer, scopeKind, { cases: CASE_LIMIT, invoices: INVOICE_LIMIT });
    return { ...projection.data, truncated: projection.truncated, limit: CASE_LIMIT };
  });
}

/** Полная разрешённая проекция для серверных фильтров и итогов; страницы отрезаются после расчёта денег. */
export async function workflowHomeSnapshot(viewer: Viewer, scopeKind: 'mine' | 'all'): Promise<WorkflowHomeSnapshot> {
  return runWithActorPermissions(viewer.userId, async () =>
    (await workflowHomeInPermissionContext(viewer, scopeKind, { cases: null, invoices: null })).data);
}

async function workflowHomeInPermissionContext(viewer: Viewer, scopeKind: 'mine' | 'all', limits: HomeLimits): Promise<HomeProjection> {
  if (scopeKind === 'all' && viewer.role !== 'owner' && viewer.role !== 'admin') workflowError('Общий обзор доступен администратору', 403);
  const rulesOf = fieldRuleCache(viewer.role);
  // Закрытые проекты — один раз на экран, а не рекурсивным обходом в каждом из
  // четырёх запросов ниже (жучок №221: оценка обхода включала JIT в каждом).
  const [hiddenIds, typeIds] = await Promise.all([hiddenProjectRecordIds(viewer.userId), workflowTypeIds()]);
  const scope: ReadScope = { hiddenIds };
  const caseRows = await listCases(viewer, scopeKind, scope, typeIds, limits.cases);
  const truncated: Record<DocumentWorkflowKind, number> = { deal: 0, contract: 0 };
  if (limits.cases != null) {
    for (const row of caseRows) truncated[row.kind as DocumentWorkflowKind] = Math.max(0, Number(row.total) - limits.cases);
  }
  const ids = caseRows.map(row => Number(row.id));
  // Сделка считает и деньги связанных с ней договоров ERP — как в окне сделки.
  const dealContracts = await contractsOfDeals(caseRows.filter(row => row.kind === 'deal').map(row => Number(row.id)), viewer, scope);
  for (const ids of dealContracts.values()) ids.sort((a, b) => a - b);
  const moneyIds = [...new Set([...ids, ...[...dealContracts.values()].flat()])];
  const moneyOf = (id: number) => [id, ...(dealContracts.get(id) ?? [])];

  const [assigneeRows, stageRows, invoiceRows, paymentsOf] = await Promise.all([
    ids.length ? pool.query(`SELECT a.record_id,a.user_id AS id,trim(concat_ws(' ',u.name,u.surname)) AS name
      FROM record_assignees a JOIN users u ON u.id=a.user_id
      WHERE a.record_id=ANY($1::bigint[]) AND a.role='assignee' ORDER BY a.user_id`, [ids]).then(result => result.rows) : [],
    pool.query(`SELECT ot.key AS kind,s.key,s.name,s.color FROM object_types ot
      JOIN statuses s ON s.status_set_id=ot.status_set_id WHERE ot.key IN ('deal','contract') ORDER BY s.position,s.id`).then(result => result.rows),
    // Срок — действующий: явный из 1С или вычисленный по договору (#60690).
    invoicesInScope(viewer, moneyIds, scopeKind, scope).then(rows => withInvoiceDue(rows)),
    paymentsForCases(moneyIds),
  ]);

  const writtenOff = await writtenOffByInvoice(invoiceRows.map(row => Number(row.id)));
  const owners = invoiceRows.flatMap(row => (row.record_id == null ? [] : [Number(row.record_id)]));
  const [paidOf, closedOwners] = await Promise.all([paidByInvoice(invoiceRows), closedContracts(owners)]);
  // Архивный счёт участвует в разнесении денег договора (иначе его доля оплаты
  // уехала бы на свежие счета и они стали бы «оплаченными»). Его оплата
  // уменьшает свободный остаток, сам счёт в долг и список не входит.
  const paidInArchive = archivePayments(invoiceRows, paidOf);
  const liveRows = withoutArchived(invoiceRows);

  const invoicesByCase = new Map<number, typeof invoiceRows>();
  for (const row of liveRows) {
    if (row.record_id == null) continue;
    const id = Number(row.record_id);
    const list = invoicesByCase.get(id) ?? [];
    list.push(row);
    invoicesByCase.set(id, list);
  }
  const assigneesByCase = new Map<number, Array<{ id: number; name: string }>>();
  for (const row of assigneeRows) {
    const list = assigneesByCase.get(Number(row.record_id)) ?? [];
    list.push({ id: Number(row.id), name: row.name || 'Без имени' });
    assigneesByCase.set(Number(row.record_id), list);
  }

  const cases: WorkflowHomeCase[] = [];
  for (const row of caseRows) {
    const rules = await rulesOf(Number(row.object_type_id));
    const id = Number(row.id);
    const currency = String(row.currency);
    const own = moneyOf(id).flatMap(caseId => invoicesByCase.get(caseId) ?? []);
    // Те же правила, что у карточки: другая валюта или сумма без числа — «нет данных», а не ноль.
    const sameCurrency = own.every(item => item.currency === currency);
    const amountsKnown = own.every(item => item.amount != null);
    const receipts = paymentsOf(moneyOf(id));
    const receiptsMatch = receipts.currencies.every(item => item === currency);
    // План — тот же расчёт, что в окне сделки: условия, иначе поле «Сумма», если роль его видит.
    const plan = planAmount(money(row.amount), visible(rules, 'amount') ? row.field_amount : null);
    const debt = own.length && sameCurrency && amountsKnown
      ? own.reduce((sum, item) => sum + Math.max(0, Number(item.amount) - (paidOf.get(Number(item.id)) ?? 0) - (writtenOff.get(Number(item.id)) ?? 0)), 0) : null;
    const got = receivedMoney(own.map(item => paidOf.get(Number(item.id)) ?? null), receipts.received,
      receiptsMatch && sameCurrency, paidInArchive(moneyOf(id), currency));
    cases.push({
      id, kind: row.kind, title: row.title, stage: row.stage ?? null, stageName: row.stage_name ?? null,
      stageColor: row.stage_color ?? null, stageActive: row.stage_active !== false,
      partyId: row.counterparty_id == null ? null : Number(row.counterparty_id),
      assignees: assigneesByCase.get(id) ?? [],
      amount: plan.amount, amountFromField: plan.fromField, currency,
      contractKind: visible(rules, 'kind') ? row.contract_kind ?? null : null,
      // Номер договора — для поиска «120/26» во входном экране (GitLab #126).
      contractNumber: visible(rules, 'number') ? row.contract_number ?? null : null,
      invoiced: sameCurrency && amountsKnown ? own.reduce((sum, item) => sum + Number(item.amount), 0) : null,
      paid: got.paid, unallocated: got.unallocated,
      debt: debt == null ? null : Math.round(debt * 100) / 100,
      invoiceCount: own.length, plannedDueAt: dateOnly(row.planned_due_at),
      ...(row.kind === 'deal' && dealContracts.get(id)?.length ? { moneyOfContracts: dealContracts.get(id) } : {}),
      createdAt: iso(row.created_at)!, updatedAt: iso(row.updated_at)!,
    });
  }

  // Отдаём неоплаченные целиком и недавние: старые оплаченные счета экрану не нужны,
  // а суммы карточек выше уже посчитаны по всем счетам.
  // Счета договоров, связанных со сделкой, идут в список, даже если самого договора
  // в выдаче нет (L1, аудит 16.10.2026): иначе просрочка по ним в строке сделки
  // терялась — долг сделки их учитывал, а «просрочено» и срок — нет. Экран
  // относит такой счёт к сделке (moneyOfContracts).
  const recentFrom = new Date(Date.now() - RECENT_INVOICE_DAYS * 86_400_000).toISOString().slice(0, 10);
  const listed = new Set(moneyIds);
  const eligible = liveRows
    .filter(row => row.record_id == null || listed.has(Number(row.record_id)))
    .map(row => ({ row, paid: paidOf.get(Number(row.id)) ?? null }))
    .filter(({ row, paid }) => row.amount == null || paid == null || paid < Number(row.amount) || (dateOnly(row.issued_at) ?? '') >= recentFrom)
    .sort((a, b) => Number(isOpen(b.row, b.paid)) - Number(isOpen(a.row, a.paid))
      || String(a.row.due_at ? dateOnly(a.row.due_at) : '9999').localeCompare(String(b.row.due_at ? dateOnly(b.row.due_at) : '9999')));
  const picked = limits.invoices == null ? eligible : eligible.slice(0, limits.invoices);

  const partyIds = [...new Set([...cases.map(item => item.partyId), ...picked.map(({ row }) => row.counterparty_id)]
    .filter((id): id is number => id != null).map(Number))];
  // Договор 1С — только счетам, которые уйдут на экран (сотни, а не все тысячи).
  const [parties, onecContracts] = await Promise.all([partiesOf(viewer, partyIds, rulesOf, scope), onecContractsOf(picked.map(({ row }) => row))]);
  const invoices: WorkflowHomeInvoice[] = picked.map(({ row, paid }) => ({ id: Number(row.id), number: row.number, writtenOffAmount: writtenOff.get(Number(row.id)) ?? 0,
    issuedAt: dateOnly(row.issued_at), dueAt: row.due_at,
    dueSource: row.due_source, dueDays: row.due_days, amount: money(row.amount), paid, currency: row.currency ?? null,
    partyId: row.counterparty_id == null ? null : Number(row.counterparty_id),
    caseId: row.record_id == null ? null : Number(row.record_id), onecContract: onecContracts.get(Number(row.id)) ?? null,
    onecParty: onecPartyOf(row), ownerClosed: row.record_id != null && closedOwners.has(Number(row.record_id)) }));
  const known = new Set(parties.map(party => party.id));
  // Контрагент, которого зритель не видит, не должен проступать даже номером.
  for (const item of cases) if (item.partyId != null && !known.has(item.partyId)) item.partyId = null;
  // Счёт без клиента в ERP (onecParty) приходит только администратору — из invoicesInScope.
  const shownInvoices = invoices.filter(item => item.caseId != null || item.onecParty != null || (item.partyId != null && known.has(item.partyId)))
    .map(item => item.partyId != null && !known.has(item.partyId) ? { ...item, partyId: null } : item);

  const stages = { deal: [], contract: [] } as Record<DocumentWorkflowKind, WorkflowStage[]>;
  for (const row of stageRows) {
    const kind = row.kind as DocumentWorkflowKind;
    stages[kind].push({ key: row.key, name: row.name, color: row.color, count: cases.filter(item => item.kind === kind && item.stage === row.key).length });
  }
  return { data: { cases, invoices: shownInvoices, parties, stages }, truncated };
}

/** id типов «Сделка» и «Договор» аккаунта: по ним записи берутся индексом (account_id, object_type_id). */
async function workflowTypeIds(): Promise<number[]> {
  return (await pool.query(`SELECT id FROM object_types WHERE key IN ('deal','contract')`)).rows.map(row => Number(row.id));
}

/**
 * Общий отбор: прежнему экрану — свежие карточки каждого вида с лимитом,
 * полной проекции — все разрешённые карточки без оконного ранжирования.
 * Типы передаются id, чтобы планировщик использовал индекс по типу (жучок №221).
 */
async function listCases(viewer: Viewer, scopeKind: 'mine' | 'all', scope: ReadScope, typeIds: number[], limit: number | null) {
  const params: unknown[] = [typeIds];
  let where = recordReadScopeSql(viewer, params, scope);
  if (scopeKind === 'mine') {
    params.push(viewer.userId);
    where += ` AND EXISTS (SELECT 1 FROM record_assignees a WHERE a.record_id=r.id AND a.user_id=$${params.length} AND a.role='assignee')`;
  }
  const limitClause = limit == null ? '' : `WHERE n<=$${params.push(limit)}`;
  const rankingColumns = limit == null ? '' : `,
        row_number() OVER (PARTITION BY ot.key ORDER BY r.updated_at DESC,r.id DESC) AS n,
        count(*) OVER (PARTITION BY ot.key) AS total`;
  const defaultCurrParam = params.push(defaultServerCurrency());
  return (await pool.query(`WITH listed AS (
      SELECT r.id,ot.key AS kind,r.object_type_id,r.title,r.created_at,r.updated_at,r.counterparty_id,
        CASE WHEN ot.key='contract' THEN NULLIF(r.data->>'kind','') END AS contract_kind,
        NULLIF(btrim(r.data->>'number'),'') AS contract_number,
        r.data->'amount' AS field_amount,
        s.key AS stage,s.name AS stage_name,s.color AS stage_color,COALESCE(s.active,true) AS stage_active,
        w.amount,COALESCE(w.currency,$${defaultCurrParam}::text) AS currency,to_char(w.planned_due_at,'YYYY-MM-DD') AS planned_due_at${rankingColumns}
      FROM records r JOIN object_types ot ON ot.id=r.object_type_id
      LEFT JOIN statuses s ON s.id=r.status_id
      LEFT JOIN document_workflow_cases w ON w.record_id=r.id
      WHERE r.object_type_id=ANY($1::bigint[]) AND ot.key IN ('deal','contract') AND r.deleted_at IS NULL ${where})
    SELECT * FROM listed ${limitClause} ORDER BY kind,updated_at DESC,id DESC`, params)).rows;
}

/** Клиент счёта из выгрузки 1С — когда в ERP его нет (видит только администратор). */
function onecPartyOf(row: QueryResultRow): WorkflowHomeInvoice['onecParty'] {
  if (row.orphan !== true) return null;
  return { inn: row.party_inn ?? null, name: row.party_name ?? null };
}

/**
 * Договоры 1С счетов (id счёта → договор): из списка «Счета» их привязывают или
 * заводят по ним договор ERP. Ключ договора уникален (account_id, provider,
 * source_key, kind, external_id) — у счёта не больше одного. Было LATERAL на
 * каждый из 4 350 счетов выборки, хотя на экран уходят сотни (жучок №221).
 */
async function onecContractsOf(rows: QueryResultRow[]): Promise<Map<number, NonNullable<WorkflowHomeInvoice['onecContract']>>> {
  const withContract = rows.filter(row => row.external_contract_id != null);
  if (!withContract.length) return new Map();
  const column = (pick: (row: QueryResultRow) => unknown) => withContract.map(pick);
  const found = (await pool.query(`SELECT k.invoice_id,c.id,c.number,to_char(c.issued_at,'YYYY-MM-DD') AS issued_at,
      CASE WHEN r.id IS NOT NULL THEN c.record_id END AS record_id,
      CASE WHEN c.manual_record_id IS NULL OR r.id IS NOT NULL THEN c.manual_record_id END AS manual_record_id,
      CASE WHEN c.manual_record_id IS NULL OR r.id IS NOT NULL THEN c.manual_linked_at END AS manual_linked_at
    FROM unnest($1::bigint[],$2::bigint[],$3::text[],$4::text[],$5::text[]) AS k(invoice_id,account_id,provider,source_key,contract_id)
    JOIN document_workflow_external_documents c ON c.account_id=k.account_id AND c.provider=k.provider
      AND c.source_key=k.source_key AND c.kind='contract' AND c.external_id=k.contract_id
    LEFT JOIN records r ON r.id=c.record_id AND r.account_id=c.account_id AND r.deleted_at IS NULL`,
  [column(row => row.id), column(row => row.account_id), column(row => row.provider), column(row => row.source_key),
    column(row => row.external_contract_id)])).rows;
  return new Map(found.map(row => [Number(row.invoice_id), { id: Number(row.id), number: row.number ?? '', issuedAt: row.issued_at ?? null,
    link: linkState({ record_id: row.record_id, manual_record_id: row.manual_record_id, manual_linked_at: row.manual_linked_at }) }]));
}

function isOpen(row: QueryResultRow, paid: number | null): boolean {
  return row.amount != null && paid != null && paid < Number(row.amount);
}

/**
 * Выставленные счета карточек списка; администратору — ещё и счета клиентов без
 * договора в ERP и счета, чьего клиента в ERP нет вовсе (H3). Черновик 1С (не
 * проведён) клиенту не выставлен: раньше он попадал в долг и в список «ждём»,
 * а окно сделки должно считать так же.
 *
 * Было (аудит 16.10.2026, M2): один запрос с OR по record_id и видимости
 * клиента и LEFT JOIN договора 1С — Nested Loop через Materialize, «Rows
 * Removed by Join Filter: 4 270 610», 2,3 с у администратора, из них 1,3 с JIT
 * на раздутой оценке стоимости.
 * Стало: ветки UNION ALL по своим индексам: 0,17 с, выдача та же (сверено по
 * md5 строк на проде). Договор 1С счёта — отдельно и только показанным
 * счетам (onecContractsOf).
 * Порядок — по id: счета с одним сроком экран показывает в порядке выдачи, и без
 * ORDER BY он зависел от плана запроса (жучок №221).
 */
async function invoicesInScope(viewer: Viewer, ids: number[], scope: 'mine' | 'all', readScope: ReadScope) {
  const params: unknown[] = [ids, UNISSUED_INVOICE_STATES];
  const cols = `d.id,d.account_id,d.provider,d.record_id,d.counterparty_id,d.source_key,d.external_contract_id,d.number,d.state,
      to_char(d.issued_at,'YYYY-MM-DD') AS issued_at,to_char(d.due_at,'YYYY-MM-DD') AS due_at,d.amount,d.paid_amount,d.currency,
      d.archived_at IS NOT NULL AS archived`;
  // Счета без договора в ERP — одним проходом по таблице: клиент есть и виден
  // зрителю или клиента в ERP нет вовсе (было двумя ветками — два полных чтения
  // широкой таблицы с payload, жучок №221).
  // Без записи ERP нет объекта, к которому можно применить матрицу роли.
  const orphanPermission = hasPermissionRole() ? 'd.counterparty_id IS NOT NULL AND r.id IS NOT NULL' : '(d.counterparty_id IS NULL OR r.id IS NOT NULL)';
  const adminBranches = scope === 'all' ? `
    UNION ALL
    SELECT ${cols},d.counterparty_id IS NULL,
      CASE WHEN d.counterparty_id IS NULL THEN d.payload->>'counterpartyInn' END,
      CASE WHEN d.counterparty_id IS NULL THEN NULLIF(trim(d.payload->>'counterpartyName'),'') END
    FROM document_workflow_external_documents d
    LEFT JOIN records r ON r.id=d.counterparty_id AND r.deleted_at IS NULL ${recordReadScopeSql(viewer, params, readScope)}
    WHERE d.record_id IS NULL AND d.kind='invoice' AND NOT (d.state = ANY($2::text[]))
      AND ${orphanPermission}` : '';
  return (await pool.query(`SELECT * FROM (
      SELECT ${cols},false AS orphan,NULL AS party_inn,NULL AS party_name FROM document_workflow_external_documents d
      WHERE d.record_id=ANY($1::bigint[]) AND d.kind='invoice' AND NOT (d.state = ANY($2::text[]))${adminBranches}) p
    ORDER BY p.id`, params)).rows;
}

async function partiesOf(viewer: Viewer, ids: number[], rulesOf: (objectTypeId: number) => Promise<FieldRuleMap>,
  readScope: ReadScope): Promise<WorkflowHomeParty[]> {
  if (!ids.length) return [];
  const params: unknown[] = [ids];
  const scope = recordReadScopeSql(viewer, params, readScope);
  // data у контрагента лежит в TOAST, и каждое r.data->… распаковывало его
  // заново — девять раз на строку, 12 тыс. чтений страниц на 519 клиентов
  // (жучок №221). jsonb_to_record распаковывает один раз; нужные поля — те же.
  // Порядок — по id, а не как легли страницы: выдача не зависит от плана.
  const rows = (await pool.query(`SELECT r.id,r.title,r.object_type_id,d.inn,
      a.addr->>'city' AS dadata_city,a.addr->>'settlement' AS dadata_settlement,
      a.addr->>'region_with_type' AS dadata_region,a.addr->>'geo_lat' AS geo_lat,a.addr->>'geo_lon' AS geo_lon,
      NULLIF(d.actual_address,'') AS actual_address,NULLIF(d.address,'') AS address,
      NULLIF(d.postal_address,'') AS postal_address
    FROM records r
    CROSS JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(r.data)='object' THEN r.data ELSE '{}'::jsonb END)
      AS d(inn text,_dadata jsonb,actual_address text,address text,postal_address text)
    CROSS JOIN LATERAL (SELECT d._dadata#>'{suggestion,data,address,data}' AS addr) a
    WHERE r.id=ANY($1::bigint[]) AND r.deleted_at IS NULL ${scope}
    ORDER BY r.id`, params)).rows;
  const parties: WorkflowHomeParty[] = [];
  for (const row of rows) {
    const rules = await rulesOf(Number(row.object_type_id));
    const dadata = visible(rules, '_dadata');
    const address = [['actual_address', row.actual_address], ['address', row.address], ['postal_address', row.postal_address]]
      .find(([key, value]) => value && visible(rules, key))?.[1] ?? null;
    const place = partyPlace({ dadataCity: dadata ? row.dadata_city : null, dadataSettlement: dadata ? row.dadata_settlement : null,
      dadataRegion: dadata ? row.dadata_region : null, address });
    const geo = dadata ? partyGeo(row.geo_lat, row.geo_lon) : null;
    parties.push({ id: Number(row.id), title: row.title, inn: visible(rules, 'inn') ? row.inn ?? null : null, ...place,
      lat: geo?.lat ?? null, lon: geo?.lon ?? null });
  }
  return parties;
}
