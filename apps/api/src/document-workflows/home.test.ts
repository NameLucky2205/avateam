import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

/**
 * Входной экран без базы: запросы отвечают по своему тексту. Счета отбираются
 * так же, как в настоящем SQL: состояния из переданного списка исключённых не
 * возвращаются.
 */
type Rules = Map<string, { canView: boolean; canEdit: boolean }>;
const mocks = vi.hoisted(() => ({ query: vi.fn(), rules: new Map() as Rules, scopes: [] as unknown[] }));
const permissionContext = vi.hoisted(() => ({ assigned: false }));
vi.mock('../permission-context.js', () => ({ hasPermissionRole: () => permissionContext.assigned,
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(), customPermissionReadSql: () => '' }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: (fn: (db: unknown) => unknown) => fn({ query: mocks.query }) }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({
  getRecord: vi.fn(), isRecordAuditor: async () => false, setStatusInTransaction: vi.fn(),
  recordReadScopeSql: (viewer: Viewer, params: unknown[], opts?: unknown) => {
    mocks.scopes.push(opts);
    params.push(viewer.userId);
    return `AND r.author_id IS DISTINCT FROM $${params.length}`;
  },
}));
vi.mock('../permissions.js', () => ({ can: async () => true, fieldRuleCache: () => async () => mocks.rules }));
import { workflowHome } from './home.js';

const viewer: Viewer = { userId: 81, role: 'admin', isStaff: true };

