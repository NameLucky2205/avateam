// Действия на экране «Версии всех продуктов» и «Странице версии» (GitLab #393):
//   * оценка сборки командой — при проблеме заводит задачу в «Разбор» со ссылкой на версию;
//   * комментарий в обсуждение версии;
//   * подписка сотрудника на выпуски продукта и рассылка уведомлений подписчикам.
import type { PoolClient } from 'pg';
import type { TaskSeverity } from '@avateam/shared';
import type { Role } from '../auth/sessions.js';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { runWithActorPermissions } from '../permission-context.js';
import { getFieldPermissions } from '../permissions.js';
import { createRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { projectsOfProduct } from './products.js';
import { visibleProjectsAmong, visibleProjectTitles } from './visible-projects.js';
import {
  parseVersionKey,
  safeVersionLabel,
  summarizeRatings,
  type ParsedVersionKey,
  type VersionRatingsSummary,
  type VersionRatingValue,
} from './product-versions-rules.js';
import type { VersionCommentItem, VersionRatingItem } from './product-versions-types.js';
import { t } from '@avateam/shared';

export const MAX_VERSION_COMMENT_LEN = 4000;
export const MAX_RATING_COMMENT_LEN = 2000;

export interface RateVersionInput {
  rating: VersionRatingValue;
  comment?: string | null;
  /** В какой видимый проект продукта завести задачу в «Разбор»; по умолчанию сам продукт. */
  projectId?: number | null;
}

export interface RateVersionResult {
  summary: VersionRatingsSummary;
  myRating: VersionRatingItem;
  createdTask: { id: number; key: string; title: string } | null;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Доступно сотрудникам');
}

interface VerifiedTarget {
  parsed: ParsedVersionKey;
  productTitle: string;
  versionLabel: string;
  familyIds: number[];
  visibleFamily: Set<number>;
}

/** Проверяет, что продукт и указанная версия существуют и видны смотрящему. */
async function verifyVersionTarget(acc: number, viewer: Viewer, productId: number, rawKey: string): Promise<VerifiedTarget> {
  const parsed = parseVersionKey(rawKey);
  if (!parsed) throw httpError(400, 'Некорректный идентификатор версии');

  const prodTitles = await visibleProjectTitles(viewer, [productId]);
  const productTitle = prodTitles.get(productId);
  if (!productTitle) throw httpError(404, 'Продукт не найден');

  const isRoot = (await pool.query(
    `SELECT 1 FROM project_code WHERE account_id = $1 AND project_id = $2 AND is_product_root`,
    [acc, productId],
  )).rowCount;
  if (!isRoot) throw httpError(404, 'Продукт не найден');

  const familyIds = await projectsOfProduct(productId);
  const visibleFamily = await visibleProjectsAmong(viewer, familyIds);

  if (parsed.kind === 'deploy') {
    const dep = (await pool.query<{ id: string; ref: string; sha: string }>(
      `SELECT d.id, d.ref, d.sha
         FROM git_deployments d
         JOIN project_repos pr ON pr.repo_id = d.repo_id AND pr.account_id = d.account_id
        WHERE d.account_id = $1 AND d.id = $2 AND d.status = 'success' AND pr.project_id = ANY($3::bigint[])
        LIMIT 1`,
      [acc, parsed.id, [...visibleFamily]],
    )).rows[0];
    if (!dep) throw httpError(404, 'Версия не найдена');
    return { parsed, productTitle, versionLabel: safeVersionLabel(dep.ref, dep.sha), familyIds, visibleFamily };
  }

  const rel = (await pool.query<{ id: string; version: string | null; name: string }>(
    `SELECT rel.id, rel.version, b.name
       FROM dev_releases rel
       JOIN boards b ON b.id = rel.board_id AND b.account_id = rel.account_id
      WHERE rel.account_id = $1 AND rel.id = $2 AND b.project_id = $3 AND b.archived_at IS NULL`,
    [acc, parsed.id, productId],
  )).rows[0];
  if (!rel) throw httpError(404, 'Версия не найдена');
  return { parsed, productTitle, versionLabel: (rel.version || rel.name).trim(), familyIds, visibleFamily };
}

async function readRatingSummary(acc: number, productId: number, versionKey: string): Promise<VersionRatingsSummary> {
  const { rows } = await pool.query<{ rating: VersionRatingValue }>(
    `SELECT rating FROM dev_version_ratings WHERE account_id = $1 AND product_id = $2 AND version_key = $3`,
    [acc, productId, versionKey],
  );
  return summarizeRatings(rows);
}

class RatingTaskAlreadyLinkedError extends Error {
  constructor() {
    super('RATING_TASK_ALREADY_LINKED');
  }
}

async function editableTaskData(
  viewer: Viewer,
  versionLabel: string,
  rating: 'minor' | 'major',
): Promise<Record<string, unknown>> {
  const severity: TaskSeverity = rating === 'major' ? 'P1' : 'P2';
  const priority = rating === 'major' ? 1 : 2;
  const data: Record<string, unknown> = {
    _dev: true,
    foundInRelease: versionLabel.slice(0, 120),
    severity,
    priority,
  };
  if (viewer.role !== 'member') return data;
  try {
    const perms = await getFieldPermissions('task');
    for (const key of ['severity', 'foundInRelease', 'priority'] as const) {
      const rule = perms.find((p) => p.fieldKey === key && p.role === 'member');
      if (rule && !rule.canEdit) delete data[key];
    }
  } catch {
    // Если метамодель недоступна в изолированном тесте, оставляем базовый набор полей.
  }
  return data;
}

async function isTaskVisibleToViewer(acc: number, viewer: Viewer, taskId: number): Promise<boolean> {
  const params: unknown[] = [acc, [taskId]];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, [taskId]));
  const { rows } = await pool.query<{ id: string }>(
    `SELECT r.id FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope} LIMIT 1`,
    params,
  );
  return rows.length > 0;
}

