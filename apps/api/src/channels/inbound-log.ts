// Журнал входящих по каналам («Каналы → Входящие», панель активности на главной).
//
// Вынесено из server.ts вместе с правкой жучка №112: одно письмо показывалось
// в журнале дважды и одна из копий — с «Отправитель не определён».
//
// Почему копий несколько. Входящее письмо ложится в ленту нескольких записей:
// в ленту контакта (contact-link.ts) и, если пришло в ящик поддержки, — ещё и в
// обращение (channels/inbound.ts). А письмо, полученное двумя сотрудниками,
// хранится в каждом ящике своей строкой email_messages. Журнал же перечислял
// действия ленты, а не письма.
//
// Стало: одно сообщение — одна строка. Ключ — Message-ID письма (без «#dup…»,
// которым 0142 пометила старые повторы в ящике), для мессенджеров — их id
// сообщения, иначе само действие. Из копий берём ту, что лежит в рабочей
// записи (обращение, сделка), а не в карточке контакта, — её и открывают.
//
// Отправитель — человек из записи (contact_id обращения, 0131), из письма
// (email_messages.contact_id) или сама карточка контакта; организация — рядом.
// Раньше лицо бралось только из counterparty_id записи: у обращения клиента без
// «Работает у» он пуст, и та же переписка выходила «без отправителя».
//
// Счётчики — по всему журналу, а не по загруженной странице: «Все 100 /
// Email 100» означало размер выборки, а не число входящих.

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { readScopeOf, type ReadScope } from '../dev/project-access.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { canonicalCommunicationKeySql } from './communication-response.js';

export type InboundLogViewer = Viewer;

export interface InboundLogQuery {
  channel: string | null;
  teamId: number | null;
}

export interface InboundLogEntry {
  actionId: number;
  recordId: number;
  recordTitle: string;
  channel: string;
  type: string;
  text: string;
  createdAt: string;
  /** Отправитель: человек, а без него — организация; null — не определён. */
  contactId: number | null;
  contactTitle: string | null;
  /** Организация отправителя, если человек известен и работает в ней. */
  companyTitle: string | null;
}

export interface InboundLogCounts {
  all: number;
  byChannel: Record<string, number>;
}

/** Самая длинная страница журнала, которую отдаём за раз. */
export const INBOUND_LOG_MAX_LIMIT = 500;
/*
 * Сколько символов текста сообщения отдаёт журнал. Экраны показывают только
 * начало («Каналы» — две строки, «Обзор» — 120 символов), а целиком письмо
 * открывают в карточке. Раньше в каждой строке ехало всё тело письма: журнал
 * «Каналов» на 200 строк весил 572 КБ (прод, 07.11.2026).
 */
export const INBOUND_LOG_TEXT_MAX = 500;

/**
 * Одно сообщение — один ключ. Письмо узнаём по Message-ID (копии в разных
 * ящиках и ленты разных записей), без Message-ID — по строке письма; сообщение
 * мессенджера — по его id в канале; остальное — само действие.
 */
const MESSAGE_KEY_SQL = canonicalCommunicationKeySql();

/** FROM и WHERE журнала: видимость, канал и команда — общие для строк и счётчиков. */
function logSource(
  params: unknown[],
  viewer: InboundLogViewer,
  q: InboundLogQuery,
  acc: number,
  readScope: ReadScope,
): { sql: string; accountParam: string } {
  const accountParam = `$${params.push(acc)}`;
  const read = recordReadScopeSql(viewer, params, readScope);
  let scope = read ? ` ${read}` : '';
  if (viewer.role === 'member') {
    // Сотруднику — его переписка, а не вся почта аккаунта: он автор записи или
    // её исполнитель (команда на аккаунте одна, командная видимость открывала всё).
    const idx = params.push(viewer.userId);
    scope += ` AND (r.author_id = $${idx}
                    OR EXISTS (SELECT 1 FROM record_assignees ra
                                WHERE ra.record_id = r.id AND ra.user_id = $${idx}))`;
  }
  // Внутренние сообщения не отдаём внешнему пользователю — как в хронике.
  if (!viewer.isStaff) scope += ' AND NOT a.is_hidden';
  if (q.channel) {
    scope += ` AND a.channel = $${params.push(q.channel)}`;
  }
  if (q.teamId != null) {
    scope += ` AND r.team_id = $${params.push(q.teamId)}`;
  }
  const sql = `FROM record_actions a
     JOIN records r ON r.id = a.record_id AND r.account_id = ${accountParam}
     JOIN object_types ot ON ot.id = r.object_type_id
     LEFT JOIN email_messages m
            ON a.channel='email' AND a.payload->>'messageId' ~ '^[0-9]{1,18}$'
           AND m.id = (a.payload->>'messageId')::bigint
           AND m.account_id = r.account_id
     WHERE r.deleted_at IS NULL
       AND NOT a.is_deleted
       AND a.direction = 'in'${scope}`;
  return { sql, accountParam };
}

