/**
 * Очередь считается по всей доступной истории: фильтр после LIMIT терял старые
 * неотвеченные сообщения. Факт ответа не зависит от статуса самого обращения.
 */
import type { CommunicationChannel, CommunicationQueueDetail, CommunicationQueueEntry, CommunicationQueuePage,
  CommunicationTimelineEvent, CommunicationProcessingState, CommunicationResponseState } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { readScopeOf, notHiddenSql } from '../dev/project-access.js';
import { can } from '../permissions.js';
import { ticketHandlerRefusal } from '../helpdesk/rights.js';
import { SPAM_TICKET_SQL } from '../helpdesk/spam.js';
import { refreshRostelecomAction } from './rostelecom-enrichment.js';
import { canonicalCommunicationKeySql, idOf, isoOf, isProcessingState, normalizeCall, objectOf, textOf } from './communication-response.js';

export interface CommunicationQueueQuery {
  channel?: CommunicationChannel; status?: 'all' | CommunicationProcessingState;
  direction?: 'in' | 'out'; botId?: number; search?: string; from?: string; to?: string;
  teamId?: number; limit?: number; offset?: number;
  response?: CommunicationResponseState; outcome?: 'answered' | 'missed' | 'not_answered' | 'unknown';
}
type Row = Record<string, unknown>;
const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });
const nameSql = (alias: string): string => `COALESCE(NULLIF(btrim(COALESCE(${alias}.name,'') || ' ' || COALESCE(${alias}.surname,'')),''),${alias}.login)`;
const mailId = (a: string): string => `CASE WHEN ${a}.payload->>'messageId' ~ '^[0-9]{1,18}$' THEN (${a}.payload->>'messageId')::bigint END`;
const botId = (a: string): string => `CASE WHEN ${a}.payload->>'botId' ~ '^[0-9]{1,18}$' THEN (${a}.payload->>'botId')::bigint END`;
const via = (a: string, m: string): string => `COALESCE(NULLIF(btrim(${a}.payload->>'via'),''),${m}.imap_account_id::text)`;
const operatorProof = (a: string): string => `COALESCE(${a}.payload->'call'->>'answerEvidence','unknown')='operator'`;
const recipient = (a: string, m: string): string => `CASE
  WHEN ${a}.channel='email' THEN lower(COALESCE(NULLIF(btrim(CASE WHEN ${a}.direction='in' THEN ${a}.payload->'from'->>'email' ELSE ${a}.external_id END),''),
    CASE WHEN ${a}.direction='in' THEN ${m}.from_email END,'action:'||${a}.id::text))
  WHEN ${a}.channel='phone' THEN COALESCE(NULLIF(phone_key(COALESCE(${a}.payload->'from'->>'phone',
    CASE WHEN ${a}.direction='in' THEN ${a}.payload->'call'->>'fromNumber' ELSE ${a}.payload->'call'->>'requestNumber' END)),''),'action:'||${a}.id::text)
  ELSE COALESCE(NULLIF(btrim(${a}.external_id),''),'action:'||${a}.id::text) END`;
const delivery = (a: string, m: string): string => `CASE
  WHEN ${a}.payload->>'sent'='false' THEN 'failed'
  WHEN ${a}.channel='email' THEN CASE WHEN ${m}.sent_at IS NOT NULL THEN 'sent'
    WHEN ${m}.id IS NULL THEN 'unknown' WHEN ${m}.folder='outbox' AND ${m}.send_error IS NULL THEN 'queued' ELSE 'failed' END
  WHEN ${a}.channel='phone' THEN CASE WHEN ${a}.payload->'call'->>'outcome'='answered' AND ${operatorProof(a)} THEN 'sent' ELSE 'unknown' END
  WHEN ${a}.payload->>'by'='user' OR ${a}.payload->>'sent'='true' THEN 'sent' ELSE 'unknown' END`;

/** Shared with immutable handling markers; JSONB equality avoids delimiter collisions. */
/**
 * Исходящий звонок ответа не требует (GitLab #297): позвонили мы сами, клиент
 * ничего не спрашивал. «Не дозвонились» остаётся в журнале во «Всех событиях»
 * и «Обработанных», но не во «Требуют ответа». Вернуть в очередь можно вручную.
 */
