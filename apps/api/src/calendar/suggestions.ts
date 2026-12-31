import { open } from 'node:fs/promises';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { userTimezone } from '../user-timezone.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { fieldRuleCache, applyFieldViewRules } from '../permissions.js';
import { htmlToPlainText } from '../comments/rich-text.js';
import { decodeHtmlEntities } from '../html-entities.js';
import { absolutePath } from '../files/storage.js';
import { log } from '../logger.js';
import { extractLinks, parseMeetingFromEmail, mergeIcs, type MeetingInfo } from '../email/meeting-parse.js';
import { parseVEvents, type ParsedEvent } from './ical.js';
import { createMeeting, getMeeting, type CalendarEvent, type CalendarEventInput } from './model.js';

const lg = log('calendar-suggestions');
const TEXT_LIMIT = 32_000;
const SOURCE_LIMIT = 150;
const ICS_LIMIT = 128_000;
/*
 * Окно источников и отсев прошедшего (жучок №209). Было: регулярное выражение
 * шло по всей истории — полумиллиону действий и всей почте, панель грузилась
 * 30+ секунд, а в предложения попадали старые отчёты разработки и обращения
 * с прошедшей датой. Приглашение старше полутора месяцев встречей уже не
 * станет, а прошедшая встреча в календарь не нужна.
 */
const SOURCE_WINDOW_DAYS = 45;
const PAST_GRACE_MS = 12 * 3_600_000;

const DAY_MS = 86_400_000;

/**
 * Встреча ещё впереди (или время не названо — тогда решает человек). Окно в
 * 45 дней — только для скорости: приглашение .ics на далёкую встречу берётся
 * из почты любого возраста. Событие на весь день без конца длится сутки.
 */
export function stillAhead(
  item: { startAt: string | null; endAt: string | null; allDay?: boolean }, now: Date,
): boolean {
  const start = item.startAt ? new Date(item.startAt).getTime() : Number.NaN;
  const end = item.endAt
    ? new Date(item.endAt).getTime()
    : item.allDay && !Number.isNaN(start) ? start + DAY_MS : start;
  if (Number.isNaN(end)) return true;
  return end >= now.getTime() - PAST_GRACE_MS;
}
const SIGNAL = '(встреч|совещан|конференц|созвон|приглаша|meeting|invite|zoom|telemost|jazz)';

export interface CalendarInvitationDraft {
  title: string;
  startAt: string | null;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  joinUrl: string | null;
  platformName: string | null;
  fromIcs: boolean;
  sourceTimeZone?: string | null;
}

export type CalendarSuggestionSource = 'mail' | 'record' | 'comment';
export interface CalendarSuggestion extends CalendarInvitationDraft {
  id: string;
  source: CalendarSuggestionSource;
  sourceId: number;
  sourceTitle: string;
  recordId: number | null;
  preview: string;
  /** Полный разрешённый текст загружается только при открытии подробностей. */
  details?: string;
  detailsTruncated?: boolean;
}

export interface CalendarSuggestionsResult {
  items: CalendarSuggestion[];
  truncated: boolean;
}

interface SourceRow {
  source: CalendarSuggestionSource;
  sourceId: number;
  sourceTitle: string;
  recordId: number | null;
  text: string;
  html: string | null;
  createdAt: string | Date;
  objectTypeId?: number;
  data?: Record<string, unknown>;
  storageKey?: string | null;
}

/** Текст и href нужны вместе: приглашение бывает ссылкой под словом «Войти». */
function sourceText(text: string, html: string | null): string {
  const raw = `${text.slice(0, TEXT_LIMIT)}\n${(html ?? '').slice(0, TEXT_LIMIT)}`;
  const hrefs = [...raw.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].slice(0, 10).map((m) => decodeHtmlEntities(m[1]!));
  return `${htmlToPlainText(raw)}\n${hrefs.join('\n')}`.slice(0, TEXT_LIMIT);
}

function draftOf(info: MeetingInfo, allDay = false, location: string | null = null): CalendarInvitationDraft {
  const details = [location, info.joinUrl, info.platformName,
    info.conferenceId ? `конференция ${info.conferenceId}` : null,
    info.pin ? `ПИН ${info.pin}` : null,
    info.password ? `пароль ${info.password}` : null,
    info.phone ? `тел. ${info.phone}` : null,
  ].filter((part): part is string => Boolean(part));
  return {
    title: (info.title || info.platformName || 'Встреча').slice(0, 500),
    startAt: info.startAt,
    endAt: info.endAt,
    allDay,
    location: [...new Set(details)].join(' · ').slice(0, 500) || null,
    joinUrl: info.joinUrl,
    platformName: info.platformName,
    fromIcs: info.fromIcs,
    sourceTimeZone: info.sourceTimeZone ?? null,
  };
}

