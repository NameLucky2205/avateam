// Числа на вкладках проекта (GitLab #402): сколько ждёт разбора, сколько в
// бэклоге, какой спринт идёт, сколько релизов открыто. Условия — те же, что у самих
// экранов, иначе вкладка и экран назовут разное. Отдельным запросом: открытие
// экрана чисел не ждёт.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { assertBacklogAccess, countTabs } from './backlog.js';
import { releaseChoices } from './product-releases.js';
import { readScopeOf } from './project-access.js';

export interface NavCounts {
  intake: number;
  backlog: number;
  releases: number;
  /** Имя идущего спринта; null — спринта нет или их несколько. */
  sprint: string | null;
}

export async function readNavCounts(projectId: number, viewer: Viewer): Promise<NavCounts> {
  await assertBacklogAccess(projectId, viewer);
  const acc = await accountId();
  const visibility = await readScopeOf(viewer);
  const [{ intake, backlog }, releases, sprints] = await Promise.all([
    countTabs(acc, projectId, viewer, visibility),
    releaseChoices(viewer, projectId),
    activeSprintNames(acc, projectId),
  ]);
  return { intake, backlog, releases: releases.length, sprint: sprints.length === 1 ? sprints[0]! : null };
}

/** Двух имён достаточно, чтобы понять: спринтов несколько. */
async function activeSprintNames(acc: number, projectId: number): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `SELECT sp.name FROM dev_board_sprints sp JOIN boards b ON b.id = sp.board_id
      WHERE sp.account_id = $1 AND b.project_id = $2 AND sp.state = 'active' AND b.archived_at IS NULL AND b.closed_at IS NULL
     UNION ALL
     SELECT b.name FROM boards b
      WHERE b.account_id = $1 AND b.project_id = $2 AND b.kind = 'sprint' AND b.archived_at IS NULL AND b.closed_at IS NULL
        AND (b.starts_on IS NULL OR b.starts_on <= CURRENT_DATE)
      LIMIT 2`, [acc, projectId]);
  return rows.map((r) => r.name);
}