const OUTBOUND_CALL_SQL = `(channel='phone' AND direction='out')`;

export const conversationSql = (a: string, m: string): string =>
  `jsonb_build_object('channel',${a}.channel,'recipient',${recipient(a,m)},'botId',${botId(a)},'via',${via(a,m)})`;

async function sourceCte(viewer: Viewer, q: CommunicationQueueQuery, params: unknown[], actionId?: number): Promise<string> {
  const acc = await accountId(); params.push(acc); const account = `$${params.length}`;
  const scope = await readScopeOf(viewer);
  const read = recordReadScopeSql(viewer, params, scope);
  const contactRead = recordReadScopeSql(viewer, params, scope).replace(/\br\./g, 'person.');
  const companyRead = recordReadScopeSql(viewer, params, scope).replace(/\br\./g, 'company.');
  const botProject = notHiddenSql('cb.project_id', scope.hiddenIds ?? [], params);
  let filters = '';
  const bind = (value: unknown): string => `$${params.push(value)}`;
  const viewerUserParam = bind(viewer.userId);
  if (viewer.role === 'member') {
    filters += ` AND (r.author_id=${viewerUserParam} OR EXISTS(SELECT 1 FROM record_assignees mine WHERE mine.record_id=r.id AND mine.user_id=${viewerUserParam}))`;
  }
  if (q.teamId != null) filters += ` AND r.team_id=${bind(q.teamId)}`;
  // Canonicalize across all eligible copies before applying actionId/channel filters.
  const idFilter = actionId == null ? '' : ` AND d."actionId"=${bind(actionId)}`;
  const markerVisibility = viewer.isStaff ? 'TRUE' : 'FALSE';
  return `WITH eligible AS (
    SELECT a.*, r.title AS "recordTitle",ot.key AS "recordTypeKey",r.contact_id,r.counterparty_id,r.status_id,
      m.id AS "mailId",m.message_id AS "mailMessageId",m.contact_id AS "mailContactId",
      COALESCE(m.sent_at,a.created_at) AS "occurredAt",${via('a','m')} AS via,${recipient('a','m')} AS recipient,
      ${conversationSql('a','m')} AS conversation,
      row_number() OVER(PARTITION BY ${canonicalCommunicationKeySql()}
        ORDER BY (ot.key IN('contact','counterparty')) ASC,(COALESCE(r.contact_id,m.contact_id,r.counterparty_id) IS NULL) ASC,a.id ASC) AS canonical_rank
    FROM record_actions a JOIN records r ON r.id=a.record_id AND r.account_id=${account}
    JOIN object_types ot ON ot.id=r.object_type_id
    LEFT JOIN email_messages m ON a.channel='email' AND m.id=${mailId('a')} AND m.account_id=r.account_id
    WHERE r.deleted_at IS NULL AND NOT a.is_deleted AND NOT a.is_hidden
      -- Спам (helpdesk/spam.ts) — не коммуникация: иначе закрытая реклама
      -- навсегда висела бы в «Требуют ответа» (журнал не смотрит на статус).
      AND NOT ${SPAM_TICKET_SQL('r')}
      AND a.channel=ANY(ARRAY['email','telegram','whatsapp','max','phone'])
      AND (a.direction='in' OR (a.channel='phone' AND a.direction='out')) ${read}${filters}
  ), canonical AS (
    SELECT e.id AS "actionId", e.record_id AS "recordId",e."recordTitle",e."recordTypeKey",e.channel,e.direction,
      left(COALESCE(e.text,''),500) AS text,e.payload,e.external_id AS "externalId",e."occurredAt",e.created_at AS "receivedAt",
      e.via,e.recipient,e.conversation,e.status_id,
      COALESCE(e.contact_id,e."mailContactId",CASE WHEN e."recordTypeKey"='contact' THEN e.record_id END) AS person_id,
      CASE WHEN e."recordTypeKey"='counterparty' THEN e.record_id ELSE e.counterparty_id END AS company_id
    FROM eligible e WHERE canonical_rank=1
  ), enriched AS (
    SELECT d.*, person.id AS "contactId",person.title AS "contactTitle",company.title AS "companyTitle",
      cb.id AS "botId",cb.title AS "botTitle",cb.username AS "botUsername",
      st.key AS "ticketStatusKey",st.name AS "ticketStatusTitle",st.active AS "ticketStatusActive",
      COALESCE(owners.people,'[]'::jsonb) AS assignees,
      EXISTS(SELECT 1 FROM record_assignees aud WHERE aud.record_id=d."recordId" AND aud.user_id=${viewerUserParam} AND aud.role='auditor') AS "isViewerAuditor",
      reply.id AS "answerActionId",reply.answer_at AS "answeredAt",reply.author_id AS "answeredById",reply.author_name AS "answeredByName",
      CASE WHEN d.channel='phone' AND d.payload->'call'->>'outcome'='answered' AND ${operatorProof('d')} THEN 'answered'
        WHEN reply.delivery='sent' THEN 'answered' WHEN reply.delivery IN('queued','failed') THEN reply.delivery
        WHEN d.channel='phone' AND (COALESCE(d.payload->'call'->>'outcome','unknown')='unknown'
          OR (d.payload->'call'->>'outcome'='answered' AND NOT (${operatorProof('d')}))) THEN 'unknown'
        ELSE 'unanswered' END AS "responseStatus",
      marker.payload->>'state' AS "markedState",marker.payload->>'note' AS "handledNote",marker.created_at AS "handledAt",
      marker.author_id AS "handledById",marker.author_name AS "handledByName"
    FROM canonical d
    LEFT JOIN records person ON person.id=d.person_id AND person.account_id=${account} AND person.deleted_at IS NULL ${contactRead}
    LEFT JOIN records company ON company.id=COALESCE(d.company_id,person.counterparty_id)
      AND company.account_id=${account} AND company.deleted_at IS NULL ${companyRead}
    LEFT JOIN channel_bots cb ON cb.account_id=${account} AND cb.id=CASE WHEN d.payload->>'botId' ~ '^[0-9]{1,18}$' THEN (d.payload->>'botId')::bigint END AND ${botProject}
    LEFT JOIN statuses st ON st.id=d.status_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',${nameSql('u')}) ORDER BY u.id) AS people
      FROM record_assignees ra JOIN users u ON u.id=ra.user_id AND u.account_id=${account}
      WHERE ra.record_id=d."recordId" AND ra.role='assignee'
    ) owners ON TRUE
    LEFT JOIN LATERAL (
      SELECT o.id,o.author_id,${nameSql('author')} AS author_name,COALESCE(om.sent_at,o.created_at) AS answer_at,${delivery('o','om')} AS delivery
      FROM record_actions o
      LEFT JOIN email_messages om ON o.channel='email' AND om.id=${mailId('o')} AND om.account_id=${account}
      LEFT JOIN users author ON author.id=o.author_id AND author.account_id=${account}
      WHERE o.record_id=d."recordId" AND o.channel=d.channel AND o.direction='out' AND o.id<>d."actionId"
        AND NOT o.is_deleted AND NOT o.is_hidden AND COALESCE(om.sent_at,o.created_at)>=d."occurredAt"
        AND ${botId('o')} IS NOT DISTINCT FROM CASE WHEN d.payload->>'botId' ~ '^[0-9]{1,18}$' THEN (d.payload->>'botId')::bigint END
        AND ${via('o','om')} IS NOT DISTINCT FROM d.via
        AND (${recipient('o','om')}=d.recipient OR (d.channel='email' AND EXISTS(
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(om.to_addrs)='array' THEN om.to_addrs ELSE '[]'::jsonb END) addr
          WHERE lower(COALESCE(addr->>'email',addr->>'address',''))=d.recipient)))
      ORDER BY (${delivery('o','om')}='sent') DESC,
        CASE WHEN ${delivery('o','om')}='sent' THEN COALESCE(om.sent_at,o.created_at) END ASC,
        COALESCE(om.sent_at,o.created_at) DESC,o.id DESC LIMIT 1
    ) reply ON TRUE
    LEFT JOIN LATERAL (
      SELECT h.payload,h.created_at,h.author_id,${nameSql('handler')} AS author_name
      FROM record_actions h LEFT JOIN users handler ON handler.id=h.author_id AND handler.account_id=${account}
      WHERE ${markerVisibility} AND h.record_id=d."recordId" AND h.type='system' AND NOT h.is_deleted
        AND h.payload->>'kind'='communication_handling' AND h.payload->>'state'=ANY(ARRAY['needs_reply','in_progress','handled'])
        AND CASE WHEN h.payload->>'throughActionId' ~ '^[0-9]{1,18}$' THEN (h.payload->>'throughActionId')::bigint>=d."actionId" ELSE FALSE END
        AND h.payload->'conversation'=d.conversation
      ORDER BY h.id DESC LIMIT 1
    ) marker ON TRUE
    WHERE TRUE${idFilter}
  ), queue AS (
    SELECT enriched.*, COALESCE("markedState",CASE WHEN "responseStatus"='answered' OR ${OUTBOUND_CALL_SQL} THEN 'handled' ELSE 'needs_reply' END) AS "processingStatus"
    FROM enriched
  )`;
}

