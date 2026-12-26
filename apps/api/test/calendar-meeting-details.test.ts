import { expect, it } from 'vitest';
import { pool, tx } from '../src/db.js';
import { saveMeetingDetails } from '../src/calendar/meeting-details.js';
import { mergeRecords } from '../src/records-merge.js';
import { accountId } from '../src/metamodel.js';
import { createMeeting, getMeeting, updateMeeting } from '../src/calendar/model.js';
import { meetingParticipants } from '../src/crm/meetings.js';
import { sendMeetingReminder } from '../src/calendar/meeting-reminders.js';
import { testActorId } from './task-fixture.js';

it('сохраняет встречу, ответы контактов и один итог сделки, проверяет срок при одновременных тиках', { timeout: 60_000 }, async () => {
  const account = await accountId();
  const viewer = { userId: await testActorId(), role: 'owner' as const, isStaff: true };
  const title = 'MeetingCRM-' + crypto.randomUUID();
  const ids: number[] = [];
  let eventId: number | undefined;
  async function makeRecord(key: string) {
    const row = (await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id,data)
      SELECT $1,id,$2,$3,'{}'::jsonb FROM object_types WHERE account_id=$1 AND key=$4 RETURNING id`,
    [account, title, viewer.userId, key])).rows[0];
    const id = Number(row.id);
    ids.push(id);
    return id;
  }
  try {
    const dealId = await makeRecord('deal');
    const contactId = await makeRecord('contact');
    const input = {
      title, startAt: new Date(Date.now() + 15 * 60_000).toISOString(), recordId: dealId,
      agenda: 'Сверить даты', reminderMinutes: 30, contacts: [{ id: contactId, response: 'tentative' as const }],
    };
    const created = await createMeeting(viewer, input);
    eventId = Number(created.id.split(':')[1]);
    const crmId = Number(created.crmRecordId);
    ids.push(crmId);
    expect((await getMeeting(viewer, eventId))?.recordId).toBe(dealId);
    expect(await meetingParticipants(eventId, viewer)).toMatchObject({
      agenda: input.agenda, reminderMinutes: 30,
      contacts: [{ id: contactId, title, response: 'tentative' }],
    });
    const outcome = { dealId, text: title, nextContactDate: '2031-02-02', operationId: crypto.randomUUID() };
    const patch = { title, startAt: input.startAt, outcome };
    await updateMeeting(viewer, eventId, patch);
    // Потеряли ответ и исправили встречу в том же окне. Обновлённую форму
    // нельзя считать точным повтором и сообщать об успешном сохранении.
    for (const change of [
      { title: title + ' новый' }, { startAt: new Date(Date.parse(input.startAt) + 60_000).toISOString() },
      { agenda: 'Другая повестка' }, { participantIds: [] }, { location: null }, { reminderMinutes: null },
    ]) {
      await expect(updateMeeting(viewer, eventId, { ...patch, ...change })).rejects.toMatchObject({ status: 409 });
    }
    await updateMeeting(viewer, eventId, { title, startAt: input.startAt, location: 'Зал' });
    await updateMeeting(viewer, eventId, patch);
    expect(await getMeeting(viewer, eventId)).toMatchObject({ title, location: 'Зал' });
    const deal = (await pool.query('SELECT data FROM records WHERE id=$1', [dealId])).rows[0];
    expect(deal.data.next_contact_date).toBe(outcome.nextContactDate);
    const actions = (await pool.query(`SELECT text FROM record_actions WHERE record_id=$1 AND text LIKE $2`, [dealId, '%' + title])).rows;
    expect(actions).toHaveLength(1);
    expect(actions[0].text).not.toContain(outcome.nextContactDate);
    const history = await pool.query("SELECT payload FROM record_actions WHERE record_id=$1 AND type='field_change'", [dealId]);
    expect(history.rows).toHaveLength(1);
    expect(history.rows[0].payload.changes[0]).toMatchObject({ key: 'next_contact_date', old: null, new: outcome.nextContactDate });

    const versionA = (await meetingParticipants(eventId, viewer)).outcomeVersion;
    expect(versionA).toMatch(/^[a-f0-9]{64}$/);
    const second = { ...patch, title: title + ' Б', outcome: {
      ...outcome, operationId: crypto.randomUUID(), version: versionA, text: title + ' Б', nextContactDate: '2031-02-05',
    } };
    await Promise.all([updateMeeting(viewer, eventId, second), updateMeeting(viewer, eventId, second)]);
    await expect(updateMeeting(viewer, eventId, patch)).rejects.toMatchObject({ status: 409 });
    const readDate = async () => (await pool.query('SELECT data FROM records WHERE id=$1', [dealId])).rows[0].data.next_contact_date;
    const results = await pool.query("SELECT text FROM record_actions WHERE record_id=$1 AND type='system' ORDER BY id", [dealId]);
    expect(results.rows.map(r => r.text)).toEqual(['Итог встречи. ' + title, 'Итог встречи. ' + second.outcome.text]);
    expect(await readDate()).toBe(second.outcome.nextContactDate);
    expect((await getMeeting(viewer, eventId))?.title).toBe(second.title);
    const versionB = (await meetingParticipants(eventId, viewer)).outcomeVersion;
    expect(versionB).not.toBe(versionA);
    await updateMeeting(viewer, eventId, { ...patch, outcome: { ...outcome, operationId: crypto.randomUUID(), version: versionB } });
    expect(await readDate()).toBe(outcome.nextContactDate);
    await expect(updateMeeting(viewer, eventId, second)).rejects.toMatchObject({ status: 409 });
    await Promise.all([sendMeetingReminder(account, eventId), sendMeetingReminder(account, eventId)]);
    async function notified() {
      return (await pool.query('SELECT reminded_start_at = start_at AS sent FROM calendar_events WHERE id=$1', [eventId])).rows[0].sent;
    }
    expect(await notified()).toBe(true);
    const notes = await pool.query("SELECT id FROM notifications WHERE record_id=$1 AND type='reminder'", [crmId]);
    expect(notes.rows.length).toBeLessThanOrEqual(1);
    await updateMeeting(viewer, eventId, { title, startAt: new Date(Date.now() + 120 * 60_000).toISOString() });
    await sendMeetingReminder(account, eventId);
    expect(await notified()).toBe(false);
    expect(await meetingParticipants(eventId, viewer)).toMatchObject({ contacts: [{ id: contactId }] });
    // У основной карточки ещё нет ответа. Два объединения подряд не теряют решение участника.
    const main = await makeRecord('contact');
    const final = await makeRecord('contact');
    await pool.query(`INSERT INTO crm_meeting_contacts(account_id,meeting_id,contact_id,response)
      VALUES ($1,$2,$3,'pending'), ($1,$2,$4,'declined')`, [account, eventId, main, final]);
    await mergeRecords(contactId, main, viewer);
    const answers = async () => (await pool.query(
      'SELECT contact_id, response FROM crm_meeting_contacts WHERE account_id=$1 AND meeting_id=$2 ORDER BY contact_id',
      [account, eventId])).rows;
    expect(await answers()).toEqual([{ contact_id: main, response: 'tentative' }, { contact_id: final, response: 'declined' }]);
    await mergeRecords(main, final, viewer);
    expect(await answers()).toEqual([{ contact_id: final, response: 'declined' }]);

    // Первое соединение уже записало ответ и удерживает FOR SHARE. Второе
    // обязано дождаться его фиксации, прежде чем выбрать переносимые ответы.
    const extra = await makeRecord('contact');
    const target = await makeRecord('contact');
    const meetingId = eventId;
    const { merged, waited } = await tx(async writer => {
      await saveMeetingDetails(writer, account, viewer, meetingId, dealId, {
        contacts: [{ id: final, response: 'declined' }, { id: extra, response: 'accepted' }],
      }, false);
      let finished = false;
      const merged = mergeRecords(extra, target, viewer).then(
        () => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }),
      ).finally(() => { finished = true; });
      const until = Date.now() + 10_000;
      let waited = false;
      while (!finished && Date.now() < until) {
        const locks = await writer.query(`SELECT 1 FROM pg_locks WHERE NOT granted
          AND pg_backend_pid()=ANY(pg_blocking_pids(pid)) LIMIT 1`);
        if (locks.rowCount) { waited = true; break; }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return { merged, waited };
    });
    const result = await merged;
    if (!result.ok) throw result.error;
    expect(waited).toBe(true);
    expect(await answers()).toEqual([{ contact_id: final, response: 'declined' }, { contact_id: target, response: 'accepted' }]);
  } finally {
    if (eventId) await pool.query('DELETE FROM calendar_events WHERE account_id=$1 AND id=$2', [account, eventId]);
    if (ids.length) {
      await pool.query('DELETE FROM notifications WHERE account_id=$1 AND record_id=ANY($2::bigint[])', [account, ids]);
      await pool.query('DELETE FROM records WHERE account_id=$1 AND id=ANY($2::bigint[])', [account, ids]);
    }
  }
});
