// Unit-тесты без PostgreSQL для #727 (блокировка FOR NO KEY UPDATE при PATCH data)
// и #468 (защита WITH RECURSIVE от циклов при обновлении parentId).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const poolQuery = vi.fn();
  const txImpl = vi.fn();
  return { poolQuery, txImpl };
});

vi.mock('../db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: mocks.txImpl,
}));
vi.mock('./creation-hook.js', () => ({ finishRecordCreation: Symbol('finishRecordCreation') }));
vi.mock('../task-template-rules.js', () => ({ finishTaskTemplate: Symbol('finishTaskTemplate') }));
vi.mock('../events.js', () => ({ emit: vi.fn(async () => undefined) }));
vi.mock('../metamodel.js', () => ({
  accountId: vi.fn(async () => 1),
  accountTimezone: vi.fn(async () => 'UTC'),
  getObjectTypeByKey: vi.fn(async (key: string) => ({ id: 7, key, fields: [], statuses: [] })),
  initialStatus: vi.fn(() => null),
  statusByKey: vi.fn(() => null),
}));
vi.mock('../teams.js', () => ({ teamForNewRecord: vi.fn(async () => null) }));
vi.mock('../permissions.js', () => ({
  can: vi.fn(async () => true),
  assertCanEditFields: vi.fn(async () => undefined),
}));
vi.mock('../notifications.js', () => ({ notifyMany: vi.fn(async () => undefined) }));
vi.mock('../helpdesk/client.js', () => ({
  afterTicketCounterparty: vi.fn(async () => undefined),
  syncContactTickets: vi.fn(async () => undefined),
}));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: vi.fn(async () => undefined) }));
vi.mock('../helpdesk/sla.js', () => ({ applyTicketDeadline: vi.fn(async () => undefined) }));
vi.mock('../calc.js', () => ({
  stripCalcKeys: vi.fn((_ot: unknown, data: Record<string, unknown>) => data),
  computeCalcForRecord: vi.fn(async () => ({})),
}));
vi.mock('../field-validate.js', () => ({
  normalizeDateFields: vi.fn((_f: unknown, data: Record<string, unknown>) => data),
  normalizeNumberFields: vi.fn((_f: unknown, data: Record<string, unknown>) => data),
  validateDateRange: vi.fn(),
  validateFieldData: vi.fn(),
  validateRequiredFields: vi.fn(),
  validateRequisiteData: vi.fn(),
}));
vi.mock('../dev/project-access.js', () => ({
  createProjectVisibility: vi.fn(async () => undefined),
  saveProjectVisibility: vi.fn(async () => undefined),
  assertRecordPrivacyChange: vi.fn(async () => undefined),
  projectForRecordClone: vi.fn(async () => null),
}));
vi.mock('../user-timezone.js', () => ({ datesTimeZone: vi.fn(async () => 'UTC') }));
vi.mock('../crm/deal-rules.js', () => ({ assertDealRules: vi.fn() }));
vi.mock('../crm/meetings.js', () => ({
  assertMeetingCrmDates: vi.fn(),
  assertMeetingCrmEditor: vi.fn(async () => undefined),
  syncCalendarFromMeetingRecord: vi.fn(async () => undefined),
}));
vi.mock('../dev/project-history-log.js', () => ({
  logProjectMutationChanges: vi.fn(async () => undefined),
  recordProjectHistoryEvent: vi.fn(async () => undefined),
}));
vi.mock('../dev/release-close.js', () => ({
  extractReleaseValue: vi.fn(() => null),
  syncTaskToReleaseBoard: vi.fn(async () => undefined),
}));
vi.mock('./scope.js', () => ({
  canView: vi.fn(async () => true),
  withRecordActor: vi.fn(async (_actorId: number | null, fn: () => Promise<unknown>) => fn()),
}));
vi.mock('./rights.js', () => ({
  assertCanChangeAuthor: vi.fn(async () => undefined),
  assertCanEditTask: vi.fn(async () => undefined),
  assertMayChangeTask: vi.fn(async () => undefined),
  isDevTask: vi.fn(() => true),
  roleOfActor: vi.fn(async () => 'admin'),
  viewerOfActor: vi.fn(async () => ({ userId: 1, role: 'admin', isStaff: true })),
}));
vi.mock('./read.js', () => ({
  getRecord: vi.fn(),
  recordForActor: vi.fn(async () => ({ id: 42 })),
}));
vi.mock('./subtask-deadlines.js', () => ({ assertTaskDeadlines: vi.fn(async () => undefined) }));
vi.mock('./validation.js', () => ({
  assertMoveKeepsFieldsHidden: vi.fn(async () => undefined),
  assertNoDuplicateFields: vi.fn(async () => undefined),
  assertReferencesExist: vi.fn(async () => undefined),
  createInputOf: vi.fn(),
  prepareRecordCreate: vi.fn(),
  validateCompositeData: vi.fn(),
}));

