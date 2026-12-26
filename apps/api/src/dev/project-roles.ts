// Роли участников проекта (GitLab #397, миграция 0331): разработчик, тимлид, DevOps…
//
// Главное правило: роль — подпись о том, чем человек занят в проекте, и НЕ
// право. Доступ по-прежнему дают record_assignees, видимость проекта и роль
// аккаунта; проверки прав таблицу project_member_roles не читают, и читать её
// оттуда нельзя (сторожит dev/project-roles.test.ts).
//
// Роль живёт только вместе с участием: снятого с проекта человека здесь нет,
// хотя строки его ролей остаются и вернутся вместе с ним.
import { isProjectRole, projectRoleLabel, sortProjectRoles, type ProjectRole, t } from '@avateam/shared';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import type { AssigneeRole } from '../record-roles.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { readScopeOf, type ReadScope } from './project-access.js';

export interface ProjectMember {
  userId: number;
  name: string;
  isAgent: boolean;
  blocked: boolean;
  /** Отношение к записи проекта — от него зависит доступ. */
  membership: AssigneeRole[];
  /** Роли в проекте — на доступ не влияют. Пусто — не назначены. */
  roles: ProjectRole[];
}

export interface MyProjectRoles {
  projectId: number;
  projectName: string;
  roles: ProjectRole[];
}

/** Роли из запроса: незнакомая роль — отказ, а не тихая потеря. */
export function normalizeRolesInput(raw: unknown): ProjectRole[] {
  const roles = (raw as { roles?: unknown } | null)?.roles;
  if (!Array.isArray(roles)) throw Object.assign(new Error('Передайте список ролей'), { status: 400 });
  const unknown = roles.find((role) => !isProjectRole(role));
  if (unknown !== undefined) throw Object.assign(new Error(t('Неизвестная роль: {v0}', { v0: String(unknown).slice(0, 40) })), { status: 400 });
  return sortProjectRoles(roles);
}

/** Участники проекта по порядку назначения. Доступ к проекту проверяет маршрут. */
export async function projectMembers(projectId: number): Promise<ProjectMember[]> {
  const { rows } = await pool.query<{
    userId: string | number; name: string; isAgent: boolean; blocked: boolean; membership: AssigneeRole[]; roles: string[];
  }>(
    `SELECT u.id AS "userId", ${displayNameSql('u')} AS name, (u.kind = 'agent') AS "isAgent", (u.status = 'blocked') AS blocked,
            array_agg(ra.role::text ORDER BY ra.assigned_seq) AS membership,
            ARRAY(SELECT pr.role FROM project_member_roles pr
                   WHERE pr.project_id = $2 AND pr.user_id = u.id AND pr.account_id = $1) AS roles
       FROM record_assignees ra JOIN users u ON u.id = ra.user_id AND u.account_id = $1
      WHERE ra.record_id = $2
      GROUP BY u.id ORDER BY min(ra.assigned_seq)`,
    [await accountId(), projectId]);
  return rows.map((row) => ({ ...row, userId: Number(row.userId), roles: sortProjectRoles(row.roles) }));
}

/** Роли людей в проектах, которые смотрящий видит. Снятый с проекта роли не имеет. */
export async function rolesOfPeople(acc: number, viewer: Viewer, visibility: ReadScope): Promise<Map<number, ProjectRole[]>> {
  const params: unknown[] = [acc];
  const readScope = recordReadScopeSql(viewer, params, visibility);
  const { rows } = await pool.query<{ userId: string; roles: string[] }>(
    `SELECT pr.user_id AS "userId", array_agg(DISTINCT pr.role) AS roles
       FROM project_member_roles pr JOIN records r ON r.id = pr.project_id AND r.account_id = $1 AND r.deleted_at IS NULL
      WHERE pr.account_id = $1
        AND EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = pr.project_id AND ra.user_id = pr.user_id)
        ${readScope}
      GROUP BY pr.user_id`, params);
  return new Map(rows.map((r) => [Number(r.userId), sortProjectRoles(r.roles)]));
}

/**
 * Задать роли участника целиком; пустой список — снять все. Право менять
 * проект проверяет маршрут. Правка попадает в ленту записи проекта.
 */
export async function saveMemberRoles(projectId: number, userId: number, raw: unknown, actorId: number | null): Promise<ProjectMember[]> {
  const roles = normalizeRolesInput(raw);
  const acc = await accountId();
  await tx(async (client) => {
    // Блокируем запись проекта: две правки ролей одного человека идут по очереди.
    const project = await client.query(
      `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL
        FOR UPDATE OF r`, [projectId, acc]);
    if (!project.rowCount) throw Object.assign(new Error('Проект не найден'), { status: 404 });
    const member = (await client.query<{ name: string }>(
      `SELECT ${displayNameSql('u')} AS name FROM users u
        WHERE u.id = $2 AND u.account_id = $3
          AND EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = $1 AND ra.user_id = u.id)`,
      [projectId, userId, acc])).rows[0];
    if (!member) {
      throw Object.assign(new Error('Этого человека нет в команде проекта — сначала добавьте его'), { status: 409 });
    }
    const before = sortProjectRoles((await client.query<{ role: string }>(
      'SELECT role FROM project_member_roles WHERE project_id = $1 AND user_id = $2 AND account_id = $3', [projectId, userId, acc],
    )).rows.map((row) => row.role));
    if (before.join() === roles.join()) return;
    await client.query(
      'DELETE FROM project_member_roles WHERE project_id = $1 AND user_id = $2 AND account_id = $3 AND NOT (role = ANY($4::text[]))',
      [projectId, userId, acc, roles]);
    await client.query(
      `INSERT INTO project_member_roles (project_id, user_id, role, account_id, created_by)
       SELECT $1, $2, role, $3, $5 FROM unnest($4::text[]) AS role ON CONFLICT DO NOTHING`,
      [projectId, userId, acc, roles, actorId]);
    await client.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', $3, $4::jsonb)`,
      [projectId, actorId,
        `Роли в проекте, ${member.name}: ${roles.length ? roles.map(projectRoleLabel).join(', ') : 'сняты'}`,
        JSON.stringify({ kind: 'project_roles', userId, before, after: roles })]);
  });
  return projectMembers(projectId);
}

/**
 * Роли смотрящего во всех его проектах: только видимые ему проекты, где он
 * участник и где роль назначена. Экран «Моя работа» передаёт готовую видимость
 * (ownReadScope), чтобы не разворачивать все записи всех проектов участника.
 */
export async function myProjectRoles(viewer: Viewer, visibility?: ReadScope): Promise<MyProjectRoles[]> {
  const params: unknown[] = [await accountId(), viewer.userId];
  const scope = recordReadScopeSql(viewer, params, visibility ?? await readScopeOf(viewer));
  const { rows } = await pool.query<{ projectId: string | number; projectName: string | null; roles: string[] }>(
    `SELECT r.id AS "projectId", r.title AS "projectName", array_agg(pr.role) AS roles
       FROM project_member_roles pr JOIN records r ON r.id = pr.project_id AND r.account_id = $1
      WHERE pr.account_id = $1 AND pr.user_id = $2 AND r.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM record_assignees mine WHERE mine.record_id = r.id AND mine.user_id = $2)
        ${scope}
      GROUP BY r.id, r.title ORDER BY r.title, r.id`, params);
  return rows.map((row) => ({ projectId: Number(row.projectId), projectName: row.projectName ?? '', roles: sortProjectRoles(row.roles) }));
}