function filteredWhere(q: CommunicationQueueQuery, params: unknown[], includeStatus: boolean): string {
  const where: string[] = []; const bind = (v: unknown): string => `$${params.push(v)}`;
  if (q.channel) where.push(`channel=${bind(q.channel)}`);
  if (q.direction) where.push(`direction=${bind(q.direction)}`);
  if (q.botId) where.push(`"botId"=${bind(q.botId)}`);
  if (q.search?.trim()) {
    const term = bind(`%${q.search.trim().replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(text ILIKE ${term} OR "recordTitle" ILIKE ${term} OR "contactTitle" ILIKE ${term} OR recipient ILIKE ${term})`);
  }
  if (q.from) where.push(`"occurredAt">=${bind(q.from)}::timestamptz`);
  if (q.to) where.push(`"occurredAt"<=${bind(q.to)}::timestamptz`);
  if (q.response) where.push(`"responseStatus"=${bind(q.response)}`);
  if (q.outcome) where.push(`channel='phone' AND COALESCE(payload->'call'->>'outcome','unknown')=${bind(q.outcome)}`);
  if (includeStatus && q.status && q.status !== 'all') where.push(`"processingStatus"=${bind(q.status)}`);
  return where.length ? ` WHERE ${where.join(' AND ')}` : '';
}

