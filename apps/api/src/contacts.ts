import { CALL_FEED_COLUMNS, callFeedFields } from './channels/call-feed.js';
import type { RecordingState } from './channels/call-recording-rules.js';
import { contactMail, type MailParty } from './crm/team-mail.js';
import { linksOf, type LinkView } from './crm/communication-links.js';
import { pool } from './db.js';
import { readScopeOf } from './dev/project-access.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { hiddenFieldKeys } from './permissions.js';

// «Глубина Planfix»: контрагент (контакт) как точка сборки всей истории.
// Здесь — две read-выборки по counterparty_id: единая хронологическая лента
// (записи + их действия) и агрегат по сделкам контакта.

const HISTORY_LIMIT = 200;

/** Запись, связанная с контактом через counterparty_id. */
export interface ContactHistoryRecord {
  kind: 'record';
  id: number;
  title: string;
  objectTypeKey: string;
  statusName: string | null;
  createdAt: string;
  dueAt: string | null;
}

/** Действие (комментарий/сообщение/звонок/…) на одной из записей контакта. */
export interface ContactHistoryAction {
  kind: 'action';
  id: number;
  recordId: number;
  recordTitle: string;
  type: string;
  text: string | null;
  channel: string | null;
  direction: 'in' | 'out' | null;
  createdAt: string;
  /** Сотрудник: автор действия или владелец ящика, где лежит письмо. */
  userId?: number | null;
  userName?: string | null;
  /** Запись разговора у звонка; только сотрудникам. */
  recording?: RecordingState;
  messageId?: number;
  subject?: string;
  /** Письмо из своего ящика — открывается в «Почте»; чужое читают в ленте. */
  mine?: boolean;
  mailbox?: string;
  fromName?: string | null;
  fromEmail?: string;
  to?: MailParty[];
  cc?: MailParty[];
  attachments?: number;
  /** Привязка к договору или сделке (#292): null — её нет; у событий не-общения поля нет. */
  link?: LinkView | null;
}

export interface ContactHistory {
  records: ContactHistoryRecord[];
  actions: ContactHistoryAction[];
  /** Единая лента (записи + действия), отсортированная по времени убыванию. */
  items: Array<ContactHistoryRecord | ContactHistoryAction>;
}

/**
 * Хронологическая лента по контрагенту: все его записи и все их действия.
 * Сортировка по createdAt убыванию, общий лимит на каждую выборку.
 */
