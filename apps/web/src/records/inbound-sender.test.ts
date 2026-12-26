import { describe, expect, it } from 'vitest';
import { inboundSenderName, type RecordAction } from './record-detail';

const action = (patch: Partial<RecordAction>): RecordAction => ({
  id: 1, type: 'message', direction: 'in', channel: 'telegram', text: 'Здравствуйте',
  payload: null, authorId: null, createdAt: '2026-10-12T10:00:00Z', ...patch,
});

describe('inboundSenderName — кто написал входящее', () => {
  it('имя клиента из сообщения, а не «Система»', () => {
    expect(inboundSenderName(action({ payload: { from: { name: 'Иван Петров', handle: 'ivan' } } }))).toBe('Иван Петров');
  });

  it('без имени — почта, телефон, ник с @', () => {
    expect(inboundSenderName(action({ payload: { from: { email: 'a@b.ru', phone: '+79990001122' } } }))).toBe('a@b.ru');
    expect(inboundSenderName(action({ payload: { from: { phone: '+79990001122' } } }))).toBe('+79990001122');
    expect(inboundSenderName(action({ payload: { from: { handle: 'ivan' } } }))).toBe('@ivan');
    expect(inboundSenderName(action({ payload: { from: { handle: '@ivan' } } }))).toBe('@ivan');
  });

  it('исходящее, служебное или без отправителя — не входящее клиента', () => {
    expect(inboundSenderName(action({ direction: 'out', payload: { from: { name: 'Бот' } } }))).toBeNull();
    expect(inboundSenderName(action({ payload: null }))).toBeNull();
    expect(inboundSenderName(action({ payload: { from: { name: '   ' } } }))).toBeNull();
    expect(inboundSenderName(action({ payload: { from: 'строка' } }))).toBeNull();
  });
});
