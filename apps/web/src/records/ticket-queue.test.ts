import { describe, expect, it } from 'vitest';
import { ticketQueueState, type TicketQueueInput } from './ticket-queue';

const NOW = new Date('2026-10-12T10:30:00Z');
const base: TicketQueueInput = {
  objectTypeKey: 'ticket', statusKey: 'new', createdAt: '2026-10-12T10:18:00Z',
  takenAt: null, takenBy: null, takenByName: null, assignees: [],
};

describe('ticketQueueState — что показать над перепиской обращения', () => {
  it('не обращение — ничего', () => {
    expect(ticketQueueState({ ...base, objectTypeKey: 'task' }, 1, NOW)).toEqual({ kind: 'none' });
  });

  it('перенесённое из Planfix — ни очереди, ни кнопки «Взять» (реакция 867 дней не пишется)', () => {
    expect(ticketQueueState({ ...base, createdAt: '2024-06-01T00:00:00Z', legacy: true }, 1, NOW)).toEqual({ kind: 'none' });
    const taken = { ...base, legacy: true, takenAt: '2026-10-12T10:23:00Z', takenBy: 7, takenByName: 'Анна' };
    expect(ticketQueueState(taken, 7, NOW)).toEqual({ kind: 'none' });
  });

  it('ничьё и открыто — в очереди, сколько ждёт', () => {
    expect(ticketQueueState(base, 1, NOW)).toEqual({ kind: 'queue', waiting: '12 мин' });
    expect(ticketQueueState({ ...base, statusKey: 'in_progress' }, 1, NOW)).toMatchObject({ kind: 'queue' });
  });

  it('в статусе «Ждёт клиента» (SLA на паузе) не показывает ложную тревогу очереди', () => {
    expect(ticketQueueState({ ...base, statusKey: 'waiting' }, 1, NOW)).toEqual({ kind: 'none' });
    expect(ticketQueueState({ ...base, slaPaused: true }, 1, NOW)).toEqual({ kind: 'none' });
  });

  it('ничьё и срок ответа прошёл — видно, когда сообщили линии и когда сообщат руководителям (жучок №208)', () => {
    const overdue = { ...base, slaNotifiedAt: '2026-10-12T10:20:00Z', slaEscalateAt: '2026-10-12T11:20:00Z', slaEscalatedAt: null };
    expect(ticketQueueState(overdue, 1, NOW)).toEqual({
      kind: 'queue', waiting: '12 мин',
      overdue: { lineAt: '2026-10-12T10:20:00Z', escalateAt: '2026-10-12T11:20:00Z', escalatedAt: null },
    });
  });

  it('руководителям уже сообщили — когда', () => {
    const escalated = { ...base, slaNotifiedAt: '2026-10-12T10:20:00Z', slaEscalateAt: null, slaEscalatedAt: '2026-10-12T10:25:00Z' };
    expect(ticketQueueState(escalated, 1, NOW)).toMatchObject({
      kind: 'queue', overdue: { lineAt: '2026-10-12T10:20:00Z', escalateAt: null, escalatedAt: '2026-10-12T10:25:00Z' },
    });
  });

  it('распределено мне, но ещё «Новое» — взять в работу', () => {
    const mine = { ...base, assignees: [{ id: 7, name: 'Анна' }] };
    expect(ticketQueueState(mine, 7, NOW)).toEqual({ kind: 'mine', waiting: '12 мин' });
  });

  it('распределено другому и ещё «Новое» — кому и сколько ждёт, без кнопки', () => {
    const other = { ...base, assignees: [{ id: 7, name: 'Анна' }, { id: 8, name: 'Борис' }] };
    expect(ticketQueueState(other, 1, NOW)).toEqual({ kind: 'assigned', names: 'Анна, Борис', waiting: '12 мин' });
  });

  it('взято — кто и через сколько, в том числе в закрытом', () => {
    const taken = {
      ...base, statusKey: 'closed', assignees: [{ id: 7, name: 'Анна' }],
      takenAt: '2026-10-12T10:23:00Z', takenBy: 7, takenByName: 'Анна Смирнова',
    };
    expect(ticketQueueState(taken, 7, NOW)).toEqual({ kind: 'taken', who: 'Анна Смирнова', reaction: '5 мин', mine: true });
    expect(ticketQueueState(taken, 1, NOW)).toMatchObject({ kind: 'taken', mine: false });
  });

  it('закрыто и не взято — ничего: очереди уже нет', () => {
    expect(ticketQueueState({ ...base, statusKey: 'resolved' }, 1, NOW)).toEqual({ kind: 'none' });
  });

  it('исполнителя назначили вручную и уже в работе — ничего лишнего', () => {
    const manual = { ...base, statusKey: 'in_progress', assignees: [{ id: 7, name: 'Анна' }] };
    expect(ticketQueueState(manual, 7, NOW)).toEqual({ kind: 'none' });
  });
});
