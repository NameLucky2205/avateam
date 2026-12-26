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
vi.mock('../db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db.js')>();
  return {
    ...actual,
    bypassQuery: vi.fn(async () => ({ rows: [{ id: 7 }] })),
    tx: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn({})),
  };
});
vi.mock('./record-inbox.js', () => ({ resolveInboundTarget: vi.fn(), appendInboundToRecord: vi.fn() }));
vi.mock('../channels/inbound.js', () => ({ ingestInbound: vi.fn() }));
vi.mock('./auto-reply.js', () => ({ queueAutoReply: vi.fn() }));

const { bypassQuery, currentAccountId } = await import('../db.js');
const { resolveInboundTarget, appendInboundToRecord } = await import('./record-inbox.js');
const { ingestInbound } = await import('../channels/inbound.js');
const { queueAutoReply } = await import('./auto-reply.js');
const { receiveInboundEmail } = await import('./inbound-webhook.js');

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
  vi.mocked(resolveInboundTarget).mockReset().mockImplementation(async () => {
    contexts.resolve = currentAccountId();
    return { recordId: 42, typeKey: 'task' };
  });
  vi.mocked(appendInboundToRecord).mockReset().mockImplementation(async (_client, acc) => {
    contexts.append = currentAccountId();
    contexts.appendArg = acc;
    return 501;
  });
  vi.mocked(ingestInbound).mockReset().mockImplementation(async () => {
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
    vi.mocked(resolveInboundTarget).mockImplementation(async () => {
      contexts.resolve = currentAccountId();
      return null;
    });
    await expect(receiveInboundEmail({ ...letter, to: 'sales@example.com' }))
      .resolves.toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(contexts).toEqual({ resolve: 7, ingest: 7 });
  });

  it('авто-ответ привязки ставится в очередь в том же контексте', async () => {
    vi.mocked(resolveInboundTarget).mockImplementation(async () => ({
      recordId: 42,
      autoReply: { bindingId: 3, bindingAddress: 'support@example.com', config: { text: 'Приняли' } },
    }));
    await receiveInboundEmail(letter);
    expect(contexts.autoReply).toBe(7);
  });

  it('мусор в теле отклоняется разбором — до базы дело не доходит', async () => {
    await expect(receiveInboundEmail({ from: { email: 'не адрес' }, to: 'x@example.com', text: '' }))
      .rejects.toThrow();
    expect(bypassQuery).not.toHaveBeenCalled();
    expect(resolveInboundTarget).not.toHaveBeenCalled();
  });

  it('аккаунта нет — понятная ошибка, а не тихий приём «в никуда»', async () => {
    vi.mocked(bypassQuery).mockResolvedValueOnce({ rows: [] } as never);
    await expect(receiveInboundEmail(letter)).rejects.toThrow('Нет аккаунта');
    expect(resolveInboundTarget).not.toHaveBeenCalled();
  });

  it('принимает границу получателей и отвергает max+1 до маршрутизации', async () => {
    const addresses = Array.from({ length: INBOUND_EMAIL_RECIPIENTS_MAX }, (_, i) => `a${i}@example.com`);
    vi.mocked(resolveInboundTarget).mockImplementation(async () => {
      contexts.resolve = currentAccountId();
      return null;
    });
    await expect(receiveInboundEmail({ ...letter, to: addresses }))
      .resolves.toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(resolveInboundTarget).toHaveBeenCalledTimes(INBOUND_EMAIL_RECIPIENTS_MAX);
    expect(bypassQuery).toHaveBeenCalled();

    vi.mocked(resolveInboundTarget).mockClear();
    vi.mocked(bypassQuery).mockClear();
    const overflow = await receiveInboundEmail({
      ...letter,
      to: [...addresses, 'overflow@example.com'],
    }).then(() => null, (err: unknown) => err);
    expect(overflow).toBeInstanceOf(z.ZodError);
    expect((overflow as z.ZodError).issues).toHaveLength(1);
    expect((overflow as z.ZodError).issues[0]?.code).toBe('too_big');
    expect(resolveInboundTarget).not.toHaveBeenCalled();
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
    expect(resolveInboundTarget).not.toHaveBeenCalled();
    expect(bypassQuery).not.toHaveBeenCalled();
  });

  it('автоответы, мониторинг, рассылки, соцсети и реклама не создают обращение через вебхук', async () => {
    vi.mocked(resolveInboundTarget).mockResolvedValue(null);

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

    expect(ingestInbound).not.toHaveBeenCalled();
  });

  it('ответное письмо (Re:) от живого адреса проходит в омниканальный приём', async () => {
    vi.mocked(resolveInboundTarget).mockResolvedValue(null);
    await expect(receiveInboundEmail({
      from: { name: 'Клиент', email: 'info@clinic.ru' },
      to: 'support@example.com',
      subject: 'Re: Вопрос по отчёту',
      text: 'Спасибо, проблема воспроизводится снова.',
    })).resolves.toEqual({ routed: 'contact', recordId: 77, actionId: 502 });
    expect(ingestInbound).toHaveBeenCalledTimes(1);
  });
});
