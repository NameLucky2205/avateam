// Быстрая связь с клиентом из строки списка обращений (AVA-61486): кому
// показывать «Ответить» и «Позвонить» и какие сообщения брать в окно ответа.
import { describe, expect, it } from 'vitest';
import type { RecordFull } from '../api';
import { conversationTail, quickContactOf } from './ticket-contact';

const ANNA = { id: 7, role: 'member' as const, isStaff: true };
const BORIS = { id: 9, name: 'Борис', role: 'assignee' };

function ticket(over: Partial<RecordFull> = {}): RecordFull {
  return {
    id: 61392, objectTypeKey: 'ticket', title: 'Альфа — запрос пароля', statusKey: 'new', assignees: [],
    data: { channelKey: 'email', externalId: 'client@example.com' }, createdAt: '2026-11-22T09:30:00Z',
    ticketReply: over.data ? undefined : { channel: 'email', reason: null, sourceActionId: 7 },
    ...over,
  } as RecordFull;
}

describe('quickContactOf — что показать в строке обращения', () => {
  it('для ответа нужны проверенные права и доступный ящик линии', () => {
    expect(quickContactOf(ticket({ ticketReply: undefined }), ANNA)).toBeNull();
    expect(quickContactOf(ticket({ ticketReply: { channel: null, reason: 'Линия отключена' } }), ANNA)).toBeNull();
  });
  it('у письма — ответ письмом, у звонка — «Позвонить» на номер клиента', () => {
    expect(quickContactOf(ticket(), ANNA)).toEqual({ kind: 'reply', channel: 'E-mail' });
    const call = ticket({ data: { channelKey: 'phone', externalId: '79000000049' } });
    expect(quickContactOf(call, ANNA)).toEqual({ kind: 'call', phone: '79000000049' });
  });

  it('ничего, если отвечать некуда: нет адреса, нет канала или это не обращение', () => {
    expect(quickContactOf(ticket({ data: { channelKey: 'email' } }), ANNA)).toBeNull();
    expect(quickContactOf(ticket({ data: {} }), ANNA)).toBeNull();
    expect(quickContactOf(ticket({ data: { channelKey: 'phone', externalId: '  ' } }), ANNA)).toBeNull();
    expect(quickContactOf(ticket({ objectTypeKey: 'task' }), ANNA)).toBeNull();
  });

  it('ничего у закрытого обращения и у внешней учётки', () => {
    expect(quickContactOf(ticket({ statusKey: 'closed' }), ANNA)).toBeNull();
    expect(quickContactOf(ticket({ statusKey: 'resolved' }), ANNA)).toBeNull();
    expect(quickContactOf(ticket(), { ...ANNA, isStaff: false })).toBeNull();
    expect(quickContactOf(ticket(), null)).toBeNull();
  });

  it('обращение ведёт другой — сотруднику нельзя, владельцу и администратору можно (как на сервере)', () => {
    const held = ticket({ assignees: [BORIS] as RecordFull['assignees'] });
    expect(quickContactOf(held, ANNA)).toBeNull();
    expect(quickContactOf(held, { ...ANNA, role: 'admin' })).toEqual({ kind: 'reply', channel: 'E-mail' });
    expect(quickContactOf(held, { ...ANNA, role: 'owner' })).not.toBeNull();
    const mine = ticket({ assignees: [{ id: 7, name: 'Анна', role: 'assignee' }] as RecordFull['assignees'] });
    expect(quickContactOf(mine, ANNA)).not.toBeNull();
  });

  it('участник линии — не исполнитель: обращение остаётся ничьим', () => {
    const watched = ticket({ assignees: [{ ...BORIS, role: 'participant' }] as RecordFull['assignees'] });
    expect(quickContactOf(watched, ANNA)).toEqual({ kind: 'reply', channel: 'E-mail' });
  });
});

describe('conversationTail — последние сообщения переписки', () => {
  const letter = (id: number, at: string, text: string) => ({
    id, type: 'email', channel: 'email', direction: 'in', text, createdAt: at, authorName: null,
    payload: { subject: 'Пароль', from: { email: 'm.volkova@example.com', name: 'Марина Волкова' } },
  });

  it('берёт письма клиента и наши ответы в порядке времени, не больше трёх', () => {
    const actions = [
      letter(1, '2026-11-20T08:00:00Z', 'Первое'),
      { id: 2, type: 'comment', channel: null, direction: null, text: 'внутренний комментарий', createdAt: '2026-11-20T09:00:00Z' },
      { id: 3, type: 'message', channel: 'email', direction: 'out', text: 'Ответили', createdAt: '2026-11-21T08:00:00Z', authorName: 'Анна' },
      { id: 4, type: 'call', channel: 'phone', direction: 'in', text: 'Входящий звонок', createdAt: '2026-11-21T09:00:00Z' },
      letter(5, '2026-11-22T08:00:00Z', 'Второе'),
      letter(6, '2026-11-22T09:00:00Z', '  Третье  '),
    ];
    const tail = conversationTail(actions);
    expect(tail.map((line) => line.id)).toEqual([3, 5, 6]);
    expect(tail[0]).toMatchObject({ direction: 'out', author: 'Анна', text: 'Ответили' });
    expect(tail[2]).toMatchObject({ direction: 'in', author: 'Марина Волкова', subject: 'Пароль', text: 'Третье' });
  });

  it('без имени отправителя — адрес; без автора ответа — «Мы»; пустые и удалённые пропускает', () => {
    const tail = conversationTail([
      { ...letter(1, '2026-11-22T08:00:00Z', 'Текст'), payload: { from: { email: 'x@y.ru' } } },
      { id: 2, type: 'message', channel: 'email', direction: 'out', text: 'Ок', createdAt: '2026-11-22T09:00:00Z' },
      letter(3, '2026-11-22T10:00:00Z', '   '),
      { ...letter(4, '2026-11-22T11:00:00Z', 'Удалено'), isDeleted: true },
    ]);
    expect(tail.map((line) => [line.author, line.subject])).toEqual([['x@y.ru', null], ['Мы', null]]);
  });
});