/**
 * Оценить сборку («Работает хорошо» / «Мелкие проблемы» / «Серьёзные проблемы»).
 * При оценке «проблема» создаёт задачу в «Разбор» выбранного проекта продукта со ссылкой
 * на версию (в одной транзакции с сохранением оценки).
 */
export async function saveVersionRating(
  viewer: Viewer,
  productId: number,
  rawVersionKey: string,
  input: RateVersionInput,
): Promise<RateVersionResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await verifyVersionTarget(acc, viewer, productId, rawVersionKey);
    const comment = input.comment?.trim() ? input.comment.trim().slice(0, MAX_RATING_COMMENT_LEN) : null;
    const isProblem = input.rating === 'minor' || input.rating === 'major';
    if (isProblem && !comment) {
      throw httpError(400, 'Опишите проблему — по ней автоматически заведётся задача в «Разбор»');
    }

    const targetProjectId = input.projectId ?? productId;
    if (!target.visibleFamily.has(targetProjectId)) {
      throw httpError(400, 'Выберите проект, входящий в этот продукт');
    }

    const existing = (await pool.query<{ raw_task_id: string | null; live_task_id: string | null }>(
      `SELECT vr.task_id AS raw_task_id, r.id AS live_task_id
         FROM dev_version_ratings vr
         LEFT JOIN records r ON r.id = vr.task_id AND r.account_id = vr.account_id AND r.deleted_at IS NULL
        WHERE vr.account_id = $1 AND vr.product_id = $2 AND vr.version_key = $3 AND vr.user_id = $4`,
      [acc, productId, target.parsed.key, viewer.userId],
    )).rows[0];
    let existingLiveTaskId = existing?.live_task_id ? Number(existing.live_task_id) : null;
    const deploymentId = target.parsed.kind === 'deploy' ? target.parsed.id : null;
    const releaseId = target.parsed.kind === 'release' ? target.parsed.id : null;

    let savedId = 0;
    let savedCreatedAt = new Date().toISOString();
    let savedUpdatedAt = savedCreatedAt;
    let createdTask: { id: number; key: string; title: string } | null = null;
    let linkedTaskId: number | null = existingLiveTaskId;

    const upsertSql = `INSERT INTO dev_version_ratings (
        account_id, product_id, version_key, deployment_id, release_id, user_id, rating, comment, task_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (account_id, product_id, version_key, user_id) DO UPDATE SET
        rating = EXCLUDED.rating,
        comment = EXCLUDED.comment,
        task_id = CASE
          WHEN EXCLUDED.task_id IS NOT NULL THEN EXCLUDED.task_id
          WHEN $10::boolean THEN NULL
          ELSE dev_version_ratings.task_id
        END,
        updated_at = now()
      RETURNING id, task_id, created_at, updated_at`;

    let needsUpdateOnly = !isProblem || existingLiveTaskId !== null;
    if (!needsUpdateOnly) {
      const singleLine = comment!.replace(/\s+/g, ' ');
      const title = `[${target.versionLabel}] ${singleLine}`.slice(0, 170);
      const taskData = await editableTaskData(viewer, target.versionLabel, input.rating as 'minor' | 'major');
      const lockKey = `${acc}:${productId}:${target.parsed.key}:${viewer.userId}`;
      const recordInput: CreationRecord = {
        objectTypeKey: 'task',
        projectId: targetProjectId,
        title,
        assigneeIds: [],
        data: taskData,
      };
      recordInput[finishRecordCreation] = async (client, recId) => {
        // Сериализуем двойной клик одного пользователя по одной версии: если параллельный
        // запрос уже привязал живую задачу, откатываем дубликат и обновляем оценку без него.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('dev_version_rating'), hashtext($1))`, [lockKey]);
        const current = (await client.query<{ live_task_id: string | null }>(
          `SELECT r.id AS live_task_id
             FROM dev_version_ratings vr
             LEFT JOIN records r ON r.id = vr.task_id AND r.account_id = vr.account_id AND r.deleted_at IS NULL
            WHERE vr.account_id = $1 AND vr.product_id = $2 AND vr.version_key = $3 AND vr.user_id = $4`,
          [acc, productId, target.parsed.key, viewer.userId],
        )).rows[0];
        if (current?.live_task_id) {
          existingLiveTaskId = Number(current.live_task_id);
          throw new RatingTaskAlreadyLinkedError();
        }
        await client.query(
          `INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1, $2, 'open')
           ON CONFLICT (record_id) DO NOTHING`,
          [recId, acc],
        );
        const kindText = input.rating === 'major' ? 'серьёзную проблему' : 'мелкую проблему';
        await client.query(
          `INSERT INTO record_actions (record_id, author_id, type, text, payload)
           VALUES ($1, $2, 'system', $3, $4::jsonb)`,
          [
            recId,
            viewer.userId,
            `Заведена из оценки версии ${target.versionLabel} продукта «${target.productTitle}» (${kindText}): ${comment}`,
            JSON.stringify({
              kind: 'version_feedback',
              productId,
              versionKey: target.parsed.key,
              version: target.versionLabel,
              rating: input.rating,
            }),
          ],
        );
        const up = await client.query<{ id: string; task_id: string | null; created_at?: Date; updated_at?: Date }>(upsertSql, [
          acc, productId, target.parsed.key, deploymentId, releaseId, viewer.userId, input.rating, comment, recId, false,
        ]);
        const row = up.rows[0]!;
        savedId = Number(row.id);
        linkedTaskId = row.task_id ? Number(row.task_id) : recId;
        if (row.created_at) savedCreatedAt = new Date(row.created_at).toISOString();
        if (row.updated_at) savedUpdatedAt = new Date(row.updated_at).toISOString();
      };
      try {
        const task = await createRecord(recordInput, viewer.userId);
        const recId = Number(task.id);
        const keys = await projectKeysOfRecords([recId], acc);
        createdTask = { id: recId, key: taskKeyFormatter(keys)(recId), title };
      } catch (err) {
        if (err instanceof RatingTaskAlreadyLinkedError) {
          needsUpdateOnly = true;
        } else {
          throw err;
        }
      }
    }

    if (needsUpdateOnly) {
      // Если старая привязанная задача удалена в Корзину, очищаем мёртвую ссылку (clearDeadTask = true).
      const clearDeadTask = existing?.raw_task_id != null && existingLiveTaskId === null;
      const up = await pool.query<{ id: string; task_id: string | null; created_at?: Date; updated_at?: Date }>(upsertSql, [
        acc, productId, target.parsed.key, deploymentId, releaseId, viewer.userId, input.rating, comment, existingLiveTaskId, clearDeadTask,
      ]);
      const row = up.rows[0]!;
      savedId = Number(row.id);
      linkedTaskId = clearDeadTask ? null : (row.task_id ? Number(row.task_id) : null);
      if (row.created_at) savedCreatedAt = new Date(row.created_at).toISOString();
      if (row.updated_at) savedUpdatedAt = new Date(row.updated_at).toISOString();
    }

    const [summary, userRow] = await Promise.all([
      readRatingSummary(acc, productId, target.parsed.key),
      pool.query<{ name: string; kind: string }>(
        `SELECT ${displayNameSql('u')} AS name, u.kind FROM users u WHERE u.id = $1 AND u.account_id = $2`,
        [viewer.userId, acc],
      ),
    ]);
    let exposedTaskId: number | null = linkedTaskId;
    let taskKey: string | null = createdTask?.key ?? null;
    if (!createdTask && exposedTaskId != null) {
      const visible = await isTaskVisibleToViewer(acc, viewer, exposedTaskId);
      if (!visible) {
        exposedTaskId = null;
        taskKey = null;
      } else {
        const keys = await projectKeysOfRecords([exposedTaskId], acc);
        taskKey = taskKeyFormatter(keys)(exposedTaskId);
      }
    }
    const myRating: VersionRatingItem = {
      id: savedId,
      userId: viewer.userId,
      userName: userRow.rows[0]?.name || 'Сотрудник',
      isAgent: userRow.rows[0]?.kind === 'agent',
      rating: input.rating,
      comment,
      createdAt: savedCreatedAt,
      updatedAt: savedUpdatedAt,
      taskId: exposedTaskId,
      taskKey,
    };
    return { summary, myRating, createdTask };
  });
}

