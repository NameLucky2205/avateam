import type { Db } from '../db.js';

/**
 * Имя доски в проекте — одно (GitLab #146).
 *
 * Было: createBoard и updateBoard принимали любое имя, и в списке «Разработки»
 * копились одинаковые «Разработка», «Тестовая доска», «Менеджмент» — какую из
 * них открывать, было не понять. Стало: среди рабочих досок того же проекта
 * (для досок без проекта — среди досок без проекта) имя не повторяется, без
 * учёта регистра и пробелов по краям. Закрытые и архивные не мешают: они в
 * «Архиве», а следующему спринту естественно взять имя прошлого.
 */
export async function assertBoardNameFree(
  db: Db, accountId: number, projectId: number | null, name: string, exceptBoardId: number | null = null,
): Promise<void> {
  const taken = (await db.query(
    `SELECT 1 FROM boards
      WHERE account_id = $1 AND project_id IS NOT DISTINCT FROM $2::bigint
        AND lower(btrim(name)) = lower(btrim($3::text))
        AND archived_at IS NULL AND closed_at IS NULL
        AND id IS DISTINCT FROM $4::bigint
      LIMIT 1`,
    [accountId, projectId, name, exceptBoardId]
  )).rows.length > 0;
  if (taken) {
    throw Object.assign(new Error(projectId == null
      ? `Доска «${name.trim()}» без проекта уже есть — назовите новую иначе`
      : `В проекте уже есть доска «${name.trim()}» — назовите новую иначе`), { status: 409 });
  }
}

/** Переименование или перенос доски: имя — среди досок проекта, куда она попадёт. */
export async function assertBoardRenameFree(
  db: Db, accountId: number, boardId: number, patch: { name?: string; projectId?: number | null },
): Promise<void> {
  if (patch.name === undefined && patch.projectId === undefined) return;
  const cur = (await db.query(
    'SELECT name, project_id AS "projectId" FROM boards WHERE account_id = $1 AND id = $2', [accountId, boardId]
  )).rows[0] as { name: string; projectId: number | null } | undefined;
  if (!cur) return; // доски нет — ответит сам UPDATE (404)
  const projectId = patch.projectId !== undefined ? patch.projectId : cur.projectId == null ? null : Number(cur.projectId);
  await assertBoardNameFree(db, accountId, projectId, patch.name ?? cur.name, boardId);
}
