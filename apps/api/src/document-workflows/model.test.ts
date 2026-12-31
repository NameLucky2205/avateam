import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

/**
 * Окно сделки без базы: запросы отвечают по своему тексту, как маленькая база.
 * Счета клиента и его контакты отдаются, только если в запрос пришёл контрагент
 * ($2) — так же отвечает настоящий SQL (`$2::bigint IS NOT NULL AND
 * counterparty_id=$2`, `r.counterparty_id=$2`).
 */
type Rules = Map<string, { canView: boolean; canEdit: boolean }>;
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getRecord: vi.fn(),
  rules: new Map() as Rules,
  withRecordActor: vi.fn((_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn()),
}));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({
  getRecord: mocks.getRecord, isRecordAuditor: async () => false, setStatusInTransaction: vi.fn(),
  recordReadScopeSql: (viewer: Viewer, params: unknown[]) => {
    params.push(viewer.userId);
    return `AND r.author_id IS DISTINCT FROM $${params.length}`;
  },
}));
vi.mock('../records/scope.js', () => ({ withRecordActor: mocks.withRecordActor }));
vi.mock('../permissions.js', () => ({ can: async () => true, fieldRuleCache: () => async () => mocks.rules }));
import { caseDetail, paymentLinesOf } from './model.js';

const admin: Viewer = { userId: 81, role: 'admin', isStaff: true };
const member: Viewer = { userId: 82, role: 'member', isStaff: true };
const CONTACT_TYPE = 5;
const CONTACTS = [
  { id: 11, title: 'Анна', data: { email: 'anna@example.com', phone: '+7 900 000-00-01' } },
  { id: 12, title: 'Павел', data: { email: 'pavel@example.com' } },
  { id: 13, title: 'Ольга', data: { phone: 123 } },
];

function invoice(id: number, patch: Record<string, unknown> = {}) {
  return { id, account_id: 1, record_id: 7 as number | null, provider: 'onec', source_key: 's', number: String(id), external_id: `inv-${id}`, external_contract_id: 'c1',
    issued_at: '2026-09-01', due_at: '2026-10-01', amount: '100.00', paid_amount: '0', currency: 'RUB', state: 'posted',
    synced_at: '2026-10-10T00:00:00Z', match: 'contract', ...patch };
}

interface PaymentFixture {
  id: number; number: string; paid_at: string | null; amount: string | null; currency: string | null;
  invoice_number: string | null; invoice_id: number | null; invoice_owner_id: number | null;
}

interface World {
  termsAmount: string | null; caseData: Record<string, unknown>; partyVisible: boolean; templates: number;
  invoices: Array<ReturnType<typeof invoice>>; receipts: Array<Record<string, unknown>>;
  paymentLines: PaymentFixture[];
  /** Карточки договоров, которых зритель не видит. */
  hiddenCases: number[];
  /** Договоры ERP, связанные с карточкой 7 (parent_id или record_links). */
  relatedContracts: number[];
  /** Вид карточки 7. */
  kind: 'deal' | 'contract';
  /** Договоры в нерабочем этапе («Завершён»). */
  closed: number[];
}
let world: World;

/**
 * Счета клиента: только при видимом контрагенте ($2) и только по видимым
 * договорам — если запрос это условие ставит (отбор видимых карточек seen).
 */
function invoiceRows(sql: string, params: unknown[]) {
  const checksCase = sql.includes('seen AS (SELECT r.id FROM records r');
  // Свои счета — те, чья карточка среди переданных ($1: одна или список), как `record_id = ANY($1)`.
  const own = (Array.isArray(params[0]) ? params[0] : [params[0]]).map(Number);
  return world.invoices.filter(item => item.match === 'contract' ? own.includes(Number(item.record_id))
    : params[1] != null && !(checksCase && world.hiddenCases.includes(Number(item.record_id))));
}

