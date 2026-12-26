import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  assertMayChangeTask: vi.fn(),
  createRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  recordReadScopeSql: vi.fn(),
  recordVisibleTo: vi.fn(),
  createDevDecision: vi.fn(),
  assertProjectAccess: vi.fn(),
  readScopeForRecords: vi.fn(),
  readScopeOf: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  createRecord: mocks.createRecord,
  isRecordAuditor: mocks.isRecordAuditor,
  recordReadScopeSql: mocks.recordReadScopeSql,
  recordVisibleTo: mocks.recordVisibleTo,
}));
vi.mock('./decisions.js', () => ({
  createDevDecision: mocks.createDevDecision,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  readScopeForRecords: mocks.readScopeForRecords,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'ERP'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: mocks.visibleProjectTitles,
}));

import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import {
  createMeetingAgendaItem,
  createMeetingOutcome,
  listMeetingOutcomes,
  listProjectMeetingItems,
  promoteOutcomeToDecision,
  promoteOutcomeToTask,
} from './meeting-outcomes.js';

const staffViewer = { userId: 7, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 19, role: 'member' as const, isStaff: false };

function rawOutcome(over: Record<string, unknown> = {}) {
  return {
    id: '10',
    meetingRecordId: '500',
    agendaItemId: '3',
    agendaDomain: 'project',
    agendaProjectId: '42',
    agendaNotes: 'Решили ускорить очередь',
    kind: 'action_item',
    projectId: '42',
    meetingProjectId: null,
    meetingTitle: 'Еженедельная планёрка',
    meetingStartAt: '2026-12-15T10:00:00.000Z',
    title: 'Вынести воркер очередей в отдельный контейнер',
    assigneeId: '9',
    assigneeName: 'Алексей Смирнов',
    dueAt: '2026-12-20T00:00:00.000Z',
    createdRecordId: null,
    createdDecisionId: null,
    createdBy: '7',
    createdByName: 'Антон',
    createdAt: '2026-12-15T10:30:00.000Z',
    ...over,
  };
}

