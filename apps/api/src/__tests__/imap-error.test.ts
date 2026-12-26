import { describe, expect, it } from 'vitest';
import { describeImapError } from '../email/imap-error.js';

/**
 * Текст ошибки приёма почты.
 *
 * imapflow на любой отказ сервера бросает «Command failed», а сам ответ кладёт
 * в отдельные поля. В журнале и в строке ящика оставалось одно «Command failed»:
 * ящик user@outlook.example сутки через раз падал так, и понять, что именно
 * сказал Outlook, было нельзя (07.11.2026).
 */

function imapFailure(fields: Record<string, unknown>): Error {
  return Object.assign(new Error('Command failed'), fields);
}

describe('describeImapError', () => {
  it('добавляет команду и ответ сервера к «Command failed»', () => {
    const err = imapFailure({
      responseStatus: 'BAD',
      responseText: 'User is authenticated but not connected.',
      executedCommand: '4 SELECT "INBOX"',
    });

    expect(describeImapError(err)).toBe(
      'Command failed (SELECT: BAD User is authenticated but not connected.)'
    );
  });

  it('показывает код ответа сервера, если его нет в тексте', () => {
    const err = imapFailure({
      responseStatus: 'NO',
      responseText: 'Invalid credentials',
      serverResponseCode: 'AUTHENTICATIONFAILED',
    });

    expect(describeImapError(err)).toBe('Command failed (NO [AUTHENTICATIONFAILED] Invalid credentials)');
  });

  it('не повторяет код, который уже есть в тексте', () => {
    const err = imapFailure({
      responseStatus: 'NO',
      responseText: '[AUTHENTICATIONFAILED] Invalid credentials',
      serverResponseCode: 'AUTHENTICATIONFAILED',
    });

    expect(describeImapError(err)).toBe('Command failed (NO [AUTHENTICATIONFAILED] Invalid credentials)');
  });

  it('не выносит аргументы команды: в AUTHENTICATE там ключ доступа', () => {
    const err = imapFailure({
      responseStatus: 'NO',
      responseText: 'AUTHENTICATE failed.',
      executedCommand: '1 AUTHENTICATE XOAUTH2 dXNlcj1zZWNyZXQtdG9rZW4=',
    });

    const text = describeImapError(err);

    expect(text).toBe('Command failed (AUTHENTICATE: NO AUTHENTICATE failed.)');
    expect(text).not.toContain('dXNlcj1');
  });

  it('обычную ошибку отдаёт как есть', () => {
    expect(describeImapError(new Error('connect ETIMEDOUT 1.2.3.4:993'))).toBe('connect ETIMEDOUT 1.2.3.4:993');
  });

  it('не-ошибку превращает в строку', () => {
    expect(describeImapError('сломалось')).toBe('сломалось');
  });

  it('без ответа сервера оставляет исходный текст', () => {
    expect(describeImapError(imapFailure({ responseStatus: 'NO' }))).toBe('Command failed (NO)');
  });
});
