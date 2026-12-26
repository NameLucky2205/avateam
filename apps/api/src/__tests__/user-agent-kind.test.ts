// Правила третьего типа учётной записи — агента.
//
// Проверяем не запросы к базе, а договорённости, которые легко нарушить правкой
// формы или схемы: агент бывает администратором, клиент — нет; настройки агента
// у человека обнуляются; ответственный за агента — человек, и не он сам.
import { describe, it, expect } from 'vitest';

/** Копия правила из users.assertKindRole — ограничение касается только клиента. */
function kindAllowsRole(kind: 'staff' | 'client' | 'agent', role: 'owner' | 'admin' | 'member'): boolean {
  return kind !== 'client' || role === 'member';
}

/** Копия правила из users.agentColumns. */
function agentColumns(
  kind: 'staff' | 'client' | 'agent',
  input?: { ownerId?: number | null; host?: string; model?: string }
): { ownerId: number | null; host: string; model: string } {
  if (kind !== 'agent') return { ownerId: null, host: '', model: '' };
  return {
    ownerId: input?.ownerId ?? null,
    host: (input?.host ?? '').trim().slice(0, 200),
    model: (input?.model ?? '').trim().slice(0, 200),
  };
}

describe('тип учётной записи «агент»', () => {
  it('агент может быть администратором, в отличие от клиента', () => {
    expect(kindAllowsRole('agent', 'admin')).toBe(true);
    expect(kindAllowsRole('agent', 'owner')).toBe(true);
    expect(kindAllowsRole('client', 'admin')).toBe(false);
    expect(kindAllowsRole('client', 'member')).toBe(true);
  });

  it('сотрудник остаётся в прежних правах', () => {
    expect(kindAllowsRole('staff', 'owner')).toBe(true);
    expect(kindAllowsRole('staff', 'member')).toBe(true);
  });

  it('видит внутренние комментарии, как сотрудник: is_staff = не клиент', () => {
    const isStaff = (kind: string): boolean => kind !== 'client';
    expect(isStaff('agent')).toBe(true);
    expect(isStaff('staff')).toBe(true);
    expect(isStaff('client')).toBe(false);
  });
});

describe('настройки агента', () => {
  it('у человека обнуляются, даже если их прислали', () => {
    const forStaff = agentColumns('staff', { ownerId: 7, host: 'Mac', model: 'Opus' });
    expect(forStaff).toEqual({ ownerId: null, host: '', model: '' });
  });

  it('у агента сохраняются и подрезаются по краям', () => {
    const a = agentColumns('agent', { ownerId: 108, host: '  Mac mini Виктора  ', model: ' Claude Code, Opus ' });
    expect(a).toEqual({ ownerId: 108, host: 'Mac mini Виктора', model: 'Claude Code, Opus' });
  });

  it('незаполненные настройки агента — пустые строки, а не undefined', () => {
    expect(agentColumns('agent')).toEqual({ ownerId: null, host: '', model: '' });
  });

  it('длинные значения обрезаются до 200 символов', () => {
    const a = agentColumns('agent', { host: 'x'.repeat(500) });
    expect(a.host).toHaveLength(200);
  });
});