function people(value: unknown): Array<{ id: number; name: string }> {
  return Array.isArray(value) ? value.map(objectOf).filter((p) => idOf(p.id)).map((p) => ({ id: Number(p.id), name: textOf(p.name) ?? `Сотрудник #${p.id}` })) : [];
}

async function mapEntries(rows: Row[], viewer: Viewer): Promise<CommunicationQueueEntry[]> {
  const editable = new Map<string, boolean>();
  for (const row of rows) {
    const key = String(row.recordTypeKey);
    if (!editable.has(key)) editable.set(key, viewer.isStaff && await can(key, viewer.role, 'edit'));
  }
  return rows.map((row) => {
    const payload = objectOf(row.payload); const call = normalizeCall(payload.call);
    const assignees = people(row.assignees); const recordTypeKey = String(row.recordTypeKey);
    const isAuditor = row.isViewerAuditor === true;
    const allowed = !isAuditor && Boolean(editable.get(recordTypeKey)) && !ticketHandlerRefusal(assignees, viewer);
    const ownAnswered = row.channel === 'phone' && call?.outcome === 'answered' && call.answerEvidence === 'operator';
    const responseAnswered = row.responseStatus === 'answered';
    const byId = !responseAnswered ? null : ownAnswered ? call.answeredBy?.employeeId : idOf(row.answeredById);
    const byName = ownAnswered ? call.answeredBy?.employeeName ?? call.answeredBy?.displayName : textOf(row.answeredByName);
    const handled = row.processingStatus === 'handled';
    return {
      actionId: Number(row.actionId), recordId: Number(row.recordId), recordTitle: String(row.recordTitle), recordTypeKey,
      channel: row.channel as CommunicationChannel, direction: row.direction as 'in' | 'out', text: String(row.text ?? ''),
      occurredAt: isoOf(row.occurredAt) ?? '', receivedAt: isoOf(row.receivedAt) ?? '',
      contact: idOf(row.contactId) ? { id: Number(row.contactId), title: String(row.contactTitle) } : null,
      companyTitle: textOf(row.companyTitle), bot: idOf(row.botId) ? { id: Number(row.botId), title: String(row.botTitle), username: String(row.botUsername ?? '') } : null,
      via: textOf(row.via), recipient: textOf(row.recipient),
      response: { status: row.responseStatus as CommunicationResponseState,
        answeredAt: !responseAnswered ? null : ownAnswered ? call.answeredAt ?? isoOf(row.occurredAt) : isoOf(row.answeredAt),
        answeredBy: byId ? { id: byId, name: byName ?? `Сотрудник #${byId}` } : null,
        answerActionId: !responseAnswered ? null : ownAnswered ? Number(row.actionId) : idOf(row.answerActionId) },
      processing: { status: row.processingStatus as CommunicationProcessingState, assignees,
        handledBy: handled && idOf(row.handledById) ? { id: Number(row.handledById), name: textOf(row.handledByName) ?? `Сотрудник #${row.handledById}` } : null,
        handledAt: handled ? isoOf(row.handledAt) ?? (row.responseStatus === 'answered' ? (ownAnswered ? call?.answeredAt ?? isoOf(row.occurredAt) : isoOf(row.answeredAt)) : null) : null,
        note: viewer.isStaff ? textOf(row.handledNote) : null },
      ticketStatus: textOf(row.ticketStatusKey) ? { key: String(row.ticketStatusKey), title: String(row.ticketStatusTitle), active: row.ticketStatusActive === true } : null,
      call, permissions: {
        canTake: allowed && recordTypeKey === 'ticket' && !assignees.length && row.ticketStatusActive !== false,
        canHandle: allowed,
        canReply: allowed && row.channel !== 'phone' && Boolean(row.recipient) && (row.channel !== 'email' || Boolean(row.via)),
      },
    };
  });
}

