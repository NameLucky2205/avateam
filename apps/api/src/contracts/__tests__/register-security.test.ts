import express from 'express';
import { type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type RuleLoader = (objectTypeId: number) => Promise<Map<string, { canView: boolean; canEdit: boolean }>>;

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  can: vi.fn(async () => true),
  fieldRuleCache: vi.fn((_role?: string): RuleLoader => async () => new Map()),
  hasPermissionRole: vi.fn(() => false),
  recordReadScopeSql: vi.fn((viewer: { userId: number; role: string }, params: unknown[]) => {
    params.push(viewer.userId);
    return `AND r.author_id = $${params.length}`;
  }),
  withRecordActor: vi.fn(async (_actorId: number, fn: () => Promise<unknown>) => fn()),
}));

vi.mock('../../db.js', () => ({ pool: { query: mocks.query }, tx: vi.fn() }));
vi.mock('../../metamodel.js', () => ({ accountId: vi.fn(async () => 1) }));
vi.mock('../../permission-context.js', () => ({ hasPermissionRole: mocks.hasPermissionRole }));
vi.mock('../../permissions.js', () => ({ can: mocks.can, fieldRuleCache: mocks.fieldRuleCache }));
vi.mock('../../records.js', () => ({ updateRecord: vi.fn() }));
vi.mock('../../records/scope.js', () => ({
  recordReadScopeSql: mocks.recordReadScopeSql,
  withRecordActor: mocks.withRecordActor,
}));

import { listRegister } from '../register.js';
import { listContracts } from '../list.js';
import { contractsRouter } from '../routes.js';
import { contractTools } from '../../mcp/contract-tools.js';

const member = { userId: 42, role: 'member' as const, isStaff: true };

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: member.userId, accountId: 1, role: member.role, login: 'member', isStaff: true } as never;
  next();
});
app.use('/api', contractsRouter);

let server: Server;
let baseUrl = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

afterAll(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.can.mockResolvedValue(true);
  mocks.fieldRuleCache.mockImplementation(() => async () => new Map());
  mocks.hasPermissionRole.mockReturnValue(false);
});

function mockHiddenCounterpartyQueries() {
  mocks.query
    // counterparty object_type id
    .mockResolvedValueOnce({ rows: [{ id: 2 }] })
    // count(*)
    .mockResolvedValueOnce({ rows: [{ n: '1' }] })
    // rows: p.id = null, visiblePartyTitle = null, visiblePartyInn = null
    .mockResolvedValueOnce({
      rows: [{
        id: 10,
        kind: 'partner',
        number: '01/12-26/РФ',
        docDate: '2026-12-20',
        recordId: 500,
        historical: false,
        createdAt: '2026-12-20T00:00:00.000Z',
        hasCard: true,
        title: 'Партнёрский договор № 01/12-26/РФ',
        partyId: null,
        visiblePartyTitle: null,
        visiblePartyInn: null,
        statusKey: 'draft',
        statusName: 'Черновик',
        statusColor: null,
        templateId: null,
        templateVersionId: null,
        templateVersion: null,
        templateSha256: null,
        edition: null,
        documentSha256: null,
        generatedAt: null,
        templateHistory: [],
        attachmentId: null,
      }],
    })
    // dealsOf
    .mockResolvedValueOnce({ rows: [] })
    // contractStatuses
    .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] });
}

