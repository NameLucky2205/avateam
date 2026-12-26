import { describe, expect, it } from 'vitest';
import { counterpartOf } from './convert-mail';

// Жучок №197: «Создать задачу» из своего исходящего письма предлагала контактом
// самого сотрудника и юрлицо его же компании по домену.
describe('с кем переписка в письме', () => {
  const own = ['me@example.com', 'login@avateam.ru'];
  const me = { name: 'Виктор Смирнов', email: 'me@example.com' };

  it('у исходящего — получатель, а не отправитель', () => {
    expect(counterpartOf({
      direction: 'out', from: me, to: [{ name: 'Иван Петров', email: 'ivan@client.ru' }],
    }, own)).toEqual({ name: 'Иван Петров', email: 'ivan@client.ru', company: 'Client' });
  });

  it('коллеги из своих доменов пропускаются, берётся первый внешний адресат', () => {
    expect(counterpartOf({
      direction: 'out', from: me,
      to: [{ name: null, email: 'boss@example.com' }, { name: null, email: 'Login@AvaTeam.ru' }],
      cc: [{ name: null, email: 'buh@client.ru' }],
    }, own)?.email).toBe('buh@client.ru');
  });

  it('письмо коллеге или самому себе — предлагать некого', () => {
    expect(counterpartOf({ direction: 'out', from: me, to: [{ name: null, email: 'boss@example.com' }] }, own)).toBeNull();
    expect(counterpartOf({ direction: 'in', from: { name: null, email: 'boss@example.com' }, to: [me] }, own)).toBeNull();
  });

  it('у входящего — отправитель; публичный домен юрлицом не становится и своим не считается', () => {
    expect(counterpartOf({
      direction: 'in', from: { name: 'Клиент', email: 'client@gmail.com' }, to: [me],
    }, [...own, 'me@gmail.com'])).toEqual({ name: 'Клиент', email: 'client@gmail.com', company: '' });
  });
});
