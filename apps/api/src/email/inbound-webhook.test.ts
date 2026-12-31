import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { EXTERNAL_ARRAY_ISSUE_CAP, INBOUND_EMAIL_RECIPIENTS_MAX } from '../security/bounded-array.js';

/**
 * Почтовый вебхук приходит без сессии — контекста аккаунта у него нет.
 *
 * Было: обработчик звал accountId() и маршрутизацию напрямую. На боевом пул без
 * контекста ставит аккаунт 0, RLS отдаёт пусто, и любое валидное письмо получало
 * 500 «Нет аккаунта — запустите seed». Тесты этого не ловили: при NODE_ENV=test
 * db.ts подставляет аккаунт 1, и запрос без контекста проходит.
 *
 * Поэтому проверяем не «дошло ли до базы», а в каком контексте шла работа:
 * каждый шаг записывает currentAccountId() в момент вызова. Основной аккаунт
 * здесь 7 — не 1, чтобы подстановка тестового аккаунта не выдала себя за успех.
 */
const mockClient = vi.hoisted(() => ({
  query: vi.fn(async () => ({ rows: [] as Record<string, unknown>[] })),
}));

vi.mock('../db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db.js')>();
  return {
    ...actual,
    bypassQuery: vi.fn(async () => ({ rows: [{ id: 7 }] })),
    tx: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(mockClient)),
  };
});
vi.mock('./record-inbox.js', () => ({ resolveInboundTargetDecision: vi.fn(), appendInboundToRecord: vi.fn() }));
vi.mock('../channels/inbound.js', () => ({ ingestInTransaction: vi.fn() }));
vi.mock('./auto-reply.js', () => ({ queueAutoReply: vi.fn() }));

const { bypassQuery, currentAccountId } = await import('../db.js');
const { resolveInboundTargetDecision, appendInboundToRecord } = await import('./record-inbox.js');
const { ingestInTransaction } = await import('../channels/inbound.js');
const { queueAutoReply } = await import('./auto-reply.js');
const { normalizeMessageId, receiveInboundEmail } = await import('./inbound-webhook.js');

const letter = {
  from: { name: 'Клиент', email: 'client@example.com' },
  to: ['task-42@inbox.avateam.app'],
  subject: 'Вопрос по договору',
  text: 'Добрый день!',
};

/** В каком аккаунте шёл каждый шаг: имя шага → currentAccountId() в момент вызова. */
let contexts: Record<string, number | null> = {};

beforeEach(() => {
  contexts = {};
  vi.mocked(bypassQuery).mockClear();
  mockClient.query.mockReset().mockResolvedValue({ rows: [] });
  vi.mocked(resolveInboundTargetDecision).mockReset().mockImplementation(async () => {
    contexts.resolve = currentAccountId();
    return { status: 'matched', target: { recordId: 42, typeKey: 'task', source: 'record_address' } };
  });
  vi.mocked(appendInboundToRecord).mockReset().mockImplementation(async (_client, acc) => {
    contexts.append = currentAccountId();
    contexts.appendArg = acc;
    return 501;
  });
  vi.mocked(ingestInTransaction).mockReset().mockImplementation(async () => {
    contexts.ingest = currentAccountId();
    return { contactId: 9, recordId: 77, actionId: 502, created: true };
  });
  vi.mocked(queueAutoReply).mockReset().mockImplementation(async () => {
    contexts.autoReply = currentAccountId();
    return null;
  });
});

