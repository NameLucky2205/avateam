import { describe, it, expect } from 'vitest';
import { pickAfterRemoval } from './mail-focus';
import type { MailThread } from '../api';

/**
 * Переход выделения после архивации/удаления. Главное требование — не оставлять
 * человека с пустой читалкой: он разбирает почту подряд и ждёт, что на
 * освободившуюся строку встанет следующее письмо.
 */
const list = (...ids: string[]): MailThread[] =>
  ids.map((id) => ({ threadId: id } as MailThread));

describe('выделение после ухода переписки', () => {
  it('встаёт на письмо, занявшее освободившуюся строку', () => {
    expect(pickAfterRemoval(list('a', 'b', 'c'), 'b', list('a', 'c'))).toBe('c');
  });

  it('после первого письма выделяется новое первое', () => {
    expect(pickAfterRemoval(list('a', 'b', 'c'), 'a', list('b', 'c'))).toBe('b');
  });

  it('после последнего — предыдущее, а не пустота', () => {
    expect(pickAfterRemoval(list('a', 'b', 'c'), 'c', list('a', 'b'))).toBe('b');
  });

  it('опустевший список выделять нечем', () => {
    expect(pickAfterRemoval(list('a'), 'a', [])).toBeNull();
  });

  it('переписка осталась в папке — выделение не прыгает', () => {
    // Архивировали, уже находясь в «Архиве»: письмо никуда не ушло.
    expect(pickAfterRemoval(list('a', 'b'), 'a', list('a', 'b'))).toBe('a');
  });

  it('неизвестная переписка ничего не выделяет', () => {
    expect(pickAfterRemoval(list('a', 'b'), 'нет-такой', list('a', 'b'))).toBeNull();
  });

  it('список сократился сильнее, чем на одну строку', () => {
    // Пока читали, часть писем ушла (перезагрузка списка, чужие действия).
    expect(pickAfterRemoval(list('a', 'b', 'c', 'd'), 'c', list('a'))).toBe('a');
  });
});
