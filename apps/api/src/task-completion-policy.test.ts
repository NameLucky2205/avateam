import { describe, expect, it } from 'vitest';
import { effectiveCompletionPolicy, openChecklistCount, parseCompletionPolicies } from './task-completion-policy.js';

describe('правило завершения задачи', () => {
  it('по умолчанию сохраняет подтверждение подзадач и прежнее поведение чек-листа', () => {
    expect(effectiveCompletionPolicy(parseCompletionPolicies(null), 'task', null))
      .toEqual({ children: 'confirm', checklist: 'allow' });
  });
  it('настройка проекта сильнее настройки типа', () => {
    const settings = parseCompletionPolicies({ types: { task: { children: 'block', checklist: 'block' } },
      projects: { 3: { children: 'allow', checklist: 'allow' } } });
    expect(effectiveCompletionPolicy(settings, 'task', 3)).toEqual({ children: 'allow', checklist: 'allow' });
    expect(effectiveCompletionPolicy(settings, 'task', 4)).toEqual({ children: 'block', checklist: 'block' });
  });
  it('повреждённая настройка не отключает подтверждение', () => {
    expect(effectiveCompletionPolicy(parseCompletionPolicies({ types: { task: { children: 'invalid' } } }), 'task', null).children)
      .toBe('confirm');
  });
  it('считает только настоящие непустые незавершённые пункты', () => {
    expect(openChecklistCount({ checklist: [{ text: 'Проверка', done: false }, { text: 'Готово', done: true },
      { text: 'Ещё один' }, { text: ' ' }, null] })).toBe(2);
    expect(openChecklistCount(null)).toBe(0);
  });
});
