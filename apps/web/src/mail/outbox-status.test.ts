import { describe, expect, it } from 'vitest';
import { outboxStatus } from './outbox-status';

const NOW = Date.parse('2026-11-10T11:55:00Z');
const at = (sec: number): string => new Date(NOW + sec * 1000).toISOString();

describe('строка состояния письма в «Исходящих»', () => {
  it('ждёт задержку — считает секунды и говорит, что можно остановить', () => {
    expect(outboxStatus({ sendAt: at(30), retryRequested: false }, NOW))
      .toBe('Уйдёт через 30 сек. — до этого письмо можно остановить.');
    // Неполная секунда округляется вверх: «через 0 сек.» при живом сроке не бывает.
    expect(outboxStatus({ sendAt: at(0.2), retryRequested: false }, NOW)).toMatch(/^Уйдёт через 1 сек\./);
  });

  it('срок прошёл — письмо уходит прямо сейчас', () => {
    expect(outboxStatus({ sendAt: at(-3), retryRequested: false }, NOW))
      .toBe('Отправляется — уйдёт в ближайшие секунды.');
    expect(outboxStatus({ sendAt: null, retryRequested: false }, NOW))
      .toBe('Отправляется — уйдёт в ближайшие секунды.');
  });

  it('ошибка с новой попыткой и ошибка, после которой попыток нет, — разные слова', () => {
    expect(outboxStatus({ sendError: 'SMTP 535', sendAt: at(300), retryRequested: false }, NOW))
      .toBe('Не отправлено: SMTP 535 — повторим автоматически.');
    expect(outboxStatus({ sendError: 'SMTP 535', sendAt: null, retryRequested: false }, NOW))
      .toBe('Не отправлено: SMTP 535 — попытки кончились. Проверьте ящик и нажмите «Отправить сейчас».');
  });

  it('«Отправить сейчас» нажато — об этом и говорим', () => {
    expect(outboxStatus({ sendError: 'SMTP 535', sendAt: at(30), retryRequested: true }, NOW))
      .toBe('Отправка запрошена — уйдёт в ближайшие секунды.');
  });
});

it('не предлагает повтор при неопределённом результате доставки', () => {
  const line = outboxStatus({ deliveryUnconfirmed: true, retryRequested: true, sendError: 'Неизвестно' }, Date.now());
  expect(line).toContain('проверьте доставку');
  expect(line).not.toContain('Отправить сейчас');
});
