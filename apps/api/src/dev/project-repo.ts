// К какому проекту ERP привязан репозиторий (вкладка «Код», project_repos). Без зависимостей от синхронизации: его зовёт вебхук.
import { pool } from '../db.js';

/** Достаточно запроса: в тестах подставляется заглушка. */
type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

/** Проект, к которому привязан репозиторий. Привязан к нескольким — не угадываем: null. */
export async function projectForRepo(acc: number, repoPath: string | null | undefined, db: Db = pool): Promise<number | null> {
  const path = String(repoPath ?? '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!path) return null;
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT pr.project_id AS "projectId"
         FROM project_repos pr
         JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = pr.account_id
         JOIN records r ON r.id = pr.project_id AND r.account_id = pr.account_id AND r.deleted_at IS NULL
        WHERE pr.account_id = $1 AND lower(g.project_path) = $2
        LIMIT 2`,
      [acc, path],
    );
    return rows?.length === 1 ? Number(rows[0]!.projectId) : null;
  } catch (e) {
    // База без таблицы привязок (выкладка не дошла) — работаем как раньше, без проекта.
    const code = (e as { code?: string })?.code;
    if (code === '42P01' || code === '42703') return null;
    throw e;
  }
}

/**
 * Задача GitLab уже была в ERP до привязки репозитория — проекта у неё нет. При следующем событии
 * из GitLab отдаём её проекту репозитория. Чужой проект не перебиваем; доску не трогаем — задача
 * остаётся во «Входящих», в бэклог её переводит человек.
 */
export async function adoptRecordIntoProject(acc: number, recordId: number, projectId: number, db: Db = pool): Promise<boolean> {
  try {
    const { rows } = await db.query(
      `UPDATE records SET project_id = $3
        WHERE id = $2 AND account_id = $1 AND deleted_at IS NULL AND project_id IS NULL AND id <> $3
        RETURNING id`,
      [acc, recordId, projectId],
    );
    return (rows?.length ?? 0) > 0;
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === '42P01' || code === '42703') return false;
    throw e;
  }
}
