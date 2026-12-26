import { describe, expect, it } from 'vitest';
import { decideLink, isLinkTargetType, mayAutoRelink } from '../crm/communication-link-rules.js';

describe('привязка общения к договору и сделке: правило', () => {
  it('единственный кандидат — привязка без участия человека', () => {
    expect(decideLink([], [10])).toEqual({ state: 'linked', recordId: 10, rule: 'auto' });
    expect(decideLink([], [10, 10])).toEqual({ state: 'linked', recordId: 10, rule: 'auto' });
  });
  it('два действующих договора — «уточнить», ни к одному не привязано', () => {
    expect(decideLink([], [10, 11])).toEqual({ state: 'unclear', recordId: null, rule: 'auto' });
  });
  it('кандидатов нет — привязки и пометки нет', () => {
    expect(decideLink([], [])).toBeNull();
  });
  it('продолжение привязанной ветки идёт в ту же запись, даже если кандидатов стало два', () => {
    expect(decideLink([7], [10, 11])).toEqual({ state: 'linked', recordId: 7, rule: 'thread' });
    expect(decideLink([7, 7], [])).toEqual({ state: 'linked', recordId: 7, rule: 'thread' });
  });
  it('ветка привязана к двум записям — «уточнить»', () => {
    expect(decideLink([7, 8], [10])).toEqual({ state: 'unclear', recordId: null, rule: 'thread' });
  });
  it('привязывать можно только к договору и сделке', () => {
    expect(['contract', 'deal', 'ticket', 'task', null].map(isLinkTargetType)).toEqual([true, true, false, false, false]);
  });
  it('существующую привязку правило не трогает — ни ручную, ни свою', () => {
    expect(mayAutoRelink(null)).toBe(true);
    expect(mayAutoRelink({ rule: 'manual', state: 'linked' })).toBe(false);
    expect(mayAutoRelink({ rule: 'auto', state: 'unclear' })).toBe(false);
  });
});