describe('dev/meeting-outcomes (#436)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.recordVisibleTo.mockResolvedValue(true);
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.readScopeForRecords.mockResolvedValue({});
    mocks.readScopeOf.mockResolvedValue({});
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[777, 'ERP']]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[42, 'Team ERP']]));
  });

  it('не пускает внешних пользователей', async () => {
    await expect(listMeetingOutcomes(500, externalViewer)).rejects.toMatchObject({ status: 403 });
    await expect(listProjectMeetingItems(42, externalViewer)).rejects.toMatchObject({ status: 403 });
  });

  it('группирует пункты повестки по project / sales / support и подгружает итоги', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Планёрка', projectId: null }] }) // assertMeetingVisible
      .mockResolvedValueOnce({
        rows: [
          {
            id: '1', meetingRecordId: '500', domain: 'project', projectId: '42',
            title: 'Релиз 2.4', notes: 'Проверить миграции', position: 0, createdAt: '2026-12-15T10:00:00.000Z',
          },
          {
            id: '2', meetingRecordId: '500', domain: 'sales', projectId: null,
            title: 'Крупный тендер', notes: '', position: 0, createdAt: '2026-12-15T10:05:00.000Z',
          },
          {
            id: '3', meetingRecordId: '500', domain: 'support', projectId: null,
            title: 'SLA 2-й линии', notes: '', position: 0, createdAt: '2026-12-15T10:10:00.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [rawOutcome()] });

    const bundle = await listMeetingOutcomes(500, staffViewer);
    expect(bundle.groupedAgenda.project).toHaveLength(1);
    expect(bundle.groupedAgenda.sales).toHaveLength(1);
    expect(bundle.groupedAgenda.support).toHaveLength(1);
    expect(bundle.groupedAgenda.project[0]!.projectName).toBe('Team ERP');
    expect(bundle.outcomes).toHaveLength(1);
    expect(bundle.canManage).toBe(true);
  });

  it('создаёт пункт повестки и запрещает добавление наблюдателю (auditor)', async () => {
    mocks.isRecordAuditor.mockResolvedValueOnce(true);
    mocks.query.mockResolvedValueOnce({ rows: [{ id: '500', title: 'Планёрка', projectId: null }] });

    await expect(
      createMeetingAgendaItem(500, { domain: 'project', projectId: 42, title: 'Секретный пункт' }, staffViewer),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('создаёт поручение, проверяя существование исполнителя в аккаунте', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Планёрка', projectId: null }] }) // assertMeetingVisible
      .mockResolvedValueOnce({ rows: [] }); // assertUserInAccountIfSet -> not found

    await expect(
      createMeetingOutcome(500, { kind: 'action_item', title: 'Задача', assigneeId: 99999 }, staffViewer),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('promoteOutcomeToTask создаёт dev-задачу с _dev: true и dev_intake_state = open и сохраняет created_record_id', async () => {
    const clientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ live_id: null }] }) // re-check live_id
      .mockResolvedValueOnce({ rowCount: 1 }) // INSERT dev_intake_state
      .mockResolvedValueOnce({ rowCount: 1 }) // INSERT record_actions
      .mockResolvedValueOnce({ rowCount: 1 }); // UPDATE meeting_outcomes

    mocks.createRecord.mockImplementation(async (input: CreationRecord) => {
      await input[finishRecordCreation]?.({ query: clientQuery } as never, 777);
      return { id: 777 };
    });

    mocks.query
      .mockResolvedValueOnce({ rows: [rawOutcome()] }) // readRawOutcome
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Планёрка', projectId: null }] }) // assertMeetingVisible
      .mockResolvedValueOnce({ rows: [rawOutcome({ createdRecordId: '777' })] }) // refreshed readRawOutcome
      .mockResolvedValueOnce({
        rows: [{ id: '777', title: 'Вынести воркер очередей в отдельный контейнер', statusName: 'Новая', closed: false }],
      }); // enrichOutcomeRows records

    const res = await promoteOutcomeToTask(10, staffViewer);

    expect(res.taskId).toBe(777);
    expect(res.alreadyCreated).toBe(false);
    expect(res.outcome.createdRecordId).toBe(777);
    expect(res.outcome.createdRecord?.key).toBe('ERP-777');
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        objectTypeKey: 'task',
        projectId: 42,
        assigneeIds: [9],
        data: { _dev: true },
      }),
      7,
    );
    expect(clientQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO dev_intake_state (record_id, account_id, state)"),
      [777, 1],
    );
  });

  it('promoteOutcomeToTask идемпотентен: повторный вызов не создаёт дубликат задачи', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawOutcome({ createdRecordId: '777' })] }) // readRawOutcome
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Планёрка', projectId: null }] }) // assertMeetingVisible
      .mockResolvedValueOnce({ rows: [{ id: '777' }] }) // live record exists
      .mockResolvedValueOnce({
        rows: [{ id: '777', title: 'Вынести воркер очередей в отдельный контейнер', statusName: 'Новая', closed: false }],
      }); // enrichOutcomeRows

    const res = await promoteOutcomeToTask(10, staffViewer);
    expect(res.alreadyCreated).toBe(true);
    expect(res.taskId).toBe(777);
    expect(mocks.createRecord).not.toHaveBeenCalled();
  });

  it('promoteOutcomeToDecision создаёт запись в dev_decisions (#433) и сохраняет created_decision_id', async () => {
    mocks.createDevDecision.mockResolvedValueOnce({
      id: 88,
      projectId: 42,
      projectName: 'Team ERP',
      number: 5,
      title: 'Переходим на партиционирование логов',
      decision: 'Переходим на партиционирование логов',
      rationale: 'Принято на совещании «Еженедельная планёрка» (#500).',
      status: 'active',
      supersededById: null,
      supersededBy: null,
      decidedBy: 7,
      decidedByName: 'Антон',
      decidedAt: '2026-12-15T11:00:00.000Z',
      releaseId: null,
      release: null,
      wikiPageId: null,
      wikiPage: null,
      records: [],
      createdAt: '2026-12-15T11:00:00.000Z',
      updatedAt: '2026-12-15T11:00:00.000Z',
    });

    mocks.query
      .mockResolvedValueOnce({ rows: [rawOutcome({ kind: 'decision', title: 'Переходим на партиционирование логов' })] })
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Еженедельная планёрка', projectId: null }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: '10' }] }) // UPDATE created_decision_id
      .mockResolvedValueOnce({ rows: [rawOutcome({ kind: 'decision', title: 'Переходим на партиционирование логов', createdDecisionId: '88' })] })
      .mockResolvedValueOnce({ rows: [{ id: '88', projectId: '42', number: 5, title: 'Переходим на партиционирование логов', status: 'active' }] });

    const res = await promoteOutcomeToDecision(10, staffViewer);
    expect(res.decisionId).toBe(88);
    expect(res.alreadyCreated).toBe(false);
    expect(res.outcome.createdDecision?.number).toBe(5);
    expect(mocks.createDevDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 42,
        title: 'Переходим на партиционирование логов',
      }),
      staffViewer,
    );
  });

  it('promoteOutcomeToDecision требует указанный проект', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawOutcome({ kind: 'decision', projectId: null, agendaProjectId: null, meetingProjectId: null })] })
      .mockResolvedValueOnce({ rows: [{ id: '500', title: 'Планёрка', projectId: null }] });

    await expect(promoteOutcomeToDecision(10, staffViewer)).rejects.toMatchObject({ status: 400 });
    expect(mocks.createDevDecision).not.toHaveBeenCalled();
  });

  it('listProjectMeetingItems возвращает только элементы выбранного проекта, разделяя actionItems и decisions', async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [{
          id: '1', meetingRecordId: '500', meetingTitle: 'Синк', meetingStartAt: '2026-12-15T10:00:00.000Z',
          domain: 'project', projectId: '42', title: 'План на релиз', notes: '', position: 0, createdAt: '2026-12-15T10:00:00.000Z',
        }],
      })
      .mockResolvedValueOnce({
        rows: [
          rawOutcome({ id: '10', kind: 'action_item', projectId: '42' }),
          rawOutcome({ id: '11', kind: 'decision', projectId: '42', title: 'Оставляем Postgres 16' }),
        ],
      });

    const result = await listProjectMeetingItems(42, staffViewer);
    expect(mocks.assertProjectAccess).toHaveBeenCalledWith(42, staffViewer);
    expect(result.agendaItems).toHaveLength(1);
    expect(result.actionItems).toHaveLength(1);
    expect(result.decisions).toHaveLength(1);
    expect(result.decisions[0]!.title).toBe('Оставляем Postgres 16');
  });
});