/** Добавить комментарий в обсуждение конкретной версии. */
export async function addVersionComment(
  viewer: Viewer,
  productId: number,
  rawVersionKey: string,
  rawBody: string,
): Promise<VersionCommentItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const target = await verifyVersionTarget(acc, viewer, productId, rawVersionKey);
    const body = rawBody.trim();
    if (!body) throw httpError(400, 'Напишите текст комментария');
    if (body.length > MAX_VERSION_COMMENT_LEN) {
      throw httpError(400, t('Комментарий не должен превышать {v0} символов', { v0: MAX_VERSION_COMMENT_LEN }));
    }
    const { rows } = await pool.query<{ id: string; created_at: Date }>(
      `INSERT INTO dev_version_comments (account_id, product_id, version_key, author_id, body)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, created_at`,
      [acc, productId, target.parsed.key, viewer.userId, body],
    );
    const userRow = (await pool.query<{ name: string }>(
      `SELECT ${displayNameSql('u')} AS name FROM users u WHERE u.id = $1 AND u.account_id = $2`,
      [viewer.userId, acc],
    )).rows[0];
    return {
      id: Number(rows[0]!.id),
      authorId: viewer.userId,
      authorName: userRow?.name || 'Сотрудник',
      body,
      createdAt: new Date(rows[0]!.created_at).toISOString(),
    };
  });
}

