/**
 * Прогресс проекта по его задачам: сколько закрыто из всех.
 *
 * Было (GitLab #29, жучок №154): в карточке проекта «Прогресс, % —» у всех
 * 449 проектов — поле метамодели, которое никто не заполнял руками, а сервер
 * не считал. Задачи у проектов при этом есть, и «Структура» их уже показывает.
 *
 * Стало: прогресс считается на лету, как срок оплаты счёта, — не хранится и
 * сразу отражает закрытие задачи. Задача проекта — та же, что в аналитике
 * проектов (dev/project-analytics.ts): собственный проект записи, иначе проект
 * её доски (главное размещение важнее). «Закрыта» — record-open.ts.
 * С 21.10.2026 (решение владельца) это единственный прогресс проекта: ручное
 * поле «Прогресс, %» выведено из употребления (options.retired, миграция 0212)
 * — не показывается и не принимает ввод; старые значения в data остаются.
 */
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { RECORD_OPEN_SQL } from './record-open.js';
import { recordReadScopeSql, type Viewer } from './records.js';

// Одна принадлежность и для карточки проекта, и для квартальных целей.
export const TASK_PROJECT_SQL = `COALESCE(r.project_id, (
  SELECT b.project_id FROM record_locations l JOIN boards b ON b.id=l.board_id
   WHERE l.record_id=r.id AND b.project_id IS NOT NULL
   ORDER BY l.is_primary DESC, l.board_id LIMIT 1))`;

export interface ProjectTaskProgress {
  total: number;
  closed: number;
  /** Доля закрытых, целые проценты; null — задач нет, делить не на что. */
  percent: number | null;
}

/** Закрыто из всего → целые проценты; без задач — null, а не 0 % (consistency.md). */
export function progressPercent(closed: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((Math.min(closed, total) / total) * 100);
}

/**
 * Прогресс видимого зрителю проекта; null — записи нет, это не проект или
 * зрителю она не видна. Считаем только задачи, которые зритель видит: иначе
 * число выдавало бы существование чужих приватных задач.
 */
export async function projectTaskProgress(projectId: number, viewer: Viewer): Promise<ProjectTaskProgress | null> {
  const acc = await accountId();
  const headParams: unknown[] = [projectId, acc];
  const headScope = recordReadScopeSql(viewer, headParams);
  const head = (await pool.query(
    `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL ${headScope}`,
    headParams,
  )).rowCount;
  if (!head) return null;

  const params: unknown[] = [acc, projectId];
  const scope = recordReadScopeSql(viewer, params);
  // Кандидаты — объединением двух выборок по индексам (как «Структура»,
  // contacts.ts), затем та же принадлежность, что у аналитики проектов.
  const row = (await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE NOT ${RECORD_OPEN_SQL})::int AS closed
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL
        AND r.id IN (
          SELECT p.id FROM records p WHERE p.project_id = $2 AND p.account_id = $1
          UNION
          SELECT l.record_id FROM record_locations l JOIN boards b ON b.id = l.board_id WHERE b.project_id = $2)
        AND ${TASK_PROJECT_SQL} = $2
        ${scope}`,
    params,
  )).rows[0] as { total: number; closed: number } | undefined;
  const total = Number(row?.total ?? 0);
  const closed = Number(row?.closed ?? 0);
  return { total, closed, percent: progressPercent(closed, total) };
}
