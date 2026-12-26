import { describe, expect, it } from 'vitest';
import { digestDaysSchema, digestDueAt, digestTimeSchema, notificationChannelsSchema } from './notification-policy.js';

describe('сводка и каналы уведомлений', () => {
  it('принимает отдельный выбор каналов и отвергает невалидные настройки', () => {
    expect(notificationChannelsSchema.parse({ comment: { inApp: true, telegram: false } }).comment?.telegram).toBe(false);
    expect(notificationChannelsSchema.safeParse({ comment: { inApp: 'false', telegram: true } }).success).toBe(false);
    const comment = { inApp: false, telegram: true, email: false, browser: true };
    expect(notificationChannelsSchema.parse({ comment })).toEqual({ comment });
    expect(notificationChannelsSchema.safeParse({ comment: { ...comment, email: 'true' } }).success).toBe(false);
    expect(notificationChannelsSchema.safeParse({ comment: { ...comment, browser: 1 } }).success).toBe(false);
    expect(digestTimeSchema.safeParse('25:30').success).toBe(false);
    expect(digestDaysSchema.safeParse([]).success).toBe(false);
  });
  it('срабатывает в 9 утра Якутска и только один раз за выбранный день', () => {
    const now = new Date('2026-10-29T00:01:00Z');
    expect(digestDueAt(now, 'Asia/Yakutsk', '09:00', [4], null)?.toISOString()).toBe('2026-10-29T00:00:00.000Z');
    expect(digestDueAt(now, 'Asia/Yakutsk', '09:00', [4], new Date('2026-10-29T00:00:00Z'))).toBeNull();
    expect(digestDueAt(now, 'Asia/Yakutsk', '10:00', [4], null)).toBeNull();
    expect(digestDueAt(now, 'Asia/Yakutsk', '09:00', [5], null)).toBeNull();
  });
});
