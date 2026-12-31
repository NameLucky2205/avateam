/**
 * Ручная обработка — аудируемое действие существующего обращения. Оно не
 * закрывает обращение и не объявляет ещё неотправленное сообщение ответом.
 */
import { t, type CommunicationProcessingState, type CommunicationQueueDetail } from '@avateam/shared';
import { tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { isRecordAuditor, recordVisibleTo, type Viewer } from '../records.js';
import { can } from '../permissions.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { takeTicket } from '../helpdesk/queue.js';
import { communicationQueueDetail, communicationQueueEntry } from './communication-queue.js';
import { conversationOf, objectOf, textOf, type CommunicationFact } from './communication-response.js';

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });
export async function handleCommunication(
  viewer: Viewer, actionId: number, state: CommunicationProcessingState, rawNote?: string,
): Promise<CommunicationQueueDetail> {
  if (!viewer.isStaff) throw fail(403, 'Обрабатывать коммуникации могут только сотрудники');
  const note = rawNote?.trim() ?? '';
  if (note.length > 2000) throw fail(400, 'Результат обработки должен быть не длиннее 2000 символов');
  if (state === 'handled' && !note) throw fail(400, 'Укажите результат обработки: как связались с клиентом или почему ответ не требуется');
  const entry = await communicationQueueEntry(viewer, actionId);
  if (!(await recordVisibleTo(entry.recordId, viewer))) throw fail(404, 'Обращение не найдено или недоступно');
  if (await isRecordAuditor(entry.recordId, viewer.userId)) {
    throw fail(403, t('Роль «наблюдатель» на этой записи — доступно только чтение'));
  }
  if (!(await can(entry.recordTypeKey, viewer.role, 'edit'))) throw fail(403, 'Нет права обрабатывать эту запись');
  if (!entry.permissions.canHandle) throw fail(403, 'Обращение уже ведёт другой сотрудник');
  // takeTicket owns its transaction and serializes simultaneous claims. Do not
  // call it while holding another connection's lock on the same record.
  if (state === 'in_progress' && entry.permissions.canTake) {
    await takeTicket(entry.recordId, { userId: viewer.userId, role: viewer.role });
  }
  const acc = await accountId();
  await tx(async (db) => {
    const record = (await db.query('SELECT id FROM records WHERE account_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE',
      [acc, entry.recordId])).rows[0];
    if (!record) throw fail(404, 'Обращение не найдено');
    const auditor = await db.query(
      `SELECT 1 FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'`,
      [entry.recordId, viewer.userId],
    );
    if (auditor.rows.length > 0) {
      throw fail(403, t('Роль «наблюдатель» на этой записи — доступно только чтение'));
    }
    await assertMayHandleTicket(entry.recordId, viewer, db);
    const source = (await db.query(
      `SELECT a.id AS "actionId",a.record_id AS "recordId",a.channel,a.direction,a.external_id AS "externalId",a.payload,
        a.created_at AS "occurredAt",m.imap_account_id AS "imapAccountId",m.from_email AS "fromEmail"
       FROM record_actions a JOIN records r ON r.id=a.record_id AND r.account_id=$1
       LEFT JOIN email_messages m ON a.channel='email' AND m.account_id=$1 AND m.id=CASE WHEN a.payload->>'messageId' ~ '^[0-9]{1,18}$' THEN (a.payload->>'messageId')::bigint END
       WHERE a.id=$2 AND a.record_id=$3 AND NOT a.is_deleted AND NOT a.is_hidden
         AND (a.direction='in' OR (a.channel='phone' AND a.direction='out')) FOR UPDATE OF a`,
      [acc, actionId, entry.recordId],
    )).rows[0];
    if (!source) throw fail(404, 'Исходная коммуникация удалена или недоступна');
    const fact: CommunicationFact = {
      actionId, recordId: entry.recordId, channel: source.channel, direction: source.direction,
      externalId: source.externalId, occurredAt: new Date(source.occurredAt).toISOString(), payload: objectOf(source.payload),
      mail: { sentAt: null, folder: '', sendError: null, imapAccountId: source.imapAccountId, fromEmail: source.fromEmail },
    };
    const conversation = conversationOf(fact);
    const previous = (await db.query(
      `SELECT author_id,payload FROM record_actions WHERE record_id=$1 AND NOT is_deleted
        AND type='system' AND payload->>'kind'='communication_handling'
        AND payload->>'throughActionId'=$2 AND payload->'conversation'=$3::jsonb ORDER BY id DESC LIMIT 1`,
      [entry.recordId, String(actionId), JSON.stringify(conversation)],
    )).rows[0];
    const prior = objectOf(previous?.payload);
    if (Number(previous?.author_id) === viewer.userId && prior.state === state && (textOf(prior.note) ?? '') === note) return;
    const label = state === 'handled' ? 'обработана' : state === 'in_progress' ? 'в работе' : 'снова требует ответа';
    await db.query(
      `INSERT INTO record_actions(record_id,author_id,type,direction,channel,text,payload,is_hidden)
       VALUES($1,$2,'system',NULL,$3,$4,$5::jsonb,true)`,
      [entry.recordId, viewer.userId, entry.channel, `Коммуникация ${label}${note ? `: ${note}` : ''}`,
        JSON.stringify({ kind: 'communication_handling', sourceActionId: actionId, throughActionId: actionId,
          conversation, state, note: note || null })],
    );
  });
  return communicationQueueDetail(viewer, actionId);
}