/** Вставленная ссылка даёт реквизиты; время появится только из явного текста. */
export function parsePastedInvitation(text: string, timeZone: string): CalendarInvitationDraft {
  if (/BEGIN:VCALENDAR/i.test(text)) {
    const event = parseVEvents(text.slice(0, TEXT_LIMIT), timeZone)[0];
    if (event) return draftOf(mergeIcs(null, event), event.allDay, event.location);
  }
  const plain = sourceText(text, null).trim();
  const firstLine = plain.split('\n').find((line) => line.trim() && !/^https?:\/\/\S+$/i.test(line.trim()));
  const info = parseMeetingFromEmail({ subject: firstLine?.trim().slice(0, 500) ?? '', text: plain, timeZone });
  if (info) return draftOf(info);
  const url = extractLinks(plain)[0];
  if (!url) throw Object.assign(new Error('Не удалось найти встречу. Вставьте приглашение или ссылку на конференцию'), { status: 400 });
  return {
    title: firstLine?.trim().slice(0, 500) || 'Встреча',
    startAt: null, endAt: null, allDay: false, location: url.slice(0, 500),
    joinUrl: url, platformName: null, fromIcs: false,
  };
}

export function parseSuggestionId(id: string): { source: CalendarSuggestionSource; sourceId: number } {
  const match = /^(mail|record|comment):([1-9]\d*)$/.exec(id);
  const sourceId = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(sourceId)) {
    throw Object.assign(new Error('Некорректное приглашение'), { status: 400 });
  }
  return { source: match[1] as CalendarSuggestionSource, sourceId };
}

function decisionFilter(alias: string, kind: CalendarSuggestionSource, userIdx: number): string {
  return `AND NOT EXISTS (
    SELECT 1 FROM calendar_suggestion_states d
    WHERE d.account_id = $1 AND d.user_id = $${userIdx}
      AND d.source_kind = '${kind}' AND d.source_id = ${alias}.id AND d.status <> 'pending')`;
}

/*
 * Какие письма вообще годятся в предложения (жучок №123).
 *
 * Рассылки, уведомления и соцсети приглашениями не бывают, даже если в них
 * есть «встреча» и ссылка, — а именно они заполняли панель («The hot new AI
 * model», «Новый выпуск эфиров»). Полку письма уже определил приём почты
 * (classify.ts) или сам человек; настоящее приглашение с .ics берём с любой
 * полки — его присылают и календарные сервисы с адресов вида noreply@.
 * Повторы письма в ящике, которые 0142 пометила «#dup…», — не отдельные письма.
 */
const MAIL_CANDIDATE_SQL = `AND (invitation.storage_key IS NOT NULL OR m.category IS NULL OR m.category = 'personal')
         AND (m.message_id IS NULL OR m.message_id !~ '#dup[0-9]+$')`;

async function mailSources(viewer: Viewer, db: Db, sourceId?: number): Promise<SourceRow[]> {
  const acc = await accountId();
  const params: unknown[] = [acc, viewer.userId];
  const condition = sourceId == null
    ? `AND (invitation.storage_key IS NOT NULL
            OR COALESCE(m.sent_at, m.created_at) >= now() - interval '${SOURCE_WINDOW_DAYS} days')
       AND (left(m.subject || ' ' || m.body_text, ${TEXT_LIMIT}) ~* '${SIGNAL}'
         OR left(m.body_text || COALESCE(m.body_html, ''), ${TEXT_LIMIT}) ILIKE '%http%'
         OR invitation.storage_key IS NOT NULL) ${MAIL_CANDIDATE_SQL} ${decisionFilter('m', 'mail', 2)}`
    : `AND m.id = $${params.push(sourceId)}`;
  return (await db.query<SourceRow>(
    `SELECT 'mail' AS source, m.id AS "sourceId", left(m.subject, 500) AS "sourceTitle",
            NULL::bigint AS "recordId", left(m.body_text, ${TEXT_LIMIT}) AS text,
            left(m.body_html, ${TEXT_LIMIT}) AS html,
            COALESCE(m.sent_at, m.created_at) AS "createdAt", invitation.storage_key AS "storageKey"
       FROM email_messages m
       LEFT JOIN LATERAL (
         SELECT a.storage_key FROM email_attachments a
         WHERE a.message_id = m.id AND a.storage_key IS NOT NULL
           AND (lower(a.filename) LIKE '%.ics' OR a.mime_type ILIKE 'text/calendar%')
           AND (a.size_bytes IS NULL OR a.size_bytes <= ${ICS_LIMIT})
         ORDER BY a.id LIMIT 1
       ) invitation ON true
      WHERE m.account_id = $1
        AND m.mailbox_id = (SELECT b.id FROM email_mailboxes b
          WHERE b.account_id = $1 AND b.user_id = $2 ORDER BY b.id LIMIT 1)
        AND m.direction = 'in' AND m.folder IN ('inbox', 'archive') ${condition}
      ORDER BY COALESCE(m.sent_at, m.created_at) DESC, m.id DESC
      LIMIT ${sourceId == null ? SOURCE_LIMIT + 1 : 1}`,
    params,
  )).rows;
}