/** Поля, скрытые правилом, getRecord не отдаёт — так же, как filterRecordFieldsForViewer. */
const visibleData = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([key]) => mocks.rules.get(key)?.canView !== false));

function getRecord(id: number) {
  if (id === 7) {
    return { id: 7, objectTypeKey: world.kind, objectTypeId: 2, title: 'Поставка', counterpartyId: 3, statusId: null, statusKey: null,
      statusName: null, statusColor: null, assignees: [], dueAt: null, updatedAt: '2026-10-01T00:00:00Z', data: world.caseData, actions: [] };
  }
  if (id === 3) return world.partyVisible ? { id: 3, objectTypeKey: 'counterparty', title: 'ООО «Север»', data: {}, updatedAt: '2026-10-01T00:00:00Z' } : null;
  const contact = CONTACTS.find(item => item.id === id);
  return contact ? { ...contact, objectTypeKey: 'contact', objectTypeId: CONTACT_TYPE, counterpartyId: 3, data: visibleData(contact.data) } : null;
}

function relatedRows(params: unknown[]) {
  const contracts = world.relatedContracts.map(id => ({ id, title: `Договор ${id}`, key: 'contract', object_type_id: 3, email: null, phone: null }));
  if (params[1] == null) return contracts;
  return [...CONTACTS.map(({ id, title, data }) => ({ id, title, key: 'contact', object_type_id: CONTACT_TYPE,
    email: typeof data.email === 'string' ? data.email : null, phone: typeof data.phone === 'string' ? data.phone : null })), ...contracts];
}

/** Поступления по договорам — только по запрошенным парам (источник, договор), как отобрал бы SQL. */
function receiptsFor(list: Array<Record<string, unknown>>, params: unknown[]) {
  const [sources, contracts] = params as [string[], string[]];
  const asked = new Set(sources.map((source, i) => `${source}:${contracts[i]}`));
  return list.filter(row => asked.has(`${row.source_key}:${row.contract_id}`)).map(row => ({ account_id: 1, provider: 'onec', ...row }));
}

function paymentLineRows(sql: string) {
  const checksSeen = sql.includes('seen AS (SELECT r.id FROM records r') && sql.includes('deleted_at IS NULL');
  return world.paymentLines.map(line => {
    const visible = !checksSeen
      ? true
      : line.invoice_owner_id != null && !world.hiddenCases.includes(line.invoice_owner_id);
    return {
      id: line.id,
      number: line.number,
      paid_at: line.paid_at,
      amount: line.amount,
      currency: line.currency,
      invoice_number: visible ? line.invoice_number : null,
      invoice_id: visible ? line.invoice_id : null,
    };
  });
}

function fakeQuery(sql: string, params: unknown[] = []) {
  const rows = (list: unknown[]) => ({ rows: list, rowCount: list.length });
  if (sql.includes('status_set_id')) return rows([]);
  if (sql.includes('FROM statuses WHERE id')) return rows([{ active: true }]);
  if (sql.includes('FROM document_templates')) return rows([{ count: world.templates }]);
  if (sql.includes('FROM document_workflow_cases')) return rows([{ revision: 1, amount: world.termsAmount, currency: 'RUB', contact_id: null, notes: '', payment_terms: '' }]);
  if (sql.includes('UNION ALL')) return rows(invoiceRows(sql, params));
  if (sql.includes('COLLATE "C" AS source_key')) return rows(receiptsFor(world.receipts, params));
  if (sql.includes('invoice_owner_id')) return rows(paymentLineRows(sql));
  if (sql.includes('record_links')) return rows(relatedRows(params));
  if (sql.includes('COALESCE(SUM(amount),0)')) return rows([]);
  if (sql.includes('s.active=false')) return rows(world.closed.filter(id => (params[0] as number[]).map(Number).includes(id)).map(id => ({ id })));
  return rows([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rules = new Map();
  world = { termsAmount: '200000.00', caseData: {}, partyVisible: true, templates: 1, invoices: [], receipts: [], paymentLines: [], hiddenCases: [],
    relatedContracts: [], kind: 'deal', closed: [] };
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => fakeQuery(sql, params));
  mocks.getRecord.mockImplementation(async (id: number) => getRecord(id));
  mocks.withRecordActor.mockImplementation((_actorId, fn) => fn());
});

