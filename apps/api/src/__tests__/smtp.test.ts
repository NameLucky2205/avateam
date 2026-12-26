import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Readable } from 'node:stream';
import { SMTPServer } from 'smtp-server';
import { getMailProvider } from '../email/provider.js';

// Реальная проверка SMTP-пути: поднимаем локальный SMTP-сервер, шлём через nodemailer-
// провайдер и убеждаемся, что письмо ДЕЙСТВИТЕЛЬНО доставлено (протокол по-настоящему,
// без внешних кредов). Плюс — fallback на mock без SMTP_HOST.

describe('SMTP provider (реальная локальная доставка)', () => {
  let server: SMTPServer;
  const received: string[] = [];

  beforeAll(async () => {
    server = new SMTPServer({
      authOptional: true,
      hideSTARTTLS: true, // держим соединение plain — без TLS-договорённостей в тесте
      onData(stream: Readable, _session: unknown, cb: (err?: Error | null) => void) {
        let data = '';
        stream.on('data', (c: Buffer) => { data += c.toString(); });
        stream.on('end', () => { received.push(data); cb(); });
      },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.server.address() as { port: number };
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(addr.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_INSECURE = 'true';
    delete process.env.SMTP_USER;
  });

  afterAll(async () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_SECURE;
    delete process.env.SMTP_INSECURE;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('SMTP_HOST задан → реальный провайдер доставляет письмо на локальный сервер', async () => {
    const res = await getMailProvider()!.send({
      from: 'sender@test.local',
      to: ['rcpt@test.local'],
      subject: 'SMTP проверка',
      text: 'тело письма smtp',
    });
    expect(res.messageId).toBeTruthy();
    expect(received.length).toBe(1);
    expect(received[0]).toContain('rcpt@test.local'); // получатель в заголовках
    expect(received[0]).toContain('=?'); // MIME-кодированная кириллическая тема — письмо реально собрано
  });

  it('вложения, заголовки переписки и запрос уведомления о прочтении доходят до сервера', async () => {
    received.length = 0;
    await getMailProvider()!.send({
      from: 'sender@test.local',
      to: ['rcpt@test.local'],
      subject: 'Re: договор',
      text: 'ответ',
      attachments: [{ filename: 'akt.pdf', content: Buffer.from('%PDF-1.4 test'), contentType: 'application/pdf' }],
      inReplyTo: '<orig-1@client.local>',
      references: ['<root-1@client.local>', '<orig-1@client.local>'],
      readReceiptTo: 'sender@test.local',
    });
    const raw = received[0] ?? '';
    expect(raw).toContain('In-Reply-To: <orig-1@client.local>');
    expect(raw).toMatch(/References: <root-1@client\.local>\s+<orig-1@client\.local>/);
    expect(raw).toContain('Disposition-Notification-To: sender@test.local');
    expect(raw).toContain('filename=akt.pdf');
    expect(raw).toContain(Buffer.from('%PDF-1.4 test').toString('base64'));
  });

  it('без SMTP_HOST в тестах → mock-провайдер (офлайн, без сети)', async () => {
    const saved = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    const res = await getMailProvider()!.send({ from: 'a@x', to: ['b@x'], subject: 'x', text: 'y' });
    expect(res.messageId).toContain('mock-');
    if (saved) process.env.SMTP_HOST = saved;
  });

  /*
   * Аудит почты 16.10.2026: на боевом SMTP_HOST не задан, и письмо без ящика
   * уходило в заглушку с пометкой «Отправлено». Вне тестов заглушки нет.
   */
  it('без SMTP_HOST вне тестов → транспорта нет (null), заглушка не подставляется', () => {
    const savedHost = process.env.SMTP_HOST;
    const savedEnv = process.env.NODE_ENV;
    delete process.env.SMTP_HOST;
    process.env.NODE_ENV = 'production';
    try {
      expect(getMailProvider()).toBeNull();
    } finally {
      process.env.NODE_ENV = savedEnv;
      if (savedHost) process.env.SMTP_HOST = savedHost;
    }
  });
});
