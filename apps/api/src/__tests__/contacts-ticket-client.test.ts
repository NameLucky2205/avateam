import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  readScopeOf: vi.fn(async () => undefined),
  recordReadScopeSql: vi.fn(() => ' AND r.author_id = 7'),
  contactMail: vi.fn(async () => []),
  linksOf: vi.fn(async () => new Map()),
  hiddenFieldKeys: vi.fn(async () => new Set<string>()),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: mocks.readScopeOf }));
vi.mock('../records.js', () => ({ recordReadScopeSql: mocks.recordReadScopeSql }));
vi.mock('../crm/team-mail.js', () => ({ contactMail: mocks.contactMail }));
vi.mock('../crm/communication-links.js', () => ({ linksOf: mocks.linksOf }));
vi.mock('../permissions.js', () => ({ hiddenFieldKeys: mocks.hiddenFieldKeys }));

import { contactGraph, getContactDealsSum, getContactHistory } from '../contacts.js';

const viewer = { userId: 7, role: 'member' as const, isStaff: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.recordReadScopeSql.mockReturnValue(' AND r.author_id = 7');
  mocks.contactMail.mockResolvedValue([]);
  mocks.linksOf.mockResolvedValue(new Map());
  mocks.hiddenFieldKeys.mockResolvedValue(new Set());
});

