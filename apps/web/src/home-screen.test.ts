import { describe, expect, it } from 'vitest';
import { resolveHomeScreen } from './home-screen';

const SPECIALS = ['overview', 'mail', 'dev'] as const;

describe('resolveHomeScreen', () => {
  it('без закрепа — «Задачи», как при входе', () => {
    expect(resolveHomeScreen(null, SPECIALS)).toEqual({ kind: 'type', key: 'task' });
  });

  it('закреплённый раздел типа', () => {
    expect(resolveHomeScreen('type:deal', SPECIALS)).toEqual({ kind: 'type', key: 'deal' });
  });

  it('закреплённый особый раздел', () => {
    expect(resolveHomeScreen('overview', SPECIALS)).toEqual({ kind: 'special', key: 'overview' });
  });

  it('мусор в хранилище — «Задачи», а не молчание', () => {
    expect(resolveHomeScreen('unknown', SPECIALS)).toEqual({ kind: 'type', key: 'task' });
    expect(resolveHomeScreen('type:', SPECIALS)).toEqual({ kind: 'type', key: 'task' });
    expect(resolveHomeScreen('type:<script>', SPECIALS)).toEqual({ kind: 'type', key: 'task' });
  });
});