describe('окно сделки: план суммы', () => {
  it('без суммы в условиях план берётся из поля «Сумма» карточки — как во входном экране', async () => {
    world.termsAmount = null;
    world.caseData = { amount: 500_000 };
    expect((await caseDetail(7, admin)).record.amount).toBe(500_000);
  });

  it('сумма из условий главнее поля карточки', async () => {
    world.caseData = { amount: 500_000 };
    expect((await caseDetail(7, admin)).record.amount).toBe(200_000);
  });
});

describe('окно сделки: черновик счёта 1С', () => {
  it('не входит в выставленное и не забирает на себя поступления по договору', async () => {
    world.invoices = [invoice(1), invoice(2, { state: 'draft', amount: '50.00', due_at: '2026-09-15' })];
    world.receipts = [{ source_key: 's', contract_id: 'c1', total: '120.00', linked: '0', currencies: ['RUB'] }];
    const detail = await caseDetail(7, admin);
    expect(detail.record.invoicedAmount).toBe(100);
    expect(detail.invoices.find(item => item.id === 1)?.paidAmount).toBe(100);
    expect(detail.invoices.find(item => item.id === 2)?.paidAmount).toBe(0);
  });
});

it('вычитает оплату своего архивного счёта из аванса, но не показывает его в окне сделки', async () => {
  world.invoices = [invoice(1, { archived_at: '2026-10-10', paid_amount: '40.00' }), invoice(2, { paid_amount: '100.00' }),
    invoice(3, { match: 'client', record_id: 99, archived_at: '2026-10-10', paid_amount: '12.00' })];
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => sql.includes('COALESCE(SUM(amount),0)')
    ? { rows: [{ record_id: 7, total: '155.00', count: 3, currencies: ['RUB'] }] } : fakeQuery(sql, params));
  const detail = await caseDetail(7, admin);
  expect(detail.invoices.map(row => row.id)).toEqual([2]);
  expect(detail.record).toMatchObject({ invoicedAmount: 100, paidAmount: 100, unallocatedAmount: 15 });
});

it('не показывает оплату счёта без привязки свободным авансом в карточке сделки', async () => {
  world.relatedContracts = [21];
  world.invoices = [invoice(2, { record_id: 21, paid_amount: '30.15' })];
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => sql.includes('COALESCE(SUM(amount),0)')
    ? { rows: [{ record_id: 21, total: '130.15', count: 1, currencies: ['RUB'], other_owners: [null] }] } : fakeQuery(sql, params));
  const detail = await caseDetail(7, admin);
  expect(detail.invoices.map(row => row.id)).toEqual([2]);
  expect(detail.record).toMatchObject({ invoicedAmount: 100, paidAmount: 30.15, unallocatedAmount: null });
});

describe('окно сделки: контрагент, которого зритель не видит', () => {
  it('не проступает ни счетами по другим договорам, ни контактами', async () => {
    world.partyVisible = false;
    world.invoices = [invoice(1), invoice(5, { match: 'client', external_contract_id: 'c9', record_id: null })];
    const detail = await caseDetail(7, admin);
    expect(detail.party).toBeNull();
    expect(detail.invoices.map(item => [item.id, item.match])).toEqual([[1, 'contract']]);
    expect(detail.contacts).toEqual([]);
  });

  it('видимый контрагент показывает и счета по другим договорам', async () => {
    world.invoices = [invoice(1), invoice(5, { match: 'client', external_contract_id: 'c9', record_id: null })];
    expect((await caseDetail(7, admin)).invoices.map(item => item.match)).toEqual(['contract', 'client']);
  });

  it('счёт чужого договора, которого зритель не видит, не раскрывает ни номера, ни суммы', async () => {
    world.hiddenCases = [99];
    world.invoices = [invoice(1), invoice(5, { match: 'client', record_id: 99 }), invoice(6, { match: 'client', record_id: null })];
    expect((await caseDetail(7, member)).invoices.map(item => item.id)).toEqual([1, 6]);
  });
});

