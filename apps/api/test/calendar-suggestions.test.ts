import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { putFile, removeFile } from '../src/files/storage.js';
import { acceptCalendarSuggestion, dismissCalendarSuggestion, listCalendarSuggestions } from '../src/calendar/suggestions.js';

const SLOW = { timeout: 60_000 };
const MARK = `CALSUG-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const INVITATION = 'Встреча 06.10.2030 в 15:30\nhttps://telemost.yandex.ru/j/calendar-test';
let acc: number;
let viewer: Viewer;
let other: Viewer;
let external: Viewer;
let mailbox: number;
let otherMailbox: number;
let objectTypeId: number;
let teamId: number;
let otherTeamId: number;
let recordId: number;
let otherRecordId: number;
let privateRecordId: number;
let hiddenFieldRecordId: number;
let commentId: number;
let hiddenCommentId: number;
let mailId: number;
let bareMailId: number;
let icsMailId: number;
let otherMailId: number;
let spamMailId: number;
let revokedMailId: number;
let newsletterMailId: number;
let dupMailId: number;
let mailCopyCommentId: number;
let storageKey: string;

async function user(suffix: string, kind = 'staff'): Promise<Viewer> {
  const row = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind) VALUES ($1, $2, $3, 'member', $4) RETURNING id`,
    [acc, `${MARK}-${suffix}`, suffix, kind],
  )).rows[0];
  return { userId: row.id, role: 'member', isStaff: kind === 'staff' };
}

async function mail(boxId: number, text: string, folder = 'inbox'): Promise<number> {
  return (await pool.query(
    `INSERT INTO email_messages (account_id, mailbox_id, direction, folder, from_email, subject, body_text)
     VALUES ($1, $2, 'in', $3, 'organizer@example.test', $4, $5) RETURNING id`,
    [acc, boxId, folder, `${MARK} встреча`, text],
  )).rows[0].id;
}

async function record(authorId: number, team: number, data: Record<string, unknown>): Promise<number> {
  return (await pool.query(
    `INSERT INTO records (account_id, object_type_id, author_id, team_id, title, data)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb) RETURNING id`,
    [acc, objectTypeId, authorId, team, `${MARK} карточка`, JSON.stringify(data)],
  )).rows[0].id;
}

beforeAll(async () => {
  acc = await accountId();
  viewer = await user('viewer');
  other = await user('other');
  external = await user('external', 'client');
  objectTypeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base) VALUES ($1, $2, $2, 'task') RETURNING id`, [acc, MARK],
  )).rows[0].id;
  teamId = (await pool.query('INSERT INTO teams (account_id, name) VALUES ($1, $2) RETURNING id', [acc, `${MARK}-team`])).rows[0].id;
  otherTeamId = (await pool.query('INSERT INTO teams (account_id, name) VALUES ($1, $2) RETURNING id', [acc, `${MARK}-other-team`])).rows[0].id;
  recordId = await record(viewer.userId, teamId, { description: INVITATION });
  otherRecordId = await record(viewer.userId, otherTeamId, { description: INVITATION });
  privateRecordId = await record(other.userId, otherTeamId, { description: INVITATION });
  hiddenFieldRecordId = await record(viewer.userId, teamId, { body: INVITATION });
  await pool.query(
    `INSERT INTO field_permissions (account_id, object_type_id, field_key, role, can_view, can_edit)
     VALUES ($1, $2, 'body', 'member', false, false)`, [acc, objectTypeId],
  );
  await pool.query(
    `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'participant'), ($1, $3, 'participant')`,
    [recordId, other.userId, external.userId],
  );
  commentId = (await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, text) VALUES ($1, $2, 'comment', $3) RETURNING id`,
    [recordId, viewer.userId, INVITATION],
  )).rows[0].id;
  hiddenCommentId = (await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, is_hidden) VALUES ($1, $2, 'comment', $3, true) RETURNING id`,
    [recordId, viewer.userId, INVITATION],
  )).rows[0].id;
  mailbox = (await pool.query(
    'INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1, $2, $3) RETURNING id',
    [acc, viewer.userId, `${MARK}-viewer@example.test`],
  )).rows[0].id;
  otherMailbox = (await pool.query(
    'INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1, $2, $3) RETURNING id',
    [acc, other.userId, `${MARK}-other@example.test`],
  )).rows[0].id;
  mailId = await mail(mailbox, INVITATION);
  bareMailId = await mail(mailbox, 'https://zoom.us/j/123456');
  otherMailId = await mail(otherMailbox, INVITATION);
  spamMailId = await mail(mailbox, INVITATION, 'spam');
  revokedMailId = await mail(mailbox, INVITATION);
  icsMailId = await mail(mailbox, 'Файл приглашения приложен');
  // Жучок №123: рассылка с приглашением, повтор письма в ящике и копия письма
  // в ленте записи предложениями не становятся.
  newsletterMailId = await mail(mailbox, INVITATION);
  await pool.query(`UPDATE email_messages SET category = 'newsletter' WHERE id = $1`, [newsletterMailId]);
  dupMailId = await mail(mailbox, INVITATION);
  await pool.query(`UPDATE email_messages SET message_id = $2 WHERE id = $1`, [dupMailId, `<${MARK}@x.test>#dup${dupMailId}`]);
  mailCopyCommentId = (await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'email', $3, $4::jsonb) RETURNING id`,
    [recordId, viewer.userId, INVITATION, JSON.stringify({ messageId: mailId })],
  )).rows[0].id;
  const file = await putFile(Buffer.from(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${MARK}\r\nSUMMARY:Встреча из ICS\r\nDTSTART;TZID=Europe/Moscow:20301006T150000\r\nDTEND;TZID=Europe/Moscow:20301006T160000\r\nLOCATION:https://zoom.us/j/789\r\nEND:VEVENT\r\nEND:VCALENDAR`));
  storageKey = file.storageKey;
  await pool.query(
    `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes, storage_key)
     VALUES ($1, 'invite.ics', 'text/calendar', $2, $3)`, [icsMailId, file.size, storageKey],
  );
}, SLOW.timeout);

