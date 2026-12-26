// Файл встречи (.ics) и почтовые приглашения сотрудникам.
//
//   • icsForMeeting  — текст .ics для скачивания (METHOD:PUBLISH).
//   • sendInvites    — письмо-приглашение (METHOD:REQUEST) с вложением .ics
//     каждому выбранному сотруднику. Отправка идёт через тот же внешний ящик,
//     что и обычная почта пользователя (defaultExternalSmtp), — приглашение
//     приходит от реального адреса организатора, а не от «системы».

import { intlLocale, t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { localizeAllDay } from './all-day.js';
import { userTimezone } from '../user-timezone.js';
import { getRecord, type Viewer } from '../records.js';
import { can } from '../permissions.js';
import { runWithActorPermissions } from '../permission-context.js';
import { meetingFieldPolicy } from '../crm/meetings.js';
import { defaultExternalSmtp } from '../email/external-accounts.js';
import { smtpProviderFromConfig } from '../email/provider.js';
import { microsoftAnchorFor, sendViaGraph } from '../email/graph-send.js';
import { buildIcs, icsFileName, type IcsAttendee } from './ics-export.js';

/** Встреча + организатор — то, что нужно для .ics. */
interface MeetingRow {
  id: number;
  title: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  ownerUserId: number;
  crmRecordId: number | null;
  crmMayEdit?: boolean;
}

async function loadMeeting(acc: number, id: number, viewer: Viewer): Promise<MeetingRow | null> {
  const row = (await pool.query(
    `SELECT e.id, e.title, e.start_at AS "startAt", e.end_at AS "endAt",
            e.all_day AS "allDay", e.location,
            e.owner_user_id AS "ownerUserId", e.crm_record_id AS "crmRecordId",
            NULLIF(TRIM(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), '') AS "ownerName",
            COALESCE(NULLIF(u.email,''), mb.email_address) AS "ownerEmail"
       FROM calendar_events e
       LEFT JOIN users u ON u.id = e.owner_user_id
       LEFT JOIN email_mailboxes mb ON mb.user_id = e.owner_user_id AND mb.account_id = e.account_id
      WHERE e.account_id = $1 AND e.id = $2 AND e.calendar_account_id IS NULL
        AND (e.owner_user_id=$3 OR EXISTS (
          SELECT 1 FROM crm_meeting_participants p
           WHERE p.account_id=e.account_id AND p.meeting_id=e.id AND p.user_id=$3))
      LIMIT 1`,
    [acc, id, viewer.userId]
  )).rows[0] as MeetingRow | undefined;
  if (row?.crmRecordId != null) {
    const record = await getRecord(row.crmRecordId, viewer);
    if (!record) return null;
    row.crmMayEdit = record.rights?.edit === true;
    const fields = await meetingFieldPolicy(viewer);
    if (!fields.allDay.canView) return null;
    if (!fields.location.canView) row.location = null;
  }
  return row ?? null;
}

/** UID стабилен для встречи: повторная отправка обновляет событие, а не плодит копии. */
function uidOf(acc: number, meetingId: number): string {
  return `meeting-${acc}-${meetingId}@avateam`;
}

export interface IcsFile { filename: string; content: string }

/** .ics для скачивания (без приглашения — просто файл встречи). */
export async function icsForMeeting(viewer: Viewer, id: number): Promise<IcsFile> {
  return runWithActorPermissions(viewer.userId, () => icsForMeetingInContext(viewer, id));
}

async function icsForMeetingInContext(viewer: Viewer, id: number): Promise<IcsFile> {
  const acc = await accountId();
  const stored = await loadMeeting(acc, id, viewer);
  if (!stored) throw Object.assign(new Error('Встреча не найдена'), { status: 404 });
  const timeZone = await userTimezone(viewer.userId);
  // «Весь день» хранится датой — в файл уходит та же дата в поясе (GitLab #110).
  const m = localizeAllDay(stored, timeZone);
  const startAt = new Date(m.startAt);
  const content = buildIcs({
    uid: uidOf(acc, m.id),
    title: m.title,
    startAt,
    endAt: m.endAt ? new Date(m.endAt) : null,
    allDay: m.allDay,
    timeZone,
    location: m.location,
    organizer: m.ownerEmail ? { email: m.ownerEmail, name: m.ownerName } : null,
    method: 'PUBLISH',
  });
  return { filename: icsFileName(m.title, startAt, timeZone), content };
}

/** Сотрудники аккаунта с адресами — кого можно пригласить. */
export interface InviteCandidate { id: number; name: string; email: string }

export async function inviteCandidates(viewer: Viewer): Promise<InviteCandidate[]> {
  if (!viewer.isStaff) return [];
  const acc = await accountId();
  return (await pool.query(
    `SELECT u.id,
            NULLIF(TRIM(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), '') AS name,
            COALESCE(NULLIF(u.email,''), mb.email_address) AS email
       FROM users u
       LEFT JOIN email_mailboxes mb ON mb.user_id = u.id AND mb.account_id = u.account_id
      WHERE u.account_id = $1 AND u.status = 'active' AND u.type = 'user'
        -- Учётные записи клиентов и агентов не являются сотрудниками.
        AND u.kind = 'staff'
        AND COALESCE(NULLIF(u.email,''), mb.email_address) IS NOT NULL
      ORDER BY name NULLS LAST, u.id`,
    [acc]
  )).rows.map((r) => ({
    id: Number((r as { id: number }).id),
    name: (r as { name: string | null }).name ?? t('Сотрудник #{id}', { id: (r as { id: number }).id }),
    email: (r as { email: string }).email,
  }));
}

/**
 * Когда встреча — словами, в часовом поясе АККАУНТА. Без пояса время бралось по
 * часам сервера (UTC): приглашение на 12:00 по Москве звало людей на 09:00.
 */
function formatWhen(m: MeetingRow, tz: string): string {
  const start = new Date(m.startAt);
  const dateOpts: Intl.DateTimeFormatOptions =
    { day: 'numeric', month: 'long', year: 'numeric', timeZone: tz };
  const timeOpts: Intl.DateTimeFormatOptions =
    { hour: '2-digit', minute: '2-digit', timeZone: tz };

  const localeTag = intlLocale();
  const date = start.toLocaleDateString(localeTag, dateOpts);
  if (m.allDay) return t('{date}, весь день', { date });
  const from = start.toLocaleTimeString(localeTag, timeOpts);
  if (!m.endAt) return `${date}, ${from}`;
  const to = new Date(m.endAt).toLocaleTimeString(localeTag, timeOpts);
  return `${date}, ${from} – ${to}`;
}

export interface InviteResult { sent: string[]; failed: { email: string; error: string }[] }

/** Разослать приглашения выбранным сотрудникам (и/или произвольным адресам). */
export async function sendInvites(
  viewer: Viewer,
  id: number,
  target: { userIds?: readonly number[]; emails?: readonly string[]; note?: string },
): Promise<InviteResult> {
  return runWithActorPermissions(viewer.userId, () => sendInvitesInContext(viewer, id, target));
}

async function sendInvitesInContext(
  viewer: Viewer,
  id: number,
  target: { userIds?: readonly number[]; emails?: readonly string[]; note?: string },
): Promise<InviteResult> {
  const acc = await accountId();
  const stored = await loadMeeting(acc, id, viewer);
  if (!stored) throw Object.assign(new Error('Встреча не найдена'), { status: 404 });
  if (stored.ownerUserId !== viewer.userId || !(await can('meeting', viewer.role, 'edit'))
    || (stored.crmRecordId != null && !stored.crmMayEdit)) {
    throw Object.assign(new Error('Приглашения отправляет организатор с правом редактирования встречи'), { status: 403 });
  }
  // «Весь день» хранится датой — в приглашении та же дата в поясе отправителя (GitLab #110).
  const m = localizeAllDay(stored, await userTimezone(viewer.userId));

  // Адреса: выбранные сотрудники + явно переданные адреса, без дублей.
  const people = await inviteCandidates(viewer);
  const byId = new Map(people.map((p) => [p.id, p]));
  const attendees = new Map<string, IcsAttendee>();
  for (const uid of target.userIds ?? []) {
    const p = byId.get(uid);
    if (p) attendees.set(p.email.toLowerCase(), { email: p.email, name: p.name });
  }
  for (const raw of target.emails ?? []) {
    const email = raw.trim();
    if (email && !attendees.has(email.toLowerCase())) attendees.set(email.toLowerCase(), { email });
  }
  if (attendees.size === 0) {
    throw Object.assign(new Error('Не выбрано ни одного получателя'), { status: 400 });
  }

  const smtp = await defaultExternalSmtp({ userId: viewer.userId, role: viewer.role });
  if (!smtp) {
    throw Object.assign(
      new Error('Не настроен ящик для отправки. Настройки → Почта → Ящики: отметьте «Использовать по умолчанию для отправки».'),
      { status: 409 },
    );
  }

  const startAt = new Date(m.startAt);
  const list = [...attendees.values()];
  const timeZone = await userTimezone(viewer.userId);
  const ics = buildIcs({
    uid: uidOf(acc, m.id),
    title: m.title,
    startAt,
    endAt: m.endAt ? new Date(m.endAt) : null,
    allDay: m.allDay,
    timeZone,
    location: m.location,
    description: target.note ?? null,
    organizer: m.ownerEmail ? { email: m.ownerEmail, name: m.ownerName } : null,
    attendees: list,
    method: 'REQUEST',
    sequence: 0,
  });

  const when = formatWhen(m, timeZone);
  const where = m.location ? `\nМесто: ${m.location}` : '';
  const note = target.note?.trim() ? `\n\n${target.note.trim()}` : '';
  const text = `Приглашение на встречу «${m.title}»\n\nКогда: ${when}${where}${note}\n\nФайл встречи во вложении — откройте его, чтобы добавить в свой календарь.`;
  const html = `<p>Приглашение на встречу <b>${escapeHtml(m.title)}</b></p>`
    + `<p>Когда: <b>${escapeHtml(when)}</b>${m.location ? `<br>Место: ${escapeHtml(m.location)}` : ''}</p>`
    + (target.note?.trim() ? `<p>${escapeHtml(target.note.trim())}</p>` : '')
    + '<p style="color:#6b7280">Файл встречи во вложении — откройте его, чтобы добавить в свой календарь.</p>';

  // Если ящик отправителя подключён через Microsoft OAuth — шлём по HTTPS (Graph):
  // хостинги часто блокируют исходящий SMTP, и обычная отправка просто виснет.
  const fromEmail = /<([^>]+)>/.exec(smtp.from)?.[1] ?? smtp.from;
  const anchorId = await microsoftAnchorFor(acc, viewer.userId, fromEmail.trim());

  const provider = smtpProviderFromConfig(smtp.config);
  const send = anchorId != null
    ? (opts: Parameters<typeof provider.send>[0]) => sendViaGraph(anchorId, opts)
    : (opts: Parameters<typeof provider.send>[0]) => provider.send(opts);

  const result: InviteResult = { sent: [], failed: [] };
  for (const person of list) {
    try {
      await send({
        from: smtp.from,
        to: [person.email],
        subject: `Приглашение: ${m.title} — ${when}`,
        text,
        html,
        icalEvent: { method: 'REQUEST', content: ics },
        attachments: [{
          filename: icsFileName(m.title, startAt, timeZone),
          content: ics,
          contentType: 'text/calendar; charset=utf-8; method=REQUEST',
        }],
      });
      result.sent.push(person.email);
    } catch (e) {
      result.failed.push({ email: person.email, error: e instanceof Error ? e.message : 'ошибка отправки' });
    }
  }
  return result;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
