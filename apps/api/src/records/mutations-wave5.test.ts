// DB-free unit tests for #474 (moveRecord unknown statusKey), #475 (assignment notifications), #542 (cloneRecord copies record_pages).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txImpl: vi.fn(),
  getObjectTypeByKey: vi.fn(),
  initialStatus: vi.fn(),
  statusByKey: vi.fn(),
  notifyMany: vi.fn(async () => undefined),
  getRecord: vi.fn(),
  recordForActor: vi.fn(async (id: number) => ({ id })),
  createInputOf: vi.fn(),
  prepareRecordCreate: vi.fn(),
  hasRecordPage: vi.fn(async () => false),
  copyRecordPageInTx: vi.fn(async () => false),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.poolQuery }, tx: mocks.txImpl }));
vi.mock('../task-template-rules.js', () => ({ finishTaskTemplate: Symbol('finishTaskTemplate') }));
vi.mock('../events.js', () => ({ emit: vi.fn(async () => undefined) }));
vi.mock('../metamodel.js', () => ({
  accountId: vi.fn(async () => 1),
  accountTimezone: vi.fn(async () => 'UTC'),
  getObjectTypeByKey: mocks.getObjectTypeByKey,
  initialStatus: mocks.initialStatus,
  statusByKey: mocks.statusByKey,
}));
vi.mock('../teams.js', () => ({ teamForNewRecord: vi.fn(async () => null) }));
vi.mock('../permissions.js', () => ({
  can: vi.fn(async () => true),
  assertCanEditFields: vi.fn(async () => undefined),
}));
vi.mock('../notifications.js', () => ({ notifyMany: mocks.notifyMany }));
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
  getRecord: mocks.getRecord,
  recordForActor: mocks.recordForActor,
}));
vi.mock('./subtask-deadlines.js', () => ({ assertTaskDeadlines: vi.fn(async () => undefined) }));
vi.mock('./validation.js', () => ({
  assertMoveKeepsFieldsHidden: vi.fn(async () => undefined),
  assertNoDuplicateFields: vi.fn(async () => undefined),
  assertReferencesExist: vi.fn(async () => undefined),
  createInputOf: mocks.createInputOf,
  prepareRecordCreate: mocks.prepareRecordCreate,
  validateCompositeData: vi.fn(),
}));
vi.mock('../record-page/model.js', () => ({
  hasRecordPage: mocks.hasRecordPage,
  copyRecordPageInTx: mocks.copyRecordPageInTx,
}));

const { cloneRecord, createRecord, moveRecord } = await import('./mutations.js');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getObjectTypeByKey.mockResolvedValue({ id: 7, key: 'contract', name: 'Договор', fields: [], statuses: [] });
  mocks.initialStatus.mockReturnValue({ id: 100, key: 'draft', time_limit_minutes: null });
  mocks.statusByKey.mockReturnValue(null);
  mocks.hasRecordPage.mockResolvedValue(false);
  mocks.copyRecordPageInTx.mockResolvedValue(false);
});

describe('moveRecord (#474): неизвестный statusKey отклоняется с 400 и не обнуляет статус', () => {
  it('отклоняет неизвестный statusKey с 400 «Неизвестный статус» и не вызывает UPDATE records', async () => {
    const txQueries: string[] = [];
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string) => Promise<unknown> }) => Promise<unknown>) => fn({
      query: async (sql: string) => {
        txQueries.push(sql);
        if (sql.includes('FROM records r')) {
          return { rows: [{ id: 42, object_type_id: 2, data: {}, from_key: 'deal', status_key: 'open' }] };
        }
        return { rowCount: 1, rows: [] };
      },
    }));
    mocks.statusByKey.mockReturnValue(null);

    await expect(moveRecord(42, 'contract', 1, { statusKey: 'nonexistent' })).rejects.toMatchObject({
      status: 400,
      message: 'Неизвестный статус',
    });
    expect(txQueries.some((sql) => sql.includes('UPDATE records'))).toBe(false);
  });

  it('отклоняет пустой statusKey "" с 400 и не обнуляет статус', async () => {
    const txQueries: string[] = [];
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string) => Promise<unknown> }) => Promise<unknown>) => fn({
      query: async (sql: string) => {
        txQueries.push(sql);
        if (sql.includes('FROM records r')) {
          return { rows: [{ id: 42, object_type_id: 2, data: {}, from_key: 'deal', status_key: 'open' }] };
        }
        return { rowCount: 1, rows: [] };
      },
    }));

    await expect(moveRecord(42, 'contract', 1, { statusKey: '' })).rejects.toMatchObject({
      status: 400,
      message: 'Неизвестный статус',
    });
    expect(txQueries.some((sql) => sql.includes('UPDATE records'))).toBe(false);
  });

  it('с известным statusKey записывает именно его id', async () => {
    const updates: unknown[][] = [];
    mocks.statusByKey.mockReturnValue({ id: 55, key: 'signed', time_limit_minutes: null });
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) => fn({
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM records r')) {
          return { rows: [{ id: 42, object_type_id: 2, data: {}, from_key: 'deal', status_key: 'open' }] };
        }
        if (sql.includes('UPDATE records')) updates.push(params);
        return { rowCount: 1, rows: [] };
      },
    }));

    await moveRecord(42, 'contract', 1, { statusKey: 'signed' });
    expect(updates).toHaveLength(1);
    expect(updates[0]?.[1]).toBe(55);
  });
});

