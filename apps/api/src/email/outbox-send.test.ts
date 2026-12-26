import { describe, it, expect } from 'vitest';
import { assertCanSend, threadingHeaders } from './outbox-send.js';
import { checkAttachmentLimits, safeFilename } from './compose-attachments.js';
import { MAIL_ATTACHMENT_MAX_BYTES, MAIL_TOTAL_ATTACHMENTS_MAX_BYTES } from './attachment-limits.js';

// Заголовки ответа (аудит почты 16.10.2026, M3): без In-Reply-To/References
// почтовик собеседника показывал наш ответ отдельным письмом.
describe('threadingHeaders', () => {
  it('ответ на письмо из середины ветки ссылается и на корень, и на родителя', () => {
    expect(threadingHeaders('<b@x.ru>', '<a@x.ru>')).toEqual({
      inReplyTo: '<b@x.ru>', references: ['<a@x.ru>', '<b@x.ru>'],
    });
  });

  it('ответ на первое письмо ветки — родитель он же корень', () => {
    expect(threadingHeaders('<a@x.ru>', '<a@x.ru>')).toEqual({ inReplyTo: '<a@x.ru>', references: ['<a@x.ru>'] });
  });

  it('синтетический thread_id в References не попадает', () => {
    expect(threadingHeaders('<a@x.ru>', 'imap-3-17')).toEqual({ inReplyTo: '<a@x.ru>', references: ['<a@x.ru>'] });
  });

  it('новое письмо или родитель без Message-ID — заголовков нет', () => {
    expect(threadingHeaders(null, null)).toEqual({});
    expect(threadingHeaders('imap-3-17', '<a@x.ru>')).toEqual({});
  });
});

// Пределы вложений композера (H3).
describe('checkAttachmentLimits', () => {
  it('обычный файл проходит', () => {
    expect(checkAttachmentLimits({ count: 0, bytes: 0 }, 1024)).toBeNull();
  });

  it('пустой и слишком большой файл — отказ с объяснением', () => {
    expect(checkAttachmentLimits({ count: 0, bytes: 0 }, 0)).toBe('Пустой файл');
    expect(checkAttachmentLimits({ count: 0, bytes: 0 }, MAIL_ATTACHMENT_MAX_BYTES + 1)).toMatch(/больше 20 МБ/);
  });

  it('сумма вложений письма не превышает 25 МБ', () => {
    const almost = MAIL_TOTAL_ATTACHMENTS_MAX_BYTES - 10;
    expect(checkAttachmentLimits({ count: 3, bytes: almost }, 11)).toMatch(/вместе больше 25 МБ/);
    expect(checkAttachmentLimits({ count: 3, bytes: almost }, 10)).toBeNull();
  });

  it('число файлов ограничено', () => {
    expect(checkAttachmentLimits({ count: 30, bytes: 0 }, 1)).toMatch(/не больше 30 файлов/);
  });
});

describe('safeFilename', () => {
  it('отрезает путь и управляющие символы', () => {
    expect(safeFilename('C:\\Users\\a\\Договор.pdf')).toBe('Договор.pdf');
    expect(safeFilename('../../etc/passwd')).toBe('passwd');
    expect(safeFilename('a\r\nb.txt')).toBe('ab.txt');
  });

  it('пустое имя — «файл»', () => {
    expect(safeFilename('   ')).toBe('файл');
  });
});

// H2: письмо без ящика отправки не должно «уходить» в заглушку.
describe('assertCanSend', () => {
  it('вне тестов без ящика и без SMTP_HOST — 400 «Настройте ящик отправки»', () => {
    const savedEnv = process.env.NODE_ENV;
    const savedHost = process.env.SMTP_HOST;
    process.env.NODE_ENV = 'production';
    delete process.env.SMTP_HOST;
    try {
      expect(() => assertCanSend(null)).toThrowError(/Настройте ящик отправки/);
      try { assertCanSend(null); } catch (e) { expect((e as { status?: number }).status).toBe(400); }
    } finally {
      process.env.NODE_ENV = savedEnv;
      if (savedHost) process.env.SMTP_HOST = savedHost;
    }
  });
});

// M7: автоответ помечается Auto-Submitted — чужие автоответчики на него не отвечают.
describe('toNodemailerMessage: служебные заголовки', () => {
  it('автоответ получает Auto-Submitted и X-Auto-Response-Suppress', async () => {
    const { toNodemailerMessage } = await import('./provider.js');
    const msg = toNodemailerMessage({ from: 'a@x.ru', to: ['b@x.ru'], subject: 's', text: 't', autoSubmitted: true });
    expect(msg.headers).toEqual({ 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' });
  });

  it('обычное письмо — без служебных заголовков', async () => {
    const { toNodemailerMessage } = await import('./provider.js');
    expect(toNodemailerMessage({ from: 'a@x.ru', to: ['b@x.ru'], subject: 's', text: 't' }).headers).toBeUndefined();
  });
});
