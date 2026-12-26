import { describe, expect, it } from 'vitest';
import { dealRuleError, dealStagnationDays } from './deal-rules.js';
describe('полнота сделки (#60760)', () => {
  it('требует следующее действие при создании и переходе в рабочую стадию', () => {
    expect(dealRuleError({ typeKey: 'deal', data: {}, status: { key: 'new', active: true }, mode: 'create' })).toContain('следующее действие');
    expect(dealRuleError({ typeKey: 'deal', data: { next_action: 'Позвонить' }, status: { key: 'processing' }, mode: 'status' })).toBeNull();
  });
  it('требует причину проигрыша по исходу этапа, включая пользовательский ключ', () => {
    expect(dealRuleError({ typeKey: 'deal', data: {}, status: { key: 'rejected', active: false, outcome: 'lost' }, mode: 'status' })).toContain('причину');
    expect(dealRuleError({ typeKey: 'deal', data: { loss_reason: 'Нет бюджета' }, status: { key: 'lost', active: false }, mode: 'status' })).toBeNull();
  });
  it('позволяет исправить несвязанное поле старой сделки, но не очистить следующее действие', () => {
    expect(dealRuleError({ typeKey: 'deal', data: {}, status: { key: 'new' }, mode: 'update', changedKeys: ['amount'] })).toBeNull();
    expect(dealRuleError({ typeKey: 'deal', data: { next_action: '' }, status: { key: 'new' }, mode: 'update', changedKeys: ['next_action'] })).not.toBeNull();
    expect(dealRuleError({ typeKey: 'task', data: {}, status: null, mode: 'create' })).toBeNull();
  });
  it('использует явный исход этапа до резервного системного ключа', () => {
    const input = { typeKey: 'deal', data: {}, mode: 'status' as const };
    expect(dealRuleError({ ...input, status: { key: 'lost', outcome: 'won' } })).toBeNull();
    expect(dealRuleError({ ...input, status: { key: 'won', outcome: 'lost' } })).toContain('причину');
    expect(dealRuleError({ ...input, status: { key: 'lost', outcome: null } })).toContain('причину');
    expect(dealRuleError({ ...input, status: { key: 'archived', active: false } })).toBeNull();
  });
  it('считает полные дни в стадии и не принимает неверную дату за застой', () => {
    expect(dealStagnationDays('2026-10-01T12:00:00Z', new Date('2026-10-15T11:59:00Z'))).toBe(13);
    expect(dealStagnationDays('bad')).toBe(0);
  });
});