describe('createRecord (#475): текст уведомления о назначении учитывает тип записи', () => {
  function setupCreate(ot: { id: number; key: string; name: string }) {
    mocks.createInputOf.mockImplementation(async (raw: unknown) => raw);
    mocks.prepareRecordCreate.mockResolvedValue({ ot, userData: {}, status: null });
    mocks.txImpl.mockImplementation(async (fn: (c: { query: (sql: string) => Promise<unknown> }) => Promise<unknown>) => fn({
      query: async (sql: string) => {
        if (sql.includes('INSERT INTO records')) return { rows: [{ id: 700 }] };
        return { rowCount: 1, rows: [] };
      },
    }));
  }

  it('для контрагента и контакта шлёт «Вас назначили ответственным (<Тип>)», а не «Вам поставили задачу»', async () => {
    setupCreate({ id: 10, key: 'counterparty', name: 'Контрагент' });
    await createRecord({ objectTypeKey: 'counterparty', title: 'ООО Тестовый контрагент', data: {}, assigneeIds: [9] }, 1);
    expect(mocks.notifyMany).toHaveBeenLastCalledWith(
      1, [9], 'assigned', 'Вас назначили ответственным (Контрагент): «ООО Тестовый контрагент»', 700, expect.anything(),
    );

    setupCreate({ id: 11, key: 'contact', name: 'Контакт' });
    await createRecord({ objectTypeKey: 'contact', title: 'Иван Тестовый', data: {}, assigneeIds: [9] }, 1);
    expect(mocks.notifyMany).toHaveBeenLastCalledWith(
      1, [9], 'assigned', 'Вас назначили ответственным (Контакт): «Иван Тестовый»', 700, expect.anything(),
    );
  });

  it('для задачи сохраняет «Вам поставили задачу»', async () => {
    setupCreate({ id: 1, key: 'task', name: 'Задача' });
    await createRecord({ objectTypeKey: 'task', title: 'Сделать релиз', data: {}, assigneeIds: [9] }, 1);
    expect(mocks.notifyMany).toHaveBeenLastCalledWith(
      1, [9], 'assigned', 'Вам поставили задачу: «Сделать релиз»', 700, expect.anything(),
    );
  });
});

describe('cloneRecord (#542): копирует актуальную страницу record_pages', () => {
  it('копирует record_pages в транзакции создания и убирает старый _weeekDescription из data копии', async () => {
    const viewer = { userId: 1, role: 'admin' as const, isStaff: true };
    let capturedData: Record<string, unknown> | undefined;
    mocks.getRecord
      .mockResolvedValueOnce({
        id: 50,
        objectTypeKey: 'task',
        title: 'Импортированная задача',
        dueAt: '2027-01-10T10:00:00.000Z',
        assignees: [{ id: 1 }],
        data: { priority: 1, _weeekDescription: '<p>Старое Weeek</p>', _dev: true },
      })
      .mockResolvedValueOnce({ id: 51, title: 'Импортированная задача (копия)' });
    mocks.hasRecordPage.mockResolvedValueOnce(true);
    mocks.copyRecordPageInTx.mockResolvedValueOnce(true);
    mocks.createInputOf.mockImplementation(async (raw: { data?: Record<string, unknown> }) => {
      capturedData = raw.data;
      return raw;
    });
    mocks.prepareRecordCreate.mockImplementation(async (_acc: number, input: { data?: Record<string, unknown> }) => ({
      ot: { id: 1, key: 'task', name: 'Задача', fields: [], statuses: [] },
      userData: input.data ?? {},
      status: null,
    }));
    const txClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('INSERT INTO records')) return { rows: [{ id: 51 }] };
        return { rowCount: 1, rows: [] };
      }),
    };
    mocks.txImpl.mockImplementation(async (fn: (c: typeof txClient) => Promise<unknown>) => fn(txClient));

    const out = await cloneRecord(50, 1, viewer);

    expect(out).toEqual({ id: 51, title: 'Импортированная задача (копия)' });
    expect(mocks.hasRecordPage).toHaveBeenCalledWith(50);
    expect(capturedData).toEqual({ priority: 1, _dev: true });
    expect(mocks.copyRecordPageInTx).toHaveBeenCalledWith(txClient, 1, 50, 51, 1);
  });
});
