// Удаление пустого проекта из раздела «Разработка» (GitLab #372).
//
// Правило владельца (12.12.2026): из ERP ничего не удаляется. Проект с
// задачами убирают в архив, удалить можно только пустой — заведённый по
// ошибке или черновик, в котором задач не было никогда.
//
// «Пустой» проверяет сервер, а не экран: задачи в Корзине тоже считаются —
// их ещё можно восстановить, и восстановленная задача осталась бы без проекта.
// Само удаление мягкое, как у любой записи: проект уходит в Корзину на 30 дней.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { deleteRecord, type Viewer } from '../records.js';

export interface ProjectDeleteCheck {
  /** Записи, отнесённые к проекту, и карточки на его досках — вместе с лежащими в Корзине. */
  tasks: number;
  /** Проекты, вложенные в этот. */
  children: number;
  /** На релизах проекта стоят задачи других проектов — сколько их, не говорим: они могут быть закрыты. */
  releaseTasks?: boolean;
}

function refuse(message: string): Error {
  return Object.assign(new Error(message), { status: 409 });
}

/** Что мешает удалить проект. Нули — проект пуст. */
export async function projectDeleteCheck(projectId: number): Promise<ProjectDeleteCheck> {
  const acc = await accountId();
  const { rows } = await pool.query<{ tasks: number; children: number; releaseTasks: boolean }>(
    `SELECT (
              SELECT count(DISTINCT x.id)::int FROM (
                SELECT r.id FROM records r WHERE r.account_id = $1 AND r.project_id = $2
                UNION
                SELECT l.record_id FROM record_locations l
                  JOIN boards b ON b.id = l.board_id AND b.account_id = $1
                 WHERE l.account_id = $1 AND b.project_id = $2
              ) x
            ) AS tasks,
            (SELECT count(*)::int FROM project_code pc
              JOIN records c ON c.id = pc.project_id AND c.deleted_at IS NULL
             WHERE pc.account_id = $1 AND pc.parent_project_id = $2) AS children,
            EXISTS (SELECT 1 FROM dev_release_tasks t JOIN dev_releases rel ON rel.id = t.release_id
                      JOIN boards b ON b.id = rel.board_id
                     WHERE t.account_id = $1 AND b.project_id = $2 AND t.removed_at IS NULL) AS "releaseTasks"`,
    [acc, projectId]);
  return { tasks: Number(rows[0]?.tasks ?? 0), children: Number(rows[0]?.children ?? 0), releaseTasks: rows[0]?.releaseTasks === true };
}

/** Текст отказа; null — удалять можно. */
export function projectDeleteProblem(check: ProjectDeleteCheck): string | null {
  if (check.tasks > 0) {
    return `В проекте есть задачи (${check.tasks}, вместе с лежащими в Корзине) — удалить его нельзя, уберите проект в архив`;
  }
  if (check.children > 0) {
    return `В проект вложены другие проекты (${check.children}) — сначала вынесите их на верхний уровень или в другой проект`;
  }
  if (check.releaseTasks) return 'В релизах проекта есть задачи других проектов — удалить его нельзя, уберите проект в архив';
  return null;
}

/**
 * Удаляет пустой проект: запись — в Корзину (право удаления и видимость
 * проверяет deleteRecord), пустые доски проекта скрываются тем же способом,
 * что и при «удалении» доски, — отметкой archived_at, без стирания строк.
 */
export async function deleteEmptyProject(projectId: number, viewer: Viewer): Promise<{ boards: number }> {
  const acc = await accountId();
  const project = await pool.query(
    `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL`, [projectId, acc]);
  if (!project.rowCount) throw Object.assign(new Error('Проект не найден'), { status: 404 });
  const problem = projectDeleteProblem(await projectDeleteCheck(projectId));
  if (problem) throw refuse(problem);
  await deleteRecord(projectId, viewer);
  const boards = await pool.query(
    `UPDATE boards SET archived_at = now() WHERE account_id = $1 AND project_id = $2 AND archived_at IS NULL`,
    [acc, projectId]);
  return { boards: boards.rowCount ?? 0 };
}
