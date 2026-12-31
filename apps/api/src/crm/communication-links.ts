/**
 * Привязка общения к договору или сделке (GitLab #292, миграция 0280).
 *
 * Источник — письмо (email_messages) или действие в обращении (сообщение бота,
 * звонок). Правило — crm/communication-link-rules.ts, кандидаты — SQL-функция
 * communication_link_candidates: одна на приём, ручной выбор и добор.
 *
 * Права. Привязку видит и меняет тот, кто видит само событие в ленте контакта
 * (crm/team-mail.ts для писем, видимость обращения для сообщений и звонков).
 * Запись-цель показывается, только если видна смотрящему: чужой договор не
 * раскрывается ни названием, ни номером.
 */
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { readScopeOf } from '../dev/project-access.js';
import { CALL_FEED_COLUMNS, callFeedFields } from '../channels/call-feed.js';
import { recordReadScopeSql, recordVisibleTo, type Viewer } from '../records.js';
import { log } from '../logger.js';
import { decideLink, isLinkTargetType, type LinkDecision, type LinkRule, type LinkState } from './communication-link-rules.js';
import { MAIL_COLUMNS, SENT_OR_RECEIVED, contactMailMessage, dedupeMail, mailRowOf, teamBoxSql, teamGateSql, type ContactMailRow } from './team-mail.js';

const lg = log('communication-links');
const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

export type LinkSourceKind = 'email' | 'action';
export interface LinkSource { kind: LinkSourceKind; id: number }
export interface LinkView {
  state: LinkState;
  rule: LinkRule;
  /** null — «уточнить» либо запись смотрящему не видна. */
  recordId: number | null;
  recordTitle: string | null;
  recordTypeKey: string | null;
  /** Привязано к записи, которую смотрящий не видит. */
  hidden: boolean;
  decidedById: number | null;
  decidedByName: string | null;
  decidedAt: string;
}
export interface LinkCandidate { id: number; title: string; typeKey: string; statusName: string | null }
export interface LinkHistoryEntry {
  fromTitle: string | null; toTitle: string | null; state: LinkState; rule: LinkRule;
  decidedByName: string | null; decidedAt: string;
}

const sourceColumn = (kind: LinkSourceKind): 'message_id' | 'action_id' => (kind === 'email' ? 'message_id' : 'action_id');
const USER_NAME = `COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login)`;
/** Действия обращения, которые считаются общением с клиентом (без мягко удалённых, #488). */
const TALK_ACTION = `a.channel IS NOT NULL AND a.type IN ('message','call') AND NOT a.is_deleted`;

async function insertHistory(
  db: Db, acc: number, linkId: number, from: number | null, decision: LinkDecision, by: number | null,
): Promise<void> {
  await db.query(
    `INSERT INTO communication_link_history (account_id, link_id, from_record_id, to_record_id, state, rule, decided_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [acc, linkId, from, decision.recordId, decision.state, decision.rule, by],
  );
}

/**
 * Привязать событие по правилу. Уже привязанное не трогаем — ни ручное, ни своё:
 * повторная доставка письма или события АТС ничего не меняет.
 */
export async function autoLinkCommunication(
  db: Db, acc: number, source: LinkSource, contactId: number,
): Promise<LinkDecision | null> {
  const column = sourceColumn(source.kind);
  const existing = await db.query(`SELECT 1 FROM communication_links WHERE account_id=$1 AND ${column}=$2`, [acc, source.id]);
  if (existing.rowCount) return null;
  // Ветка — только переписка с тем же клиентом. Message-ID задаёт отправитель:
  // без сверки контрагента чужое письмо с подставленным заголовком привязалось
  // бы к договору другого клиента.
  const thread = source.kind !== 'email' ? [] : (await db.query<{ id: number | string }>(
    `SELECT DISTINCT l.record_id AS id
       FROM email_messages m
       JOIN records mc ON mc.id=$3 AND mc.account_id=m.account_id
       JOIN email_messages p ON p.account_id=m.account_id AND p.thread_id=m.thread_id AND p.id<>m.id
       JOIN records pc ON pc.id=p.contact_id AND pc.account_id=m.account_id
        AND COALESCE(pc.counterparty_id, pc.id)=COALESCE(mc.counterparty_id, mc.id)
       JOIN communication_links l ON l.message_id=p.id AND l.account_id=m.account_id AND l.state='linked'
       JOIN records r ON r.id=l.record_id AND r.deleted_at IS NULL
      WHERE m.id=$2 AND m.account_id=$1 AND m.thread_id IS NOT NULL LIMIT 3`, [acc, source.id, contactId],
  )).rows.map(r => Number(r.id));
  const candidates = (await db.query<{ id: number | string }>(
    'SELECT id FROM communication_link_candidates($1,$2) AS id LIMIT 3', [acc, contactId],
  )).rows.map(r => Number(r.id));
  const decision = decideLink(thread, candidates);
  if (!decision) return null;
  const row = (await db.query<{ id: number | string }>(
    `INSERT INTO communication_links (account_id, source_kind, ${column}, contact_id, record_id, state, rule)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
    [acc, source.kind, source.id, contactId, decision.recordId, decision.state, decision.rule],
  )).rows[0];
  if (!row) return null;
  await insertHistory(db, acc, Number(row.id), null, decision, null);
  return decision;
}