/** Включить или отключить подписку сотрудника на выпуски видимых продуктов. */
export async function setProductSubscriptions(
  viewer: Viewer,
  productIds: readonly number[],
  subscribed: boolean,
): Promise<{ subscribedProductIds: number[] }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const uniqueIds = [...new Set(productIds)];
    if (!uniqueIds.length) throw httpError(400, 'Укажите хотя бы один продукт');
    const visible = await visibleProjectsAmong(viewer, uniqueIds);
    const allowedIds = uniqueIds.filter((id) => visible.has(id));
    if (!allowedIds.length) throw httpError(404, 'Продукт не найден');

    const { rows: roots } = await pool.query<{ project_id: string }>(
      `SELECT project_id FROM project_code
        WHERE account_id = $1 AND project_id = ANY($2::bigint[]) AND is_product_root`,
      [acc, allowedIds],
    );
    const validProductIds = roots.map((r) => Number(r.project_id));
    if (!validProductIds.length) throw httpError(404, 'Продукт не найден');

    if (subscribed) {
      await pool.query(
        `INSERT INTO dev_product_subscriptions (account_id, product_id, user_id)
         SELECT $1, pid, $2 FROM unnest($3::bigint[]) AS pid
         ON CONFLICT (account_id, product_id, user_id) DO NOTHING`,
        [acc, viewer.userId, validProductIds],
      );
    } else {
      await pool.query(
        `DELETE FROM dev_product_subscriptions
          WHERE account_id = $1 AND user_id = $2 AND product_id = ANY($3::bigint[])`,
        [acc, viewer.userId, validProductIds],
      );
    }

    const { rows: active } = await pool.query<{ product_id: string }>(
      `SELECT s.product_id
         FROM dev_product_subscriptions s
         JOIN records r ON r.id = s.product_id AND r.account_id = s.account_id AND r.deleted_at IS NULL
        WHERE s.account_id = $1 AND s.user_id = $2`,
      [acc, viewer.userId],
    );
    const activeIds = active.map((r) => Number(r.product_id));
    const visibleActive = activeIds.length ? await visibleProjectsAmong(viewer, activeIds) : new Set<number>();
    return { subscribedProductIds: activeIds.filter((id) => visibleActive.has(id)) };
  });
}

