import { describe, it, expect } from 'vitest';
import { ruleMatches, categoryByRules, labelsByRules, evaluateRules, type MailRule } from '../src/email/rules.js';
import { listIdOf } from '../src/email/imap-message.js';

/**
 * Правила раскладки, заданные человеком. Они сильнее встроенных признаков,
 * поэтому ошибка здесь заметнее: письмо уедет туда, куда человек не просил, и
 * доверие к раскладке пропадёт совсем.
 */
const rule = (p: Partial<MailRule>): MailRule => ({
  id: 1, matchType: 'from_email', pattern: '', category: 'service', ...p,
});

describe('совпадение правила', () => {
  it('точный адрес', () => {
    const r = rule({ matchType: 'from_email', pattern: 'portal@mail.example' });
    expect(ruleMatches(r, 'portal@mail.example', 'Уважаемые пользователи!')).toBe(true);
    expect(ruleMatches(r, 'other@mail.example', 'тема')).toBe(false);
  });

  it('домен ловит и поддомены', () => {
    const r = rule({ matchType: 'from_domain', pattern: 'mail.example' });
    expect(ruleMatches(r, 'portal@mail.example', 'т')).toBe(true);
    expect(ruleMatches(r, 'robot@procurement.mail.example', 'т')).toBe(true);
    expect(ruleMatches(r, 'a@notmail.example', 'т')).toBe(false);
  });

  it('слово в теме', () => {
    const r = rule({ matchType: 'subject', pattern: 'конференц' });
    expect(ruleMatches(r, 'a@b.example', 'Приглашение на конференцию')).toBe(true);
    expect(ruleMatches(r, 'a@b.example', 'Договор')).toBe(false);
  });

  it('регистр не важен', () => {
    const r = rule({ matchType: 'from_email', pattern: 'Portal@MAIL.example' });
    expect(ruleMatches(r, 'portal@mail.example', 'т')).toBe(true);
  });

  it('пустой образец ничего не ловит — иначе правило заберёт всю почту', () => {
    expect(ruleMatches(rule({ pattern: '   ' }), 'a@b.example', 'т')).toBe(false);
  });
});

describe('выбор полки по правилам', () => {
  const rules: MailRule[] = [
    rule({ id: 1, matchType: 'subject', pattern: 'конференц', category: 'newsletter' }),
    rule({ id: 2, matchType: 'from_domain', pattern: 'mail.example', category: 'service' }),
    rule({ id: 3, matchType: 'from_email', pattern: 'panov@mail.example', category: 'personal' }),
  ];

  it('точный адрес важнее домена и темы', () => {
    // Исключение ради одного человека не должно перебиваться общим правилом.
    expect(categoryByRules(rules, 'panov@mail.example', 'Приглашение на конференцию')).toBe('personal');
  });

  it('домен важнее слова в теме', () => {
    expect(categoryByRules(rules, 'robot@mail.example', 'Приглашение на конференцию')).toBe('service');
  });

  it('слово в теме срабатывает, когда адресных правил нет', () => {
    expect(categoryByRules(rules, 'a@other.ru', 'Приглашение на конференцию')).toBe('newsletter');
  });

  it('без совпадений решение остаётся за встроенными признаками', () => {
    expect(categoryByRules(rules, 'a@other.ru', 'Договор')).toBeNull();
  });

  it('личная полка получает письмо по правилу без подмены встроенной категории', () => {
    const personalShelf = rule({ id: 4, pattern: 'a@b.ru', category: null, labelId: 42 });
    expect(labelsByRules([personalShelf], 'a@b.ru', 'Тема')).toEqual([42]);
    expect(categoryByRules([personalShelf], 'a@b.ru', 'Тема')).toBeNull();
  });
});

describe('порядок и действия правил (0286)', () => {
  it('priority важнее точности условия', () => {
    const rules: MailRule[] = [
      rule({ id: 1, matchType: 'from_email', pattern: 'a@b.ru', category: 'personal', priority: 100 }),
      rule({ id: 2, matchType: 'subject', pattern: 'счёт', category: 'service', priority: 5 }),
    ];
    expect(evaluateRules(rules, 'a@b.ru', 'Счёт на оплату').category).toBe('service');
  });

  it('при равном priority точный адрес по-прежнему важнее темы', () => {
    const rules: MailRule[] = [
      rule({ id: 1, matchType: 'subject', pattern: 'счёт', category: 'service' }),
      rule({ id: 2, matchType: 'from_email', pattern: 'a@b.ru', category: 'personal' }),
    ];
    expect(evaluateRules(rules, 'a@b.ru', 'Счёт').ruleIds).toEqual([2, 1]);
  });

  it('выключенное правило не срабатывает, правило ящика — только в своём ящике', () => {
    const off = rule({ id: 1, pattern: 'a@b.ru', folder: 'spam', category: null, enabled: false });
    const boxed = rule({ id: 2, pattern: 'a@b.ru', folder: 'archive', category: null, imapAccountId: 5 });
    expect(evaluateRules([off, boxed], 'a@b.ru', 't', {}, 6).folder).toBeNull();
    expect(evaluateRules([off, boxed], 'a@b.ru', 't', {}, 5).folder).toBe('archive');
  });

  it('получатель и List-Id', () => {
    const to = rule({ matchType: 'to_email', pattern: 'Sales@Me.ru' });
    expect(ruleMatches(to, 'x@y.ru', 't', { to: ['sales@me.ru'] })).toBe(true);
    expect(ruleMatches(to, 'sales@me.ru', 't', { to: [] })).toBe(false);
    const list = rule({ matchType: 'list_id', pattern: 'promo.shop' });
    expect(ruleMatches(list, 'x@y.ru', 't', { listId: 'promo.shop.example' })).toBe(true);
    expect(ruleMatches(list, 'x@y.ru', 't', { listId: null })).toBe(false);
  });

  it('«прочитано» накапливается, stop_processing останавливает', () => {
    const rules: MailRule[] = [
      rule({ id: 1, priority: 1, pattern: 'a@b.ru', category: null, markRead: true, stopProcessing: true }),
      rule({ id: 2, priority: 2, pattern: 'a@b.ru', category: 'service' }),
    ];
    expect(evaluateRules(rules, 'a@b.ru', 't')).toMatchObject({ markRead: true, category: null, ruleIds: [1] });
  });
});

describe('List-Id из заголовков mailparser', () => {
  it('берёт id из сгруппированного ключа list, запасной путь — сырой заголовок', () => {
    expect(listIdOf(new Map<string, unknown>([['list', { id: { id: 'News.Example.COM' } }]]))).toBe('news.example.com');
    expect(listIdOf(new Map<string, unknown>([['list-id', '<raw.example>']]))).toBe('raw.example');
    expect(listIdOf(new Map())).toBeNull();
    expect(listIdOf(undefined)).toBeNull();
  });
});