export async function getContactHistory(contactId: number, viewer: Viewer): Promise<ContactHistory> {
  /*
   * Что считать историей контакта.
   *
   * Раньше — только записи, у которых контакт проставлен полем «контрагент».
   * Но связь заводят и вручную («Связи» в карточке, упоминание в комментарии), и
   * такие сделки с обращениями в историю не попадали: связь есть, а карточка
   * контакта пуста. Берём оба источника — поле и связи, в обе стороны.
   */
  const params: unknown[] = [contactId, HISTORY_LIMIT];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const RELATED = `WITH related AS (
      SELECT $1::bigint AS id
      UNION SELECT r.id FROM records r WHERE r.counterparty_id = $1 AND r.deleted_at IS NULL
      UNION SELECT r.id FROM records r WHERE r.contact_id = $1 AND r.deleted_at IS NULL
      UNION SELECT CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END
        FROM record_links l WHERE l.from_id = $1 OR l.to_id = $1
    ), visible AS (SELECT r.* FROM records r JOIN related x ON x.id=r.id
                   WHERE r.deleted_at IS NULL ${scope})`;

  const records = (await pool.query(
    `${RELATED}
     SELECT r.id, r.title, ot.key AS "objectTypeKey", s.name AS "statusName",
            r.created_at AS "createdAt", r.due_at AS "dueAt"
       FROM visible r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id <> $1 AND r.deleted_at IS NULL
      ORDER BY r.created_at DESC
      LIMIT $2`,
    params
  )).rows.map((r): ContactHistoryRecord => ({
    kind: 'record',
    id: r.id,
    title: r.title,
    objectTypeKey: r.objectTypeKey,
    statusName: r.statusName ?? null,
    createdAt: r.createdAt,
    dueAt: r.dueAt ?? null,
  }));

  const actions = (await pool.query(
    `${RELATED}
     SELECT a.id, a.record_id AS "recordId", r.title AS "recordTitle",
            a.type, a.text, a.channel, a.direction, a.created_at AS "createdAt",
            a.author_id AS "userId", ${CALL_FEED_COLUMNS},
            COALESCE(NULLIF(btrim(COALESCE(au.name,'') || ' ' || COALESCE(au.surname,'')), ''), au.login) AS "userName"
       FROM record_actions a
       JOIN visible r ON r.id = a.record_id
       LEFT JOIN users au ON au.id = a.author_id
      WHERE a.is_deleted = false
        AND (NOT a.is_hidden OR ${viewer.isStaff ? 'true' : 'false'})
        -- Mail is read below from the viewer's own mailboxes, with its real date.
        AND NOT (a.type = 'email' AND a.payload ? 'messageId')
      ORDER BY a.created_at DESC
      LIMIT $2`,
    params
  )).rows.map((a): ContactHistoryAction => ({
    kind: 'action',
    id: a.id,
    recordId: a.recordId,
    recordTitle: a.recordTitle,
    type: a.type,
    text: a.text ?? null,
    channel: a.channel ?? null,
    direction: a.direction ?? null,
    createdAt: a.createdAt,
    userId: a.userId == null ? null : Number(a.userId),
    userName: a.userName ?? null,
    ...callFeedFields(a, viewer.isStaff),
  }));

  // Письма: свои ящики и рабочие ящики коллег (crm/team-mail.ts, GitLab #293).
  for (const m of await contactMail(contactId, viewer, HISTORY_LIMIT)) {
    actions.push({
      kind: 'action', id: -m.messageId, recordId: m.recordId, recordTitle: m.recordTitle,
      type: 'email', channel: 'email', direction: m.direction, createdAt: m.createdAt,
      text: m.text, messageId: m.messageId, subject: m.subject,
      userId: m.userId, userName: m.userName, mine: m.mine, mailbox: m.mailbox,
      fromName: m.fromName, fromEmail: m.fromEmail, to: m.to, cc: m.cc, attachments: m.attachments,
    });
  }

  // Привязка общения к договору или сделке (crm/communication-links.ts, #292).
  const talk = actions.filter(a => a.messageId == null && a.channel != null && (a.type === 'message' || a.type === 'call'));
  const [mailLinks, actionLinks] = await Promise.all([
    linksOf(viewer, 'email', actions.flatMap(a => (a.messageId == null ? [] : [a.messageId]))),
    linksOf(viewer, 'action', talk.map(a => a.id)),
  ]);
  const linked = actions.map((a): ContactHistoryAction => {
    if (a.messageId != null) return { ...a, link: mailLinks.get(a.messageId) ?? null };
    return talk.includes(a) ? { ...a, link: actionLinks.get(a.id) ?? null } : a;
  });

  const items = [...records, ...linked].sort(
    (l, r) => new Date(r.createdAt).getTime() - new Date(l.createdAt).getTime()
  );

  return { records, actions: linked, items };
}

export interface ContactDealsSum {
  count: number;
  /** null — «Сумма сделки» скрыта от роли правами на поля. */
  sum: number | null;
}

/**
 * Агрегат по сделкам контакта: число сделок и сумма поля data.amount.
 * COALESCE+regex защищают от нечисловых значений; numeric из pg приходит строкой,
 * поэтому приводим к Number в ответе.
 */
export async function getContactDealsSum(contactId: number, viewer: Viewer): Promise<ContactDealsSum> {
  const params: unknown[] = [contactId];
  const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
  const row = (await pool.query(
    // Сделки считаем по тем же двум источникам, что и историю: поле
    // «контрагент» и связи в обе стороны. Иначе связанная вручную сделка есть
    // в разделе «Связи», а в сумме её нет — и числа расходятся на одном экране.
    `WITH related AS (
       SELECT r.id FROM records r WHERE r.counterparty_id = $1
       UNION
       SELECT r.id FROM records r WHERE r.contact_id = $1
       UNION
       SELECT CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END AS id
         FROM record_links l WHERE l.from_id = $1 OR l.to_id = $1
     )
     SELECT COUNT(*)::int AS count,
            -- Сумму пишут по-человечески: «1 500 000», «1500,50», иногда со
            -- знаком минуса (возврат). Прежнее условие принимало только
            -- «1500.50» и молча отбрасывало всё остальное — итог выходил
            -- меньше настоящего, и понять это по экрану было нельзя.
            COALESCE(SUM(
              CASE WHEN regexp_replace(COALESCE(r.data->>'amount',''), '[\\s\\u00a0]', '', 'g')
                        ~ '^-?[0-9]+([.,][0-9]+)?$'
                   THEN replace(
                          regexp_replace(r.data->>'amount', '[\\s\\u00a0]', '', 'g'),
                          ',', '.')::numeric END
            ), 0) AS sum
       FROM records r
       JOIN related x ON x.id = r.id
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE ot.key = 'deal' AND r.id <> $1 AND r.deleted_at IS NULL ${scope}`,
    params
  )).rows[0] as { count: number; sum: string | number } | undefined;

  // Сумма по одной сделке — её «Сумма»: скрытое поле не складываем (проверка
  // путей утечки к жучкам №235–237). Число сделок остаётся — оно видно и так.
  const amountHidden = (await hiddenFieldKeys('deal', viewer.role)).has('amount');
  return {
    count: row ? Number(row.count) : 0,
    sum: amountHidden ? null : (row ? Number(row.sum) : 0),
  };
}

