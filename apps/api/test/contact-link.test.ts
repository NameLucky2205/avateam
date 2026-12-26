import { describe, it, expect } from 'vitest';
import { normalizeAddress, isNoReplyAddress } from '../src/email/contact-link.js';

/**
 * Разбор адреса перед связыванием письма с контактом. Ошибка здесь означает
 * чужое письмо в карточке клиента, поэтому служебные адреса отсекаем заранее.
 */
describe('адрес отправителя', () => {
  it('приводится к сравнимому виду', () => {
    expect(normalizeAddress('  Ivanov@Kontur.RU ')).toBe('ivanov@kontur.ru');
    expect(normalizeAddress(null)).toBe('');
  });

  it('служебные адреса связывать не с кем', () => {
    for (const a of [
      'no-reply@kontur.ru', 'noreply@sber.ru', 'do-not-reply@x.com',
      'MAILER-DAEMON@mail.ru', 'postmaster@x.ru', 'notifications@github.com',
      'bounce+123@sendgrid.net', '',
    ]) {
      expect(isNoReplyAddress(a), a).toBe(true);
    }
  });

  it('живые адреса не отсекаются', () => {
    for (const a of [
      'ivanov@kontur.ru', 'a.petrov@sber.ru', 'info@company.ru',
      'replyto@x.ru', 'noreplacement@x.ru', 'notify.me@x.ru',
    ]) {
      expect(isNoReplyAddress(a), a).toBe(false);
    }
  });
});