/**
 * Привязка письма при приёме. Сбой привязки не должен ронять приём почты:
 * письмо уже в ящике и в ленте контакта, а привязку можно поставить руками.
 */
export async function autoLinkMail(acc: number, messageId: number, contactId: number): Promise<void> {
  try {
    await autoLinkCommunication(pool, acc, { kind: 'email', id: messageId }, contactId);
  } catch (err) {
    lg.error({ err, messageId, contactId }, 'привязка письма к договору или сделке не прошла');
  }
}

/**
 * Привязка сообщения или звонка в обращении — внутри транзакции приёма. Точка
 * сохранения: ошибка привязки откатывает только её, само сообщение остаётся.
 */
export async function autoLinkTicketAction(db: Db, acc: number, actionId: number, ticketId: number): Promise<void> {
  try {
    await db.query('SAVEPOINT communication_link');
    // Действие может лежать и в карточке самого контакта (исходящий звонок без обращения, #297).
    const contact = (await db.query<{ contactId: number | string | null }>(
      `SELECT COALESCE(r.contact_id, CASE WHEN ot.key='contact' THEN r.id END) AS "contactId"
         FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE r.id=$1 AND r.account_id=$2`, [ticketId, acc],
    )).rows[0]?.contactId;
    if (contact != null) await autoLinkCommunication(db, acc, { kind: 'action', id: actionId }, Number(contact));
    await db.query('RELEASE SAVEPOINT communication_link');
  } catch (err) {
    lg.error({ err, actionId, ticketId }, 'привязка сообщения к договору или сделке не прошла');
    await db.query('ROLLBACK TO SAVEPOINT communication_link').catch(() => undefined);
  }
}

/** Привязка ответа сотрудника клиенту — вне транзакции: ответ уже ушёл и записан. */
export async function autoLinkReply(actionId: number, ticketId: number): Promise<void> {
  try {
    const acc = await accountId();
    const contact = (await pool.query<{ contactId: number | string | null }>(
      'SELECT contact_id AS "contactId" FROM records WHERE id=$1 AND account_id=$2', [ticketId, acc],
    )).rows[0]?.contactId;
    if (contact != null) await autoLinkCommunication(pool, acc, { kind: 'action', id: actionId }, Number(contact));
  } catch (err) {
    lg.error({ err, actionId, ticketId }, 'привязка ответа клиенту к договору или сделке не прошла');
  }
}

interface LinkRow {
  sourceId: number | string; state: LinkState; rule: LinkRule; rawRecordId: number | string | null;
  recordId: number | string | null; recordTitle: string | null; recordTypeKey: string | null;
  decidedById: number | string | null; decidedByName: string | null; decidedAt: string;
}
const toView = (r: LinkRow): LinkView => ({
  state: r.state, rule: r.rule,
  recordId: r.recordId == null ? null : Number(r.recordId),
  recordTitle: r.recordId == null ? null : (r.recordTitle ?? ''),
  recordTypeKey: r.recordId == null ? null : r.recordTypeKey,
  hidden: r.rawRecordId != null && r.recordId == null,
  decidedById: r.decidedById == null ? null : Number(r.decidedById),
  decidedByName: r.decidedByName, decidedAt: r.decidedAt,
});