// ─── Company-граф: структура контрагента ─────────────────────────────────────
// Узлы: сам контакт + его родитель (parent_id) + дочерние записи (parent_id=self)
// + сделки (counterparty_id=self) + связанные через record_links. Изоляция по
// аккаунту — через RLS (как и прочие выборки contacts.ts).

const GRAPH_LIMIT = 100;

export type GraphNodeKind = 'self' | 'parent' | 'child' | 'deal' | 'linked';
export interface GraphNode {
  id: number;
  title: string;
  objectTypeKey: string;
  statusName: string | null;
  kind: GraphNodeKind;
}
export interface GraphEdge { from: number; to: number; kind: string; }
export interface ContactGraph { nodes: GraphNode[]; edges: GraphEdge[]; }

/**
 * Куда в «Структуре» встаёт запись, у которой эта — контрагент.
 *
 * Было (GitLab #104): в «Сделки» шло всё с counterparty_id = self, и контакт
 * с «Работает у» показывался сделкой — «Сделки 2» при одной сделке. Сделка —
 * в «Сделки», контакт — в связанные с подписью «работает у», остальное
 * (договор, обращение) — в связанные с подписью «контрагент».
 */
export function counterpartyRefPlace(objectTypeKey: string): { kind: GraphNodeKind; edge: string } {
  if (objectTypeKey === 'deal') return { kind: 'deal', edge: 'counterparty' };
  if (objectTypeKey === 'contact') return { kind: 'linked', edge: 'works_at' };
  return { kind: 'linked', edge: 'counterparty' };
}

const NODE_SELECT = `
  SELECT r.id, r.title, ot.key AS "objectTypeKey", s.name AS "statusName", r.parent_id AS "parentId"
    FROM records r
    JOIN object_types ot ON ot.id = r.object_type_id
    LEFT JOIN statuses s ON s.id = r.status_id
`;