afterAll(async () => {
  if (!viewer) return;
  const meetings = (await pool.query('DELETE FROM calendar_events WHERE owner_user_id = ANY($1::bigint[]) RETURNING crm_record_id', [[viewer.userId, other.userId, external.userId]])).rows;
  const crmIds = meetings.flatMap(row => row.crm_record_id == null ? [] : [Number(row.crm_record_id)]);
  if (crmIds.length) await pool.query('DELETE FROM records WHERE id=ANY($1::bigint[])', [crmIds]);
  await pool.query('DELETE FROM records WHERE object_type_id = $1', [objectTypeId]);
  await pool.query('DELETE FROM field_permissions WHERE object_type_id = $1', [objectTypeId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [objectTypeId]);
  await pool.query('DELETE FROM teams WHERE id = ANY($1::bigint[])', [[teamId, otherTeamId]]);
  await pool.query('DELETE FROM email_mailboxes WHERE id = ANY($1::bigint[])', [[mailbox, otherMailbox]]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [[viewer.userId, other.userId, external.userId]]);
  if (storageKey) await removeFile(storageKey);
}, SLOW.timeout);

describe('предложения календаря из доступных источников', () => {
  it('находит письмо и приложенное ICS без открытия почтовой карточки', SLOW, async () => {
    const result = await listCalendarSuggestions(viewer, { limit: 50 });
    expect(result.items.map((item) => item.id)).toContain(`mail:${mailId}`);
    expect(result.items.find((item) => item.id === `mail:${icsMailId}`)).toMatchObject({
      title: 'Встреча из ICS', startAt: '2030-10-06T12:00:00.000Z', endAt: '2030-10-06T13:00:00.000Z', fromIcs: true,
    });
    expect(result.items.map((item) => item.id)).not.toContain(`mail:${otherMailId}`);
    expect(result.items.map((item) => item.id)).not.toContain(`mail:${spamMailId}`);
  });

  it('рассылки, повторы письма и копии письма в лентах не предлагаются (жучок №123)', SLOW, async () => {
    const ids = (await listCalendarSuggestions(viewer, { limit: 50 })).items.map((item) => item.id);
    expect(ids).toContain(`mail:${mailId}`);
    expect(ids).not.toContain(`mail:${newsletterMailId}`);
    expect(ids).not.toContain(`mail:${dupMailId}`);
    expect(ids).not.toContain(`comment:${mailCopyCommentId}`);
  });

  it('сохраняет запись и сообщение, но не раскрывает чужую запись и скрытое поле', SLOW, async () => {
    const result = await listCalendarSuggestions(viewer, { limit: 50 });
    const ids = result.items.map((item) => item.id);
    expect(ids).toContain(`record:${recordId}`);
    expect(ids).toContain(`comment:${commentId}`);
    expect(ids).not.toContain(`record:${privateRecordId}`);
    expect(ids).not.toContain(`record:${hiddenFieldRecordId}`);
    expect(result.items.find((item) => item.id === `comment:${commentId}`)?.recordId).toBe(recordId);
  });

  it('внешний участник видит публичное сообщение, но не внутреннее', SLOW, async () => {
    const ids = (await listCalendarSuggestions(external, { limit: 50 })).items.map((item) => item.id);
    expect(ids).toContain(`comment:${commentId}`);
    expect(ids).not.toContain(`comment:${hiddenCommentId}`);
    await expect(acceptCalendarSuggestion(external, `comment:${hiddenCommentId}`)).rejects.toMatchObject({ status: 404 });
    await expect(dismissCalendarSuggestion(external, `comment:${hiddenCommentId}`)).rejects.toMatchObject({ status: 404 });
  });

  it('фильтр команды сужает только видимые записи доски', SLOW, async () => {
    const ids = (await listCalendarSuggestions(viewer, { teamId, limit: 50 })).items.map((item) => item.id);
    expect(ids).toContain(`record:${recordId}`);
    expect(ids).not.toContain(`record:${otherRecordId}`);
    expect(ids).toContain(`mail:${mailId}`);
    expect((await listCalendarSuggestions(other, { teamId: otherTeamId, limit: 50 })).items.map((item) => item.id))
      .not.toContain(`record:${otherRecordId}`);
  });

  it('объясняет ограниченный список через truncated', SLOW, async () => {
    const result = await listCalendarSuggestions(viewer, { limit: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });
});

describe('личные решения о приглашении', () => {
  it('два одновременных принятия создают одну встречу и сохраняют связь с записью', SLOW, async () => {
    const [first, second] = await Promise.all([
      acceptCalendarSuggestion(viewer, `comment:${commentId}`),
      acceptCalendarSuggestion(viewer, `comment:${commentId}`),
    ]);
    expect(first.id).toBe(second.id);
    expect(first.recordId).toBe(recordId);
    const count = (await pool.query(
      'SELECT count(*)::int AS n FROM calendar_events WHERE owner_user_id = $1 AND record_id = $2', [viewer.userId, recordId],
    )).rows[0].n;
    expect(count).toBe(1);
    expect((await listCalendarSuggestions(viewer, { limit: 50 })).items.map((item) => item.id)).not.toContain(`comment:${commentId}`);
    expect((await listCalendarSuggestions(other, { limit: 50 })).items.map((item) => item.id)).toContain(`comment:${commentId}`);
    await expect(dismissCalendarSuggestion(viewer, `comment:${commentId}`)).rejects.toMatchObject({ status: 409 });
  });

  it('отказ сохраняется только у того, кто отклонил приглашение', SLOW, async () => {
    await dismissCalendarSuggestion(viewer, `record:${recordId}`);
    await dismissCalendarSuggestion(viewer, `record:${recordId}`);
    expect((await listCalendarSuggestions(viewer, { limit: 50 })).items.map((item) => item.id)).not.toContain(`record:${recordId}`);
    expect((await listCalendarSuggestions(other, { limit: 50 })).items.map((item) => item.id)).toContain(`record:${recordId}`);
    await expect(acceptCalendarSuggestion(viewer, `record:${recordId}`)).rejects.toMatchObject({ status: 409 });
  });

  it('у ссылки без времени требует ручное время и откатывает незавершённое решение', SLOW, async () => {
    await expect(acceptCalendarSuggestion(viewer, `mail:${bareMailId}`)).rejects.toMatchObject({ status: 400 });
    expect((await pool.query('SELECT status FROM calendar_suggestion_states WHERE user_id = $1 AND source_kind = $2 AND source_id = $3',
      [viewer.userId, 'mail', bareMailId])).rows).toHaveLength(0);
    const event = await acceptCalendarSuggestion(viewer, `mail:${bareMailId}`, { startAt: '2030-10-06T12:00:00Z' });
    expect(event.startAt).toBe('2030-10-06T12:00:00.000Z');
    expect(event.location).toContain('https://zoom.us/j/123456');
  });

  it('повторно проверяет доступ после переноса письма в другой ящик', SLOW, async () => {
    await pool.query('UPDATE email_messages SET mailbox_id = $2 WHERE id = $1', [revokedMailId, otherMailbox]);
    await expect(acceptCalendarSuggestion(viewer, `mail:${revokedMailId}`)).rejects.toMatchObject({ status: 404 });
    await expect(dismissCalendarSuggestion(viewer, `mail:${revokedMailId}`)).rejects.toMatchObject({ status: 404 });
  });

  it('наблюдатель добавляет личную встречу, не изменяя исходную запись', SLOW, async () => {
    const observedId = await record(viewer.userId, teamId, { description: INVITATION });
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'auditor')`, [observedId, other.userId]);
    const before = (await pool.query('SELECT title, data FROM records WHERE id = $1', [observedId])).rows[0];
    const event = await acceptCalendarSuggestion(other, `record:${observedId}`);
    expect(event.recordId).toBe(observedId);
    expect((await pool.query('SELECT title, data FROM records WHERE id = $1', [observedId])).rows[0]).toEqual(before);
  });

  it('контекст другого аккаунта не читает источники и решения', SLOW, async () => {
    await runWithAccount(999_999, async () => {
      expect((await pool.query('SELECT * FROM calendar_suggestion_states WHERE user_id = $1', [viewer.userId])).rows).toHaveLength(0);
      await expect(dismissCalendarSuggestion(viewer, `mail:${mailId}`)).rejects.toMatchObject({ status: 404 });
    });
  });
});
