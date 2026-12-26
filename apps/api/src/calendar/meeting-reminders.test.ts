import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendMeetingReminder } from './meeting-reminders.js';

const m = vi.hoisted(() => ({ query: vi.fn(), visible: vi.fn(), notify: vi.fn() }));
vi.mock('../records.js', () => ({ recordVisibleTo: m.visible }));
vi.mock('../notifications.js', () => ({ notifyMany: m.notify }));
vi.mock('../permissions.js', () => ({ fieldRuleCache: () => async () => new Map() }));
vi.mock('../db.js', () => ({ tx: async (fn: (db: unknown) => unknown) => fn({ query: m.query }) }));

beforeEach(() => {
  vi.clearAllMocks();
  m.visible.mockImplementation(async (_id: number, v: { userId: number }) => v.userId !== 99);
});

describe('напоминание о встрече', () => {
  it('проверяет срок в транзакции, пропускает отклонивших и потерявших доступ и не шлёт повторно', async () => {
    m.query.mockResolvedValueOnce({ rows: [{ crm_id: 8, owner: 7 }] })
      .mockResolvedValueOnce({ rows: [{ userId: 7 }, { userId: 10 }, { userId: 99 }] }).mockResolvedValue({ rows: [] });
    await sendMeetingReminder(1, 2);
    await sendMeetingReminder(1, 2);
    expect(m.query.mock.calls[0]![0]).toContain('IS DISTINCT FROM');
    expect(m.query.mock.calls[0]![0]).toContain('start_at > now()');
    expect(m.query.mock.calls[0]![0]).toContain("interval '10080 minutes'");
    expect(m.query.mock.calls[1]![0]).toContain("u.kind='staff'");
    expect(m.query.mock.calls[1]![0]).toContain("response <> 'declined'");
    expect(m.notify).toHaveBeenCalledTimes(1);
    expect(m.notify).toHaveBeenCalledWith(1, [7, 10], 'reminder', expect.any(String), 8, expect.anything());
  });
  it('не отправляет уведомление после отмены, переноса или удаления встречи', async () => {
    m.query.mockResolvedValue({ rows: [] });
    await sendMeetingReminder(1, 2);
    expect(m.notify).not.toHaveBeenCalled();
  });
});
