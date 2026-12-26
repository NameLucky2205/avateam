import { createHash } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import type { Db } from '../db.js';
import type { CalendarEventInput } from './model.js';
import { emit } from '../events.js';
import { can, assertCanEditFields, fieldRuleCache } from '../permissions.js';
import { getRecord, recordReadScopeSql, type Viewer } from '../records.js';

const positiveId = z.number().int().positive().safe();
export const meetingDetailsSchema = z.object({
  agenda: z.string().trim().max(4000).nullable().optional(),
  reminderMinutes: z.number().int().min(1).max(10080).nullable().optional(),
  contacts: z.array(z.object({
    id: positiveId,
    response: z.enum(['pending', 'accepted', 'declined', 'tentative']),
  }).strict()).max(50).refine(rows => new Set(rows.map(r => r.id)).size === rows.length, 'Контакт в списке повторяется').optional(),
  outcome: z.object({
    dealId: positiveId, text: z.string().trim().min(1).max(4000),
    nextContactDate: z.string().date().optional(),
    operationId: z.string().uuid().optional(),
    version: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
  }).strict().optional(),
});

export type MeetingDetailsInput = z.infer<typeof meetingDetailsSchema>;
function fail(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }

function outcomeVersion(hash?: string | null): string | null {
  return hash ? createHash('sha256').update('meeting-outcome:' + hash).digest('hex') : null;
}

// Под блокировкой встречи проверяем версию до любых изменений. Повтор принятой
// операции безопасен, а вернуть прежний текст можно только с новой версией.
export function nextOutcomeHash(
  id: number, previous: string | null, outcome: NonNullable<MeetingDetailsInput['outcome']>, input: Partial<CalendarEventInput>,
): string | null {
  // Запрос целиком, до подстановки текущих значений встречи. Пропущенное
  // поле и явную очистку отличаем, порядок ключей и часовой пояс — нет.
  const hash = createHash('sha256').update(JSON.stringify({
    id, title: input.title, startAt: input.startAt && Date.parse(input.startAt),
    endAt: input.endAt == null ? input.endAt : Date.parse(input.endAt),
    location: input.location, allDay: input.allDay, recordId: input.recordId,
    agenda: input.agenda, reminderMinutes: input.reminderMinutes,
    participantIds: input.participantIds && [...new Set(input.participantIds)].sort((a, b) => a - b),
    contacts: input.contacts?.map(({ id, response }) => ({ id, response })).sort((a, b) => a.id - b.id),
    outcome: [outcome.version, outcome.operationId, outcome.dealId, outcome.text, outcome.nextContactDate],
  })).digest('hex');
  if (previous === hash) return null;
  if ((outcome.version ?? null) !== outcomeVersion(previous)) {
    fail(409, 'Итог встречи уже изменился. Откройте встречу заново и проверьте дату следующего касания.');
  }
  return hash;
}

// Привязка контакта к встрече не предоставляет доступ к самому контакту.
function contactsSql(viewer: Viewer, params: unknown[]): string {
  return `r.account_id=$1 AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
    AND EXISTS (SELECT 1 FROM object_types ot WHERE ot.id=r.object_type_id AND ot.account_id=$1 AND ot.key='contact')
    ${recordReadScopeSql(viewer, params)}`;
}

export async function readMeetingDetails(db: Db, account: number, viewer: Viewer, id: number) {
  const row = (await db.query(`SELECT meeting_agenda AS agenda, reminder_minutes AS minutes,
      CASE WHEN owner_user_id=$3 THEN meeting_result_hash END AS result_hash
    FROM calendar_events WHERE account_id=$1 AND id=$2 AND calendar_account_id IS NULL`, [account, id, viewer.userId])).rows[0];
  const params = [account, id];
  const contacts = await can('contact', viewer.role, 'view')
    ? (await db.query(`SELECT r.id,r.title,c.response FROM crm_meeting_contacts c JOIN records r ON r.id=c.contact_id
        WHERE c.account_id=$1 AND c.meeting_id=$2 AND ${contactsSql(viewer, params)} ORDER BY r.title,r.id`, params)).rows : [];
  return { contacts, agenda: row?.agenda ?? null, reminderMinutes: row?.minutes ?? null, outcomeVersion: outcomeVersion(row?.result_hash) };
}

async function replaceVisibleContacts(db: Db, account: number, viewer: Viewer, id: number, contacts: NonNullable<MeetingDetailsInput['contacts']>) {
  if (!await can('contact', viewer.role, 'view')) fail(403, 'Нет доступа к контактам');
  const ids = contacts.map(item => item.id);
  if (ids.length) {
    const params: unknown[] = [account, ids];
    const visible = await db.query(`SELECT r.id FROM records r WHERE r.id=ANY($2::bigint[]) AND ${contactsSql(viewer, params)}
      ORDER BY r.id FOR SHARE OF r`, params);
    if (visible.rows.length !== ids.length) fail(400, 'Выберите доступные контакты');
  }
  // Невидимые организатору контакты остаются на месте при изменении других ответов.
  const params: unknown[] = [account, id, ids];
  await db.query(`DELETE FROM crm_meeting_contacts c USING records r
    WHERE c.account_id=$1 AND c.meeting_id=$2 AND r.id=c.contact_id AND NOT (r.id=ANY($3::bigint[]))
      AND ${contactsSql(viewer, params)}`, params);
  if (ids.length) await db.query(`INSERT INTO crm_meeting_contacts (account_id,meeting_id,contact_id,response)
    SELECT $1,$2,t.id,t.response FROM unnest($3::bigint[],$4::text[]) AS t(id,response)
    ON CONFLICT (account_id,meeting_id,contact_id) DO UPDATE SET response=excluded.response`,
  [account, id, ids, contacts.map(entry => entry.response)]);
}

