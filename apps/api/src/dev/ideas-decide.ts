// Принятие решения по замыслу (GitLab #399, Figma 461:5596):
//   * accepted  — атомарно создаёт эпик (задачу) в проекте, при выбранном релизе
//                 этого проекта/продукта добавляет её в релиз, и переводит замысел в «Решено делать»;
//   * postponed — откладывает с обязательной причиной (если ещё не создан живой эпик);
//   * rejected  — закрывает как «Не делаем» с обязательной причиной (если ещё не создан живой эпик).
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { assertMayChangeTask, createRecord, type Viewer } from '../records.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { httpError } from './intake-common.js';
import { productsOfProjects } from './products.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectsAmong } from './visible-projects.js';
import type { IdeaStatus } from './ideas-rules.js';

export interface DecideIdeaInput {
  decision: 'accepted' | 'postponed' | 'rejected';
  reason?: string | null;
  releaseBoardId?: number | null;
  optionId?: number | null;
}

export interface IdeaTarget {
  id: number;
  projectId: number;
  projectName: string;
  title: string;
  problem: string;
  status: IdeaStatus;
  epicRecordId: number | null;
}

class IdeaAlreadyHasEpicError extends Error {
  constructor() {
    super('IDEA_ALREADY_HAS_EPIC');
  }
}

class IdeaReleaseClosedError extends Error {
  constructor() {
    super('IDEA_RELEASE_CLOSED');
  }
}

