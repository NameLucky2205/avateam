import { t } from '@avateam/shared';
import type { Db } from '../db.js';
import { pool, tx } from '../db.js';
import { accountId, getObjectTypeByKey } from '../metamodel.js';
import { getRecord, type Viewer } from '../records.js';
import { assertCanEditFields, can, fieldRuleCache } from '../permissions.js';
import { notifyMany } from '../notifications.js';
import { readMeetingDetails, saveMeetingDetails, type MeetingDetailsInput } from '../calendar/meeting-details.js';
import { allDayContainer } from '../calendar/all-day.js';
import { userTimezone } from '../user-timezone.js';

export interface MeetingCrmInput extends MeetingDetailsInput { title: string; startAt: string; endAt?: string | null; allDay?: boolean; location?: string | null; recordId?: number | null; participantIds?: number[]; }
export type MeetingResponse = 'pending' | 'accepted' | 'declined' | 'tentative';
function error(text: string, status = 400): never { throw Object.assign(new Error(text), { status }); }

export interface MeetingFieldPolicy {
  location: { canView: boolean; canEdit: boolean };
  allDay: { canView: boolean; canEdit: boolean };
}
export async function meetingFieldPolicy(viewer: Viewer): Promise<MeetingFieldPolicy> {
  const allowed = { canView: true, canEdit: true };
  if (viewer.role !== 'member') return { location: allowed, allDay: allowed };
  const type = await getObjectTypeByKey('meeting');
  const rules = type ? await fieldRuleCache(viewer.role)(type.id) : new Map();
  return { location: rules.get('location') ?? allowed, allDay: rules.get('all_day') ?? allowed };
}

// Отдельный запрет нужен и для пустых списков, null и пустой строки — это команды очистки.
function assertMeetingDetailsAccess(viewer: Viewer, input: MeetingCrmInput): void {
  if (!viewer.isStaff && (input.recordId !== undefined || input.participantIds !== undefined ||
    input.agenda !== undefined || input.reminderMinutes !== undefined ||
    input.contacts !== undefined || input.outcome !== undefined)) {
    error('Участники, напоминания и связь с CRM доступны только сотрудникам', 403);
  }
}

export async function validateMeetingCrm(viewer: Viewer, input: MeetingCrmInput): Promise<void> {
  assertMeetingDetailsAccess(viewer, input);
  if (!(await meetingFieldPolicy(viewer)).allDay.canView) error('Отображение встречи в календаре ограничено правами на поле «Весь день»', 403);
  if (input.endAt != null && Date.parse(input.endAt) <= Date.parse(input.startAt)) error('Окончание встречи должно быть позже начала');
  if (input.recordId != null) {
    const linked = await getRecord(input.recordId, viewer);
    if (!linked || !['deal', 'contract', 'counterparty', 'contact', 'task', 'project'].includes(linked.objectTypeKey)) error('Выберите доступную запись для связи со встречей');
  }
  if (input.participantIds?.length) {
    const ids = [...new Set(input.participantIds)];
    const count = (await pool.query(`SELECT count(*)::int AS count FROM users WHERE account_id=$1 AND id=ANY($2::bigint[]) AND status='active' AND type='user' AND kind='staff'`, [await accountId(), ids])).rows[0]?.count;
    if (Number(count) !== ids.length) error('Участники встречи должны быть действующими сотрудниками вашего аккаунта');
  }
}

