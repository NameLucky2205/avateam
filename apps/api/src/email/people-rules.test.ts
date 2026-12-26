import { describe, expect, it } from 'vitest';
import { groupPeople, isSharedAddress, parsePersonKey, personKey, type PeopleRow } from './people-rules.js';

const row = (id: number, over: Partial<PeopleRow> = {}): PeopleRow => ({
  id, direction: 'in', fromName: 'Иван Клиентов', fromEmail: 'Ivan@Client.ru', toName: null, toEmail: 'me@example.com',
  contactId: 9, contactName: 'Иван Клиентов (ООО Ромашка)', category: 'personal', unread: false,
  subject: `Тема ${id}`, preview: 'текст', date: `2026-11-${String(10 + id).padStart(2, '0')}T10:00:00.000Z`, ...over,
});

describe('вид «Люди»: правила', () => {
  it('клиент написал в трёх темах, в двух мы ответили — одна строка с последним письмом и непрочитанными', () => {
    const people = groupPeople([
      row(5, { subject: 'Договор', unread: true }),
      row(4, { direction: 'out', fromEmail: 'me@example.com', fromName: 'Я', toEmail: 'ivan@client.ru', toName: 'Иван', subject: 'Re: Счёт' }),
      row(3, { subject: 'Счёт', unread: true }),
      row(2, { direction: 'out', fromEmail: 'me@example.com', fromName: 'Я', toEmail: 'ivan@client.ru', toName: 'Иван', subject: 'Re: КП' }),
      row(1, { subject: 'КП' }),
    ]);
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ key: 'contact:9', name: 'Иван Клиентов (ООО Ромашка)', email: 'ivan@client.ru', lastSubject: 'Договор', lastDirection: 'in', unread: 2, total: 5 });
  });

  it('noreply и рассылки в «Люди» не попадают; наше письмо на рассылочный адрес — попадает', () => {
    expect(personKey(row(1, { fromEmail: 'noreply@service.ru', contactId: null }))).toBeNull();
    expect(personKey(row(1, { fromEmail: 'news@shop.ru', contactId: null, category: 'newsletter' }))).toBeNull();
    expect(personKey(row(1, { fromEmail: 'bot@crm.ru', contactId: null, category: 'service' }))).toBeNull();
    expect(personKey(row(1, { direction: 'out', toEmail: 'manager@shop.ru', contactId: null, category: 'newsletter' }))).toBe('addr:manager@shop.ru');
    expect(personKey(row(1, { direction: 'out', toEmail: null }))).toBeNull();
  });

  it('общий адрес не склеивается с перепиской человека, даже если привязан к контакту', () => {
    expect(isSharedAddress('INFO@client.ru')).toBe(true);
    expect(isSharedAddress('sales.msk@client.ru')).toBe(true);
    expect(isSharedAddress('information@client.ru')).toBe(false);
    expect(isSharedAddress('ivan@client.ru')).toBe(false);
    const people = groupPeople([row(2, { fromEmail: 'info@client.ru', fromName: 'ООО Ромашка' }), row(1)]);
    expect(people.map(p => [p.key, p.name, p.contactId])).toEqual([
      ['addr:info@client.ru', 'ООО Ромашка', null],
      ['contact:9', 'Иван Клиентов (ООО Ромашка)', 9],
    ]);
  });

  it('адрес без контакта — своя строка по адресу, без учёта регистра', () => {
    const people = groupPeople([row(2, { contactId: null, contactName: null, fromEmail: 'New@X.ru', fromName: null }), row(1, { contactId: null, contactName: null, fromEmail: 'new@x.ru', fromName: 'Новый' })]);
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ key: 'addr:new@x.ru', name: 'new@x.ru', total: 2 });
  });

  it('ключ из запроса разбирается строго', () => {
    expect(parsePersonKey('contact:9')).toEqual({ contactId: 9 });
    expect(parsePersonKey('addr:Ivan@Client.ru')).toEqual({ email: 'ivan@client.ru' });
    for (const bad of ['contact:', 'contact:abc', 'addr:нет-собаки', 'thread:1', '', "addr:a@b.ru ' OR 1=1"]) expect(parsePersonKey(bad)).toBeNull();
  });
});