export async function runDecideDevIdea(
  ideaId: number,
  input: DecideIdeaInput,
  viewer: Viewer,
  readTarget: (acc: number, viewer: Viewer, ideaId: number) => Promise<IdeaTarget>,
): Promise<{ status: IdeaStatus; epic: { id: number; key: string; title: string } | null }> {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await readTarget(acc, viewer, ideaId);
    await assertMayChangeTask(target.projectId, viewer.userId);
    const reason = input.reason?.trim() ? input.reason.trim().slice(0, 2000) : null;
    const lockKey = `${acc}:${ideaId}`;

    if (input.decision === 'postponed' || input.decision === 'rejected') {
      if (!reason) {
        throw httpError(400, 'Укажите причину решения — чтобы команда помнила, почему к этому не вернулись');
      }
      await tx(async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('dev_idea_decide'), hashtext($1))`, [lockKey]);
        const current = (await client.query<{ live_epic_id: string | null }>(
          `SELECT r.id AS live_epic_id
             FROM dev_ideas i
             LEFT JOIN records r ON r.id = i.epic_record_id AND r.account_id = i.account_id AND r.deleted_at IS NULL
            WHERE i.account_id = $1 AND i.id = $2`,
          [acc, ideaId],
        )).rows[0];
        if (current?.live_epic_id) {
          throw httpError(409, 'По этому замыслу уже создан эпик — отложить или отклонить его нельзя');
        }
        await client.query(
          `UPDATE dev_ideas
              SET status = $3, decision_reason = $4, decided_by = $5, decided_at = now(), updated_at = now()
            WHERE account_id = $1 AND id = $2`,
          [acc, ideaId, input.decision, reason, viewer.userId],
        );
      });
      return { status: input.decision, epic: null };
    }

    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания эпика');
    }

    let chosenOptionTitle: string | null = null;
    if (input.optionId != null) {
      const opt = (await pool.query<{ label: string; title: string }>(
        `SELECT label, title FROM dev_idea_options WHERE account_id = $1 AND idea_id = $2 AND id = $3`,
        [acc, ideaId, input.optionId],
      )).rows[0];
      if (!opt) throw httpError(400, 'Выбранный вариант не принадлежит этому замыслу');
      chosenOptionTitle = `${opt.label} · ${opt.title}`;
    }

    let validatedReleaseBoardId: number | null = null;
    if (input.releaseBoardId != null) {
      const prodMap = await productsOfProjects([target.projectId]);
      const productId = prodMap.get(target.projectId) ?? target.projectId;
      const allowedProjects = new Set([target.projectId, productId]);

      const boardRow = (await pool.query<{ id: string; project_id: string | null }>(
        `SELECT b.id, b.project_id
           FROM boards b
           LEFT JOIN dev_releases dr ON dr.board_id = b.id AND dr.account_id = b.account_id
          WHERE b.account_id = $1
            AND b.id = $2
            AND b.archived_at IS NULL
            AND b.closed_at IS NULL
            AND b.project_id IS NOT NULL
            AND (dr.id IS NOT NULL OR b.kind = 'milestones')`,
        [acc, input.releaseBoardId],
      )).rows[0];
      if (!boardRow || !boardRow.project_id) throw httpError(404, 'Выбранный релиз не найден');
      const bProj = Number(boardRow.project_id);
      if (!allowedProjects.has(bProj)) {
        throw httpError(400, 'Релиз не относится к этому проекту или его продукту');
      }
      const vis = await visibleProjectsAmong(viewer, [bProj]);
      if (!vis.has(bProj)) throw httpError(404, 'Выбранный релиз не найден');
      validatedReleaseBoardId = Number(boardRow.id);
    }

    const epicTitle = target.title.slice(0, 200);
    const recordInput: CreationRecord = {
      objectTypeKey: 'task',
      projectId: target.projectId,
      title: epicTitle,
      assigneeIds: [],
      data: {
        _dev: true,
        _ideaId: ideaId,
        ...(chosenOptionTitle ? { _ideaOption: chosenOptionTitle } : {}),
      },
    };
    recordInput[finishRecordCreation] = async (client, recId) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('dev_idea_decide'), hashtext($1))`, [lockKey]);
      const current = (await client.query<{ live_epic_id: string | null }>(
        `SELECT r.id AS live_epic_id
           FROM dev_ideas i
           LEFT JOIN records r ON r.id = i.epic_record_id AND r.account_id = i.account_id AND r.deleted_at IS NULL
          WHERE i.account_id = $1 AND i.id = $2`,
        [acc, ideaId],
      )).rows[0];
      if (current?.live_epic_id) {
        throw new IdeaAlreadyHasEpicError();
      }

      let lockedRelease: { boardId: number; releaseId: number | null; columnId: number | null } | null = null;
      if (validatedReleaseBoardId != null) {
        const lockedRow = (await client.query<{ id: string; release_id: string | null; col_id: string | null }>(
          `SELECT b.id, dr.id AS release_id,
                  (SELECT bc.id FROM board_columns bc WHERE bc.board_id = b.id ORDER BY bc.position ASC, bc.id ASC LIMIT 1) AS col_id
             FROM boards b
             LEFT JOIN dev_releases dr ON dr.board_id = b.id AND dr.account_id = b.account_id
            WHERE b.account_id = $1 AND b.id = $2 AND b.archived_at IS NULL AND b.closed_at IS NULL
            FOR SHARE OF b`,
          [acc, validatedReleaseBoardId],
        )).rows[0];
        if (!lockedRow) throw new IdeaReleaseClosedError();
        lockedRelease = {
          boardId: Number(lockedRow.id),
          releaseId: lockedRow.release_id ? Number(lockedRow.release_id) : null,
          columnId: lockedRow.col_id ? Number(lockedRow.col_id) : null,
        };
      }

      const actionParts = [`Создан из замысла «${target.title}»`];
      if (chosenOptionTitle) actionParts.push(`вариант: ${chosenOptionTitle}`);
      if (reason) actionParts.push(reason);
      await client.query(
        `INSERT INTO record_actions (record_id, author_id, type, text, payload)
         VALUES ($1, $2, 'system', $3, $4::jsonb)`,
        [
          recId,
          viewer.userId,
          actionParts.join(' · '),
          JSON.stringify({ kind: 'idea_accepted', ideaId, optionTitle: chosenOptionTitle }),
        ],
      );
      if (lockedRelease?.releaseId != null) {
        await client.query(
          `INSERT INTO dev_release_tasks (account_id, release_id, record_id, added_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT DO NOTHING`,
          [acc, lockedRelease.releaseId, recId, viewer.userId],
        );
      } else if (lockedRelease?.columnId != null) {
        await client.query(
          `INSERT INTO record_locations (account_id, record_id, board_id, column_id, sort_rank, is_primary)
           VALUES ($1, $2, $3, $4, 1, true)
           ON CONFLICT DO NOTHING`,
          [acc, recId, lockedRelease.boardId, lockedRelease.columnId],
        );
      }
      await client.query(
        `UPDATE dev_ideas
            SET status = 'accepted',
                decision_reason = $3,
                release_board_id = $4,
                epic_record_id = $5,
                decided_by = $6,
                decided_at = now(),
                updated_at = now()
          WHERE account_id = $1 AND id = $2`,
        [acc, ideaId, reason, lockedRelease?.boardId ?? null, recId, viewer.userId],
      );
    };

    try {
      const task = await createRecord(recordInput, viewer.userId);
      const recId = Number(task.id);
      const keys = await projectKeysOfRecords([recId], acc);
      return {
        status: 'accepted',
        epic: { id: recId, key: taskKeyFormatter(keys)(recId), title: epicTitle },
      };
    } catch (err) {
      if (err instanceof IdeaAlreadyHasEpicError) {
        throw httpError(409, 'По этому замыслу уже создан эпик');
      }
      if (err instanceof IdeaReleaseClosedError) {
        throw httpError(409, 'Выбранный релиз уже закрыт или удалён');
      }
      throw err;
    }
  });
}
