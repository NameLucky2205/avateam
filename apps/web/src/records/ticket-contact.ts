/**
 * Быстрая связь с клиентом из строки списка обращений (AVA-61486).
 *
 * Было: ответить на письмо или перезвонить можно было только из карточки —
 * открыть, дождаться загрузки, пролистать до поля ответа. На проде 23.11.2026
 * из 68 открытых обращений 36 пришли звонком и 23 письмом.
 *
 * Стало: у письма в строке — «Ответить» (окно с последними письмами и тем же
 * полем ответа, что в карточке), у звонка — «Позвонить» через АТС.
 *
 * Кнопки нет там, где сервер всё равно откажет: обращение ведёт другой
 * сотрудник (helpdesk/rights.ts — вести его вправе исполнитель и owner/admin),
 * обращение закрыто, учётка внешняя, отвечать некуда.
 */
import type { RecordFull } from '../api';
import type { Role } from '../auth';
import { replyChannelLabel } from './client-reply';
import { executors } from './ticket-list';
import { CLOSED_TICKET_STATUSES } from './ticket-queue';
import { t } from '@/i18n';

export type QuickContact = { kind: 'call'; phone: string } | { kind: 'reply'; channel: string };

interface Actor { id: number; role: Role; isStaff?: boolean }

const MANAGERS: ReadonlySet<Role> = new Set<Role>(['owner', 'admin']);

/** Вправе ли сотрудник вести обращение — то же правило, что ticketHandlerRefusal на сервере. */
export function mayHandleTicket(row: RecordFull, actor: Pick<Actor, 'id' | 'role'>): boolean {
  if (MANAGERS.has(actor.role)) return true;
  const holders = executors(row);
  return !holders.length || holders.some((person) => person.id === actor.id);
}

/** Что показать в строке: ответ, звонок или ничего. */
export function quickContactOf(row: RecordFull, actor: Actor | null | undefined): QuickContact | null {
  if (!actor || actor.isStaff === false || row.objectTypeKey !== 'ticket') return null;
  if (CLOSED_TICKET_STATUSES.has(row.statusKey ?? '') || !mayHandleTicket(row, actor)) return null;
  const data = row.data as Record<string, unknown> | undefined;
  const channel = replyChannelLabel(row.ticketReply?.channel);
  if (channel) return { kind: 'reply', channel };
  const phone = data?.externalId != null ? String(data.externalId).trim() : '';
  return data?.channelKey === 'phone' && phone ? { kind: 'call', phone } : null;
}

/** Действие ленты записи — только поля, нужные окну ответа. */
export interface FeedAction {
  id: number; type?: string; channel?: string | null; direction?: string | null; text?: string | null;
  createdAt: string; authorName?: string | null; isDeleted?: boolean;
  payload?: { subject?: string | null; from?: { email?: string; name?: string } } | null;
}

export interface ConversationLine {
  id: number; direction: 'in' | 'out'; author: string; at: string; subject: string | null; text: string;
}

/** Каналы, в которые отвечают из окна; звонки и комментарии в переписку не входят. */
const REPLY_CHANNELS: ReadonlySet<string> = new Set(['email', 'telegram', 'max', 'whatsapp']);

function lineOf(action: FeedAction): ConversationLine | null {
  const text = (action.text ?? '').trim();
  const direction = action.direction;
  if (action.isDeleted || !text || !REPLY_CHANNELS.has(action.channel ?? '')) return null;
  if (direction !== 'in' && direction !== 'out') return null;
  const from = action.payload?.from;
  const author = direction === 'out'
    ? action.authorName?.trim() || t('Мы')
    : from?.name?.trim() || from?.email?.trim() || action.authorName?.trim() || t('Клиент');
  return { id: action.id, direction, author, at: action.createdAt, subject: action.payload?.subject ?? null, text };
}

/** Последние сообщения переписки с клиентом — старые сверху, как в ленте. */
export function conversationTail(actions: readonly FeedAction[], limit = 3): ConversationLine[] {
  const lines = actions.map(lineOf).filter((line): line is ConversationLine => line != null);
  return lines.sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id).slice(-limit);
}