describe('реестр договоров: изоляция недоступного контрагента (#557)', () => {
  it('SQL listRegister применяет recordReadScopeSql к соединению с контрагентом и ищет только по видимым данным', async () => {
    mockHiddenCounterpartyQueries();

    const page = await listRegister({ q: 'Скрытый', limit: 50, offset: 0 }, member);

    expect(mocks.withRecordActor).toHaveBeenCalledWith(42, expect.any(Function));
    expect(mocks.recordReadScopeSql).toHaveBeenCalledTimes(3); // договор + контрагент + сделки

    const countSql = String(mocks.query.mock.calls[1]![0]);
    const selectSql = String(mocks.query.mock.calls[2]![0]);
    // LEFT JOIN records p обязан включать проверку видимости через EXISTS + recordReadScopeSql.
    expect(countSql).toContain('LEFT JOIN records p ON p.id = r.counterparty_id AND p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM records r WHERE r.id = p.id AND r.deleted_at IS NULL');
    // Поиск q не обращается к сырому p.title / g.party_title без CASE-проверки прав.
    expect(countSql).not.toContain("COALESCE(p.title, g.party_title, '')");
    expect(countSql).toContain('WHEN p.id IS NOT NULL THEN p.title');
    expect(selectSql).toContain('AS "visiblePartyTitle"');
    expect(selectSql).toContain('AS "visiblePartyInn"');
    // Сырые колонки g.party_title / g.party_inn не выбираются из БД.
    expect(selectSql).not.toContain('AS "partyTitle"');
    expect(selectSql).not.toContain('AS "partyInn"');

    // Недоступный контрагент не раскрывает ни id, ни актуальное, ни историческое название, ни ИНН.
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]!.party).toEqual({ id: null, title: null, inn: null });
  });

  it('HTTP GET /api/contracts и MCP contract_list одинаково маскируют недоступного контрагента', async () => {
    mockHiddenCounterpartyQueries();
    const httpRes = await fetch(`${baseUrl}/api/contracts?q=01/12-26`);
    expect(httpRes.status).toBe(200);
    const httpPage = await httpRes.json() as { rows: Array<{ party: unknown }> };
    expect(httpPage.rows[0]!.party).toEqual({ id: null, title: null, inn: null });

    mockHiddenCounterpartyQueries();
    const mcpList = contractTools.find((tool) => tool.name === 'contract_list')!;
    const mcpPage = await mcpList.handler({ q: '01/12-26' }, member) as Awaited<ReturnType<typeof listContracts>>;
    expect(mcpPage.rows[0]!.party).toEqual({ id: null, title: null, inn: null });
  });

  it('can_view = false на поле counterparty.inn скрывает ИНН в выдаче и исключает ИНН из поиска q', async () => {
    const loadRules = vi.fn<RuleLoader>(async () => new Map([['inn', { canView: false, canEdit: false }]]));
    mocks.fieldRuleCache.mockReturnValue(loadRules);

    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 2 }] }) // counterparty object_type id
      .mockResolvedValueOnce({ rows: [{ n: '1' }] }) // count(*)
      .mockResolvedValueOnce({
        rows: [{
          id: 11,
          kind: 'partner',
          number: '02/12-26/РФ',
          docDate: '2026-12-21',
          recordId: 501,
          historical: false,
          createdAt: '2026-12-21T00:00:00.000Z',
          hasCard: true,
          title: 'Партнёрский договор № 02/12-26/РФ',
          partyId: 77,
          visiblePartyTitle: 'ООО «Видимый Контрагент»',
          visiblePartyInn: null,
          statusKey: 'draft',
          statusName: 'Черновик',
          statusColor: null,
          templateId: null,
          templateVersionId: null,
          templateVersion: null,
          templateSha256: null,
          edition: null,
          documentSha256: null,
          generatedAt: null,
          templateHistory: [],
          attachmentId: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [] }) // dealsOf
      .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] }); // contractStatuses

    const page = await listRegister({ limit: 50, offset: 0 }, member);

    expect(mocks.fieldRuleCache).toHaveBeenCalledWith('member');
    expect(loadRules).toHaveBeenCalledWith(2);
    const selectSql = String(mocks.query.mock.calls[2]![0]);
    expect(selectSql).toContain('(NULL::text) AS "visiblePartyInn"');
    expect(selectSql).not.toContain("p.data->>'inn'");
    expect(selectSql).not.toContain('g.party_inn');
    expect(page.rows[0]!.party).toEqual({ id: 77, title: 'ООО «Видимый Контрагент»', inn: null });

    // Поиск по ИНН через q не включает предикат по ИНН и возвращает 0 строк.
    vi.clearAllMocks();
    mocks.fieldRuleCache.mockReturnValue(loadRules);
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 2 }] })
      .mockResolvedValueOnce({ rows: [{ n: '0' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] });

    const searchPage = await listRegister({ q: '7707083893', limit: 50, offset: 0 }, member);
    const searchCountSql = String(mocks.query.mock.calls[1]![0]);
    const searchSelectSql = String(mocks.query.mock.calls[2]![0]);
    expect(searchCountSql).not.toContain("p.data->>'inn'");
    expect(searchCountSql).not.toContain('g.party_inn');
    expect(searchSelectSql).not.toContain("p.data->>'inn'");
    expect(searchSelectSql).not.toContain('g.party_inn');
    expect(searchPage.total).toBe(0);
    expect(searchPage.rows).toEqual([]);
  });

  it('отсутствие типа объекта counterparty в object_types обрабатывается безопасно', async () => {
    const loadRules = vi.fn<RuleLoader>(async () => new Map());
    mocks.fieldRuleCache.mockReturnValue(loadRules);
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // counterparty отсутствует
      .mockResolvedValueOnce({ rows: [{ n: '0' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] });

    const page = await listRegister({ limit: 50, offset: 0 }, member);
    expect(loadRules).not.toHaveBeenCalled();
    expect(page.total).toBe(0);
    expect(String(mocks.query.mock.calls[2]![0])).toContain("p.data->>'inn'");
  });

  it('администратор с кастомной ролью (hasPermissionRole = true) не видит осиротевшие строки реестра', async () => {
    const admin = { userId: 10, role: 'admin' as const, isStaff: true };
    const owner = { userId: 1, role: 'owner' as const, isStaff: true };

    // 1. Ограниченный кастомной ролью admin: seesOrphans = false, статуса no_card нет.
    mocks.hasPermissionRole.mockReturnValue(true);
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 2 }] })
      .mockResolvedValueOnce({ rows: [{ n: '0' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] });

    const restrictedAdminPage = await listRegister({ limit: 50, offset: 0 }, admin);
    const restrictedSql = String(mocks.query.mock.calls[1]![0]);
    expect(restrictedSql).toContain('OR (false AND NOT g.historical AND (r.id IS NULL OR r.deleted_at IS NOT NULL))');
    expect(restrictedAdminPage.statuses.some((s) => s.key === 'no_card')).toBe(false);

    // 2. Обычный admin без кастомной роли: seesOrphans = true, статус no_card есть.
    vi.clearAllMocks();
    mocks.fieldRuleCache.mockImplementation(() => async () => new Map());
    mocks.hasPermissionRole.mockReturnValue(false);
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 2 }] })
      .mockResolvedValueOnce({ rows: [{ n: '0' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] });

    const plainAdminPage = await listRegister({ limit: 50, offset: 0 }, admin);
    const plainAdminSql = String(mocks.query.mock.calls[1]![0]);
    expect(plainAdminSql).toContain('OR (true AND NOT g.historical AND (r.id IS NULL OR r.deleted_at IS NOT NULL))');
    expect(plainAdminPage.statuses.some((s) => s.key === 'no_card')).toBe(true);

    // 3. Владелец (owner): всегда видит осиротевшие строки.
    vi.clearAllMocks();
    mocks.fieldRuleCache.mockImplementation(() => async () => new Map());
    mocks.hasPermissionRole.mockReturnValue(true);
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 2 }] })
      .mockResolvedValueOnce({ rows: [{ n: '0' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ key: 'draft', name: 'Черновик' }] });

    const ownerPage = await listRegister({ limit: 50, offset: 0 }, owner);
    const ownerSql = String(mocks.query.mock.calls[1]![0]);
    expect(ownerSql).toContain('OR (true AND NOT g.historical AND (r.id IS NULL OR r.deleted_at IS NOT NULL))');
    expect(ownerPage.statuses.some((s) => s.key === 'no_card')).toBe(true);
  });
});
