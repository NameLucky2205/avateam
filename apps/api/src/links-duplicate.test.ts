// Инварианты вида связи 'duplicate' в record_links (GitLab #316).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recordLinkSchema } from '@avateam/shared';

const mocks = vi.hoisted(() => {
  const clientQuery = vi.fn();
  const poolQuery = vi.fn();
  const tx = vi.fn(async <T>(fn: (c: { query: typeof clientQuery }) => Promise<T>) => fn({ query: clientQuery }));
  const recordVisibleTo = vi.fn(async () => true);
  const isRecordAuditor = vi.fn(async () => false);
  const assertMayChangeTask = vi.fn(async () => undefined);
  const can = vi.fn(async () => true);
  const assertMayHandleTicket = vi.fn(async () => undefined);
  return { clientQuery, poolQuery, tx, recordVisibleTo, isRecordAuditor, assertMayChangeTask, can, assertMayHandleTicket };
});

vi.mock('./db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.tx,
}));
vi.mock('./records.js', () => ({
  recordVisibleTo: mocks.recordVisibleTo,
  isRecordAuditor: mocks.isRecordAuditor,
  assertMayChangeTask: mocks.assertMayChangeTask,
}));
vi.mock('./permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./permissions.js')>();
  return { ...actual, can: mocks.can };
});
vi.mock('./helpdesk/rights.js', () => ({
  assertMayHandleTicket: mocks.assertMayHandleTicket,
}));

const {
  LINK_KINDS,
  listLinks,
  addLink,
  checkDuplicateLinkInvariants,
  linkDuplicateRecord,
  resolveOriginalRecordId,
} = await import('./links.js');
const { LISTED_OPEN_SQL, NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } = await import('./record-open.js');

const VIEWER = { userId: 7, role: 'admin' as const, isStaff: true };