async function publishOutcome(db: Db, account: number, viewer: Viewer, id: number, linkedId: number | null,
  outcome: NonNullable<MeetingDetailsInput['outcome']>, input: MeetingDetailsInput) {
  // Запрашиваем только выбранную сделку. Скрытая связь не должна подтверждать угаданный номер.
  const linkError = 'Сначала свяжите встречу с выбранной сделкой';
  const deal = await getRecord(outcome.dealId, viewer);
  if (!deal || deal.objectTypeKey !== 'deal' || linkedId !== outcome.dealId) fail(400, linkError);
  const params: unknown[] = [account, linkedId];
  const row = (await db.query(`SELECT r.object_type_id AS type_id, r.data->>'next_contact_date' AS previous_date,
      EXISTS(SELECT 1 FROM fields f WHERE f.object_type_id=r.object_type_id AND f.account_id=$1 AND f.key='next_contact_date'
        AND f.type='date' AND f.options->>'meetingNextContact'='true'
        AND NOT (f.options ?| ARRAY['hidden','retired','readOnly','readonly','formula'])) AS standard_date
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id
    WHERE r.account_id=$1 AND r.id=$2 AND ot.key='deal' AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
      ${recordReadScopeSql(viewer, params)} FOR UPDATE OF r`, params)).rows[0];
  if (!row) fail(400, linkError);
  if (!deal.rights?.edit || !await can('deal', viewer.role, 'edit')) {
    fail(403, 'Нет права записать итог в эту сделку');
  }

  if (outcome.nextContactDate) {
    const rule = (await fieldRuleCache(viewer.role)(row.type_id)).get('next_contact_date');
    if (!row.standard_date || (rule && (!rule.canEdit || !rule.canView))) fail(403, 'Нельзя изменить дату следующего касания');
    await assertCanEditFields(row.type_id, viewer.role, ['next_contact_date']);
  }
  const current = (await db.query(`SELECT meeting_result_hash FROM calendar_events
    WHERE account_id=$1 AND id=$2 AND owner_user_id=$3 FOR UPDATE`, [account, id, viewer.userId])).rows[0];
  if (!current) fail(404, 'Встреча не найдена');
  const hash = nextOutcomeHash(id, current.meeting_result_hash, outcome, input);
  if (!hash) return;
  await db.query(`UPDATE calendar_events SET meeting_result_hash=$4
    WHERE account_id=$1 AND id=$2 AND owner_user_id=$3`,
  [account, id, viewer.userId, hash]);
  const changed: string[] = [];
  if (outcome.nextContactDate && row.previous_date !== outcome.nextContactDate) {
    changed.push('next_contact_date');
    await db.query(`UPDATE records SET data=jsonb_set(COALESCE(data,'{}'::jsonb),'{next_contact_date}',to_jsonb($3::text)),updated_at=now()
      WHERE account_id=$1 AND id=$2`, [account, linkedId, outcome.nextContactDate]);
  }
  // В публичный для читателей сделки текст не копируем повестку, участников, дату или ссылку на встречу.
  await db.query(`INSERT INTO record_actions (record_id,author_id,type,text)
    VALUES ($1,$2,'system',$3)`, [linkedId, viewer.userId, 'Итог встречи. ' + outcome.text]);
  await emit(db as pg.PoolClient, {
    accountId: account, aggregateType: 'record', aggregateId: linkedId, type: 'record.updated', actorId: viewer.userId,
    payload: { recordId: linkedId, meetingResult: true, changed },
  });
  if (changed.length) {
    // Значения остаются в штатной записи field_change, которую фильтрует видимость поля.
    const changes = [{ key: 'next_contact_date', label: 'Дата следующего касания', old: row.previous_date ?? null, new: outcome.nextContactDate }];
    await db.query(`INSERT INTO record_actions (record_id,author_id,type,payload)
      VALUES ($1,$2,'field_change',$3)`, [linkedId, viewer.userId, JSON.stringify({ changes })]);
    await emit(db as pg.PoolClient, {
      accountId: account, aggregateType: 'record', aggregateId: linkedId, type: 'record.field_changed', actorId: viewer.userId,
      payload: { recordId: linkedId, changed, actualChanged: changed },
    });
  }
}

// Вызывается после проверки организатора, прав на встречу и блокировки calendar_events в syncMeetingCrm.
export async function saveMeetingDetails(db: Db, account: number, viewer: Viewer, id: number, linkedId: number | null,
  input: MeetingDetailsInput, allDay: boolean) {
  if (allDay && input.reminderMinutes != null) fail(400, 'Для напоминания задайте время начала встречи');
  if (input.agenda !== undefined || input.reminderMinutes !== undefined || allDay) {
    await db.query(`UPDATE calendar_events SET
      meeting_agenda=CASE WHEN $4 THEN $5::text ELSE meeting_agenda END,
      reminder_minutes=CASE WHEN $6 THEN $7::smallint ELSE reminder_minutes END
      WHERE account_id=$1 AND id=$2 AND owner_user_id=$3`,
    [account, id, viewer.userId, input.agenda !== undefined, input.agenda || null,
      allDay || input.reminderMinutes !== undefined, input.reminderMinutes ?? null]);
  }
  if (input.contacts !== undefined) await replaceVisibleContacts(db, account, viewer, id, input.contacts);
  if (input.outcome) await publishOutcome(db, account, viewer, id, linkedId, input.outcome, input);
}