describe('почтовый вебхук работает в контексте основного аккаунта', () => {
  it('письмо на адрес записи ложится в её ленту внутри контекста', async () => {
    await expect(receiveInboundEmail(letter)).resolves.toEqual({ routed: 'record', recordId: 42, actionId: 501 });
    expect(contexts).toEqual({ resolve: 7, append: 7, appendArg: 7 });
  });

  it('письмо на обычный адрес уходит в омниканальный приём — тоже в контексте', async () => {
    vi.mocked(resolveInboundTargetDecision).mockImplementation(async () => {
      contexts.resolve = currentAccountId();
      return { status: 'none' };
    });
    await expect(receiveInboundEmail({ ...letter, to: 'sales@example.com' }))
      .resolves.toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(contexts).toEqual({ resolve: 7, ingest: 7 });
  });

  it('авто-ответ привязки ставится в очередь в том же контексте', async () => {
    vi.mocked(resolveInboundTargetDecision).mockImplementation(async () => ({
      status: 'matched',
      target: {
        recordId: 42,
        source: 'binding',
        autoReply: { bindingId: 3, bindingAddress: 'support@example.com', config: { text: 'Приняли' } },
      },
    }));
    await receiveInboundEmail(letter);
    expect(contexts.autoReply).toBe(7);
  });

  it('мусор в теле отклоняется разбором — до базы дело не доходит', async () => {
    await expect(receiveInboundEmail({ from: { email: 'не адрес' }, to: 'x@example.com', text: '' }))
      .rejects.toThrow();
    expect(bypassQuery).not.toHaveBeenCalled();
    expect(resolveInboundTargetDecision).not.toHaveBeenCalled();
  });

  it('аккаунта нет — понятная ошибка, а не тихий приём «в никуда»', async () => {
    vi.mocked(bypassQuery).mockResolvedValueOnce({ rows: [] } as never);
    await expect(receiveInboundEmail(letter)).rejects.toThrow('Нет аккаунта');
    expect(resolveInboundTargetDecision).not.toHaveBeenCalled();
  });

  it('принимает границу получателей и отвергает max+1 до маршрутизации', async () => {
    const addresses = Array.from({ length: INBOUND_EMAIL_RECIPIENTS_MAX }, (_, i) => `a${i}@example.com`);
    vi.mocked(resolveInboundTargetDecision).mockImplementation(async () => {
      contexts.resolve = currentAccountId();
      return { status: 'none' };
    });
    await expect(receiveInboundEmail({ ...letter, to: addresses }))
      .resolves.toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(resolveInboundTargetDecision).toHaveBeenCalledTimes(INBOUND_EMAIL_RECIPIENTS_MAX);
    expect(bypassQuery).toHaveBeenCalled();

    vi.mocked(resolveInboundTargetDecision).mockClear();
    vi.mocked(bypassQuery).mockClear();
    const overflow = await receiveInboundEmail({
      ...letter,
      to: [...addresses, 'overflow@example.com'],
    }).then(() => null, (err: unknown) => err);
    expect(overflow).toBeInstanceOf(z.ZodError);
    expect((overflow as z.ZodError).issues).toHaveLength(1);
    expect((overflow as z.ZodError).issues[0]?.code).toBe('too_big');
    expect(resolveInboundTargetDecision).not.toHaveBeenCalled();
    expect(bypassQuery).not.toHaveBeenCalled();
  });

  it('невалидные адреса внутри предела дают мало issues и не доходят до базы', async () => {
    const overflow = await receiveInboundEmail({
      ...letter,
      to: Array.from({ length: 12 }, () => 1),
    }).then(() => null, (err: unknown) => err);
    expect(overflow).toBeInstanceOf(z.ZodError);
    expect((overflow as z.ZodError).issues.length).toBeGreaterThan(1);
    expect((overflow as z.ZodError).issues.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(resolveInboundTargetDecision).not.toHaveBeenCalled();
    expect(bypassQuery).not.toHaveBeenCalled();
  });

  it('отвергает чрезмерно длинные поля (messageId, subject, text, html, headers) до базы', async () => {
    await expect(receiveInboundEmail({ ...letter, messageId: 'x'.repeat(2001) })).rejects.toBeInstanceOf(z.ZodError);
    await expect(receiveInboundEmail({ ...letter, subject: 'x'.repeat(1001) })).rejects.toBeInstanceOf(z.ZodError);
    await expect(receiveInboundEmail({ ...letter, text: 'x'.repeat(500_001) })).rejects.toBeInstanceOf(z.ZodError);
    await expect(receiveInboundEmail({ ...letter, html: 'x'.repeat(1_000_001) })).rejects.toBeInstanceOf(z.ZodError);
    await expect(receiveInboundEmail({ ...letter, headers: { ['k'.repeat(201)]: 'v' } })).rejects.toBeInstanceOf(z.ZodError);
    await expect(receiveInboundEmail({ ...letter, headers: { 'X-Test': 'v'.repeat(4001) } })).rejects.toBeInstanceOf(z.ZodError);
    expect(bypassQuery).not.toHaveBeenCalled();
    expect(resolveInboundTargetDecision).not.toHaveBeenCalled();
  });

  it('автоответы, мониторинг, рассылки, соцсети и реклама не создают обращение через вебхук', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValue({ status: 'none' });

    await expect(receiveInboundEmail({
      from: { email: 'mailer-daemon@mx.example.com' },
      to: 'support@example.com',
      subject: 'Undeliverable: invoice',
      text: '550 User unknown',
    })).resolves.toEqual({ routed: 'ignored', reason: 'automated' });

    await expect(receiveInboundEmail({
      from: { email: 'alerts@uptimerobot.com' },
      to: 'support@example.com',
      subject: 'Monitor is DOWN',
      text: 'HTTP 500 on site',
    })).resolves.toEqual({ routed: 'ignored', reason: 'category:service' });

    await expect(receiveInboundEmail({
      from: { email: 'updates@linkedin.com' },
      to: 'support@example.com',
      subject: 'Новое сообщение',
      text: 'Посмотрите профиль',
    })).resolves.toEqual({ routed: 'ignored', reason: 'category:social' });

    await expect(receiveInboundEmail({
      from: { email: 'kp@random-agency.ru' },
      to: 'support@example.com',
      subject: 'Коммерческое предложение от promo.example.com',
      text: 'Предлагаем продвижение сайта',
    })).resolves.toEqual({ routed: 'ignored', reason: 'category:newsletter' });

    await expect(receiveInboundEmail({
      from: { email: 'ivan@agency.ru' },
      to: 'support@example.com',
      subject: 'Вебинар по росту продаж',
      text: 'Приглашаем на встречу. Чтобы отписаться от этой рассылки, нажмите здесь.',
    })).resolves.toEqual({ routed: 'ignored', reason: 'category:newsletter' });

    expect(ingestInTransaction).not.toHaveBeenCalled();
  });

  it('ответное письмо (Re:) от живого адреса проходит в омниканальный приём', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValue({ status: 'none' });
    await expect(receiveInboundEmail({
      from: { name: 'Клиент', email: 'info@clinic.ru' },
      to: 'support@example.com',
      subject: 'Re: Вопрос по отчёту',
      text: 'Спасибо, проблема воспроизводится снова.',
    })).resolves.toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(ingestInTransaction).toHaveBeenCalledTimes(1);
  });

  it('отказ белого списка привязки по любому получателю немедленно прерывает маршрутизацию (#638)', async () => {
    vi.mocked(resolveInboundTargetDecision)
      .mockResolvedValueOnce({ status: 'rejected' })
      .mockResolvedValueOnce({ status: 'matched', target: { recordId: 99, typeKey: 'task', source: 'record_address' } });

    await expect(receiveInboundEmail({
      ...letter,
      to: ['restricted@example.com', 'task-99@inbox.avateam.app'],
    })).resolves.toEqual({ routed: 'ignored', reason: 'binding_sender_rejected' });

    expect(resolveInboundTargetDecision).toHaveBeenCalledTimes(1);
    expect(appendInboundToRecord).not.toHaveBeenCalled();
    expect(ingestInTransaction).not.toHaveBeenCalled();
  });

  it('отказ белого списка на втором получателе отменяет доставку даже при совпадении первого (#638)', async () => {
    vi.mocked(resolveInboundTargetDecision)
      .mockResolvedValueOnce({ status: 'matched', target: { recordId: 42, typeKey: 'task', source: 'record_address' } })
      .mockResolvedValueOnce({ status: 'rejected' });

    await expect(receiveInboundEmail({
      ...letter,
      to: ['task-42@inbox.avateam.app', 'restricted@example.com'],
    })).resolves.toEqual({ routed: 'ignored', reason: 'binding_sender_rejected' });

    expect(appendInboundToRecord).not.toHaveBeenCalled();
    expect(ingestInTransaction).not.toHaveBeenCalled();
  });

  it('заблокированный спам-отправитель не может дописать в запись через fallback-тег [#N] (#470)', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValueOnce({
      status: 'matched',
      target: { recordId: 42, typeKey: 'ticket', source: 'subject_tag' },
    });
    mockClient.query.mockImplementation((async (sql: string) => {
      if (sql.includes('AS spam')) return { rows: [{ wrote: false, client: false, spam: true }] };
      return { rows: [] };
    }) as never);

    await expect(receiveInboundEmail({
      from: { email: 'spammer@gmail.com' },
      to: 'sales@example.com',
      subject: 'Re: [#42] Купите слона',
      text: 'Спам в чужой тикет',
    })).resolves.toEqual({ routed: 'ignored', reason: 'spam_sender' });
    expect(appendInboundToRecord).not.toHaveBeenCalled();
    expect(ingestInTransaction).not.toHaveBeenCalled();
  });
});