async function boardSources(
  viewer: Viewer, db: Db, kind: 'record' | 'comment', teamId?: number, sourceId?: number,
): Promise<SourceRow[]> {
  const acc = await accountId();
  const params: unknown[] = [acc];
  let scope = recordReadScopeSql(viewer, params);
  if (teamId != null) scope += ` AND r.team_id = $${params.push(teamId)}`;
  const alias = kind === 'record' ? 'r' : 'a';
  if (sourceId != null) scope += ` AND ${alias}.id = $${params.push(sourceId)}`;
  else scope += ` ${decisionFilter(alias, kind, params.push(viewer.userId))}`;
  const description = `jsonb_build_object(
    'description', left(r.data->>'description', ${TEXT_LIMIT}),
    'body', left(r.data->>'body', ${TEXT_LIMIT}),
    '_planfixDescription', left(r.data->>'_planfixDescription', ${TEXT_LIMIT}))`;
  const body = kind === 'record'
    ? `r.title || ' ' || COALESCE(r.data->>'description', '') || ' ' || COALESCE(r.data->>'body', '') || ' ' || COALESCE(r.data->>'_planfixDescription', '')`
    : `COALESCE(a.text, '') || ' ' || COALESCE(a.payload->>'html', '')`;
  if (sourceId == null) {
    scope += ` AND ${alias}.created_at >= now() - interval '${SOURCE_WINDOW_DAYS} days'`;
    scope += ` AND (left(${body}, ${TEXT_LIMIT}) ~* '${SIGNAL}' OR left(${body}, ${TEXT_LIMIT}) ILIKE '%http%')`;
  }
  // Письмо, разложенное по лентам (контакт, обращение), — то же письмо, а не
  // новое приглашение: оно предлагается из почты, а копии в лентах давали по
  // две-три одинаковые карточки «Иван, благодарю!» (жучок №123).
  if (sourceId == null && kind === 'comment') scope += ` AND NOT (a.payload ? 'messageId')`;
  const comments = kind === 'comment'
    ? `JOIN record_actions a ON a.record_id = r.id AND a.type IN ('comment', 'email', 'message')
       AND a.is_deleted = false
       ${viewer.isStaff ? '' : 'AND a.is_hidden = false'}`
    : '';
  return (await db.query<SourceRow>(
    `SELECT '${kind}' AS source, ${alias}.id AS "sourceId", left(r.title, 500) AS "sourceTitle",
            r.id AS "recordId", r.object_type_id AS "objectTypeId",
            ${kind === 'record' ? "''::text" : `left(COALESCE(a.text, ''), ${TEXT_LIMIT})`} AS text,
            ${kind === 'record' ? 'NULL::text' : `left(a.payload->>'html', ${TEXT_LIMIT})`} AS html,
            ${kind === 'record' ? description : "'{}'::jsonb"} AS data,
            ${alias}.created_at AS "createdAt"
       FROM records r ${comments}
      WHERE r.account_id = $1 AND r.deleted_at IS NULL ${scope}
      ORDER BY ${alias}.created_at DESC, ${alias}.id DESC
      LIMIT ${sourceId == null ? SOURCE_LIMIT + 1 : 1}`,
    params,
  )).rows;
}

