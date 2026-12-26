import { afterAll, describe, it, expect } from 'vitest';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { rowScopeSql, can, type ScopeViewer } from './permissions.js';

// Тесты детальных прав. rowScopeSql — чистая функция (проверяем точный SQL-фрагмент).
// can() читает строки object_permissions в БД → создаём MARK-тип и строку прав,
// потом чистим. Всё в контексте аккаунта по умолчанию (account 1).

const MARK = `PERM-${Date.now()}`;
const OT_KEY = `${MARK}_type`;

describe('permissions: rowScopeSql (чистая функция, SQL-фрагмент)', () => {
  const member: ScopeViewer = { userId: 42, role: 'member' };

  it("'own' → автор ИЛИ исполнитель = $n (параметризовано)", () => {
    const sql = rowScopeSql('own', member, 7);
    expect(sql).toContain('r.author_id=$7');
    expect(sql).toContain('record_assignees');
    expect(sql).toContain('ra.user_id=$7');
  });

  it("'team' → запись из команды пользователя ($n)", () => {
    expect(rowScopeSql('team', member, 3)).toBe(
      'r.team_id IN (SELECT team_id FROM team_members WHERE user_id=$3)'
    );
  });

  it("'all' → пустая строка (без ограничения видимости)", () => {
    expect(rowScopeSql('all', member, 1)).toBe('');
  });

  it('не-member (owner/admin) → всегда пустая строка при любом scope', () => {
    expect(rowScopeSql('own', { userId: 1, role: 'owner' }, 1)).toBe('');
    expect(rowScopeSql('team', { userId: 1, role: 'admin' }, 1)).toBe('');
  });
});

describe('permissions: can (по строкам object_permissions)', () => {
  it('owner → всегда true (даже delete), без чтения строк прав', async () => {
    expect(await can(OT_KEY, 'owner', 'delete')).toBe(true);
    expect(await can(999999999, 'owner', 'edit')).toBe(true);
  });

  it('member без строки прав → консервативный дефолт: view/edit=true, delete=false', async () => {
    expect(await can(`${MARK}_missing`, 'member', 'view')).toBe(true);
    expect(await can(`${MARK}_missing`, 'member', 'edit')).toBe(true);
    expect(await can(`${MARK}_missing`, 'member', 'delete')).toBe(false);
  });

  it('member с ЯВНОЙ строкой прав → читает строку (delete разрешён, edit запрещён)', async () => {
    // Arrange: тип объекта + строка прав member (can_delete=true, can_edit=false).
    const acc = await accountId();
    const otId = (await pool.query(
      `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,'Perm MARK','task') RETURNING id`,
      [acc, OT_KEY]
    )).rows[0].id as number;
    await pool.query(
      `INSERT INTO object_permissions (account_id, object_type_id, role, can_view, can_create, can_edit, can_delete)
       VALUES ($1,$2,'member', true, true, false, true)`,
      [acc, otId]
    );

    // Act + Assert
    expect(await can(OT_KEY, 'member', 'delete')).toBe(true); // строка разрешает delete
    expect(await can(OT_KEY, 'member', 'edit')).toBe(false); // строка запрещает edit
    expect(await can(otId, 'member', 'view')).toBe(true); // приём id (number) даёт тот же результат
  });
});

afterAll(async () => {
  try {
    await pool.query(
      `DELETE FROM object_permissions WHERE object_type_id IN (SELECT id FROM object_types WHERE key LIKE $1 || '%')`,
      [MARK]
    );
  } catch {
    /* ignore cleanup failure */
  }
  try {
    await pool.query(`DELETE FROM object_types WHERE key LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});