function daysFromNow(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function invoice(id: number, patch: Record<string, unknown> = {}) {
  return { id, account_id: 1, provider: 'onec', record_id: 7 as number | null, counterparty_id: 3, source_key: 's', external_contract_id: 'c1', number: String(id),
    issued_at: daysFromNow(-10), due_at: daysFromNow(20), amount: '100.00', paid_amount: '0', currency: 'RUB', state: 'posted', ...patch };
}

interface World {
  caseRow: Record<string, unknown>; invoices: Array<ReturnType<typeof invoice>>; receipts: Array<Record<string, unknown>>;
  /** Договоры ERP, связанные со сделками списка. */
  links: Array<{ deal_id: number; contract_id: number }>;
  /** Поступления по карточкам (record_id платежа). */
  caseReceipts: Array<Record<string, unknown>>;
  /** Договоры в нерабочем этапе («Завершён»). */
  closed: number[];
  /** Договоры 1С по ключу external_id. */
  onecContracts: Array<{ external_id: string; id: number; number: string }>;
  /** Закрытые для зрителя проекты и записи в них. */
  deniedProjects: number[];
  hidden: number[];
}
let world: World;

/** Список исключённых состояний приходит параметром-массивом — им и фильтруем, как сделал бы SQL. */
function issuedOnly(rows: Array<ReturnType<typeof invoice>>, params: unknown[]) {
  const excluded = params.find((value): value is string[] => Array.isArray(value) && value.includes('draft')) ?? [];
  return rows.filter(row => !excluded.includes(row.state));
}

/** Поступления по договорам — только по запрошенным парам (источник, договор), как отобрал бы SQL. */
function receiptsFor(list: Array<Record<string, unknown>>, params: unknown[]) {
  const [sources, contracts] = params as [string[], string[]];
  const asked = new Set(sources.map((source, i) => `${source}:${contracts[i]}`));
  return list.filter(row => asked.has(`${row.source_key}:${row.contract_id}`)).map(row => ({ account_id: 1, provider: 'onec', ...row }));
}

function fakeQuery(sql: string, params: unknown[] = []) {
  const rows = (list: unknown[]) => ({ rows: list, rowCount: list.length });
  if (sql.includes('WITH listed AS')) {
    return rows([{ id: 7, kind: 'deal', object_type_id: 2, title: 'Поставка', created_at: '2026-09-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
      counterparty_id: 3, contract_kind: null, stage: null, stage_name: null, stage_color: null, stage_active: true,
      amount: '200000.00', currency: 'RUB', planned_due_at: null, n: 1, total: 1, field_amount: null, ...world.caseRow }]);
  }
  if (sql.includes('record_links')) return rows(world.links);
  if (sql.includes("d.kind='invoice'")) {
    // Свои счета — карточек из $1, как `d.record_id=ANY($1)`; счёт без карточки — только счёт клиента.
    const own = (params[0] as number[]).map(Number);
    return rows(issuedOnly(world.invoices, params).filter(row => row.record_id == null
      ? row.counterparty_id != null || !sql.includes('d.counterparty_id IS NOT NULL AND r.id IS NOT NULL')
      : own.includes(Number(row.record_id))));
  }
  if (sql.includes('COLLATE "C" AS source_key')) return rows(receiptsFor(world.receipts, params));
  if (sql.includes('GROUP BY record_id')) return rows(world.caseReceipts);
  if (sql.includes('jsonb_to_record')) return rows([{ id: 3, title: 'ООО «Север»', object_type_id: 9, inn: '1234567890' }]);
  if (sql.includes("SELECT id FROM object_types WHERE key IN ('deal','contract')")) return rows([{ id: 2 }, { id: 3 }]);
  if (sql.includes('WITH RECURSIVE')) return rows(world.hidden.map(id => ({ id })));
  if (sql.includes('project_acl.mode')) return rows(world.deniedProjects.map(id => ({ project_id: id })));
  if (sql.includes("c.kind='contract'")) {
    const [invoiceIds, , , , contractIds] = params as [number[], number[], string[], string[], string[]];
    return rows(invoiceIds.flatMap((invoiceId, i) => world.onecContracts.filter(c => c.external_id === contractIds[i])
      .map(c => ({ invoice_id: invoiceId, id: c.id, number: c.number, issued_at: '2026-01-10', record_id: null, manual_record_id: null, manual_linked_at: null }))));
  }
  if (sql.includes('s.active=false')) return rows(world.closed.filter(id => (params[0] as number[]).map(Number).includes(id)).map(id => ({ id })));
  return rows([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rules = new Map();
  permissionContext.assigned = false;
  world = { caseRow: {}, invoices: [], receipts: [], links: [], caseReceipts: [], closed: [], onecContracts: [], deniedProjects: [], hidden: [] };
  mocks.scopes = [];
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => fakeQuery(sql, params));
});

describe('дополнительная роль и непривязанные счета', () => {
  it('не отдаёт ограниченному администратору счёт без записи ERP и клиента', async () => {
    world.invoices = [invoice(800, { record_id: null, counterparty_id: null, orphan: true, party_name: 'Закрытый клиент', party_inn: '1234567890' })];
    permissionContext.assigned = true;
    expect((await workflowHome(viewer, 'all')).invoices).toEqual([]);
    permissionContext.assigned = false;
    expect((await workflowHome(viewer, 'all')).invoices.map(item => item.id)).toContain(800);
  });
});

describe('входной экран: черновик счёта 1С', () => {
  it('не считается долгом и не попадает в список счетов', async () => {
    world.invoices = [invoice(1), invoice(2, { state: 'draft', amount: '50.00' })];
    const home = await workflowHome(viewer, 'mine');
    expect(home.cases[0]).toMatchObject({ invoiced: 100, debt: 100, invoiceCount: 1 });
    expect(home.invoices.map(item => item.id)).toEqual([1]);
  });
});

describe('входной экран: план суммы', () => {
  it('без суммы в условиях берёт поле «Сумма» карточки и помечает, откуда она', async () => {
    world.caseRow = { amount: null, field_amount: 500_000 };
    expect((await workflowHome(viewer, 'mine')).cases[0]).toMatchObject({ amount: 500_000, amountFromField: true });
  });

  it('поле, скрытое от роли правилом, в план не попадает', async () => {
    world.caseRow = { amount: null, field_amount: 500_000 };
    mocks.rules = new Map([['amount', { canView: false, canEdit: false }]]);
    expect((await workflowHome(viewer, 'mine')).cases[0]).toMatchObject({ amount: null, amountFromField: false });
  });
});

describe('входной экран: оплата по счетам', () => {
  it('строка со ссылкой на счёт чужого договора не гасит ещё и счёт своего договора', async () => {
    world.invoices = [invoice(1)];
    world.receipts = [{ source_key: 's', contract_id: 'c1', total: '100.00', linked: '100.00', currencies: [] }];
    const home = await workflowHome(viewer, 'mine');
    expect(home.cases[0]).toMatchObject({ debt: 100 });
    expect(home.invoices[0]).toMatchObject({ id: 1, paid: 0 });
  });
});

describe('входной экран: деньги связанных договоров', () => {
  // L1, аудит 16.10.2026: раньше такой счёт в список не шёл, и просрочка по нему в строке сделки терялась.
  it('сделка считает счета связанного с ней договора, и список счетов отдаёт их, даже без карточки договора', async () => {
    world.links = [{ deal_id: 7, contract_id: 21 }];
    world.invoices = [invoice(1), invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    const home = await workflowHome(viewer, 'mine');
    expect(home.cases[0]).toMatchObject({ invoiced: 200, debt: 200, invoiceCount: 2, moneyOfContracts: [21] });
    expect(home.invoices.map(item => item.id)).toEqual([1, 2]);
  });
});

/**
 * Жучки №110, №144: счёт закрытого договора — «сверить с 1С», а не просрочка.
 * Экран узнаёт это не по списку карточек (договора там может не быть: чужой
 * исполнитель, предел выдачи), а по признаку самого счёта.
 */
describe('входной экран: счёт закрытого договора', () => {
  it('помечен ownerClosed, даже если договора нет в списке карточек', async () => {
    world.links = [{ deal_id: 7, contract_id: 21 }];
    world.closed = [21];
    world.invoices = [invoice(1), invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    const home = await workflowHome(viewer, 'mine');
    expect(home.invoices.map(item => [item.id, item.ownerClosed])).toEqual([[1, false], [2, true]]);
  });
});

// M1, аудит 16.10.2026: полоса «получено» брала все поступления по договору, а панель окна — оплату счетов.
describe('входной экран: «получено» — оплата, разнесённая по счетам', () => {
  it('не показывает свободным авансом оплату счёта вне карточек сделки', async () => {
    world.links = [{ deal_id: 7, contract_id: 21 }];
    world.invoices = [invoice(2, { record_id: 21, paid_amount: '30.15' })];
    world.caseReceipts = [{ record_id: 21, total: '130.15', count: 1, currencies: ['RUB'], other_owners: [null] }];
    expect((await workflowHome(viewer, 'mine')).cases[0]).toMatchObject({ paid: 30.15, unallocated: null, debt: 69.85 });
  });

  it('поступления сверх оплаты счетов — отдельно, как аванс', async () => {
    world.invoices = [invoice(1, { paid_amount: '40.00' })];
    world.caseReceipts = [{ record_id: 7, total: '140.00', count: 2, currencies: ['RUB'] }];
    expect((await workflowHome(viewer, 'mine')).cases[0]).toMatchObject({ paid: 40, unallocated: 100, debt: 60 });
  });
});

// H3, аудит 16.10.2026: счета 1С без клиента в ERP не видел никто.
describe('входной экран: счёт без клиента в ERP', () => {
  it('приходит с ИНН и названием из выгрузки', async () => {
    world.invoices = [invoice(1), invoice(9, { record_id: null, counterparty_id: null, orphan: true, party_inn: '7700000001', party_name: 'ООО «Новый»' } as never)];
    const home = await workflowHome(viewer, 'all');
    expect(home.invoices.find(item => item.id === 9)).toMatchObject({ caseId: null, partyId: null, onecParty: { inn: '7700000001', name: 'ООО «Новый»' } });
  });

  it('без ИНН и названия в выгрузке — всё равно виден, а не пропадает молча', async () => {
    world.invoices = [invoice(9, { record_id: null, counterparty_id: null, orphan: true, party_inn: null, party_name: null } as never)];
    expect((await workflowHome(viewer, 'all')).invoices[0]).toMatchObject({ id: 9, onecParty: { inn: null, name: null } });
  });

  it('счёт клиента, которого зритель не видит, по-прежнему не показывается', async () => {
    world.invoices = [invoice(9, { record_id: null, counterparty_id: 44 } as never)];
    expect((await workflowHome(viewer, 'all')).invoices).toEqual([]);
  });
});

// GitLab #126: номер договора «120/26» не искался во входном экране — его не было в данных.
describe('входной экран: номер договора', () => {
  it('отдаётся для поиска, если роли видно поле «Номер»', async () => {
    world.caseRow = { kind: 'contract', contract_number: '120/26' };
    expect((await workflowHome(viewer, 'mine')).cases[0]?.contractNumber).toBe('120/26');
  });

  it('скрытый правами номер наружу не уходит', async () => {
    world.caseRow = { kind: 'contract', contract_number: '120/26' };
    mocks.rules = new Map([['number', { canView: false, canEdit: false }]]);
    expect((await workflowHome(viewer, 'mine')).cases[0]?.contractNumber).toBeNull();
  });
});

/**
 * Жучок №221: экран отвечал 0,8–1,0 с. Закрытые проекты — один раз на экран,
 * типы записей — по id (индекс), договор 1С — только показанным счетам.
 */
describe('входной экран: скорость без изменения выдачи', () => {
  it('скрытые закрытыми проектами записи считаются один раз и идут во все запросы записей', async () => {
    world.deniedProjects = [50];
    world.hidden = [50, 51];
    world.links = [{ deal_id: 7, contract_id: 21 }];
    world.invoices = [invoice(1)];
    await workflowHome(viewer, 'all');
    const recursive = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('WITH RECURSIVE'));
    expect(recursive).toHaveLength(1);
    // Карточки, связанные договоры, счета без договора, клиенты — все со списком.
    expect(mocks.scopes).toHaveLength(4);
    for (const scope of mocks.scopes) expect(scope).toEqual({ hiddenIds: [50, 51] });
  });

  it('сделки и договоры выбираются по id их типов', async () => {
    await workflowHome(viewer, 'mine');
    const [sql, params] = mocks.query.mock.calls.find(([text]) => String(text).includes('WITH listed AS'))!;
    expect(sql).toContain('r.object_type_id=ANY($1::bigint[])');
    expect((params as unknown[])[0]).toEqual([2, 3]);
  });

  it('договор 1С ищется только для показанных счетов и приходит в счёт как раньше', async () => {
    const old = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
    world.invoices = [
      invoice(1, { external_contract_id: 'c1' }),
      // Старый оплаченный — на экран не идёт, и договор ему не ищем.
      invoice(2, { external_contract_id: 'c2', issued_at: old, amount: '100.00', paid_amount: '100.00' }),
    ];
    world.onecContracts = [{ external_id: 'c1', id: 900, number: 'Д-1' }, { external_id: 'c2', id: 901, number: 'Д-2' }];
    const home = await workflowHome(viewer, 'mine');
    expect(home.invoices.map(item => item.id)).toEqual([1]);
    expect(home.invoices[0]!.onecContract).toMatchObject({ id: 900, number: 'Д-1', issuedAt: '2026-01-10' });
    const lookup = mocks.query.mock.calls.find(([sql]) => String(sql).includes("c.kind='contract'"))!;
    expect((lookup[1] as unknown[])[0]).toEqual([1]);
  });

  it('счёт без договора 1С — onecContract пустой, лишнего запроса нет', async () => {
    world.invoices = [invoice(1, { external_contract_id: null } as never)];
    const home = await workflowHome(viewer, 'mine');
    expect(home.invoices[0]!.onecContract).toBeNull();
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes("c.kind='contract'"))).toBe(false);
  });

  it('поступления договора запрашиваются парами (источник, договор) и раскладываются по своим счетам', async () => {
    world.links = [{ deal_id: 7, contract_id: 21 }];
    world.invoices = [invoice(1), invoice(2, { record_id: 21, external_contract_id: 'c2' })];
    world.receipts = [{ source_key: 's', contract_id: 'c2', total: '100.00', linked: '0', currencies: ['RUB'] }];
    const home = await workflowHome(viewer, 'mine');
    const [, params] = mocks.query.mock.calls.find(([sql]) => String(sql).includes('COLLATE "C" AS source_key'))!;
    expect((params as unknown[]).slice(0, 2)).toEqual([['s', 's'], ['c1', 'c2']]);
    expect(home.invoices.map(item => [item.id, item.paid])).toEqual([[1, 0], [2, 100]]);
  });
});