/**
 * Уведомить подписчиков продукта о новой выкладке или закрытом релизе.
 * Если заданы sourceProjectIds (проекты репозитория выкладки), уведомление получают
 * только те подписчики, кто видит хотя бы один из этих проектов (защита от утечки
 * закрытых подпроектов продукта).
 */
export async function notifyProductSubscribers(
  acc: number,
  productId: number,
  text: string,
  excludeUserId: number | null = null,
  client?: PoolClient,
  sourceProjectIds?: readonly number[],
): Promise<void> {
  const db: Db = client ?? pool;
  const { rows } = await db.query<{ user_id: string; role?: Role; is_staff?: boolean }>(
    `SELECT s.user_id, u.role, u.is_staff
       FROM dev_product_subscriptions s
       JOIN users u ON u.id = s.user_id AND u.account_id = s.account_id AND u.status = 'active' AND u.is_staff
      WHERE s.account_id = $1 AND s.product_id = $2`,
    [acc, productId],
  );
  const candidates = rows
    .map((r) => ({ userId: Number(r.user_id), role: (r.role ?? 'member') as Role, isStaff: r.is_staff ?? true }))
    .filter((u) => u.userId !== excludeUserId);
  if (!candidates.length) return;

  let recipients: number[];
  if (sourceProjectIds && sourceProjectIds.length > 0) {
    recipients = [];
    for (const u of candidates) {
      const visible = await visibleProjectsAmong(u, sourceProjectIds);
      if (visible.size > 0) recipients.push(u.userId);
    }
  } else {
    recipients = candidates.map((u) => u.userId);
  }
  if (!recipients.length) return;
  await notifyMany(acc, recipients, 'product_release', text, productId, client);
}