/** Встреча — одна запись CRM, calendar_events — её календарная проекция. */
export async function syncMeetingCrm(
  db: Db, viewer: Viewer, meetingId: number, input: MeetingCrmInput, linkedId: number | null,
  providedFields: ReadonlySet<string> = new Set(Object.keys(input).filter(key => input[key as keyof MeetingCrmInput] !== undefined)),
  originalInput: MeetingCrmInput = input,
): Promise<number> {
  assertMeetingDetailsAccess(viewer, input);
  const policy = await meetingFieldPolicy(viewer);
  // Иначе одинаковый скрытый текст дал бы 200, а неверная догадка — 403.
  if ((providedFields.has('location') && !policy.location.canView)
    || (providedFields.has('allDay') && !policy.allDay.canView)) error('Изменение скрытого поля встречи запрещено', 403);
  const acc = await accountId();
  const event = (await db.query(`SELECT e.crm_record_id,r.data AS crm_data FROM calendar_events e
    LEFT JOIN records r ON r.id=e.crm_record_id WHERE e.id=$1 AND e.account_id=$2 AND e.owner_user_id=$3 FOR UPDATE OF e`, [meetingId, acc, viewer.userId])).rows[0];
  if (!event) error('Встреча не найдена', 404);
  const location = input.location === undefined ? event.crm_data?.location ?? null : input.location;
  const allDay = input.allDay === undefined ? event.crm_data?.all_day === true : input.allDay;
  const changedFields: string[] = [];
  if (location !== (event.crm_data?.location ?? null)) changedFields.push('location');
  if (allDay !== (event.crm_data?.all_day === true)) changedFields.push('all_day');
  await assertCanEditFields('meeting', viewer.role, changedFields);
  let crmId = event.crm_record_id == null ? null : Number(event.crm_record_id);
  if (crmId == null) {
    if (!await can('meeting', viewer.role, 'create')) error('Недостаточно прав для создания встречи', 403);
    const type = (await db.query("SELECT id FROM object_types WHERE account_id=$1 AND key='meeting'", [acc])).rows[0];
    if (!type) error('Тип «Встреча» ещё не установлен — обратитесь к администратору', 503);
    crmId = Number((await db.query(`INSERT INTO records(account_id,object_type_id,title,author_id,start_at,due_at,data)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id`, [acc, type.id, input.title, viewer.userId, input.startAt, input.endAt ?? null,
      JSON.stringify({ calendar_event_id: meetingId, location, all_day: allDay })])).rows[0].id);
    await db.query('UPDATE calendar_events SET crm_record_id=$2 WHERE id=$1', [meetingId, crmId]);
    await db.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'assignee') ON CONFLICT DO NOTHING", [crmId, viewer.userId]);
    await db.query("INSERT INTO record_actions(record_id,author_id,type,text) VALUES($1,$2,'system','Создана встреча календаря')", [crmId, viewer.userId]);
  } else {
    if (!await can('meeting', viewer.role, 'edit')) error('Редактирование встреч запрещено вашей ролью', 403);
    const record = await getRecord(crmId, viewer);
    if (!record || record.rights?.edit === false) error('Редактирование этой встречи запрещено', 403);
    await db.query(`UPDATE records SET title=$3,start_at=$4,due_at=$5,data=data||$6::jsonb,updated_at=now()
      WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL`, [crmId, acc, input.title, input.startAt, input.endAt ?? null,
      JSON.stringify({ location, all_day: allDay })]);
    await db.query("INSERT INTO record_actions(record_id,author_id,type,text) VALUES($1,$2,'system','Обновлены параметры встречи календаря')", [crmId, viewer.userId]);
  }
  // При правке личной встречи сохраняем существующую внутреннюю связь.
  if (viewer.isStaff || event.crm_record_id == null) {
    await db.query("DELETE FROM record_links WHERE from_id=$1 AND kind='meeting_for'", [crmId]);
    if (linkedId != null) await db.query("INSERT INTO record_links(from_id,to_id,kind) VALUES($1,$2,'meeting_for')", [crmId, linkedId]);
  }
  if (input.participantIds !== undefined) {
    const ids = [...new Set(input.participantIds)].filter(id => id !== viewer.userId);
    const previous = (await db.query('SELECT user_id FROM crm_meeting_participants WHERE account_id=$1 AND meeting_id=$2', [acc, meetingId])).rows.map(row => Number(row.user_id));
    await db.query('DELETE FROM crm_meeting_participants WHERE account_id=$1 AND meeting_id=$2 AND NOT(user_id=ANY($3::bigint[]))', [acc, meetingId, ids]);
    await db.query("DELETE FROM record_assignees WHERE record_id=$1 AND role='participant' AND NOT(user_id=ANY($2::bigint[]))", [crmId, ids]);
    for (const id of ids) {
      await db.query('INSERT INTO crm_meeting_participants(account_id,meeting_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [acc, meetingId, id]);
      await db.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'participant') ON CONFLICT DO NOTHING", [crmId, id]);
    }
    const newIds = ids.filter(id => !previous.includes(id));
    // Внутреннее приглашение не отправляет письмо наружу: почтовая отправка остаётся явным действием.
    if (newIds.length) await notifyMany(acc, newIds, 'assigned', t('Вы приглашены на встречу «{title}». Ответьте в календаре.', { title: input.title }), crmId, db as import('pg').PoolClient);
  }
  await saveMeetingDetails(db, acc, viewer, meetingId, linkedId, originalInput, allDay);
  return crmId;
}

