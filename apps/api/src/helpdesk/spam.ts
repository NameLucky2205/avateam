/**
 * «Спам» в обращении: закрыть его и больше не заводить обращений от этого
 * отправителя.
 *
 * Было (23.11.2026): из 24 открытых обращений по почте 17 — реклама,
 * приглашения на выставки и фишинг. Закрыть их можно было только обычным
 * «Закрыто»: следующее письмо того же рассыльщика снова становилось
 * обращением, а в журнале коммуникаций закрытая реклама так и висела в
 * «Требуют ответа» — журнал не смотрит на статус обращения.
 *
 * Стало: оператор нажимает «Спам». Обращение закрыто (data._closedAsSpam),
 * уведомления по нему погашены, срок SLA снят. Письма того же отправителя —
 * основного домена, у бесплатной почты адреса (email/sender-key.ts) — больше не
 * становятся обращениями (email/support-inbox.ts), пока мы ему не напишем сами.
 * Само письмо остаётся в ящике.
 *
 * Ошиблись — откройте обращение снова любым открытым статусом: отметку снимает
 * триггер базы (миграция 0285), отправитель снова заводит обращения, а запись
 * возвращается в журнал. Живое обращение от того же отправителя тоже снимает
 * блокировку (support-inbox.ts): «Спам» одного не глушит его коллег.
 */
import type pg from 'pg';
import { tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { setStatusInTransaction } from '../records.js';
import { senderKey } from '../email/sender-key.js';
import type { Role } from '../auth/sessions.js';

/** Статус, в который уходит спам: тот же «Закрыто», что у миграции 0197. */
const SPAM_STATUS_KEY = 'closed';

/**
 * Обращение — спам: отметка _closedAsSpam и закрытый статус. Открыли снова —
 * уже не спам. Одно условие на приём почты и на журнал коммуникаций.
 */
export const SPAM_TICKET_SQL = (alias: string): string =>
  `(${alias}.data ? '_closedAsSpam' AND EXISTS (SELECT 1 FROM statuses spam_st
     WHERE spam_st.id = ${alias}.status_id AND spam_st.active = FALSE))`;

export interface SpamActor { userId: number; role: Role }
export interface SpamResult {
  recordId: number;
  /** Уже было спамом — ничего не меняли. */
  alreadySpam: boolean;
  /** Чьи письма больше не станут обращениями: домен или адрес; null — не письмо. */
  sender: string | null;
}

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

interface SpamTarget { typeKey: string; flagged: boolean; active: boolean | null }

/** Блокировка записи; статус — отдельным запросом после неё (как lockTicket в queue.ts). */
async function lockSpamTarget(c: pg.PoolClient, acc: number, recordId: number): Promise<SpamTarget> {
  const rec = (await c.query(
    `SELECT ot.key AS "typeKey", r.data ? '_closedAsSpam' AS flagged
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL
      FOR UPDATE OF r`, [recordId, acc])).rows[0] as Omit<SpamTarget, 'active'> | undefined;
  if (!rec) throw fail(404, 'Обращение не найдено');
  if (rec.typeKey !== 'ticket') throw fail(400, 'Отметить спамом можно только обращение');
  const status = (await c.query(
    `SELECT s.active FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`, [recordId],
  )).rows[0] as { active: boolean | null };
  return { ...rec, active: status.active };
}

/** Отправитель первого письма обращения — по ленте, как его видел оператор. */
async function firstSender(c: pg.PoolClient, recordId: number): Promise<string | null> {
  const row = (await c.query(
    `SELECT a.payload->'from'->>'email' AS email FROM record_actions a
      WHERE a.record_id = $1 AND a.channel = 'email' AND a.direction = 'in' AND NOT a.is_deleted
      ORDER BY a.id LIMIT 1`, [recordId])).rows[0] as { email: string | null } | undefined;
  return senderKey(row?.email)?.value ?? null;
}

function spamText(sender: string | null): string {
  return sender
    ? `закрыто как спам: письма ${sender} больше не станут обращениями`
    : 'закрыто как спам';
}

/** Закрыть обращение как спам. Повтор ничего не меняет. */
export async function markTicketSpam(recordId: number, actor: SpamActor): Promise<SpamResult> {
  return tx(async (c) => {
    const acc = await accountId();
    const target = await lockSpamTarget(c, acc, recordId);
    const sender = await firstSender(c, recordId);
    if (target.flagged && target.active === false) return { recordId, alreadySpam: true, sender };
    // Служебный переход: человек выбрал «спам», а не статус. Граф процесса
    // может не знать «Новое → Закрыто» (как у объединения, records-merge.ts);
    // права уже проверил маршрут. Тихо: уведомлять о закрытой рекламе некого.
    if (target.active !== false) {
      await setStatusInTransaction(c, recordId, SPAM_STATUS_KEY, actor.userId, { system: true, silent: true, role: actor.role });
    }
    await c.query(
      `UPDATE records SET data = data || jsonb_build_object('_closedAsSpam', now()::date::text), sla_deadline_at = NULL
        WHERE id = $1`, [recordId]);
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1, $2, 'system', $3, $4)`,
      [recordId, actor.userId, spamText(sender), JSON.stringify({ kind: 'spam', sender })]);
    // «Новое обращение», «Клиент написал», «Срок прошёл» по рекламе — гасим у всех.
    await c.query(
      `UPDATE notifications SET read_at = now() WHERE account_id = $1 AND record_id = $2 AND read_at IS NULL`,
      [acc, recordId]);
    return { recordId, alreadySpam: false, sender };
  });
}