const { moveRecord, updateRecordWithoutResult } = await import('./mutations.js');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('records/mutations: блокировка FOR NO KEY UPDATE (#727) и цикл parent_id (#468)', () => {
  it('обычный PATCH data всегда берёт FOR NO KEY UPDATE OF r на строке записи (#727)', async () => {
    const txQueries: Array<{ sql: string; params: unknown[] }> = [];
    mocks.poolQuery.mockResolvedValue({
      rows: [{ typeKey: 'counterparty', dueAt: null, assigneeCount: 0, data: { phone: '+7000' }, authorId: 1 }],
    });
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) => {
      return fn({
        query: async (sql: string, params: unknown[] = []) => {
          txQueries.push({ sql, params });
          if (sql.includes('FROM records r JOIN object_types')) {
            return {
              rows: [{
                data: { phone: '+7000' },
                oldTitle: 'ООО Тест',
                objectTypeKey: 'counterparty',
                oldDueAt: null,
                oldStartAt: null,
                oldProjectId: null,
                oldTeamId: null,
                oldAuthorId: 1,
                oldParentId: null,
                statusKey: 'active',
                statusActive: true,
                statusOutcome: null,
              }],
            };
          }
          return { rowCount: 1, rows: [] };
        },
      });
    });

    await updateRecordWithoutResult(42, { data: { legal_address: 'г. Якутск' } }, 1);

    const selectRow = txQueries.find((q) => q.sql.includes('FROM records r JOIN object_types'));
    expect(selectRow?.sql).toContain('FOR NO KEY UPDATE OF r');
    const updateRow = txQueries.find((q) => q.sql.startsWith('UPDATE records SET'));
    expect(JSON.parse(String(updateRow?.params[0]))).toEqual({
      phone: '+7000',
      legal_address: 'г. Якутск',
    });
  });

  it('два параллельных PATCH разных полей сериализуются через FOR NO KEY UPDATE и сохраняют оба поля (#727)', async () => {
    let storedData: Record<string, unknown> = { inn: '1435000001' };
    let rowLockQueue: Promise<void> = Promise.resolve();
    let releaseFirstTx!: () => void;
    let firstLocked!: () => void;
    const firstLockedPromise = new Promise<void>((r) => { firstLocked = r; });
    const firstHoldPromise = new Promise<void>((r) => { releaseFirstTx = r; });
    let txCount = 0;

    mocks.poolQuery.mockImplementation(async () => ({
      rows: [{ typeKey: 'counterparty', dueAt: null, assigneeCount: 0, data: { ...storedData }, authorId: 1 }],
    }));

    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) => {
      const myTx = ++txCount;
      const unlockRef: { fn?: () => void } = {};
      try {
        return await fn({
          query: async (sql: string, params: unknown[] = []) => {
            if (sql.includes('FROM records r JOIN object_types')) {
              if (sql.includes('FOR NO KEY UPDATE OF r')) {
                // Имитируем строчную блокировку PostgreSQL READ COMMITTED:
                // вторая транзакция ждёт коммита первой и читает свежую версию строки.
                const prev = rowLockQueue;
                rowLockQueue = new Promise<void>((resolve) => { unlockRef.fn = resolve; });
                await prev;
                if (myTx === 1) {
                  firstLocked();
                  await firstHoldPromise;
                }
              }
              return {
                rows: [{
                  data: { ...storedData },
                  oldTitle: 'ООО Тест',
                  objectTypeKey: 'counterparty',
                  oldDueAt: null,
                  oldStartAt: null,
                  oldProjectId: null,
                  oldTeamId: null,
                  oldAuthorId: 1,
                  oldParentId: null,
                  statusKey: 'active',
                  statusActive: true,
                  statusOutcome: null,
                }],
              };
            }
            if (sql.startsWith('UPDATE records SET')) {
              storedData = JSON.parse(String(params[0])) as Record<string, unknown>;
            }
            return { rowCount: 1, rows: [] };
          },
        });
      } finally {
        unlockRef.fn?.();
      }
    });

    const patchPhone = updateRecordWithoutResult(42, { data: { phone: '+79990000001' } }, 1);
    await firstLockedPromise;
    const patchAddress = updateRecordWithoutResult(42, { data: { legal_address: 'Новый адрес' } }, 1);
    releaseFirstTx();

    await Promise.all([patchPhone, patchAddress]);
    expect(storedData).toEqual({
      inn: '1435000001',
      phone: '+79990000001',
      legal_address: 'Новый адрес',
    });
  });

  it('moveRecord также блокирует строку FOR NO KEY UPDATE OF r (#727)', async () => {
    const txQueries: string[] = [];
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string) => Promise<unknown> }) => Promise<unknown>) => {
      return fn({
        query: async (sql: string) => {
          txQueries.push(sql);
          if (sql.includes('FROM records r')) {
            return { rows: [{ id: 42, object_type_id: 2, data: { a: 1 }, from_key: 'deal', status_key: 'new' }] };
          }
          return { rowCount: 1, rows: [] };
        },
      });
    });

    await moveRecord(42, 'contract', 1);
    expect(txQueries[0]).toContain('FOR NO KEY UPDATE OF r');
  });

  it('смена parentId использует WITH RECURSIVE с защитой от уже существующих циклов (#468)', async () => {
    const txQueries: Array<{ sql: string; params: unknown[] }> = [];
    mocks.poolQuery.mockResolvedValue({
      rows: [{ typeKey: 'task', dueAt: null, assigneeCount: 1, data: { _dev: true }, authorId: 1 }],
    });
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) => {
      return fn({
        query: async (sql: string, params: unknown[] = []) => {
          txQueries.push({ sql, params });
          if (sql.includes('FROM records r JOIN object_types')) {
            return {
              rows: [{
                data: { _dev: true },
                oldTitle: 'Задача',
                objectTypeKey: 'task',
                oldDueAt: null,
                oldStartAt: null,
                oldProjectId: null,
                oldTeamId: null,
                oldAuthorId: 1,
                oldParentId: null,
                statusKey: 'new',
                statusActive: true,
                statusOutcome: null,
              }],
            };
          }
          if (sql.includes('WITH RECURSIVE up')) {
            return { rowCount: 1, rows: [{ '?column?': 1 }] };
          }
          return { rowCount: 1, rows: [] };
        },
      });
    });

    await expect(updateRecordWithoutResult(10, { parentId: 20 }, 1)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('замкнутый круг'),
    });
    const cte = txQueries.find((q) => q.sql.includes('WITH RECURSIVE up'));
    expect(cte?.sql).toContain('ARRAY[id]');
    expect(cte?.sql).toContain('NOT (r.id = ANY(up.path))');
  });
});
