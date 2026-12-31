import { describe, expect, it } from 'vitest';
import type { MailMessageDetail } from '../api';
import { matchTemplates, quickReplyBase, quickReplyBody, quickReplyError, quickReplyRecipients, textToHtml } from './quick-reply';

const message = (over: Partial<MailMessageDetail> = {}): MailMessageDetail => ({
  id: 7, folder: 'inbox', direction: 'in', from: { name: 'Иван Клиентов', email: 'ivan@client.ru' }, to: [{ name: null, email: 'Sales@example.com' }],
  subject: 'Запрос КП', preview: '', date: '2026-11-20T10:00:00+03:00', unread: false, starred: false, hasAttachments: false, isClient: true,
  contactId: null, contactName: null, labelIds: [], mailboxEmail: 'sales@example.com', bodyText: 'Пришлите КП\nна 10 мест', bodyHtml: null, cc: [], attachments: [], threadId: 't', brand: null, ...over,
});
const ctx = { own: ['me@example.com', 'sales@example.com'], accounts: [{ id: 3, email: 'me@example.com' }, { id: 4, email: 'sales@example.com' }], signatureHtml: '<div class="mail-signature">Анна</div>' };

describe('быстрый ответ в переписке', () => {
  it('ответ уходит в ту же цепочку: тема, письмо-основание, адресат и ящик берутся из ветки', () => {
    const body = quickReplyBody(message(), 'Высылаю.\nСрок — пятница.\n\nХорошего дня!', ctx);
    expect(body).toMatchObject({ to: 'ivan@client.ru', subject: 'Re: Запрос КП', inReplyTo: 7, accountId: 4 });
    expect(body.html).toContain('<p>Высылаю.<br>Срок — пятница.</p><p>Хорошего дня!</p>');
    expect(body.html).toContain('mail-signature');
    expect(body.html).toContain('<blockquote>Иван Клиентов писал(а):<br>Пришлите КП<br>на 10 мест</blockquote>');
    expect(body.text).toBe('Высылаю.\nСрок — пятница.\n\nХорошего дня!\n\nИван Клиентов писал(а):\n> Пришлите КП\n> на 10 мест');
  });

  it('тема с «Re:» не удваивается; неизвестный ящик — отправка с ящика по умолчанию', () => {
    const body = quickReplyBody(message({ subject: 're: Запрос КП', mailboxEmail: 'old@example.com' }), 'Ок', ctx);
    expect(body.subject).toBe('re: Запрос КП');
    expect(body.accountId).toBeNull();
  });

  it('текст ответа не может внести разметку в письмо', () => {
    expect(textToHtml('<script>alert(1)</script> & co')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; co</p>');
    expect(quickReplyBody(message({ bodyText: '<b>жирный</b>' }), 'Ок', ctx).html).toContain('&lt;b&gt;жирный&lt;/b&gt;');
  });

  it('отвечаем на последнее входящее; на своё письмо — тем же адресатам, без себя', () => {
    expect(quickReplyBase([message({ id: 1 }), message({ id: 2, direction: 'out' })])?.id).toBe(1);
    const mine = message({ direction: 'out', from: { name: 'Я', email: 'sales@example.com' }, to: [{ name: 'Иван', email: 'ivan@client.ru' }, { name: null, email: 'ME@example.com' }] });
    expect(quickReplyRecipients(mine, ctx.own).map((a) => a.email)).toEqual(['ivan@client.ru']);
    const ownMarkedIn = message({ direction: 'in', from: { name: 'Я', email: 'sales@example.com' }, to: [{ name: 'Иван', email: 'ivan@client.ru' }, { name: null, email: 'ivan@client.ru' }] });
    expect(quickReplyRecipients(ownMarkedIn, ctx.own).map((a) => a.email)).toEqual(['ivan@client.ru']);
  });

  it('пустой ответ и переписка без внешнего адресата не отправляются', () => {
    expect(quickReplyError('  ', message(), ctx.own)).toBe('Напишите ответ');
    expect(quickReplyError('Ок', null, ctx.own)).toBe('Отвечать не на что');
    expect(quickReplyError('Ок', message({ from: { name: 'Я', email: 'me@example.com' } }), ctx.own)).toContain('нет внешнего адресата');
    expect(quickReplyError('Ок', message(), ctx.own)).toBeNull();
  });

  it('шаблоны вызываются косой чертой в начале поля и ищутся по названию', () => {
    const templates = [{ id: 1, name: 'Счёт отправлен', body: 'Счёт во вложении.' }, { id: 2, name: 'Спасибо', body: 'Спасибо за обращение!' }];
    expect(matchTemplates('/', templates)).toHaveLength(2);
    expect(matchTemplates('/сч', templates)?.map((t) => t.id)).toEqual([1]);
    expect(matchTemplates('/нет такого', templates)).toEqual([]);
    expect(matchTemplates('Привет /сч', templates)).toBeNull();
    expect(matchTemplates('/сч\nещё строка', templates)).toBeNull();
  });
});