/** Привязки набора событий. Ключ результата — номер письма или действия. */
export async function linksOf(viewer: Viewer, kind: LinkSourceKind, ids: readonly number[]): Promise<Map<number, LinkView>> {
  if (!ids.length) return new Map();
  const column = sourceColumn(kind);
  const params: unknown[] = [await accountId(), [...ids]];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const rows = (await pool.query<LinkRow>(
    `SELECT l.${column} AS "sourceId", l.state, l.rule, l.record_id AS "rawRecordId",
            t.id AS "recordId", t.title AS "recordTitle", t.key AS "recordTypeKey",
            l.decided_by AS "decidedById", ${USER_NAME} AS "decidedByName", l.decided_at AS "decidedAt"
       FROM communication_links l
       LEFT JOIN users u ON u.id=l.decided_by
       LEFT JOIN LATERAL (
         SELECT r.id, r.title, ot.key FROM records r JOIN object_types ot ON ot.id=r.object_type_id
          WHERE r.id=l.record_id AND r.account_id=l.account_id AND r.deleted_at IS NULL ${scope}
       ) t ON TRUE
      WHERE l.account_id=$1 AND l.${column} = ANY($2::bigint[])`, params,
  )).rows;
  return new Map(rows.map(r => [Number(r.sourceId), toView(r)]));
}

/** Действующие договоры и открытые сделки контакта, видимые смотрящему. */
export async function linkCandidates(contactId: number, viewer: Viewer): Promise<LinkCandidate[]> {
  const params: unknown[] = [await accountId(), contactId];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  return (await pool.query(
    `SELECT r.id, r.title, ot.key AS "typeKey", s.name AS "statusName"
       FROM communication_link_candidates($1,$2) AS k(id)
       JOIN records r ON r.id=k.id
       JOIN object_types ot ON ot.id=r.object_type_id
       LEFT JOIN statuses s ON s.id=r.status_id
      WHERE r.deleted_at IS NULL ${scope}
      ORDER BY ot.key, r.title, r.id LIMIT 50`, params,
  )).rows.map((r): LinkCandidate => ({ id: Number(r.id), title: String(r.title ?? ''), typeKey: r.typeKey, statusName: r.statusName ?? null }));
}

/**
 * Событие есть в ленте этого контакта у этого смотрящего. Возвращает контакт
 * события либо null — тогда привязку не показываем и менять не даём.
 */
async function sourceContact(contactId: number, viewer: Viewer, source: LinkSource): Promise<number | null> {
  if (source.kind === 'email') return (await contactMailMessage(contactId, viewer, source.id))?.recordId ?? null;
  const params: unknown[] = [contactId, source.id];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const row = (await pool.query<{ contactId: number | string | null }>(
    `WITH related AS (
       SELECT $1::bigint AS id
       UNION SELECT r.id FROM records r WHERE r.counterparty_id = $1 AND r.deleted_at IS NULL
       UNION SELECT r.id FROM records r WHERE r.contact_id = $1 AND r.deleted_at IS NULL
       UNION SELECT CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END
         FROM record_links l WHERE l.from_id = $1 OR l.to_id = $1
     )
     SELECT COALESCE(r.contact_id, (
              SELECT card.id FROM records card JOIN object_types ct ON ct.id=card.object_type_id
               WHERE card.id=$1 AND ct.key IN ('contact','counterparty'))) AS "contactId"
       FROM record_actions a JOIN records r ON r.id=a.record_id JOIN related x ON x.id=r.id
      WHERE a.id=$2 AND ${TALK_ACTION} AND r.deleted_at IS NULL
        AND (NOT a.is_hidden OR ${viewer.isStaff ? 'TRUE' : 'FALSE'}) ${scope}`, params,
  )).rows[0];
  // Обращение без клиента, открытое не из карточки контакта: привязывать не к кому.
  return row?.contactId == null ? null : Number(row.contactId);
}

export async function linkDetails(
  contactId: number, viewer: Viewer, source: LinkSource,
): Promise<{ link: LinkView | null; history: LinkHistoryEntry[] }> {
  if (await sourceContact(contactId, viewer, source) == null) throw fail(404, 'Событие не найдено');
  const link = (await linksOf(viewer, source.kind, [source.id])).get(source.id) ?? null;
  const params: unknown[] = [await accountId(), source.id];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const title = (col: string): string => `(SELECT r.title FROM records r WHERE r.id=h.${col} AND r.deleted_at IS NULL ${scope})`;
  const history = (await pool.query<LinkHistoryEntry>(
    `SELECT ${title('from_record_id')} AS "fromTitle", ${title('to_record_id')} AS "toTitle", h.state, h.rule,
            ${USER_NAME} AS "decidedByName", h.decided_at AS "decidedAt"
       FROM communication_link_history h
       JOIN communication_links l ON l.id=h.link_id AND l.account_id=h.account_id
       LEFT JOIN users u ON u.id=h.decided_by
      WHERE h.account_id=$1 AND l.${sourceColumn(source.kind)}=$2
      ORDER BY h.id`, params,
  )).rows;
  return { link, history };
}

