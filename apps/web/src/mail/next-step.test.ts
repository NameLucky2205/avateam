import { describe, expect, it } from 'vitest';
import type { MailMessageDetail } from '../api';
import { nextStepBase, nextStepBody, nextStepError, nextStepLabel, nextStepOverdue, tomorrowInput } from './next-step';

const message = (over: Partial<MailMessageDetail> = {}): MailMessageDetail => ({
  id: 7, folder: 'inbox', direction: 'in', from: { name: 'Иван Клиентов', email: 'ivan@client.ru' }, to: [{ name: null, email: 'me@example.com' }],
  subject: 'Запрос КП', preview: '', date: '2026-11-20T10:00:00+03:00', unread: false, starred: false, hasAttachments: false, isClient: true,
  contactId: null, contactName: null, labelIds: [], mailboxEmail: 'me@example.com', bodyText: '', bodyHtml: null, cc: [], attachments: [], threadId: 't', brand: null, ...over,
});

describe('«следующий шаг» по письму', () => {
  it('срок по умолчанию — завтра, в том числе через границу месяца и года', () => {
    expect(tomorrowInput(new Date(2026, 10, 20, 23, 30))).toBe('2026-11-21');
    expect(tomorrowInput(new Date(2026, 11, 31, 9, 0))).toBe('2027-01-01');
  });

  it('шаг заводится из последнего входящего письма, а без входящих — из последнего', () => {
    const list = [message({ id: 1 }), message({ id: 2, direction: 'out' })];
    expect(nextStepBase(list)?.id).toBe(1);
    expect(nextStepBase([message({ id: 3, direction: 'out' })])?.id).toBe(3);
    expect(nextStepBase([])).toBeNull();
  });

  it('без текста, срока или исполнителя шаг не сохраняется', () => {
    expect(nextStepError({ title: '  ', dueDate: '2026-11-27', assigneeId: 5 })).toBe('Напишите, что нужно сделать');
    expect(nextStepError({ title: 'Отправить КП', dueDate: '', assigneeId: 5 })).toBe('Укажите срок');
    expect(nextStepError({ title: 'Отправить КП', dueDate: '2026-11-27', assigneeId: null })).toBe('Выберите исполнителя');
    expect(nextStepError({ title: 'Отправить КП', dueDate: '2026-11-27', assigneeId: 5 })).toBeNull();
  });

  it('задача получает собеседника письма, исполнителя и срок на 18:00 выбранного дня', () => {
    const body = nextStepBody(message(), { title: ' Отправить КП ', dueDate: '2026-11-27', assigneeId: 5 }, ['me@example.com']);
    expect(body).toMatchObject({
      target: 'task', title: 'Отправить КП', nextStep: true, withContact: true,
      contactName: 'Иван Клиентов', contactEmail: 'ivan@client.ru', assigneeIds: [5],
    });
    expect(new Date(body.dueAt!).getHours()).toBe(18);
    expect(new Date(body.dueAt!).getDate()).toBe(27);
  });

  it('письмо коллеги: контакт не подставляется — себя клиентом не заводим', () => {
    const body = nextStepBody(message({ from: { name: 'Коллега', email: 'colleague@example.com' } }), { title: 'Проверить', dueDate: '2026-11-27', assigneeId: 5 }, ['me@example.com']);
    expect(body).toMatchObject({ withContact: false, contactEmail: '' });
  });

  it('отметка «ждёт» называет задачу, исполнителя и срок с годом; просрочка видна', () => {
    // Полдень местного времени: дата в подписи не зависит от пояса машины.
    expect(nextStepLabel({ title: 'Отправить КП', assigneeName: 'Анна', dueAt: new Date(2026, 10, 27, 12).toISOString() })).toBe('ждёт: Отправить КП · Анна · до 27.11.2026');
    expect(nextStepLabel({ title: '', assigneeName: null, dueAt: null })).toBe('ждёт: задача · без срока');
    const now = new Date('2026-11-28T00:00:00Z');
    expect(nextStepOverdue({ dueAt: '2026-11-27T15:00:00Z' }, now)).toBe(true);
    expect(nextStepOverdue({ dueAt: '2026-11-29T15:00:00Z' }, now)).toBe(false);
    expect(nextStepOverdue({ dueAt: null }, now)).toBe(false);
  });
});