/**
 * Архив счетов (07.11.2026): неоплаченный счёт прошлых лет убран в архив —
 * его нет ни в списке, ни в долге и «выставлено». Но деньги договора без
 * ссылки на счёт он по-прежнему забирает первым (срок раньше): иначе они
 * уехали бы на свежий счёт и тот стал бы «оплаченным», хотя клиент за него не платил.
 */
describe('входной экран: архивный счёт', () => {
  it('оплата архивного счёта не возвращается в свободный аванс', async () => {
    world.invoices = [invoice(1, { archived: true, paid_amount: '40.00' }), invoice(2, { paid_amount: '100.00' })];
    world.caseReceipts = [{ record_id: 7, total: '155.00', count: 3, currencies: ['RUB'] }];
    expect((await workflowHome(viewer, 'mine')).cases[0]).toMatchObject({ invoiced: 100, paid: 100, unallocated: 15 });
  });

  it('платёж на архивный счёт в другой валюте не вычитает из рублёвых поступлений', async () => {
    world.links = [{ deal_id: 7, contract_id: 21 }];
    world.invoices = [invoice(1, { record_id: 21, archived: true, paid_amount: '40.00', currency: 'USD' }),
      invoice(2, { paid_amount: '20.00' })];
    world.caseReceipts = [{ record_id: 7, total: '155.00', count: 3, currencies: ['RUB'] }];
    expect((await workflowHome(viewer, 'mine')).cases[0]).toMatchObject({ invoiced: 100, paid: 20, unallocated: null });
  });

  it('скрыт из списка и денег карточки, а оплату договора на свежий счёт не перекладывает', async () => {
    world.invoices = [
      invoice(1, { issued_at: '2024-03-01', due_at: '2024-03-10', archived: true }),
      invoice(2),
    ];
    world.receipts = [{ source_key: 's', contract_id: 'c1', total: '100.00', linked: '0', currencies: [] }];
    const home = await workflowHome(viewer, 'mine');
    expect(home.invoices.map(item => item.id)).toEqual([2]);
    expect(home.invoices[0]).toMatchObject({ id: 2, paid: 0 });
    expect(home.cases[0]).toMatchObject({ invoiced: 100, debt: 100, invoiceCount: 1 });
  });

  it('без архивной пометки тот же счёт виден и забирает оплату', async () => {
    world.invoices = [invoice(1, { issued_at: '2024-03-01', due_at: '2024-03-10' }), invoice(2)];
    world.receipts = [{ source_key: 's', contract_id: 'c1', total: '100.00', linked: '0', currencies: [] }];
    const home = await workflowHome(viewer, 'mine');
    expect(home.cases[0]).toMatchObject({ invoiced: 200, debt: 100, invoiceCount: 2 });
  });
});
