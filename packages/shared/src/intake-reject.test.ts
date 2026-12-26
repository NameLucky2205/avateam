import { describe, expect, it } from 'vitest';
import { REJECT_REASONS, rejectReasonKeySchema, rejectReasonText, splitRejectReason } from './intake-reject.js';

describe('причины отклонения в «Разборе»', () => {
  it('причина и пояснение собираются в строку и разбираются обратно', () => {
    for (const reason of REJECT_REASONS) {
      expect(splitRejectReason(rejectReasonText(reason, ' см. выпуск: 10.12 '))).toEqual({ reason, note: 'см. выпуск: 10.12' });
      expect(splitRejectReason(rejectReasonText(reason))).toEqual({ reason, note: '' });
    }
  });

  it('чужой текст причиной не считается, неизвестный ключ не проходит', () => {
    expect(splitRejectReason('Уже сделаноо')).toEqual({ reason: null, note: 'Уже сделаноо' });
    expect(splitRejectReason(null)).toEqual({ reason: null, note: '' });
    const bad = rejectReasonKeySchema.safeParse('bogus');
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toContain('Уже сделано');
  });
});