/** One SQL source for list, count and detail; no counts from a partially loaded page. */
export async function listCommunicationQueue(viewer: Viewer, q: CommunicationQueueQuery): Promise<CommunicationQueuePage> {
  const limit = Math.min(100, Math.max(1, Math.trunc(q.limit ?? 50))); const offset = Math.max(0, Math.trunc(q.offset ?? 0));
  const baseParams: unknown[] = []; const cte = await sourceCte(viewer, q, baseParams);
  const rowsParams = [...baseParams]; const rowsWhere = filteredWhere(q, rowsParams, true);
  const limitSql = `$${rowsParams.push(limit)}`; const offsetSql = `$${rowsParams.push(offset)}`;
  const countsParams = [...baseParams]; const countsWhere = filteredWhere({ ...q, channel: undefined }, countsParams, false);
  const [rowsResult, countResult] = await Promise.all([
    pool.query(`${cte} SELECT * FROM queue${rowsWhere} ORDER BY "occurredAt" DESC,"actionId" DESC LIMIT ${limitSql} OFFSET ${offsetSql}`, rowsParams),
    pool.query(`${cte} SELECT channel,"processingStatus",count(*)::int AS n FROM queue${countsWhere} GROUP BY channel,"processingStatus"`, countsParams),
  ]);
  const counts: CommunicationQueuePage['counts'] = { all: 0, needsReply: 0, inProgress: 0, handled: 0, byChannel: {} };
  for (const row of countResult.rows) {
    const n = Number(row.n); const channel = row.channel as CommunicationChannel;
    counts.byChannel[channel] = (counts.byChannel[channel] ?? 0) + n;
    if (q.channel && channel !== q.channel) continue;
    counts.all += n;
    if (row.processingStatus === 'needs_reply') counts.needsReply += n;
    if (row.processingStatus === 'in_progress') counts.inProgress += n;
    if (row.processingStatus === 'handled') counts.handled += n;
  }
  const total = q.status === 'needs_reply' ? counts.needsReply : q.status === 'in_progress' ? counts.inProgress : q.status === 'handled' ? counts.handled : counts.all;
  return { entries: await mapEntries(rowsResult.rows, viewer), total, limit, offset, counts };
}