async function meetingForParticipant(id: number, viewer: Viewer) {
  const acc = await accountId();
  const row = (await pool.query(`SELECT e.id,e.owner_user_id,e.crm_record_id FROM calendar_events e
    WHERE e.account_id=$1 AND e.id=$2 AND e.calendar_account_id IS NULL
      AND (e.owner_user_id=$3 OR EXISTS(SELECT 1 FROM crm_meeting_participants p WHERE p.account_id=e.account_id AND p.meeting_id=e.id AND p.user_id=$3))`, [acc, id, viewer.userId])).rows[0];
  if (!row || row.crm_record_id && (!(await meetingFieldPolicy(viewer)).allDay.canView || !await getRecord(Number(row.crm_record_id), viewer))) error('Встреча не найдена', 404);
  return row;
}
export async function meetingParticipants(id: number, viewer: Viewer) {
  if (!viewer.isStaff) error('Встреча не найдена', 404);
  const meeting = await meetingForParticipant(id, viewer);
  const rows = (await pool.query(`SELECT p.user_id AS id,trim(concat_ws(' ',u.name,u.surname)) AS name,p.response,p.responded_at AS "respondedAt"
    FROM crm_meeting_participants p JOIN users u ON u.id=p.user_id AND u.account_id=p.account_id
    WHERE p.account_id=$1 AND p.meeting_id=$2 AND u.kind='staff' ORDER BY name,p.user_id`, [await accountId(), id])).rows;
  const details = await readMeetingDetails(pool, await accountId(), viewer, id);
  return { ...details, participants: rows, canEdit: Number(meeting.owner_user_id) === viewer.userId, crmRecordId: meeting.crm_record_id == null ? null : Number(meeting.crm_record_id) };
}
export async function respondToMeeting(id: number, viewer: Viewer, response: Exclude<MeetingResponse, 'pending'>) {
  if (!viewer.isStaff) error('Встреча не найдена', 404);
  const meeting = await meetingForParticipant(id, viewer); const acc = await accountId();
  await tx(async db => {
    const updated = await db.query(`UPDATE crm_meeting_participants SET response=$4,responded_at=now() WHERE account_id=$1 AND meeting_id=$2 AND user_id=$3 RETURNING user_id`, [acc, id, viewer.userId, response]);
    if (!updated.rowCount) error('Вы не указаны участником встречи', 403);
    if (meeting.crm_record_id) await db.query("INSERT INTO record_actions(record_id,author_id,type,text) VALUES($1,$2,'system',$3)", [meeting.crm_record_id, viewer.userId, `Ответ участника встречи: ${{ accepted: 'принял', declined: 'отклонил', tentative: 'под вопросом' }[response]}`]);
    if (meeting.owner_user_id) await notifyMany(acc, [Number(meeting.owner_user_id)], 'comment', t('Участник ответил на приглашение встречи'), meeting.crm_record_id, db);
  });
  return meetingParticipants(id, viewer);
}


