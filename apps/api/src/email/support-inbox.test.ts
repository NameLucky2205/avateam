import { describe, expect, it } from 'vitest';
import { isAutomatedMail, isNotTicketCategory, referencedMessageIds, supportReplySubject } from './support-inbox.js';

describe('isAutomatedMail — письма, из которых обращение не заводится', () => {
  const headers = (entries: Record<string, string>) => new Map(Object.entries(entries));

  it('автоответ, рассылка, недоставка — не обращение', () => {
    expect(isAutomatedMail('a@b.ru', headers({ 'auto-submitted': 'auto-replied' }))).toBe(true);
    expect(isAutomatedMail('a@b.ru', headers({ precedence: 'bulk' }))).toBe(true);
    expect(isAutomatedMail('a@b.ru', headers({ 'list-unsubscribe': '<mailto:x@y.ru>' }))).toBe(true);
    expect(isAutomatedMail('MAILER-DAEMON@mx.ru', headers({}))).toBe(true);
    expect(isAutomatedMail('noreply@shop.ru', headers({}))).toBe(true);
    expect(isAutomatedMail('', headers({}))).toBe(true);
  });

  it('автоответ внешнего сервиса без Auto-Submitted — тоже не обращение (жучок №131)', () => {
    expect(isAutomatedMail('support@netcraft.com', headers({ 'x-autoreply': 'yes' }))).toBe(true);
    expect(isAutomatedMail('support@netcraft.com', headers({ precedence: 'auto_reply' }))).toBe(true);
    expect(isAutomatedMail('support@netcraft.com', headers({ 'x-rt-loop-prevention': 'netcraft' }))).toBe(true);
    expect(isAutomatedMail('support@netcraft.com', headers({}), '[netcraft.com #12345] AutoReply: Phishing report')).toBe(true);
    expect(isAutomatedMail('ivan@clinic.ru', headers({}), 'Автоматический ответ: Счёт за октябрь')).toBe(true);
    expect(isAutomatedMail('ivan@clinic.ru', headers({}), 'Automatic reply: invoice')).toBe(true);
    expect(isAutomatedMail('ivan@clinic.ru', headers({}), 'Out of Office: invoice')).toBe(true);
  });

  it('слово «автоответ» в середине темы письма клиента — обращение', () => {
    expect(isAutomatedMail('ivan@clinic.ru', headers({}), 'Не работает автоответ: помогите')).toBe(false);
    expect(isAutomatedMail('ivan@clinic.ru', headers({}), 'Re: настройка auto-reply в Outlook')).toBe(false);
  });

  it('обычное письмо клиента и «Auto-Submitted: no» — обращение', () => {
    expect(isAutomatedMail('ivan@clinic.ru', headers({}))).toBe(false);
    expect(isAutomatedMail('ivan@clinic.ru', headers({ 'auto-submitted': 'no' }))).toBe(false);
  });
});

describe('isNotTicketCategory — полки почты, с которых обращение не заводится', () => {
  it('«Уведомления», «Рассылки» и «Соцсети» — не обращение', () => {
    expect(isNotTicketCategory('service')).toBe(true);
    expect(isNotTicketCategory('newsletter')).toBe(true);
    expect(isNotTicketCategory('social')).toBe(true);
  });

  it('переписка и неизвестная полка — обращение', () => {
    expect(isNotTicketCategory('personal')).toBe(false);
    expect(isNotTicketCategory(null)).toBe(false);
    expect(isNotTicketCategory(undefined)).toBe(false);
  });
});

describe('referencedMessageIds — на какие письма отвечает клиент', () => {
  it('In-Reply-To и References без дублей, по порядку', () => {
    expect(referencedMessageIds('<a@x>', ['<b@x>', '<a@x>'])).toEqual(['<a@x>', '<b@x>']);
    expect(referencedMessageIds(undefined, '<c@x> <d@x>')).toEqual(['<c@x>', '<d@x>']);
    expect(referencedMessageIds(undefined, undefined)).toEqual([]);
  });
});

describe('supportReplySubject — тема ответа из карточки', () => {
  it('«Re:» и тег обращения, без повторов', () => {
    expect(supportReplySubject('Не печатает касса', 60620)).toBe('Re: Не печатает касса [#60620]');
    expect(supportReplySubject('Re: Не печатает касса [#60620]', 60620)).toBe('Re: Не печатает касса [#60620]');
    expect(supportReplySubject('RE: Fwd: вопрос', 7)).toBe('RE: Fwd: вопрос [#7]');
    expect(supportReplySubject(null, 7)).toBe('Обращение [#7]');
  });
});