/**
 * Ручная привязка и перепривязка. recordId = null — снять привязку («уточнить»).
 * Исходное событие не меняется; в истории остаётся, кто, когда, откуда и куда.
 */
export async function setCommunicationLink(
  contactId: number, viewer: Viewer, source: LinkSource, recordId: number | null, outer?: Db,
): Promise<LinkView> {
  if (!viewer.isStaff) throw fail(403, 'Привязывать общение могут только сотрудники');
  const eventContact = await sourceContact(contactId, viewer, source);
  if (eventContact == null) throw fail(404, 'Событие не найдено');
  if (recordId != null) {
    const target = await recordVisibleTo(recordId, viewer) ? (await pool.query<{ key: string; sameClient: boolean }>(
      `SELECT ot.key, (r.contact_id=c.id OR r.counterparty_id=c.id
                       OR (c.counterparty_id IS NOT NULL AND r.counterparty_id=c.counterparty_id)) IS TRUE AS "sameClient"
         FROM records r JOIN object_types ot ON ot.id=r.object_type_id
         LEFT JOIN records c ON c.id=$3 AND c.account_id=r.account_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL`, [recordId, await accountId(), eventContact],
    )).rows[0] : undefined;
    if (!target) throw fail(404, 'Договор или сделка не найдены');
    if (!isLinkTargetType(target.key)) throw fail(400, 'Привязать общение можно только к договору или сделке');
    // Общение клиента А в ленте договора клиента Б — ошибка, а не привязка.
    if (!target.sameClient) throw fail(400, 'Договор или сделка относятся к другому клиенту');
  }
  const acc = await accountId();
  const column = sourceColumn(source.kind);
  const decision: LinkDecision = { state: recordId == null ? 'unclear' : 'linked', recordId, rule: 'manual' };
  const write = async (db: Db): Promise<void> => {
    const before = (await db.query<{ id: number | string; recordId: number | string | null }>(
      `SELECT id, record_id AS "recordId" FROM communication_links WHERE account_id=$1 AND ${column}=$2 FOR UPDATE`, [acc, source.id],
    )).rows[0];
    if (before && (before.recordId == null ? null : Number(before.recordId)) === recordId) return;
    // Строки ещё нет — вставляем; если её в этот миг создал приём (автоправило)
    // или коллега, уникальный индекс не даст второй, и мы обновляем найденную.
    const inserted = before ? undefined : (await db.query<{ id: number | string }>(
      `INSERT INTO communication_links (account_id, source_kind, ${column}, contact_id, record_id, state, rule, decided_by)
       VALUES ($1,$2,$3,$4,$5,$6,'manual',$7) ON CONFLICT DO NOTHING RETURNING id`,
      [acc, source.kind, source.id, eventContact, recordId, decision.state, viewer.userId],
    )).rows[0];
    const current = before ?? (inserted ? undefined : (await db.query<{ id: number | string; recordId: number | string | null }>(
      `SELECT id, record_id AS "recordId" FROM communication_links WHERE account_id=$1 AND ${column}=$2 FOR UPDATE`, [acc, source.id],
    )).rows[0]);
    if (!inserted && !current) throw fail(409, 'Привязку только что изменили. Повторите выбор.');
    const linkId = Number((inserted ?? current)!.id);
    const from = current?.recordId == null ? null : Number(current.recordId);
    if (current) {
      await db.query(
        `UPDATE communication_links SET record_id=$2, state=$3, rule='manual', decided_by=$4, decided_at=now() WHERE id=$1`,
        [linkId, recordId, decision.state, viewer.userId],
      );
    }
    await insertHistory(db, acc, linkId, from, decision, viewer.userId);
  };
  await (outer ? write(outer) : tx(write));
  const view = (await linksOf(viewer, source.kind, [source.id])).get(source.id);
  if (!view) throw fail(500, 'Привязка не сохранилась');
  return view;
}

/** Запись — договор или сделка: только у них есть вкладка привязанного общения. */
export async function isLinkTarget(recordId: number): Promise<boolean> {
  const row = (await pool.query<{ key: string }>(
    `SELECT ot.key FROM records r JOIN object_types ot ON ot.id=r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL`, [recordId, await accountId()],
  )).rows[0];
  return isLinkTargetType(row?.key);
}

