import { t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import type { Viewer } from '../records/scope.js';
import type { RecordAssignee } from '../records/assignees.js';
import { ticketHandlerRefusal } from './rights.js';
import { SUPPORT_REPLY_FROM } from '../email/support-reply-sql.js';

interface TicketRow {
  id: number;
  objectTypeKey: string;
  statusKey: string | null;
  assignees: RecordAssignee[];
  ticketReply?: { channel: string | null; reason: string | null; sourceActionId?: number };
}

const noReply = (reason: string) => ({ channel: null, reason });

/** Только для уже видимых записей. Не передаём получателя, id или адрес ящика браузеру. */
export async function addTicketReplyAccess(rows: TicketRow[], viewer: Viewer): Promise<void> {
  const tickets = rows.filter(row => row.objectTypeKey === 'ticket');
  if (!tickets.length) return;
  const editable = viewer.isStaff && await can('ticket', viewer.role, 'edit');
  const candidates: TicketRow[] = [];
  for (const ticket of tickets) {
    const observer = ticket.assignees.some(a => a.id === viewer.userId && a.role === 'auditor');
    const refusal = !editable || observer ? t('Нет права отвечать клиенту')
      : ticketHandlerRefusal(ticket.assignees.filter(a => a.role === 'assignee'), viewer);
    if (refusal) ticket.ticketReply = noReply(refusal);
    else if (ticket.statusKey === 'closed' || ticket.statusKey === 'resolved') {
      ticket.ticketReply = noReply(t('Перед ответом откройте обращение заново'));
    } else candidates.push(ticket);
  }
  if (!candidates.length) return;
  // Не загружаем обработчики каналов для обычных списков и пользователей без доступа.
  const { replyTargetsOf } = await import('../channels/bots/reply.js');
  const targets = await replyTargetsOf(pool, candidates.map(t => t.id));
  const lines = [...new Set([...targets.values()].filter(r => r.target?.channel === 'email')
    .map(r => Number(r.target?.via)).filter(id => Number.isSafeInteger(id) && id > 0))];
  // Те же условия, что у queueSupportReply. Единый запрос для всех линий на странице.
  const available = new Set(lines.length ? (await pool.query<{ id: number }>(
    `SELECT a.id ${SUPPORT_REPLY_FROM} AND a.account_id=$1 AND a.id=ANY($2::bigint[])`, [await accountId(), lines],
  )).rows.map(r => Number(r.id)) : []);
  for (const ticket of candidates) {
    const inbound = targets.get(ticket.id);
    const target = inbound?.target;
    if (inbound?.channel === 'email' && (!target || !available.has(Number(target.via)))) {
      ticket.ticketReply = noReply(t('Проверьте адрес отправителя и настройку отправки с ящика линии поддержки'));
    } else if (target) {
      ticket.ticketReply = { channel: target.channel, reason: null, sourceActionId: inbound.sourceActionId };
    } else {
      ticket.ticketReply = noReply(t('Нет входящего сообщения с доступным каналом ответа'));
    }
  }
}