/** Даже неверный size_bytes не заставляет читать большое вложение целиком. */
async function invitationFile(row: SourceRow, timeZone: string): Promise<ParsedEvent | null> {
  if (!row.storageKey) return null;
  try {
    const file = await open(absolutePath(row.storageKey), 'r');
    try {
      const content = Buffer.alloc(ICS_LIMIT + 1);
      const { bytesRead } = await file.read(content, 0, content.length, 0);
      if (bytesRead > ICS_LIMIT) {
        lg.warn({ messageId: row.sourceId }, 'приглашение превышает допустимый размер');
        return null;
      }
      const event = parseVEvents(content.subarray(0, bytesRead).toString('utf8'), timeZone)[0] ?? null;
      if (!event) lg.warn({ messageId: row.sourceId }, 'в приглашении нет поддерживаемой даты встречи');
      return event;
    } finally {
      await file.close();
    }
  } catch (error) {
    lg.warn({ messageId: row.sourceId, code: (error as NodeJS.ErrnoException).code ?? 'invalid-file' }, 'не удалось прочитать приглашение');
    return null;
  }
}

async function suggestionOf(
  row: SourceRow, timeZone: string, rules: ReturnType<typeof fieldRuleCache>, includeDetails = false,
): Promise<CalendarSuggestion | null> {
  let body = row.text;
  if (row.source === 'record') {
    const data = applyFieldViewRules(await rules(row.objectTypeId!), row.data);
    body = Object.values(data).filter((value): value is string => typeof value === 'string').join('\n');
  }
  const text = sourceText(body, row.html);
  const info = parseMeetingFromEmail({ subject: row.sourceTitle, text: `${row.sourceTitle}\n${text}`,
    sentAt: new Date(row.createdAt).toISOString(), timeZone });
  const ics = await invitationFile(row, timeZone);
  const meeting = ics ? mergeIcs(info, ics) : info;
  if (!meeting) return null;
  return {
    ...draftOf(meeting, ics?.allDay ?? false, ics?.location ?? null),
    id: `${row.source}:${row.sourceId}`, source: row.source, sourceId: row.sourceId,
    sourceTitle: row.sourceTitle, recordId: row.recordId,
    preview: text.replace(/\s+/g, ' ').trim().slice(0, 240),
    ...(includeDetails ? {
      // multipart-письмо содержит один текст в plain и HTML: в окне чтения не дублируем его.
      details: (body.trim() ? htmlToPlainText(body.slice(0, TEXT_LIMIT * 4)) : text).trim().slice(0, TEXT_LIMIT),
      detailsTruncated: text.length >= TEXT_LIMIT || body.length >= TEXT_LIMIT,
    } : {}),
  };
}

export async function listCalendarSuggestions(
  viewer: Viewer, options: { teamId?: number; limit?: number } = {},
): Promise<CalendarSuggestionsResult> {
  const limit = Math.max(1, Math.min(50, Math.trunc(options.limit ?? 30)));
  const timeZone = await userTimezone(viewer.userId);
  const batches = await Promise.all([
    mailSources(viewer, pool), boardSources(viewer, pool, 'record', options.teamId),
    boardSources(viewer, pool, 'comment', options.teamId),
  ]);
  const rules = fieldRuleCache(viewer.role);
  const rows = batches.flatMap((batch) => batch.slice(0, SOURCE_LIMIT))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const items: CalendarSuggestion[] = [];
  const now = new Date();
  // Последовательный разбор ограничивает одновременно открытые файлы .ics.
  for (const row of rows) {
    const item = await suggestionOf(row, timeZone, rules);
    if (item && stillAhead(item, now)) items.push(item);
    if (items.length > limit) break;
  }
  return { items: items.slice(0, limit), truncated: items.length > limit || batches.some((batch) => batch.length > SOURCE_LIMIT) };
}

async function sourceFor(viewer: Viewer, db: Db, id: string): Promise<SourceRow> {
  const { source, sourceId } = parseSuggestionId(id);
  const rows = source === 'mail' ? await mailSources(viewer, db, sourceId)
    : await boardSources(viewer, db, source, undefined, sourceId);
  const row = rows[0];
  if (!row) throw Object.assign(new Error('Приглашение не найдено или больше недоступно'), { status: 404 });
  return row;
}