export interface RecordTalkAction {
  kind: 'action'; id: number; recordId: number; recordTitle: string; type: string; text: string | null;
  channel: string | null; direction: 'in' | 'out' | null; createdAt: string; userId: number | null; userName: string | null;
}
export type RecordCommunication = RecordTalkAction | (ContactMailRow & { kind: 'action'; id: number; type: 'email'; channel: 'email' });

const RECORD_FEED_LIMIT = 200;

/**
 * Вкладка «Общение» договора и сделки: привязанные письма, сообщения и звонки.
 * Права те же, что в ленте контакта: письмо — из своего или рабочего ящика и
 * при видимом контакте; сообщение и звонок — при видимом обращении.
 */
export async function recordCommunications(recordId: number, viewer: Viewer): Promise<RecordCommunication[]> {
  const readScope = await readScopeOf(viewer);
  const mailParams: unknown[] = [await accountId(), recordId, RECORD_FEED_LIMIT];
  const mailScope = recordReadScopeSql(viewer, mailParams, readScope);
  mailParams.push(viewer.userId);
  const me = `$${mailParams.length}`;
  const mail = (await pool.query(
    `SELECT ${MAIL_COLUMNS}, (box.user_id=${me}) AS mine, c.id AS "recordId", c.title AS "recordTitle"
       FROM communication_links l
       JOIN email_messages m ON m.id=l.message_id AND m.account_id=l.account_id
       JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id
       JOIN users bu ON bu.id=box.user_id
       JOIN LATERAL (
         SELECT r.id, r.title, r.object_type_id FROM records r
          WHERE r.id=COALESCE(m.contact_id, l.contact_id) AND r.account_id=l.account_id AND r.deleted_at IS NULL ${mailScope}
       ) c ON TRUE
      WHERE l.account_id=$1 AND l.record_id=$2 AND l.state='linked' AND ${SENT_OR_RECEIVED}
        AND (box.user_id=${me} OR (${teamGateSql(viewer, 'c.object_type_id')} AND ${teamBoxSql('m')}))
      ORDER BY COALESCE(m.sent_at,m.created_at) DESC, m.id DESC LIMIT $3`, mailParams,
  )).rows.map(mailRowOf);
  // Одно письмо в двух ящиках привязано дважды — в ленте записи стоит один раз.
  const uniqueMail = dedupeMail(mail).map((m): RecordCommunication => ({ ...m, kind: 'action', id: -m.messageId, type: 'email', channel: 'email' }));

  const params: unknown[] = [await accountId(), recordId, RECORD_FEED_LIMIT];
  const scope = recordReadScopeSql(viewer, params, readScope);
  const actions = (await pool.query(
    `SELECT a.id, t.id AS "recordId", t.title AS "recordTitle", a.type, a.text, a.channel, a.direction,
            a.created_at AS "createdAt", a.author_id AS "userId", ${USER_NAME} AS "userName", ${CALL_FEED_COLUMNS}
       FROM communication_links l
       JOIN record_actions a ON a.id=l.action_id
       LEFT JOIN users u ON u.id=a.author_id
       JOIN LATERAL (
         SELECT r.id, r.title FROM records r
          WHERE r.id=a.record_id AND r.account_id=l.account_id AND r.deleted_at IS NULL ${scope}
       ) t ON TRUE
      WHERE l.account_id=$1 AND l.record_id=$2 AND l.state='linked' AND ${TALK_ACTION}
        AND (NOT a.is_hidden OR ${viewer.isStaff ? 'TRUE' : 'FALSE'})
      ORDER BY a.created_at DESC, a.id DESC LIMIT $3`, params,
  )).rows.map((a): RecordTalkAction => ({
    kind: 'action', id: Number(a.id), recordId: Number(a.recordId), recordTitle: String(a.recordTitle ?? ''),
    type: a.type, text: a.text ?? null, channel: a.channel ?? null, direction: a.direction ?? null,
    createdAt: a.createdAt, userId: a.userId == null ? null : Number(a.userId), userName: a.userName ?? null,
    ...callFeedFields(a, viewer.isStaff),
  }));
  return [...uniqueMail, ...actions]
    .sort((l, r) => new Date(r.createdAt).getTime() - new Date(l.createdAt).getTime())
    .slice(0, RECORD_FEED_LIMIT);
}
