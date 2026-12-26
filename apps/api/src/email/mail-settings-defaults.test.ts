import { describe, expect, it } from 'vitest';
import { DEFAULT_MAIL_SETTINGS } from './model.js';

// Решение владельца 19.11.2026: письмо ждёт в «Исходящих» 30 секунд, чтобы его
// успели остановить, — у всех, и у ящика, заведённого после этого решения.
describe('настройки почты нового ящика', () => {
  it('задержка отправки — 30 секунд', () => {
    expect(DEFAULT_MAIL_SETTINGS.undoSendSeconds).toBe(30);
  });
});
