import { describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ api: { mail: {} } }));

import { DEFAULT_MAIL_SETTINGS } from './use-mail-settings';

// Пока настройки ящика не загрузились, окно письма берёт эти значения: тост
// «Остановить» должен жить столько же, сколько письмо ждёт на сервере
// (умолчание сервера — 30 с, решение владельца 19.11.2026).
describe('настройки почты до загрузки', () => {
  it('задержка отправки совпадает с умолчанием сервера — 30 секунд', () => {
    expect(DEFAULT_MAIL_SETTINGS.undoSendSeconds).toBe(30);
  });
});
