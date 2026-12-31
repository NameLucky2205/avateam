import { describe, expect, it, vi } from 'vitest';
import {
  isAutomatedMail, isBlockedSpamSender, isNotTicketCategory, referencedMessageIds, senderHistory, supportReplySubject,
} from './support-inbox.js';
import { senderKey } from './sender-key.js';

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

describe('senderHistory и isBlockedSpamSender — защита блокировки спам-отправителя (#568, #470)', () => {
  it('игнорирует черновики (folder=drafts, sent_at IS NULL) и автоответы (auto_submitted=TRUE) при вычислении wrote (#568)', async () => {
    const query = vi.fn(async () => ({ rows: [{ wrote: false, client: false, spam: true }] }));
    const key = senderKey('spammer@gmail.com')!;
    const history = await senderHistory({ query } as never, 7, key);

    expect(history).toEqual({ wrote: false, client: false, spam: true });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(params).toEqual([7, 'spammer@gmail.com']);
    // wrote должен учитывать только реально отправленные не-автоматические письма
    expect(sql).toContain("(m.folder = 'sent' OR m.sent_at IS NOT NULL)");
    expect(sql).toContain('AND NOT m.auto_submitted');
    // spam/client должны учитывать и обращения, заведённые через входящий вебхук (#470)
    expect(sql).toContain('FROM records r');
    expect(sql).toContain('JOIN records c ON c.id = r.contact_id');
    expect(sql).toContain('ORDER BY a.id ASC');
    expect(sql).toContain("init_a.payload->>'source' IS DISTINCT FROM 'subject_tag'");
    expect(sql).toContain('JOIN record_actions a ON a.record_id = r.id');
    expect(sql).toContain("a.payload->'from'->>'email'");
    // В ветке client нельзя матчить произвольные дописанные record_actions (только контакт или инициирующее действие).
    const clientClause = sql.slice(sql.indexOf('AS wrote,'), sql.indexOf('AS client,'));
    expect(clientClause).toContain('JOIN records c ON c.id = r.contact_id');
    expect(clientClause).toContain('JOIN LATERAL');
    expect(clientClause).toContain("init_a.payload->>'source' IS DISTINCT FROM 'subject_tag'");
    expect(clientClause).not.toContain('JOIN record_actions a ON a.record_id = r.id');
  });

  it('isBlockedSpamSender блокирует спам-отправителя без реальной переписки и живых обращений', async () => {
    const spamOnlyDb = { query: vi.fn(async () => ({ rows: [{ wrote: false, client: false, spam: true }] })) };
    expect(await isBlockedSpamSender(spamOnlyDb as never, 7, 'spammer@gmail.com')).toBe(true);

    const wroteDb = { query: vi.fn(async () => ({ rows: [{ wrote: true, client: false, spam: true }] })) };
    expect(await isBlockedSpamSender(wroteDb as never, 7, 'spammer@gmail.com')).toBe(false);

    const liveClientDb = { query: vi.fn(async () => ({ rows: [{ wrote: false, client: true, spam: true }] })) };
    expect(await isBlockedSpamSender(liveClientDb as never, 7, 'colleague@clinic.ru')).toBe(false);
  });
});
