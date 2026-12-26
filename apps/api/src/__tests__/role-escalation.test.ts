import { describe, it, expect } from 'vitest';
import { assertMayChangeRole, assertMayCreateWithRole } from '../users.js';

/**
 * Повышение до владельца (найдено диагностикой на боевом 2026-09-08).
 *
 * Админка открыта администраторам, и PATCH /api/admin/users/:id принимал любую
 * роль: администратор выдавал себе владельца, получал раздел «Финансы» и мог
 * понизить настоящего владельца. Роль владельца раздаёт только владелец.
 */
describe('assertMayChangeRole', () => {
  it('администратор не может назначить владельца — ни себе, ни другому', () => {
    expect(() => assertMayChangeRole('admin', 'admin', 'owner')).toThrow(/владелец/i);
    expect(() => assertMayChangeRole('admin', 'member', 'owner')).toThrow(/владелец/i);
  });

  it('администратор не может снять роль с владельца', () => {
    expect(() => assertMayChangeRole('admin', 'owner', 'member')).toThrow(/владелец/i);
    expect(() => assertMayChangeRole('admin', 'owner', 'admin')).toThrow(/владелец/i);
  });

  it('владелец распоряжается ролями свободно', () => {
    expect(() => assertMayChangeRole('owner', 'admin', 'owner')).not.toThrow();
    expect(() => assertMayChangeRole('owner', 'owner', 'member')).not.toThrow();
  });

  it('обычные роли администратор меняет как раньше', () => {
    expect(() => assertMayChangeRole('admin', 'member', 'admin')).not.toThrow();
    expect(() => assertMayChangeRole('admin', 'admin', 'member')).not.toThrow();
  });

  it('роль не меняется — проверять нечего (правка имени владельца собой)', () => {
    expect(() => assertMayChangeRole('admin', 'owner', 'owner')).not.toThrow();
  });
});

describe('assertMayCreateWithRole', () => {
  it('администратор не заводит нового владельца', () => {
    expect(() => assertMayCreateWithRole('admin', 'owner')).toThrow(/владелец/i);
  });

  it('владелец заводит кого угодно, администратор — всех, кроме владельца', () => {
    expect(() => assertMayCreateWithRole('owner', 'owner')).not.toThrow();
    expect(() => assertMayCreateWithRole('admin', 'admin')).not.toThrow();
    expect(() => assertMayCreateWithRole('admin', 'member')).not.toThrow();
    expect(() => assertMayCreateWithRole('admin', undefined)).not.toThrow();
  });
});
