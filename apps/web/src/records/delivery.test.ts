import { describe, expect, it } from 'vitest';
import { deliveryBadge } from './delivery';

describe('deliveryBadge — ушёл ли ответ клиенту', () => {
  it('письмо в очереди, отправлено, с ошибкой', () => {
    expect(deliveryBadge({ direction: 'out', delivery: 'queued' })?.label).toBe('в очереди');
    expect(deliveryBadge({ direction: 'out', delivery: 'sent' })?.label).toBe('отправлено');
    expect(deliveryBadge({ direction: 'out', delivery: 'failed' })?.label).toBe('не отправлено');
  });

  it('входящее, неизвестное состояние и мусор — без метки', () => {
    expect(deliveryBadge({ direction: 'in', delivery: 'sent' })).toBeNull();
    expect(deliveryBadge({ direction: 'out', delivery: null })).toBeNull();
    expect(deliveryBadge({ direction: 'out' })).toBeNull();
    expect(deliveryBadge({ direction: 'out', delivery: 'lost' as never })).toBeNull();
  });
});