describe('#472: обращения с records.contact_id попадают в «Историю» и «Структуру» контакта', () => {
  it('getContactHistory включает r.contact_id = $1 и применяет область видимости viewer для записей и действий', async () => {
    const ticketRow = {
      id: 501,
      title: 'Обращение по доставке',
      objectTypeKey: 'ticket',
      statusName: 'Новое',
      createdAt: '2026-12-20T10:00:00.000Z',
      dueAt: null,
    };
    const msgRow = {
      id: 901,
      recordId: 501,
      recordTitle: 'Обращение по доставке',
      type: 'message',
      text: 'Здравствуйте, уточните статус заказа',
      channel: 'telegram',
      direction: 'in',
      createdAt: '2026-12-20T10:05:00.000Z',
      userId: null,
      userName: null,
      payload: null,
    };

    mocks.query
      .mockResolvedValueOnce({ rows: [ticketRow] })
      .mockResolvedValueOnce({ rows: [msgRow] });

    const history = await getContactHistory(42, viewer);

    expect(mocks.query).toHaveBeenCalledTimes(2);
    const [recordsSql, recordsParams] = mocks.query.mock.calls[0] as [string, unknown[]];
    const [actionsSql, actionsParams] = mocks.query.mock.calls[1] as [string, unknown[]];

    for (const sql of [recordsSql, actionsSql]) {
      expect(sql).toContain('UNION SELECT r.id FROM records r WHERE r.counterparty_id = $1 AND r.deleted_at IS NULL');
      expect(sql).toContain('UNION SELECT r.id FROM records r WHERE r.contact_id = $1 AND r.deleted_at IS NULL');
      expect(sql).toContain('AND r.author_id = 7');
    }
    expect(actionsSql).toContain('a.is_deleted = false');
    expect(recordsParams[0]).toBe(42);
    expect(actionsParams[0]).toBe(42);

    expect(history.records).toHaveLength(1);
    expect(history.records[0]).toMatchObject({ id: 501, objectTypeKey: 'ticket' });
    expect(history.actions).toHaveLength(1);
    expect(history.actions[0]).toMatchObject({ id: 901, recordId: 501, channel: 'telegram' });
    expect(history.items.map((item) => `${item.kind}:${item.id}`)).toEqual(['action:901', 'record:501']);
  });

  it('getContactDealsSum учитывает r.contact_id = $1 наряду с counterparty_id и record_links', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ count: 2, sum: '150000' }] });

    const result = await getContactDealsSum(42, viewer);

    expect(result).toEqual({ count: 2, sum: 150000 });
    const [sql] = mocks.query.mock.calls[0] as [string];
    expect(sql).toContain('SELECT r.id FROM records r WHERE r.contact_id = $1');
    expect(sql).toContain('AND r.author_id = 7');
  });

  it('contactGraph на карточке контакта включает обращения с contact_id = $1 с соблюдением прав видимости', async () => {
    const contactNode = { id: 42, title: 'Иван Петров', objectTypeKey: 'contact', statusName: null, parentId: null };
    const ticketNode = { id: 501, title: 'Обращение #501', objectTypeKey: 'ticket', statusName: 'В работе', parentId: null };

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE r.id=$1')) return { rows: [contactNode] };
      if (sql.includes('t.contact_id = $1')) return { rows: [ticketNode] };
      return { rows: [] };
    });

    const graph = await contactGraph(42, viewer);

    const refCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('t.contact_id = $1'));
    expect(refCall).toBeDefined();
    expect(String(refCall![0])).toContain('SELECT c.id FROM records c WHERE c.counterparty_id = $1');
    expect(String(refCall![0])).toContain('UNION SELECT t.id FROM records t WHERE t.contact_id = $1');
    expect(String(refCall![0])).toContain('AND r.id <> $1 AND r.deleted_at IS NULL');
    expect(String(refCall![0])).toContain('AND r.author_id = 7');

    expect(graph.nodes).toContainEqual({
      id: 501,
      title: 'Обращение #501',
      objectTypeKey: 'ticket',
      statusName: 'В работе',
      kind: 'linked',
    });
    expect(graph.edges).toContainEqual({ from: 42, to: 501, kind: 'counterparty' });
  });

  it('contactGraph на карточке обращения показывает его клиента (contact_id) как родителя без дублирования с контрагентом', async () => {
    const ticketNode = { id: 501, title: 'Обращение #501', objectTypeKey: 'ticket', statusName: 'В работе', parentId: null };
    const orgNode = { id: 10, title: 'ООО Ромашка', objectTypeKey: 'counterparty', statusName: null, parentId: null };
    const personNode = { id: 42, title: 'Иван Петров', objectTypeKey: 'contact', statusName: null, parentId: null };

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE r.id=$1')) return { rows: [ticketNode] };
      if (sql.includes('SELECT counterparty_id FROM records')) return { rows: [orgNode] };
      if (sql.includes('SELECT contact_id FROM records')) return { rows: [personNode] };
      return { rows: [] };
    });

    const graph = await contactGraph(501, viewer);

    expect(graph.nodes).toContainEqual({ id: 10, title: 'ООО Ромашка', objectTypeKey: 'counterparty', statusName: null, kind: 'parent' });
    expect(graph.nodes).toContainEqual({ id: 42, title: 'Иван Петров', objectTypeKey: 'contact', statusName: null, kind: 'parent' });
    expect(graph.edges).toContainEqual({ from: 10, to: 501, kind: 'counterparty' });
    expect(graph.edges).toContainEqual({ from: 42, to: 501, kind: 'counterparty' });
  });

  it('contactGraph не дублирует узел и ребро, если contact_id совпадает с counterparty_id', async () => {
    const ticketNode = { id: 501, title: 'Обращение #501', objectTypeKey: 'ticket', statusName: 'В работе', parentId: null };
    const sameNode = { id: 42, title: 'Иван Петров', objectTypeKey: 'contact', statusName: null, parentId: null };

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('WHERE r.id=$1')) return { rows: [ticketNode] };
      if (sql.includes('SELECT counterparty_id FROM records')) return { rows: [sameNode] };
      if (sql.includes('SELECT contact_id FROM records')) return { rows: [sameNode] };
      return { rows: [] };
    });

    const graph = await contactGraph(501, viewer);

    expect(graph.nodes.filter((n) => n.id === 42)).toHaveLength(1);
    expect(graph.edges.filter((e) => e.from === 42 && e.to === 501)).toHaveLength(1);
  });
});