/** Повторяем проверку доступа: права на источник могли измениться после загрузки списка. */
export async function getCalendarSuggestion(viewer: Viewer, id: string): Promise<CalendarSuggestion> {
  const row = await sourceFor(viewer, pool, id);
  const suggestion = await suggestionOf(row, await userTimezone(viewer.userId), fieldRuleCache(viewer.role), true);
  if (!suggestion) throw Object.assign(new Error('В источнике больше нет приглашения на встречу'), { status: 404 });
  return suggestion;
}

export async function acceptCalendarSuggestion(
  viewer: Viewer, id: string, input: Partial<CalendarEventInput> = {},
): Promise<CalendarEvent> {
  const { source, sourceId } = parseSuggestionId(id);
  const acc = await accountId();
  const timeZone = await userTimezone(viewer.userId);
  return tx(async (db) => {
    await db.query(
      `INSERT INTO calendar_suggestion_states (account_id, user_id, source_kind, source_id, status)
       VALUES ($1, $2, $3, $4, 'pending') ON CONFLICT DO NOTHING`,
      [acc, viewer.userId, source, sourceId],
    );
    const state = (await db.query<{ status: string; eventId: number | null }>(
      `SELECT status, event_id AS "eventId" FROM calendar_suggestion_states
       WHERE account_id = $1 AND user_id = $2 AND source_kind = $3 AND source_id = $4 FOR UPDATE`,
      [acc, viewer.userId, source, sourceId],
    )).rows[0]!;
    const row = await sourceFor(viewer, db, id);
    if (state.status === 'accepted') {
      const event = state.eventId == null ? null : await getMeeting(viewer, state.eventId, db);
      if (event) return event;
      throw Object.assign(new Error('Встреча из этого приглашения уже была добавлена и затем удалена'), { status: 409 });
    }
    if (state.status === 'dismissed') throw Object.assign(new Error('Приглашение уже отклонено'), { status: 409 });
    const draft = await suggestionOf(row, timeZone, fieldRuleCache(viewer.role));
    if (!draft) throw Object.assign(new Error('В источнике больше нет приглашения на встречу'), { status: 404 });
    const startAt = input.startAt ?? draft.startAt;
    if (!startAt) throw Object.assign(new Error('В приглашении нет времени встречи — укажите его вручную'), { status: 400 });
    const endAt = input.endAt === undefined ? draft.endAt : input.endAt;
    if (!Number.isFinite(new Date(startAt).getTime()) || (endAt != null &&
      (!Number.isFinite(new Date(endAt).getTime()) || new Date(endAt).getTime() <= new Date(startAt).getTime()))) {
      throw Object.assign(new Error('Проверьте время встречи: окончание должно быть позже начала'), { status: 400 });
    }
    const event = await createMeeting(viewer, {
      title: input.title ?? draft.title, startAt, endAt,
      allDay: input.allDay ?? draft.allDay, location: input.location === undefined ? draft.location : input.location,
      ...(input.recordId !== undefined ? { recordId: input.recordId } : {}),
      ...(input.participantIds !== undefined ? { participantIds: input.participantIds } : {}),
      ...(input.contacts !== undefined ? { contacts: input.contacts } : {}),
      ...(input.agenda !== undefined ? { agenda: input.agenda } : {}),
      ...(input.reminderMinutes !== undefined ? { reminderMinutes: input.reminderMinutes } : {}),
    }, { db, recordId: row.recordId });
    await db.query(
      `UPDATE calendar_suggestion_states SET status = 'accepted', event_id = $5, updated_at = now()
       WHERE account_id = $1 AND user_id = $2 AND source_kind = $3 AND source_id = $4`,
      [acc, viewer.userId, source, sourceId, Number(event.id.split(':')[1])],
    );
    return event;
  });
}

export async function dismissCalendarSuggestion(viewer: Viewer, id: string): Promise<{ ok: true }> {
  const { source, sourceId } = parseSuggestionId(id);
  const acc = await accountId();
  return tx(async (db) => {
    await sourceFor(viewer, db, id);
    const result = await db.query(
      `INSERT INTO calendar_suggestion_states (account_id, user_id, source_kind, source_id, status)
       VALUES ($1, $2, $3, $4, 'dismissed')
       ON CONFLICT (account_id, user_id, source_kind, source_id)
       DO UPDATE SET status = 'dismissed', updated_at = now()
       WHERE calendar_suggestion_states.status <> 'accepted'`,
      [acc, viewer.userId, source, sourceId],
    );
    if (!result.rowCount) throw Object.assign(new Error('Приглашение уже принято'), { status: 409 });
    return { ok: true };
  });
}