describe('почтовый вебхук: дедупликация по Message-ID и спам-блокировка (#470)', () => {
  it('нормализует Message-ID и хэширует SHA-256 при длине > 500 без коллизии префикса', () => {
    expect(normalizeMessageId('  <MSG-123@Example.COM>  ')).toBe('<msg-123@example.com>');
    expect(normalizeMessageId('msg-123@example.com')).toBe('<msg-123@example.com>');
    expect(normalizeMessageId(['<Arr-1@Test.RU>'])).toBe('<arr-1@test.ru>');
    expect(normalizeMessageId('<>')).toBeNull();
    expect(normalizeMessageId('   ')).toBeNull();
    expect(normalizeMessageId(undefined)).toBeNull();
    const long1 = normalizeMessageId(`<${'a'.repeat(550)}-1@x.ru>`);
    const long2 = normalizeMessageId(`<${'a'.repeat(550)}-2@x.ru>`);
    expect(long1).toMatch(/^<sha256:[0-9a-f]{64}>$/);
    expect(long2).toMatch(/^<sha256:[0-9a-f]{64}>$/);
    expect(long1).not.toBe(long2);
  });

  it('пустой body.messageId не затеняет headers["Message-ID"]', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValue({ status: 'none' });
    mockClient.query.mockImplementation((async (sql: string) => {
      if (sql.includes('AS spam')) return { rows: [{ wrote: false, client: false, spam: false }] };
      return { rows: [] };
    }) as never);

    await receiveInboundEmail({
      ...letter,
      to: 'sales@example.com',
      messageId: '   ',
      headers: { 'Message-ID': '<Header-Wins@Example.COM>' },
    });

    expect(ingestInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      7,
      expect.objectContaining({ externalId: '<header-wins@example.com>' }),
    );
  });

  it('повторная доставка с тем же Message-ID на общий адрес не создаёт дубль обращения', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValue({ status: 'none' });
    const seenIds = new Set<string>();
    mockClient.query.mockImplementation((async (sql: string, args: unknown[] = []) => {
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM record_actions') && sql.includes('lower(btrim(a.external_id))')) {
        const mid = String(args[1]);
        return { rows: seenIds.has(mid) ? [{ id: 502 }] : [] };
      }
      if (sql.includes('AS spam')) return { rows: [{ wrote: false, client: false, spam: false }] };
      return { rows: [] };
    }) as never);
    vi.mocked(ingestInTransaction).mockImplementation(async (_client, _acc, msg) => {
      seenIds.add(msg.externalId);
      return { contactId: 9, recordId: 77, actionId: 502, created: true };
    });

    const first = await receiveInboundEmail({
      ...letter,
      to: 'sales@example.com',
      headers: { 'Message-ID': '  <Order-42@Mail.Example.COM>  ' },
    });
    expect(first).toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(ingestInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      7,
      expect.objectContaining({ externalId: '<order-42@mail.example.com>' }),
    );
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('hashtextextended'),
      ['email-webhook:7:<order-42@mail.example.com>', 0x656d7768],
    );

    // Повторная доставка (другой регистр и без угловых скобок) — дубль, обращение не создаётся.
    const second = await receiveInboundEmail({
      ...letter,
      to: 'sales@example.com',
      headers: { 'message-id': 'order-42@mail.example.com' },
    });
    expect(second).toEqual({ routed: 'ignored', reason: 'duplicate' });
    expect(ingestInTransaction).toHaveBeenCalledTimes(1);
  });

  it('повторная доставка с тем же Message-ID в запись скоупится по (record_id, messageId) с r.deleted_at IS NULL AND NOT a.is_deleted', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValue({
      status: 'matched',
      target: {
        recordId: 42,
        typeKey: 'task',
        source: 'binding',
        autoReply: { bindingId: 3, bindingAddress: 'support@example.com', config: { text: 'Приняли' } },
      },
    });
    const seen = new Set<string>();
    const dedupSqls: string[] = [];
    mockClient.query.mockImplementation((async (sql: string, args: unknown[] = []) => {
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM record_actions') && sql.includes('lower(btrim(a.external_id))')) {
        dedupSqls.push(sql);
        const key = `${String(args[2])}:${String(args[1])}`;
        return { rows: seen.has(key) ? [{ id: 501 }] : [] };
      }
      return { rows: [] };
    }) as never);
    vi.mocked(appendInboundToRecord).mockImplementation(async (_c, _acc, rec, _msg, opts) => {
      if (opts?.externalId) seen.add(`${rec}:${opts.externalId}`);
      return 501;
    });

    await expect(receiveInboundEmail({
      ...letter,
      headers: { 'Message-Id': '<rec-77@client.ru>' },
    })).resolves.toEqual({ routed: 'record', recordId: 42, actionId: 501 });
    expect(appendInboundToRecord).toHaveBeenCalledWith(
      expect.anything(), 7, 42, expect.anything(),
      expect.objectContaining({ externalId: '<rec-77@client.ru>', source: 'binding' }),
    );
    expect(dedupSqls[0]).toContain('a.record_id = $3');
    expect(dedupSqls[0]).toContain('r.deleted_at IS NULL');
    expect(dedupSqls[0]).toContain('NOT a.is_deleted');
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('hashtextextended'),
      ['email-webhook:7:record:42:<rec-77@client.ru>', 0x656d7768],
    );
    expect(queueAutoReply).toHaveBeenCalledTimes(1);

    await expect(receiveInboundEmail({
      ...letter,
      headers: { 'Message-ID': '<REC-77@CLIENT.RU>' },
    })).resolves.toEqual({ routed: 'ignored', reason: 'duplicate' });
    expect(appendInboundToRecord).toHaveBeenCalledTimes(1);
    expect(queueAutoReply).toHaveBeenCalledTimes(1);
  });

  it('отправитель, закрытый как спам, не создаёт обращение через вебхук (даже с темой Re:)', async () => {
    vi.mocked(resolveInboundTargetDecision).mockResolvedValue({ status: 'none' });
    mockClient.query.mockImplementation((async (sql: string) => {
      if (sql.includes('AS spam')) return { rows: [{ wrote: false, client: false, spam: true }] };
      return { rows: [] };
    }) as never);

    await expect(receiveInboundEmail({
      from: { email: 'spammer@gmail.com' },
      to: 'support@example.com',
      subject: 'Re: Срочное предложение',
      text: 'Напоминаю о письме',
      headers: { 'Message-ID': '<spam-followup@gmail.com>' },
    })).resolves.toEqual({ routed: 'ignored', reason: 'spam_sender' });
    expect(ingestInTransaction).not.toHaveBeenCalled();
  });
});