/** Граф структуры контрагента (узлы + рёбра). 404 если запись не видна/не существует. */
export async function contactGraph(contactId: number, viewer: Viewer): Promise<ContactGraph> {
  const readScope = await readScopeOf(viewer);
  const read = (sql: string, params: unknown[]) => {
    const scope = recordReadScopeSql(viewer, params, readScope);
    return pool.query(sql.replace('/*scope*/', scope), params);
  };
  const self = (await read(`${NODE_SELECT} WHERE r.id=$1 AND r.deleted_at IS NULL /*scope*/`, [contactId])).rows[0] as
    | { id: number; title: string; objectTypeKey: string; statusName: string | null; parentId: number | null }
    | undefined;
  if (!self) throw Object.assign(new Error('Контакт не найден'), { status: 404 });

  const nodes = new Map<number, GraphNode>();
  const edges: GraphEdge[] = [];
  const put = (r: { id: number; title: string; objectTypeKey: string; statusName: string | null }, kind: GraphNodeKind) => {
    if (!nodes.has(r.id)) nodes.set(r.id, { id: r.id, title: r.title, objectTypeKey: r.objectTypeKey, statusName: r.statusName, kind });
  };
  put(self, 'self');

  // Родитель
  if (self.parentId) {
    const p = (await read(`${NODE_SELECT} WHERE r.id=$1 AND r.deleted_at IS NULL /*scope*/`, [self.parentId])).rows[0];
    if (p) { put(p, 'parent'); edges.push({ from: p.id, to: self.id, kind: 'parent' }); }
  }
  // Дочерние (parent_id = self)
  const children = (await read(`${NODE_SELECT} WHERE r.parent_id=$1 AND r.deleted_at IS NULL /*scope*/ ORDER BY r.id LIMIT $2`, [contactId, GRAPH_LIMIT])).rows;
  for (const c of children) { put(c, 'child'); edges.push({ from: self.id, to: c.id, kind: 'child' }); }
  /*
   * Задачи проекта — тоже его структура.
   *
   * Было (жучок №154): у проекта «Структура» писала «Нет связей», хотя задач у
   * него десятки: задача ссылается на проект полем project_id, а не parent_id,
   * а задачи «Разработки» стоят на досках проекта. Берём и те, и другие —
   * объединением двух выборок по индексам, а не OR по всей таблице.
   */
  const projectItems = (await read(
    `${NODE_SELECT} WHERE r.id IN (
        SELECT p.id FROM records p WHERE p.project_id = $1
        UNION SELECT rl.record_id FROM record_locations rl JOIN boards b ON b.id = rl.board_id WHERE b.project_id = $1)
       AND r.id <> $1 AND r.deleted_at IS NULL /*scope*/ ORDER BY r.id DESC LIMIT $2`,
    [contactId, GRAPH_LIMIT]
  )).rows;
  for (const t of projectItems) { put(t, 'child'); edges.push({ from: self.id, to: t.id, kind: 'project' }); }
  // И наоборот: проект самой задачи — над ней, как родитель.
  const ownProject = (await read(
    `${NODE_SELECT} WHERE r.id = (SELECT project_id FROM records WHERE id = $1) AND r.deleted_at IS NULL /*scope*/`,
    [contactId]
  )).rows[0];
  if (ownProject && ownProject.id !== self.id) {
    put(ownProject, 'parent');
    edges.push({ from: ownProject.id, to: self.id, kind: 'project' });
  }
  // Записи с counterparty_id = self или contact_id = self (#472): сделки — в «Сделки», прочие — по своему смыслу.
  const deals = (await read(
    `${NODE_SELECT} WHERE r.id IN (
        SELECT c.id FROM records c WHERE c.counterparty_id = $1
        UNION SELECT t.id FROM records t WHERE t.contact_id = $1)
       AND r.id <> $1 AND r.deleted_at IS NULL /*scope*/ ORDER BY r.id DESC LIMIT $2`,
    [contactId, GRAPH_LIMIT]
  )).rows;
  for (const d of deals) {
    const place = counterpartyRefPlace(d.objectTypeKey);
    put(d, place.kind);
    edges.push({ from: self.id, to: d.id, kind: place.edge });
  }
  /*
   * Свой контрагент и клиент-контакт — тоже связи, и в «Связях» они видны.
   *
   * Граф строился только «наружу»: чьим контрагентом является запись. Для
   * договора, сделки или обращения это давало пустую схему при живых связях на
   * соседней вкладке — «Структура» уверяла, что связей нет, хотя «Связи»
   * показывали контрагента или контакт. Смотрим и в обратную сторону.
   */
  const ownCounterparty = (await read(
    `${NODE_SELECT} WHERE r.id = (SELECT counterparty_id FROM records WHERE id = $1) AND r.deleted_at IS NULL /*scope*/`,
    [contactId]
  )).rows[0];
  if (ownCounterparty && ownCounterparty.id !== self.id) {
    put(ownCounterparty, 'parent');
    edges.push({ from: ownCounterparty.id, to: self.id, kind: 'counterparty' });
  }
  const ownContact = (await read(
    `${NODE_SELECT} WHERE r.id = (SELECT contact_id FROM records WHERE id = $1) AND r.deleted_at IS NULL /*scope*/`,
    [contactId]
  )).rows[0];
  if (ownContact && ownContact.id !== self.id && !nodes.has(ownContact.id)) {
    put(ownContact, 'parent');
    edges.push({ from: ownContact.id, to: self.id, kind: 'counterparty' });
  }
  // Связи (record_links касающиеся self)
  const links = (await read(
    `SELECT l.kind AS link_kind,
            CASE WHEN l.from_id=$1 THEN l.to_id ELSE l.from_id END AS other_id,
            r.title, ot.key AS "objectTypeKey", s.name AS "statusName"
       FROM record_links l
       JOIN records r ON r.id = (CASE WHEN l.from_id=$1 THEN l.to_id ELSE l.from_id END)
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE (l.from_id=$1 OR l.to_id=$1) AND r.deleted_at IS NULL /*scope*/
      LIMIT $2`,
    [contactId, GRAPH_LIMIT]
  )).rows as { link_kind: string; other_id: number; title: string; objectTypeKey: string; statusName: string | null }[];
  for (const l of links) {
    put({ id: l.other_id, title: l.title, objectTypeKey: l.objectTypeKey, statusName: l.statusName }, 'linked');
    edges.push({ from: self.id, to: l.other_id, kind: l.link_kind });
  }

  return { nodes: [...nodes.values()], edges };
}
