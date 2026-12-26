/**
 * Полоса очереди над перепиской обращения: что показать и нужна ли кнопка
 * «Взять в работу».
 *
 * Решение владельца (12.10.2026): обращение рождается без исполнителя и лежит в
 * общей очереди; кто первым взял — тот исполнитель; время от поступления до
 * взятия — время реакции, его видно в карточке.
 */
import { formatReaction, reactionSeconds } from '@avateam/shared';

export interface TicketQueueInput {
  objectTypeKey: string;
  statusKey: string | null;
  createdAt: string;
  takenAt: string | null;
  takenBy: number | null;
  takenByName: string | null;
  assignees: { id: number; name: string }[];
  /** Перенесено из Planfix (data._planfixId): очереди и времени реакции у него нет. */
  legacy?: boolean;
  /** Срок ответа прошёл — когда об этом сообщили линии (records.sla_notified_at). */
  slaNotifiedAt?: string | null;
  /** Когда сообщат руководителям, если так никто и не возьмёт (helpdesk/escalation.ts). */
  slaEscalateAt?: string | null;
  /** Когда руководителям уже сообщили. */
  slaEscalatedAt?: string | null;
  /** SLA на паузе (статус «Ждёт клиента» / sla_paused_at). */
  slaPaused?: boolean;
}

/**
 * Ничьё обращение после просрочки (жучок №208): было «В очереди 4 дн 7 ч» и
 * больше ничего — не видно, знает ли кто-то, что клиент ждёт. Теперь видно,
 * когда сообщили линии и когда сообщат (или сообщили) руководителям.
 */
export interface TicketOverdue { lineAt: string; escalateAt: string | null; escalatedAt: string | null }

export type TicketQueueState =
  | { kind: 'none' }
  /** Ничьё и открыто: ждёт, пока кто-то возьмёт; overdue — срок ответа уже прошёл. */
  | { kind: 'queue'; waiting: string; overdue?: TicketOverdue }
  /** Распределено мне, ещё «Новое». */
  | { kind: 'mine'; waiting: string }
  /** Распределено другому, ещё «Новое». */
  | { kind: 'assigned'; names: string; waiting: string }
  /** Взято: кто и через сколько. */
  | { kind: 'taken'; who: string; reaction: string; mine: boolean };

/** Конечные статусы обращения: очереди и срока ответа у них уже нет. */
export const CLOSED_TICKET_STATUSES: ReadonlySet<string> = new Set(['resolved', 'closed']);
/** Статусы ожидания клиента (SLA на паузе): тревогу «В очереди никто не взял» не показываем. */
export const PAUSED_TICKET_STATUSES: ReadonlySet<string> = new Set(['waiting']);
const CLOSED = CLOSED_TICKET_STATUSES;

/**
 * Обращение из Planfix — полосы нет. Было (аудит 16.10.2026): у 1 432
 * перенесённых открытых обращений висело «В очереди 867 дн — Взять в работу»,
 * и нажатие писало время реакции 867 дней в статистику оператора. В эту
 * очередь они не поступали — ждать здесь им нечего.
 */
export function ticketQueueState(t: TicketQueueInput, userId: number | null, now: Date): TicketQueueState {
  if (t.objectTypeKey !== 'ticket' || t.legacy) return { kind: 'none' };
  const open = !CLOSED.has(t.statusKey ?? '');
  const paused = PAUSED_TICKET_STATUSES.has(t.statusKey ?? '') || Boolean(t.slaPaused);
  const waiting = formatReaction(reactionSeconds(t.createdAt, now));
  if (open && !paused && !t.assignees.length) {
    return t.slaNotifiedAt
      ? { kind: 'queue', waiting, overdue: { lineAt: t.slaNotifiedAt, escalateAt: t.slaEscalateAt ?? null, escalatedAt: t.slaEscalatedAt ?? null } }
      : { kind: 'queue', waiting };
  }
  if (open && !paused && t.statusKey === 'new') {
    if (userId != null && t.assignees.some((a) => a.id === userId)) return { kind: 'mine', waiting };
    return { kind: 'assigned', names: t.assignees.map((a) => a.name).join(', '), waiting };
  }
  if (t.takenAt) {
    return {
      kind: 'taken',
      who: t.takenByName ?? '—',
      reaction: formatReaction(reactionSeconds(t.createdAt, t.takenAt)),
      mine: userId != null && t.takenBy === userId,
    };
  }
  return { kind: 'none' };
}