export async function assertMayDeleteMeeting(id: number, viewer: Viewer): Promise<void> {
  const event = await meetingForParticipant(id, viewer);
  if (Number(event.owner_user_id) !== viewer.userId) error('Удалить встречу может её организатор', 403);
  if (event.crm_record_id) {
    if (!await can('meeting', viewer.role, 'delete')) error('Удаление встреч запрещено вашей ролью', 403);
    const record = await getRecord(Number(event.crm_record_id), viewer);
    if (!record || record.rights?.delete === false) error('Удаление этой встречи запрещено', 403);
  }
}

/** Общая карточка CRM меняет ту же встречу, которую рисует календарь. */
export async function syncCalendarFromMeetingRecord(recordId: number, db: Db = pool): Promise<void> {
  const row = (await db.query(`SELECT r.*,e.id AS event_id,e.start_at AS event_start,e.end_at AS event_end,e.all_day AS event_all_day
    FROM records r JOIN object_types ot ON ot.id=r.object_type_id LEFT JOIN calendar_events e ON e.crm_record_id=r.id
    WHERE r.id=$1 AND ot.key='meeting' AND r.start_at IS NOT NULL AND r.deleted_at IS NULL`, [recordId])).rows[0];
  if (!row) return;
  let startAt = new Date(row.start_at).toISOString();
  let endAt = row.due_at == null ? null : new Date(row.due_at).toISOString();
  const allDay = row.data.all_day === true;
  if (allDay) {
    const timezone = await userTimezone(Number(row.author_id));
    // Существующий UTC-контейнер календарной даты не локализуем повторно.
    // Новая дата из общей формы записи приходит моментом в поясе человека.
    if (!row.event_id || !row.event_all_day || new Date(row.event_start).getTime() !== Date.parse(startAt)) startAt = allDayContainer(startAt, timezone);
    if (endAt != null && (!row.event_id || !row.event_all_day || row.event_end == null || new Date(row.event_end).getTime() !== Date.parse(endAt))) endAt = allDayContainer(endAt, timezone);
  }
  if (allDay && endAt != null && Date.parse(endAt) <= Date.parse(startAt)) endAt = null;
  await db.query(`INSERT INTO calendar_events(account_id,owner_user_id,title,start_at,end_at,all_day,location,crm_record_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT(crm_record_id) WHERE crm_record_id IS NOT NULL DO UPDATE SET
      title=EXCLUDED.title,start_at=EXCLUDED.start_at,end_at=EXCLUDED.end_at,location=EXCLUDED.location,all_day=EXCLUDED.all_day,
      reminder_minutes=CASE WHEN EXCLUDED.all_day THEN NULL ELSE calendar_events.reminder_minutes END`,
    [row.account_id,row.author_id,row.title,startAt,endAt,allDay,typeof row.data.location === 'string' ? row.data.location : null,recordId]);
  if (allDay) await db.query('UPDATE records SET start_at=$2,due_at=$3 WHERE id=$1', [recordId,startAt,endAt]);
}

export async function assertMeetingCrmEditor(recordId: number, actorId: number): Promise<void> {
  const event = (await pool.query('SELECT owner_user_id FROM calendar_events WHERE account_id=$1 AND crm_record_id=$2', [await accountId(),recordId])).rows[0];
  if (event && Number(event.owner_user_id) !== actorId) error('Параметры встречи меняет её организатор; участник может изменить свой ответ', 403);
}
export function assertMeetingCrmDates(startAt: string | null | undefined, endAt: string | null | undefined): void {
  if (!startAt || !Number.isFinite(Date.parse(startAt))) error('Укажите дату и время начала встречи');
  if (endAt != null && Date.parse(endAt) <= Date.parse(startAt)) error('Окончание встречи должно быть позже начала');
}
