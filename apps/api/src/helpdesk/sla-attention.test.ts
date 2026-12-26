import { describe, expect, it } from 'vitest';
import { slaAttentionKinds } from './sla-attention.js';
const base = { deadline: '2026-10-29T10:00:00Z', warningAt: '2026-10-29T09:45:00Z',
  warningFor: null, escalatedFor: null, assigned: true };
describe('предупреждение и эскалация SLA', () => {
  it('предупреждает до срока, эскалирует назначенное после', () => {
    expect(slaAttentionKinds(base, new Date('2026-10-29T09:50:00Z'))).toEqual({ warning: true, assignedEscalation: false });
    expect(slaAttentionKinds(base, new Date('2026-10-29T10:01:00Z'))).toEqual({ warning: false, assignedEscalation: true });
  });
  it('не дублирует один срок, но новая смена статуса допускает новое предупреждение', () => {
    expect(slaAttentionKinds({ ...base, warningFor: base.deadline }, new Date('2026-10-29T09:50:00Z')).warning).toBe(false);
    expect(slaAttentionKinds({ ...base, escalatedFor: base.deadline }, new Date('2026-10-29T10:01:00Z')).assignedEscalation).toBe(false);
    expect(slaAttentionKinds({ ...base, warningFor: '2026-10-28T10:00:00Z' }, new Date('2026-10-29T09:50:00Z')).warning).toBe(true);
  });
  it('не дублирует существующую отдельную эскалацию ничьей очереди', () => {
    expect(slaAttentionKinds({ ...base, assigned: false }, new Date('2026-10-29T10:01:00Z')).assignedEscalation).toBe(false);
  });
});
