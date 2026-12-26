import { i18n, t } from './i18n/core.js';

/**
 * Роли участника в проекте (GitLab #397) — один перечень для сервера и экранов.
 *
 * Роль говорит, чем человек занят в проекте. Доступ и права она НЕ меняет: их
 * дают отношение к записи (ответственный, участник, наблюдатель) и роль аккаунта.
 * Порядок перечня — порядок показа. Те же ключи перечислены в CHECK миграции
 * 0331: новый ключ добавляют в обоих местах (сверяет тест dev/project-roles.test.ts).
 */
export const PROJECT_ROLES = [
  { key: 'developer', label: i18n('Разработчик') },
  { key: 'team_lead', label: i18n('Тимлид') },
  { key: 'devops', label: 'DevOps' },
  { key: 'designer', label: i18n('Дизайнер') },
  { key: 'qa', label: 'QA' },
  { key: 'product_manager', label: i18n('Менеджер продукта') },
  { key: 'cto', label: 'CTO' },
] as const;

export type ProjectRole = (typeof PROJECT_ROLES)[number]['key'];

export function isProjectRole(value: unknown): value is ProjectRole {
  return PROJECT_ROLES.some((role) => role.key === value);
}

export function projectRoleLabel(role: ProjectRole): string {
  return t(PROJECT_ROLES.find((item) => item.key === role)!.label);
}

/** Роли без повторов и в порядке перечня; незнакомые значения отбрасываются. */
export function sortProjectRoles(roles: readonly unknown[]): ProjectRole[] {
  return PROJECT_ROLES.filter((role) => roles.includes(role.key)).map((role) => role.key);
}
