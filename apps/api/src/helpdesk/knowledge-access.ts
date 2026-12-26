import { z } from 'zod';
import { changeAccountSetting } from '../account-settings-audit.js';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { isManagerRole } from '../record-rights.js';
import type { Viewer } from '../records.js';
import { boundedArray } from '../security/bounded-array.js';

const ACCESS_KEY = 'helpdesk.knowledge.access';

export const knowledgeAccessSchema = z.object({
  teamIds: boundedArray(z.number().int().positive().safe(), 100),
});

interface KnowledgeAccess {
  canRead: boolean;
  canManage: boolean;
  teamIds: number[];
}

export function canManageHelpdeskKnowledge(viewer: Viewer): boolean {
  return viewer.isStaff && isManagerRole(viewer.role);
}

/** Одна проверка членства для статей и прямых ссылок на файлы. Параметры — плейсхолдеры SQL. */
export function helpdeskTeamAccessSql(accountParam: string, userParam: string): string {
  return `EXISTS (
    SELECT 1 FROM team_members m JOIN teams t ON t.id = m.team_id
    JOIN account_settings s ON s.account_id = t.account_id AND s.key = '${ACCESS_KEY}'
    WHERE t.account_id = ${accountParam} AND m.user_id = ${userParam}
      AND s.value->'teamIds' @> jsonb_build_array(m.team_id)
  )`;
}

export async function canReadHelpdeskKnowledge(viewer: Viewer, acc: number, db: Db = pool): Promise<boolean> {
  if (!viewer.isStaff) return false;
  if (canManageHelpdeskKnowledge(viewer)) return true;
  const { rows } = await db.query<{ allowed: boolean }>(
    `SELECT ${helpdeskTeamAccessSql('$1', '$2')} AS allowed`, [acc, viewer.userId]
  );
  return rows[0]?.allowed === true;
}

export function assertHelpdeskKnowledgeManager(viewer: Viewer): void {
  if (!canManageHelpdeskKnowledge(viewer)) {
    throw Object.assign(new Error('Управлять базой знаний может администратор'), { status: 403 });
  }
}

export async function getHelpdeskKnowledgeAccess(viewer: Viewer): Promise<KnowledgeAccess> {
  if (!viewer.isStaff) return { canRead: false, canManage: false, teamIds: [] };
  const acc = await accountId();
  if (!canManageHelpdeskKnowledge(viewer)) {
    return { canRead: await canReadHelpdeskKnowledge(viewer, acc), canManage: false, teamIds: [] };
  }
  const { rows } = await pool.query<{ id: number }>(
    `SELECT t.id FROM teams t
      JOIN account_settings s ON s.account_id = t.account_id AND s.key = $2
      WHERE t.account_id = $1 AND s.value->'teamIds' @> jsonb_build_array(t.id)
      ORDER BY t.id`, [acc, ACCESS_KEY]
  );
  return { canRead: true, canManage: true, teamIds: rows.map(({ id }) => id) };
}

export async function setHelpdeskKnowledgeAccess(viewer: Viewer, input: number[]): Promise<KnowledgeAccess> {
  assertHelpdeskKnowledgeManager(viewer);
  const acc = await accountId();
  const teamIds = [...new Set(input)].sort((a, b) => a - b);
  await changeAccountSetting(acc, ACCESS_KEY, async (_previous, db) => {
    const { rowCount } = await db.query(
      'SELECT id FROM teams WHERE account_id = $1 AND id = ANY($2::bigint[]) FOR KEY SHARE', [acc, teamIds]
    );
    if (rowCount !== teamIds.length) {
      throw Object.assign(new Error('Команда не найдена — обновите список'), { status: 400 });
    }
    return { teamIds };
  });
  return { canRead: true, canManage: true, teamIds };
}