describe('окно сделки: контакты клиента', () => {
  it('грузятся одним запросом, а не отдельной карточкой на каждого', async () => {
    const detail = await caseDetail(7, admin);
    expect(detail.contacts).toEqual([
      { id: 11, title: 'Анна', email: 'anna@example.com', phone: '+7 900 000-00-01' },
      { id: 12, title: 'Павел', email: 'pavel@example.com', phone: null },
      { id: 13, title: 'Ольга', email: null, phone: null },
    ]);
    expect(mocks.getRecord.mock.calls.map(([id]) => id).sort()).toEqual([3, 7]);
  });

  it('почта, скрытая от роли правилом поля, наружу не уходит', async () => {
    mocks.rules = new Map([['email', { canView: false, canEdit: false }]]);
    const detail = await caseDetail(7, member);
    expect(detail.contacts.map(item => item.email)).toEqual([null, null, null]);
    expect(detail.contacts[0]?.phone).toBe('+7 900 000-00-01');
  });
});

describe('окно сделки: шаблоны документов', () => {
  it('сообщает, сколько действующих шаблонов подходит карточке и вправе ли зритель их править', async () => {
    world.templates = 0;
    expect((await caseDetail(7, admin)).capabilities).toMatchObject({ templates: 0, canEditTemplates: true });
    world.templates = 2;
    expect((await caseDetail(7, member)).capabilities).toMatchObject({ templates: 2, canEditTemplates: false });
  });
});

