// Запись значимых событий в ленту истории проекта (dev_project_history, GitLab #345).
//
// Модуль намеренно не импортирует records.ts или boards.ts, чтобы mutations.ts,
// assignees.ts и boards.ts могли вызывать его внутри своих транзакций без циклов.

import type { RecordUpdate } from '@avateam/shared';
import type { Db } from '../db.js';
import { displayNameSql } from '../user-name.js';

export const PROJECT_HISTORY_KINDS = [
  'due_shift',
  'start_shift',
  'owner_change',
  'milestone_shift',
  'scope_change',
  'update',
  'snapshot',
] as const;

export type ProjectHistoryKind = (typeof PROJECT_HISTORY_KINDS)[number];

export interface ProjectHistoryWriteInput {
  accountId: number;
  projectId: number;
  actorId: number | null;
  kind: ProjectHistoryKind;
  payload: Record<string, unknown>;
}

/**
 * Записать событие в dev_project_history, только если projectId — существующая
 * запись типа 'project' в этом аккаунте. Безопасно вызывать при смене project_id
 * задачи, даже если старая ссылка вела на удалённую или не-проектную запись.
 */
export async function recordProjectHistoryEvent(
  db: Db,
  input: ProjectHistoryWriteInput,
): Promise<void> {
  await db.query(
    `INSERT INTO dev_project_history (account_id, project_id, actor_id, kind, payload)
     SELECT $1, $2, $3, $4, $5::jsonb
      WHERE EXISTS (
        SELECT 1
          FROM records r
          JOIN object_types ot ON ot.id = r.object_type_id
         WHERE r.id = $2 AND r.account_id = $1 AND ot.key = 'project'
      )`,
    [
      input.accountId,
      input.projectId,
      input.actorId,
      input.kind,
      JSON.stringify(input.payload),
    ],
  );
}

/** Имя пользователя аккаунта для записи в payload owner_change; null — не найден. */
export async function lookupProjectUserDisplayName(
  db: Db,
  accountId: number,
  userId: number | null,
): Promise<string | null> {
  if (userId == null || !Number.isInteger(userId) || userId <= 0) return null;
  const row = (await db.query<{ name: string }>(
    `SELECT ${displayNameSql('u')} AS name
       FROM users u
      WHERE u.id = $1 AND u.account_id = $2`,
    [userId, accountId],
  )).rows[0];
  return row?.name ?? null;
}

function toIsoString(v: unknown): string | null {
  return v ? new Date(String(v)).toISOString() : null;
}

function toPositiveId(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Записать изменения сроков/владельца проекта или состава задач в dev_project_history
 * из транзакции updateRecord. Не делает лишних SQL-запросов для обычных записей.
 */
export async function logProjectMutationChanges(
  c: Db,
  opts: {
    accountId: number;
    recordId: number;
    actorId: number | null;
    objectTypeKey: string;
    oldTitle: string | null;
    oldDueAt: unknown;
    oldStartAt: unknown;
    oldProjectId: unknown;
    oldAuthorId: unknown;
    oldData: Record<string, unknown>;
    patch: RecordUpdate;
    userPatchData?: Record<string, unknown>;
  },
): Promise<void> {
  const {
    accountId: acc, recordId: id, actorId, objectTypeKey,
    oldTitle, oldDueAt, oldStartAt, oldProjectId, oldAuthorId,
    oldData, patch, userPatchData,
  } = opts;

  if (objectTypeKey === 'project') {
    const oldDueIso = toIsoString(oldDueAt);
    const newDueIso = patch.dueAt !== undefined ? toIsoString(patch.dueAt) : oldDueIso;
    if (patch.dueAt !== undefined && oldDueIso !== newDueIso) {
      await recordProjectHistoryEvent(c, {
        accountId: acc, projectId: id, actorId, kind: 'due_shift',
        payload: { before: oldDueIso, after: newDueIso },
      });
    } else if (
      patch.dueAt === undefined
      && userPatchData
      && 'end' in userPatchData
      && String(oldData.end ?? '') !== String(userPatchData.end ?? '')
    ) {
      await recordProjectHistoryEvent(c, {
        accountId: acc, projectId: id, actorId, kind: 'due_shift',
        payload: {
          before: oldData.end != null ? String(oldData.end) : null,
          after: userPatchData.end != null ? String(userPatchData.end) : null,
        },
      });
    }

    const oldStartIso = toIsoString(oldStartAt);
    const newStartIso = patch.startAt !== undefined ? toIsoString(patch.startAt) : oldStartIso;
    if (patch.startAt !== undefined && oldStartIso !== newStartIso) {
      await recordProjectHistoryEvent(c, {
        accountId: acc, projectId: id, actorId, kind: 'start_shift',
        payload: { before: oldStartIso, after: newStartIso },
      });
    } else if (
      patch.startAt === undefined
      && userPatchData
      && 'start' in userPatchData
      && String(oldData.start ?? '') !== String(userPatchData.start ?? '')
    ) {
      await recordProjectHistoryEvent(c, {
        accountId: acc, projectId: id, actorId, kind: 'start_shift',
        payload: {
          before: oldData.start != null ? String(oldData.start) : null,
          after: userPatchData.start != null ? String(userPatchData.start) : null,
        },
      });
    }

    if (patch.authorId !== undefined) {
      const beforeId = toPositiveId(oldAuthorId);
      const afterId = toPositiveId(patch.authorId);
      if (beforeId !== afterId) {
        const [beforeName, afterName] = await Promise.all([
          lookupProjectUserDisplayName(c, acc, beforeId),
          lookupProjectUserDisplayName(c, acc, afterId),
        ]);
        await recordProjectHistoryEvent(c, {
          accountId: acc, projectId: id, actorId, kind: 'owner_change',
          payload: { beforeId, beforeName, afterId, afterName, field: 'authorId' },
        });
      }
    } else if (userPatchData && ('owner_id' in userPatchData || 'responsible_id' in userPatchData)) {
      const ownerField = 'owner_id' in userPatchData ? 'owner_id' : 'responsible_id';
      const beforeId = toPositiveId(oldData[ownerField]);
      const afterId = toPositiveId(userPatchData[ownerField]);
      if (beforeId !== afterId) {
        const [beforeName, afterName] = await Promise.all([
          lookupProjectUserDisplayName(c, acc, beforeId),
          lookupProjectUserDisplayName(c, acc, afterId),
        ]);
        await recordProjectHistoryEvent(c, {
          accountId: acc, projectId: id, actorId, kind: 'owner_change',
          payload: { beforeId, beforeName, afterId, afterName, field: ownerField },
        });
      }
    }
    return;
  }

  if (objectTypeKey === 'task' && patch.projectId !== undefined) {
    const oldProj = oldProjectId == null ? null : Number(oldProjectId);
    const newProj = patch.projectId == null ? null : Number(patch.projectId);
    if (oldProj !== newProj) {
      const taskTitle = String(patch.title !== undefined ? patch.title : (oldTitle ?? ''));
      if (oldProj != null) {
        await recordProjectHistoryEvent(c, {
          accountId: acc, projectId: oldProj, actorId, kind: 'scope_change',
          payload: { action: 'removed', recordId: id, title: taskTitle },
        });
      }
      if (newProj != null) {
        await recordProjectHistoryEvent(c, {
          accountId: acc, projectId: newProj, actorId, kind: 'scope_change',
          payload: { action: 'added', recordId: id, title: taskTitle },
        });
      }
    }
  }
}
