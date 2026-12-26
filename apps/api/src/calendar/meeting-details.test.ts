import { beforeEach, describe, expect, it, vi } from 'vitest';
import { meetingDetailsSchema, saveMeetingDetails, readMeetingDetails } from './meeting-details.js';

const m = vi.hoisted(() => ({ query: vi.fn(), get: vi.fn(), can: vi.fn(), fields: vi.fn(), rules: new Map(), emit: vi.fn() }));
vi.mock('../records.js', () => ({ getRecord: m.get, recordReadScopeSql: (_v: unknown, p: unknown[]) => ' AND r.id <> $' + p.push(11) }));
vi.mock('../permissions.js', () => ({ can: m.can, assertCanEditFields: m.fields, fieldRuleCache: () => async () => m.rules }));
vi.mock('../events.js', () => ({ emit: m.emit }));
const viewer = { userId: 7, role: 'member' as const, isStaff: true };
const outcome = { dealId: 23, text: 'Продолжим обсуждение', nextContactDate: '2030-10-12' };
const db = { query: m.query };
beforeEach(() => {
  vi.clearAllMocks(); m.rules.clear();
  m.can.mockResolvedValue(true); m.fields.mockResolvedValue(undefined);
  m.get.mockResolvedValue({ id: 23, objectTypeKey: 'deal', rights: { edit: true } });
  m.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FOR UPDATE OF r')) return { rows: [{ type_id: 7, standard_date: true }], rowCount: 1 };
    if (sql.includes('FROM calendar_events')) return { rows: [{ agenda: 'Вопросы', minutes: 25 }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
});

describe('дополнительные сведения о встрече', () => {
  it('проверяет ответы, допустимые сроки и повтор контактов до записи', () => {
    const contact = { id: 11, response: 'accepted' };
    expect(meetingDetailsSchema.safeParse({ contacts: [contact, contact] }).success).toBe(false);
    expect(meetingDetailsSchema.safeParse({ contacts: [{ id: 11, response: 'yes' }] }).success).toBe(false);
    for (const reminderMinutes of [0, -1, 2.5, 10081]) expect(meetingDetailsSchema.safeParse({ reminderMinutes }).success).toBe(false);
    expect(meetingDetailsSchema.safeParse({ reminderMinutes: 45, contacts: [contact] }).success).toBe(true);
    expect(meetingDetailsSchema.safeParse({ outcome: { ...outcome, nextContactDate: '2030-02-31' } }).success).toBe(false);
    expect(meetingDetailsSchema.safeParse({ outcome: { ...outcome, version: 'a' } }).success).toBe(false);
    expect(meetingDetailsSchema.safeParse({ outcome: { ...outcome, operationId: '1' } }).success).toBe(false);
  });
  it('пустой ввод не меняет прежние данные', async () => {
    await saveMeetingDetails(db, 1, viewer, 2, null, {}, false);
    expect(m.query).not.toHaveBeenCalled();
  });
  it('при переходе на весь день отключает прежний интервал даже без передачи поля', async () => {
    await saveMeetingDetails(db, 1, viewer, 2, null, {}, true);
    expect(m.query.mock.calls[0]![1].slice(-2)).toEqual([true, null]);
  });
  it('не разрешает срок без времени начала', async () => {
    await expect(saveMeetingDetails(db, 1, viewer, 2, null, { reminderMinutes: 30 }, true)).rejects.toMatchObject({ status: 400 });
  });
  it('при замене списка нельзя удалить или добавить недоступные контакты', async () => {
    await expect(saveMeetingDetails(db, 1, viewer, 2, null, { contacts: [{ id: 11, response: 'accepted' }] }, false)).rejects.toMatchObject({ status: 400 });
    expect(m.query.mock.calls.some(([sql]) => sql.includes('DELETE'))).toBe(false);
    await saveMeetingDetails(db, 1, viewer, 2, null, { contacts: [] }, false);
    expect(m.query.mock.calls.some(([sql]) => sql.includes('DELETE') && sql.includes('r.id <>'))).toBe(true);
  });
  it('контакты отфильтрованы на сервере для каждого участника', async () => {
    expect(await readMeetingDetails(db, 1, viewer, 2)).toMatchObject({ agenda: 'Вопросы', reminderMinutes: 25, contacts: [] });
    expect(m.query.mock.calls.some(([sql]) => sql.includes('crm_meeting_contacts') && sql.includes('r.id <>'))).toBe(true);
    m.can.mockResolvedValue(false); m.query.mockClear();
    expect((await readMeetingDetails(db, 1, viewer, 2)).contacts).toEqual([]);
    expect(m.query.mock.calls.some(([sql]) => sql.includes('crm_meeting_contacts'))).toBe(false);
  });
  it('не выдаёт принадлежность скрытой сделки по ошибке публикации', async () => {
    const error = { status: 400, message: 'Сначала свяжите встречу с выбранной сделкой' };
    m.get.mockResolvedValue(null);
    for (const id of [null, 24, 23]) {
      await expect(saveMeetingDetails(db, 1, viewer, 2, id, { outcome }, false)).rejects.toMatchObject(error);
    }
    m.get.mockResolvedValueOnce({ id: 23, objectTypeKey: 'deal', rights: { edit: true } });
    m.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(saveMeetingDetails(db, 1, viewer, 2, 23, { outcome }, false)).rejects.toMatchObject(error);
    expect(m.emit).not.toHaveBeenCalled();
  });

  it('отказывает без права изменения сделки, при другой связи или скрытой дате', async () => {
    await expect(saveMeetingDetails(db, 1, viewer, 2, 24, { outcome }, false)).rejects.toMatchObject({ status: 400 });
    m.get.mockResolvedValueOnce({ objectTypeKey: 'deal', rights: { edit: false } });
    await expect(saveMeetingDetails(db, 1, viewer, 2, 23, { outcome }, false)).rejects.toMatchObject({ status: 403 });
    for (const rule of [{ canView: false, canEdit: true }, { canView: true, canEdit: false }]) {
      m.rules.set('next_contact_date', rule);
      await expect(saveMeetingDetails(db, 1, viewer, 2, 23, { outcome }, false)).rejects.toMatchObject({ status: 403 });
    }
    expect(m.query.mock.calls.some(([sql]) => sql.includes('UPDATE records') || sql.includes('INSERT INTO record_actions'))).toBe(false);
  });
  it('пишет итог только в связанную сделку, не дублирует при повторе и не включает дату в текст', async () => {
    await saveMeetingDetails(db, 1, viewer, 2, 23, { outcome }, false);
    const action = m.query.mock.calls.find(([sql]) => sql.includes('INSERT INTO record_actions'))!;
    expect(action[1][0]).toBe(23);
    expect(action[1][2]).toContain(outcome.text);
    expect(action[1][2]).not.toContain(outcome.nextContactDate);
    expect(m.fields).toHaveBeenCalledWith(7, 'member', ['next_contact_date']);
    const audit = m.query.mock.calls.find(([sql]) => sql.includes("'field_change'"))!;
    expect(JSON.parse(audit[1][2]).changes).toEqual([
      { key: 'next_contact_date', label: 'Дата следующего касания', old: null, new: outcome.nextContactDate },
    ]);
    expect(m.emit).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(m.emit.mock.calls.map(([, event]) => event))).not.toContain(outcome.nextContactDate);
    const saved = m.query.mock.calls.find(([sql]) => sql.includes('SET meeting_result_hash'))![1][3];
    m.query.mockResolvedValueOnce({ rows: [{ type_id: 7, standard_date: true }] })
      .mockResolvedValueOnce({ rows: [{ meeting_result_hash: saved }] });
    await saveMeetingDetails(db, 1, viewer, 2, 23, { outcome }, false);
    expect(m.emit).toHaveBeenCalledTimes(2);
    m.query.mockResolvedValueOnce({ rows: [{ type_id: 7, standard_date: true }] })
      .mockResolvedValueOnce({ rows: [{ meeting_result_hash: 'b'.repeat(64) }] });
    await expect(saveMeetingDetails(db, 1, viewer, 2, 23, { outcome }, false)).rejects.toMatchObject({ status: 409 });
    expect(m.emit).toHaveBeenCalledTimes(2);
  });
});