export async function communicationQueueEntry(viewer: Viewer, actionId: number): Promise<CommunicationQueueEntry> {
  const params: unknown[] = []; const cte = await sourceCte(viewer, {}, params, actionId);
  const rows = (await pool.query(`${cte} SELECT * FROM queue`, params)).rows;
  const entry = (await mapEntries(rows, viewer))[0];
  if (!entry) throw fail(404, 'Коммуникация не найдена или недоступна');
  return entry;
}

export async function communicationQueueDetail(viewer: Viewer, actionId: number): Promise<CommunicationQueueDetail> {
  let entry = await communicationQueueEntry(viewer, actionId);
  if (entry.channel === 'phone') {
    await refreshRostelecomAction(actionId);
    entry = await communicationQueueEntry(viewer,actionId);
  }
  const acc = await accountId();
  const hidden = viewer.isStaff ? '' : ' AND NOT a.is_hidden';
  const scope = await readScopeOf(viewer);
  const params: unknown[] = [acc, entry.recordId];
  const botProject = notHiddenSql('cb.project_id', scope.hiddenIds ?? [], params);
  const rows = (await pool.query(
    `SELECT a.id AS "actionId",a.type,a.channel,a.direction,left(COALESCE(a.text,''),12000) AS text,a.payload,
      a.created_at AS "createdAt",COALESCE(m.sent_at,a.created_at) AS "occurredAt",a.external_id AS recipient,
      a.author_id AS "authorId",${nameSql('u')} AS "authorName",${via('a','m')} AS via,
      cb.id AS "botId",cb.title AS "botTitle",cb.username AS "botUsername",
      CASE WHEN a.direction='out' THEN ${delivery('a','m')} END AS delivery,
      count(*) OVER()::int AS "timelineTotal"
     FROM record_actions a JOIN records r ON r.id=a.record_id AND r.account_id=$1 AND r.deleted_at IS NULL
     LEFT JOIN users u ON u.id=a.author_id AND u.account_id=$1
     LEFT JOIN email_messages m ON a.channel='email' AND m.id=${mailId('a')} AND m.account_id=$1
     LEFT JOIN channel_bots cb ON cb.account_id=$1 AND cb.id=${botId('a')} AND ${botProject}
     WHERE a.record_id=$2 AND NOT a.is_deleted${hidden}
       AND (a.direction IN('in','out') OR a.payload->>'kind'='communication_handling' OR a.type='status_change')
     ORDER BY a.id DESC LIMIT 100`, params,
  )).rows as Row[];
  const timeline: CommunicationTimelineEvent[] = rows.reverse().map((row) => {
    const payload = objectOf(row.payload); const call = normalizeCall(payload.call);
    return {
      actionId: Number(row.actionId), type: String(row.type), channel: row.channel as CommunicationChannel | null,
      direction: row.direction as 'in' | 'out' | null, text: String(row.text ?? ''), occurredAt: isoOf(row.occurredAt) ?? '',
      author: idOf(row.authorId) ? { id: Number(row.authorId), name: textOf(row.authorName) ?? `Сотрудник #${row.authorId}` } : call?.initiatedBy ?? null,
      bot: idOf(row.botId) ? { id: Number(row.botId), title: String(row.botTitle), username: String(row.botUsername ?? '') } : null,
      via: textOf(row.via), recipient: row.direction === 'out' ? textOf(row.recipient) : null,
      delivery: row.delivery as CommunicationTimelineEvent['delivery'],
      handling: payload.kind === 'communication_handling' && isProcessingState(payload.state)
        ? { state: payload.state, note: textOf(payload.note) } : null,
      call,
    };
  });
  const timelineTotal = Number(rows[0]?.timelineTotal ?? 0);
  return { entry, timeline, timelineTotal, hasMoreTimeline: timelineTotal > timeline.length };
}
