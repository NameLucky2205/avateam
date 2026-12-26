import { describe, expect, it } from 'vitest';
import { authorKindOf, labelsOf } from './intake-authors.js';

describe('intake-authors', () => {
  it('автор: человек, агент или бот интеграции GitLab', () => {
    expect(authorKindOf({ authorUserKind: 'staff', authorLogin: 'anna' })).toBe('person');
    expect(authorKindOf({ authorUserKind: 'client', authorLogin: 'client-1' })).toBe('person');
    expect(authorKindOf({ authorUserKind: 'agent', authorLogin: 'qa-agent' })).toBe('agent');
    // Бот подписывает задачи, автор которых в ERP не найден: кто завёл — неизвестно.
    expect(authorKindOf({ authorUserKind: 'agent', authorLogin: 'gitlab-bot' })).toBe('integration');
    expect(authorKindOf({ authorUserKind: null, authorLogin: null })).toBe('person');
  });

  it('метки: только непустые строки, не больше двадцати', () => {
    expect(labelsOf([' Баг ', '', 7, null, 'area::api'])).toEqual(['Баг', 'area::api']);
    expect(labelsOf(null)).toEqual([]);
    expect(labelsOf({ a: 1 })).toEqual([]);
    expect(labelsOf(Array.from({ length: 30 }, (_, i) => `l${i}`))).toHaveLength(20);
  });
});
