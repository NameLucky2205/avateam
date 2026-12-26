// Роли участников проекта (GitLab #397): разбор запроса и граница «роль — не право».
// Работа с базой — __tests__/project-roles.test.ts.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PROJECT_ROLES, projectRoleLabel } from '@avateam/shared';
import { normalizeRolesInput } from './project-roles.js';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const MIGRATION_0331 = fileURLToPath(new URL('../../../../packages/db/migrations/0331_project_member_roles.sql', import.meta.url));
const BASELINE_SQL = fileURLToPath(new URL('../../../../packages/db/migrations/0001_baseline.sql', import.meta.url));

describe('разбор списка ролей', () => {
  it('убирает повторы и ставит роли в порядок перечня', () => {
    expect(normalizeRolesInput({ roles: ['qa', 'developer', 'qa'] })).toEqual(['developer', 'qa']);
    expect(normalizeRolesInput({ roles: [] })).toEqual([]);
  });

  it('незнакомая роль и не список — отказ, а не тихая потеря', () => {
    expect(() => normalizeRolesInput({ roles: ['developer', 'owner'] })).toThrow('Неизвестная роль: owner');
    expect(() => normalizeRolesInput({ roles: 'qa' })).toThrow('список ролей');
    expect(() => normalizeRolesInput(null)).toThrow('список ролей');
  });

  it('семь ролей из задачи, и база знает те же ключи', () => {
    expect(PROJECT_ROLES.map((role) => projectRoleLabel(role.key))).toEqual([
      'Разработчик', 'Тимлид', 'DevOps', 'Дизайнер', 'QA', 'Менеджер продукта', 'CTO',
    ]);
    const sql = readFileSync(existsSync(MIGRATION_0331) ? MIGRATION_0331 : BASELINE_SQL, 'utf8');
    const tableBlock = sql.match(/CREATE TABLE[^;]*project_member_roles[^;]*;/s)?.[0] ?? sql;
    const check = tableBlock.match(/CHECK \(role IN \(([^)]*)\)\)/)?.[1] ?? '';
    expect([...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual(PROJECT_ROLES.map((role) => role.key));
  });
});

describe('роль не меняет права', () => {
  it('таблицу ролей читает только модуль ролей: проверки доступа и прав о ней не знают', () => {
    const files = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(100);
    const readers = files.filter((file) => readFileSync(join(SRC, file), 'utf8').includes('project_member_roles'));
    expect(readers.map((file) => relative('.', file))).toEqual([join('dev', 'project-roles.ts')]);
  });
});