interface LogRow extends Omit<InboundLogEntry, 'createdAt' | 'actionId' | 'recordId' | 'contactId'> {
  actionId: number | string;
  recordId: number | string;
  contactId: number | string | null;
  createdAt: Date | string;
}

/** Последние входящие, по одному на сообщение, новые сверху. */
export async function listInboundLog(
  viewer: InboundLogViewer, q: InboundLogQuery, limit: number,
): Promise<InboundLogEntry[]> {
  const [acc, readScope] = await Promise.all([accountId(), readScopeOf(viewer)]);
  const params: unknown[] = [Math.min(INBOUND_LOG_MAX_LIMIT, Math.max(1, Math.trunc(limit)))];
  const { sql: source, accountParam } = logSource(params, viewer, q, acc, readScope);
  const contactRead = recordReadScopeSql(viewer, params, readScope).replace(/\br\./g, 'p.');
  const companyRead = recordReadScopeSql(viewer, params, readScope).replace(/\br\./g, 'o.');
  const rows = (await pool.query(
    /*
     * Время — когда письмо ОТПРАВЛЕНО, а не когда мы его забрали: у перенесённых
     * писем разница в месяцы. Сортируем по тому же времени, что показываем.
     */
    `SELECT d."actionId", d."recordId", d."recordTitle", d.channel, d.type, d.text, d."createdAt",
            COALESCE(p.id, o.id) AS "contactId",
            COALESCE(p.title, o.title) AS "contactTitle",
            CASE WHEN p.id IS NOT NULL AND o.id IS NOT NULL AND o.id <> p.id THEN o.title END AS "companyTitle"
       FROM (
         SELECT DISTINCT ON (${MESSAGE_KEY_SQL})
                a.id AS "actionId", a.record_id AS "recordId", r.title AS "recordTitle",
                a.channel, a.type, left(a.text, ${INBOUND_LOG_TEXT_MAX}) AS text,
                COALESCE(m.sent_at, a.created_at) AS "createdAt",
                COALESCE(r.contact_id, m.contact_id,
                         CASE WHEN ot.key = 'contact' THEN r.id END) AS person_id,
                CASE WHEN ot.key = 'counterparty' THEN r.id ELSE r.counterparty_id END AS org_id
         ${source}
          -- Из копий одного письма — рабочая запись, а не карточка контакта, и
          -- та, где отправитель известен.
          ORDER BY ${MESSAGE_KEY_SQL},
                   (ot.key IN ('contact', 'counterparty')) ASC,
                   (COALESCE(r.contact_id, m.contact_id, r.counterparty_id) IS NULL) ASC,
                   a.id ASC
       ) d
       LEFT JOIN records p ON p.id = d.person_id AND p.account_id = ${accountParam} AND p.deleted_at IS NULL ${contactRead}
       LEFT JOIN records o ON o.id = COALESCE(d.org_id, p.counterparty_id) AND o.account_id = ${accountParam} AND o.deleted_at IS NULL ${companyRead}
      ORDER BY d."createdAt" DESC, d."actionId" DESC
      LIMIT $1`,
    params,
  )).rows as LogRow[];
  return rows.map((r) => ({
    actionId: Number(r.actionId),
    recordId: Number(r.recordId),
    recordTitle: r.recordTitle,
    channel: r.channel,
    type: r.type,
    text: r.text,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    contactId: r.contactId == null ? null : Number(r.contactId),
    contactTitle: r.contactTitle ?? null,
    companyTitle: r.companyTitle ?? null,
  }));
}

/** Сколько входящих в журнале всего и по каналам — по тем же правилам, что строки. */
export async function countInboundLog(
  viewer: InboundLogViewer, q: InboundLogQuery,
): Promise<InboundLogCounts> {
  const [acc, readScope] = await Promise.all([accountId(), readScopeOf(viewer)]);
  const params: unknown[] = [];
  const { sql: source } = logSource(params, viewer, q, acc, readScope);
  const rows = (await pool.query(
    `SELECT a.channel, count(DISTINCT ${MESSAGE_KEY_SQL})::int AS n
     ${source}
      GROUP BY a.channel`,
    params,
  )).rows as { channel: string; n: number }[];
  const byChannel: Record<string, number> = {};
  for (const r of rows) byChannel[r.channel] = Number(r.n);
  return { all: Object.values(byChannel).reduce((sum, n) => sum + n, 0), byChannel };
}