describe('record_links kind="duplicate" (#316)', () => {
  beforeEach(() => {
    mocks.clientQuery.mockReset();
    mocks.poolQuery.mockReset();
    mocks.tx.mockClear();
    mocks.recordVisibleTo.mockResolvedValue(true);
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.assertMayChangeTask.mockReset().mockResolvedValue(undefined);
    mocks.can.mockReset().mockResolvedValue(true);
    mocks.assertMayHandleTicket.mockReset().mockResolvedValue(undefined);
  });

  it('возвращает признак открытой связи только с учётом видимости записи и дублей', async () => {
    mocks.poolQuery.mockResolvedValue({ rows: [] });
    await listLinks(20, VIEWER);
    const [sql, args] = mocks.poolQuery.mock.calls[0]!;
    expect(sql).toContain(`${RECORD_OPEN_SQL} AS "otherOpen"`);
    expect(sql).toContain('r.deleted_at IS NULL');
    for (const [query] of mocks.poolQuery.mock.calls) {
      expect(query).toContain('project_access');
      expect(query).toContain("read_perm.role='admin'");
      expect(query).toContain('r.deleted_at IS NULL');
    }
    expect(args).toEqual([20, 7]);
    mocks.recordVisibleTo.mockResolvedValueOnce(false);
    await expect(listLinks(21, VIEWER)).rejects.toMatchObject({ status: 404 });
    expect(mocks.poolQuery).toHaveBeenCalledTimes(2);
  });

  it('LINK_KINDS и recordLinkSchema принимают вид связи duplicate', () => {
    expect(LINK_KINDS).toContain('duplicate');
    expect(recordLinkSchema.parse({ toId: 42, kind: 'duplicate' })).toEqual({ toId: 42, kind: 'duplicate' });
  });

  it('чистая проверка разрешает новую связь дубль → оригинал и идемпотентный повтор', () => {
    expect(
      checkDuplicateLinkInvariants(20, 10, {
        existingOriginalOfFrom: null,
        originalOfTarget: null,
        incomingDuplicateOfFrom: null,
      }),
    ).toEqual({ ok: true, alreadyExists: false });

    expect(
      checkDuplicateLinkInvariants(20, 10, {
        existingOriginalOfFrom: 10,
        originalOfTarget: null,
        incomingDuplicateOfFrom: null,
      }),
    ).toEqual({ ok: true, alreadyExists: true });
  });

  it('отклоняет self-link (A → A)', () => {
    const res = checkDuplicateLinkInvariants(10, 10, {
      existingOriginalOfFrom: null,
      originalOfTarget: null,
      incomingDuplicateOfFrom: null,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.error).toMatch(/саму с собой/i);
    }
  });

  it('отклоняет второго оригинала у одного дубля (максимум 1 оригинал)', () => {
    const res = checkDuplicateLinkInvariants(20, 30, {
      existingOriginalOfFrom: 10,
      originalOfTarget: null,
      incomingDuplicateOfFrom: null,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.error).toContain('#10');
      expect(res.error).toMatch(/только один оригинал/i);
    }
  });

  it('отклоняет прямой цикл (A → B при уже существующем B → A)', () => {
    const res = checkDuplicateLinkInvariants(10, 20, {
      existingOriginalOfFrom: null,
      originalOfTarget: 10,
      incomingDuplicateOfFrom: 20,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.error).toMatch(/цикл/i);
    }
  });

  it('отклоняет цепочку «дубль дубля»: цель сама является дублем (A → B → C)', () => {
    const res = checkDuplicateLinkInvariants(30, 20, {
      existingOriginalOfFrom: null,
      originalOfTarget: 10,
      incomingDuplicateOfFrom: null,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.error).toContain('#10');
      expect(res.error).toMatch(/дубль как оригинал/i);
    }
  });

  it('отклоняет цепочку «дубль дубля»: источник уже оригинал для другого дубля', () => {
    const res = checkDuplicateLinkInvariants(20, 10, {
      existingOriginalOfFrom: null,
      originalOfTarget: null,
      incomingDuplicateOfFrom: 30,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.error).toContain('#30');
      expect(res.error).toMatch(/уже является оригиналом/i);
    }
  });

  it('addLink с kind="duplicate" проверяет инварианты в транзакции и вставляет связь', async () => {
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [{ id: 10 }, { id: 20 }] }) // FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // existing duplicate links
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 20, key: 'task' }, { id: 10, key: 'task' }] }) // endpoint types
      .mockResolvedValueOnce({ rows: [{ id: 1, fromId: 20, toId: 10, kind: 'duplicate', otherId: 10, dir: 'out' }] })
      .mockResolvedValueOnce({ rows: [] });

    const links = await addLink(20, 10, 'duplicate', VIEWER);
    expect(mocks.tx).toHaveBeenCalledTimes(1);
    expect(mocks.clientQuery.mock.calls[0]?.[1]).toEqual([[10, 20]]);
    expect(links).toHaveLength(1);
    expect(links[0]?.kind).toBe('duplicate');
  });

  it('не помечает цель дублем через общую связь', async () => {
    mocks.clientQuery.mockResolvedValueOnce({ rows: [{ key: 'goal' }, { key: 'project' }] });
    await expect(linkDuplicateRecord(20, 10)).rejects.toMatchObject({ status: 400 });
    expect(mocks.clientQuery).toHaveBeenCalledTimes(1);
  });

  it('linkDuplicateRecord отклоняет цикл и мапит 23505 на понятную ошибку 400', async () => {
    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [{ id: 10 }, { id: 20 }] })
      .mockResolvedValueOnce({ rows: [{ fromId: 10, toId: 20 }] });

    await expect(linkDuplicateRecord(20, 10)).rejects.toMatchObject({ status: 400 });

    mocks.clientQuery
      .mockResolvedValueOnce({ rows: [{ id: 10 }, { id: 20 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505' }));

    await expect(linkDuplicateRecord(20, 10)).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/только один оригинал/i),
    });
  });

  it('resolveOriginalRecordId возвращает оригинал для дубля и сам id для обычной записи', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ toId: 10 }] });
    expect(await resolveOriginalRecordId(20)).toBe(10);

    mocks.poolQuery.mockResolvedValueOnce({ rows: [] });
    expect(await resolveOriginalRecordId(10)).toBe(10);
  });

  it('RECORD_OPEN_SQL и LISTED_OPEN_SQL исключают записи со связью duplicate', () => {
    expect(NOT_DUPLICATE_SQL).toContain("kind = 'duplicate'");
    expect(RECORD_OPEN_SQL).toContain(NOT_DUPLICATE_SQL);
    expect(LISTED_OPEN_SQL).toContain(RECORD_OPEN_SQL);
  });
});
