import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommunicationQueueEntry } from '@avateam/shared';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  entry: vi.fn(), detail: vi.fn(), visible: vi.fn(), isAuditor: vi.fn(), can: vi.fn(), take: vi.fn(), holder: vi.fn(), query: vi.fn(),
}));
vi.mock('./communication-queue.js', () => ({ communicationQueueEntry: mocks.entry, communicationQueueDetail: mocks.detail }));
vi.mock('../records.js', () => ({ recordVisibleTo: mocks.visible, isRecordAuditor: mocks.isAuditor }));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../helpdesk/queue.js', () => ({ takeTicket: mocks.take }));
vi.mock('../helpdesk/rights.js', () => ({ assertMayHandleTicket: mocks.holder }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: async (fn: (db: unknown) => unknown) => fn({ query: mocks.query }) }));
import { handleCommunication } from './communication-handling.js';

const actor: Viewer = { userId: 7, role: 'member', isStaff: true };
const entry = { actionId: 10, recordId: 20, recordTypeKey: 'ticket', channel: 'telegram',
  processing: { assignees: [] }, permissions: { canHandle: true, canTake: false, canReply: true } } as unknown as CommunicationQueueEntry;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.entry.mockResolvedValue(entry); mocks.detail.mockResolvedValue({ entry, timeline: [] });
  mocks.visible.mockResolvedValue(true); mocks.isAuditor.mockResolvedValue(false); mocks.can.mockResolvedValue(true); mocks.holder.mockResolvedValue(undefined);
  mocks.query.mockImplementation(async (sql: string) => ({ rowCount: 1, rows:
    sql.startsWith('SELECT id FROM records') ? [{ id: 20 }]
      : sql.includes('SELECT a.id AS "actionId"') ? [{ actionId: 10, recordId: 20, channel: 'telegram', direction: 'in',
        externalId: 'chat-1', occurredAt: '2026-11-20T12:00:00Z', payload: { botId: 3, via: 'line-1' } }]
        : [] }));
});

describe('ручная обработка клиентской коммуникации', () => {
  it('не закрывает событие без результата обработки', async () => {
    await expect(handleCommunication(actor, 10, 'handled', '  ')).rejects.toMatchObject({ status: 400 });
    expect(mocks.entry).not.toHaveBeenCalled(); expect(mocks.query).not.toHaveBeenCalled();
  });
  it('не даёт внешнему пользователю менять обработку', async () => {
    await expect(handleCommunication({ ...actor, isStaff: false }, 10, 'handled', 'Связались')).rejects.toMatchObject({ status: 403 });
    expect(mocks.entry).not.toHaveBeenCalled();
  });
  it('отказывает при скрытой записи, запрете правки и чужом ответственном', async () => {
    mocks.visible.mockResolvedValueOnce(false);
    await expect(handleCommunication(actor, 10, 'handled', 'Связались')).rejects.toMatchObject({ status: 404 });
    mocks.can.mockResolvedValueOnce(false);
    await expect(handleCommunication(actor, 10, 'handled', 'Связались')).rejects.toMatchObject({ status: 403 });
    mocks.entry.mockResolvedValueOnce({ ...entry, permissions: { ...entry.permissions, canHandle: false } });
    await expect(handleCommunication(actor, 10, 'handled', 'Связались')).rejects.toMatchObject({ status: 403 });
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('отказывает наблюдателю записи (record_assignees.role = auditor) в обработке и взятии обращения (#574)', async () => {
    mocks.isAuditor.mockResolvedValueOnce(true);
    mocks.entry.mockResolvedValueOnce({ ...entry, permissions: { canHandle: true, canTake: true, canReply: true } });
    await expect(handleCommunication(actor, 10, 'in_progress')).rejects.toMatchObject({ status: 403 });
    expect(mocks.isAuditor).toHaveBeenCalledWith(20, 7);
    expect(mocks.take).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('отказывает наблюдателю записи, даже если роль добавлена конкурентно до транзакции (#574)', async () => {
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, ...rest: unknown[]) =>
      sql.includes("role='auditor'") ? { rows: [{ '?column?': 1 }], rowCount: 1 } : fallback(sql, ...rest));
    await expect(handleCommunication(actor, 10, 'handled', 'Связались')).rejects.toMatchObject({ status: 403 });
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO record_actions'))).toBe(false);
  });
  it('сохраняет актору и выбранную границу события, не закрывая новое входящее или обращение', async () => {
    await handleCommunication(actor, 10, 'handled', 'Перезвонили клиенту');
    const write = mocks.query.mock.calls.find(([sql]) => String(sql).startsWith('INSERT INTO record_actions'))!;
    const values = write[1] as unknown[];
    expect(values.slice(0, 3)).toEqual([20, 7, 'telegram']);
    expect(JSON.parse(String(values[4]))).toEqual({ kind: 'communication_handling', sourceActionId: 10, throughActionId: 10,
      conversation: { channel: 'telegram', recipient: 'chat-1', botId: 3, via: 'line-1' },
      state: 'handled', note: 'Перезвонили клиенту' });
    expect(mocks.query.mock.calls.some(([sql]) => /UPDATE records|setStatus|max\(id\)/i.test(String(sql)))).toBe(false);
  });
  it('взятие использует существующую конкурентную операцию назначения обращения', async () => {
    mocks.entry.mockResolvedValueOnce({ ...entry, permissions: { ...entry.permissions, canTake: true } });
    await handleCommunication(actor, 10, 'in_progress');
    expect(mocks.take).toHaveBeenCalledWith(20, { userId: 7, role: 'member' });
    expect(mocks.holder).toHaveBeenCalledWith(20, actor, expect.anything());
  });
  it('повтор того же результата тем же оператором не дублирует запись', async () => {
    const fallback = mocks.query.getMockImplementation()!;
    mocks.query.mockImplementation(async (sql: string, ...rest: unknown[]) => sql.startsWith('SELECT author_id,payload')
      ? { rows: [{ author_id: 7, payload: { state: 'handled', note: 'Связались' } }], rowCount: 1 }
      : fallback(sql, ...rest));
    await handleCommunication(actor, 10, 'handled', 'Связались');
    expect(mocks.query.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO record_actions'))).toBe(false);
  });
});