describe('окно сделки: деньги связанных договоров', () => {
  it('сделка видит счета договоров ERP, связанных с ней, — и считает их в выставленное', async () => {
    world.relatedContracts = [21];
    world.invoices = [invoice(1), invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    const detail = await caseDetail(7, admin);
    expect(detail.invoices.map(item => [item.id, item.match, item.caseId])).toEqual([[1, 'contract', 7], [2, 'contract', 21]]);
    expect(detail.record.invoicedAmount).toBe(200);
  });

  it('договор, связанный дважды (дочерний и ссылкой), не удваивает деньги', async () => {
    world.relatedContracts = [21, 21];
    world.invoices = [invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    const detail = await caseDetail(7, admin);
    expect(detail.invoices.map(item => item.id)).toEqual([2]);
    expect(detail.record.invoicedAmount).toBe(100);
    const sums = (mocks.query.mock.calls as Array<[string, unknown[]]>).filter(([sql]) => sql.includes('COALESCE(SUM(amount),0)'));
    expect(sums.every(([, params]) => JSON.stringify(params[0]) === JSON.stringify([7, 21]))).toBe(true);
  });

  // Жучки №110, №144: окно сделки и список должны одинаково знать, что договор закрыт.
  it('счёт закрытого связанного договора помечен ownerClosed', async () => {
    world.relatedContracts = [21];
    world.closed = [21];
    world.invoices = [invoice(1), invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    expect((await caseDetail(7, admin)).invoices.map(item => [item.id, item.ownerClosed])).toEqual([[1, false], [2, true]]);
  });

  it('договор деньги связанных с ним договоров себе не забирает', async () => {
    world.kind = 'contract';
    world.relatedContracts = [21];
    world.invoices = [invoice(1), invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    expect((await caseDetail(7, admin)).invoices.map(item => item.id)).toEqual([1]);
  });
});

describe('#565 · поступления не раскрывают номер и id счёта недоступного договора', () => {
  it('скрывает invoiceNumber и invoiceId для недоступного договора и бесхозного счёта, сохраняя саму строку поступления', async () => {
    world.hiddenCases = [99, 444];
    world.paymentLines = [
      { id: 1, number: 'ПП-1', paid_at: '2026-10-10', amount: '5000.00', currency: 'RUB', invoice_number: 'СЧ-7', invoice_id: 701, invoice_owner_id: 7 },
      { id: 2, number: 'ПП-2', paid_at: '2026-10-09', amount: '3000.00', currency: 'RUB', invoice_number: 'СЕКРЕТ-99', invoice_id: 999, invoice_owner_id: 99 },
      { id: 3, number: 'ПП-3', paid_at: '2026-10-08', amount: '1500.00', currency: 'RUB', invoice_number: 'СЧ-КЛ', invoice_id: 301, invoice_owner_id: 3 },
      { id: 4, number: 'ПП-4', paid_at: '2026-10-07', amount: '1000.00', currency: 'RUB', invoice_number: 'ЧУЖОЙ-КЛ', invoice_id: 404, invoice_owner_id: 444 },
      { id: 5, number: 'ПП-5', paid_at: '2026-10-06', amount: '700.00', currency: 'RUB', invoice_number: 'СИРОТА', invoice_id: 505, invoice_owner_id: null },
    ];
    const detail = await caseDetail(7, member);
    expect(detail.payments).toEqual([
      { id: 1, number: 'ПП-1', paidAt: '2026-10-10', amount: 5000, currency: 'RUB', invoiceNumber: 'СЧ-7', invoiceId: 701 },
      { id: 2, number: 'ПП-2', paidAt: '2026-10-09', amount: 3000, currency: 'RUB', invoiceNumber: null, invoiceId: null },
      { id: 3, number: 'ПП-3', paidAt: '2026-10-08', amount: 1500, currency: 'RUB', invoiceNumber: 'СЧ-КЛ', invoiceId: 301 },
      { id: 4, number: 'ПП-4', paidAt: '2026-10-07', amount: 1000, currency: 'RUB', invoiceNumber: null, invoiceId: null },
      { id: 5, number: 'ПП-5', paidAt: '2026-10-06', amount: 700, currency: 'RUB', invoiceNumber: null, invoiceId: null },
    ]);
    const paySql = (mocks.query.mock.calls as Array<[string, unknown[]]>).find(([sql]) => sql.includes('invoice_owner_id'));
    expect(paySql?.[0]).toContain('p.account_id');
    expect(paySql?.[0]).toContain('seen AS (SELECT r.id FROM records r');
    expect(paySql?.[0]).toContain('r.account_id=l.account_id');
    expect(paySql?.[0]).toContain('r.deleted_at IS NULL');
    expect(paySql?.[0]).toContain('r.author_id IS DISTINCT FROM $2');
    expect(paySql?.[1]).toEqual([[7], member.userId]);
    expect(mocks.withRecordActor).toHaveBeenCalledWith(member.userId, expect.any(Function));
  });

  it('прямой вызов paymentLinesOf выполняется в контексте withRecordActor и фильтрует seen по account_id', async () => {
    world.paymentLines = [
      { id: 10, number: 'ПП-10', paid_at: '2026-10-10', amount: '1200.00', currency: 'RUB', invoice_number: 'СЧ-10', invoice_id: 1001, invoice_owner_id: 7 },
    ];
    const lines = await paymentLinesOf([7], member);
    expect(lines).toEqual([
      { id: 10, number: 'ПП-10', paidAt: '2026-10-10', amount: 1200, currency: 'RUB', invoiceNumber: 'СЧ-10', invoiceId: 1001 },
    ]);
    expect(mocks.withRecordActor).toHaveBeenCalledWith(member.userId, expect.any(Function));
    const paySql = (mocks.query.mock.calls as Array<[string, unknown[]]>).find(([sql]) => sql.includes('invoice_owner_id'));
    expect(paySql?.[0]).toContain('p.account_id');
    expect(paySql?.[0]).toContain('r.account_id=l.account_id');
  });
});
