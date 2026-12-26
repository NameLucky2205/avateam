// Адресные уведомления раздела «Разработка» (GitLab #431):
//   • task_returned   — задачу вернули с проверки или из закрытых (с причиной #404);
//   • blocker_resolved — блокер снят (уже живёт в ./blocker-notify.ts, не дублируем);
//   • decision_needed — задача переведена «На проверку» и ждёт решения постановщика;
//   • pipeline_failed — упала сборка GitLab по привязанной открытой задаче;
//   • release_at_risk — открытый релиз просрочен или прогноз p85 позже срока.
//
// Принцип: одно событие → одно уведомление, каналы через существующие notification_prefs.
import { formatReturnReason, type TaskReturnReason } from '@avateam/shared';
import { pool } from '../db.js';
import { log } from '../logger.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { runWithPermissionRole } from '../permission-context.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, type Viewer } from '../records/scope.js';
import { escapeLike } from '../sql-like.js';
import { readReleases } from './product-releases.js';
import { forecastReleases } from './release-forecast.js';

const lg = log('dev-notify');

export function formatTaskReturnedMessage(
  title: string,
  targetName: string,
  reason?: TaskReturnReason | null,
  note?: string | null,
): string {
  const cleanTitle = title.trim() || 'Задача';
  const suffix = reason ? ` — ${formatReturnReason(reason, note)}` : '';
  return `Вернули в работу: «${cleanTitle}» → ${targetName}${suffix}`;
}

export function formatDecisionNeededMessage(title: string): string {
  const cleanTitle = title.trim() || 'Задача';
  return `Ждёт вашей проверки и решения: «${cleanTitle}»`;
}

export function formatPipelineFailedMessage(pipelineId: number, ref: string, taskTitle: string): string {
  const cleanTitle = taskTitle.trim() || 'Задача';
  const branch = ref.trim() ? ` (${ref.trim()})` : '';
  return `Упала сборка #${pipelineId} по задаче «${cleanTitle}»${branch}`;
}

export function formatReleaseAtRiskMessage(
  releaseName: string,
  endsOn: string,
  reason: 'overdue' | 'forecast_late',
  forecastDate?: string | null,
): string {
  const clean = releaseName.trim() || 'Релиз';
  if (reason === 'overdue') {
    return `Релиз «${clean}» под угрозой: срок ${endsOn} прошёл, остались открытые задачи`;
  }
  return `Релиз «${clean}» под угрозой: прогноз ${forecastDate ?? 'позже срока'} позже срока ${endsOn}`;
}

export interface ReleaseRiskInput {
  endsOn: string | null;
  remainingTasks: number;
  p85: string | null;
  today: string;
}

/** Оценить, находится ли открытый релиз под угрозой срыва срока. */
export function evaluateReleaseRisk(input: ReleaseRiskInput): { atRisk: boolean; reason: 'overdue' | 'forecast_late' | null } {
  if (!input.endsOn || input.remainingTasks <= 0) return { atRisk: false, reason: null };
  if (input.endsOn < input.today) return { atRisk: true, reason: 'overdue' };
  if (input.p85 && input.p85 > input.endsOn) return { atRisk: true, reason: 'forecast_late' };
  return { atRisk: false, reason: null };
}

export interface FailedPipelineInput {
  repoId: number;
  pipelineId: number;
  ref: string;
  sha: string;
  mrIid: number | null;
}

/**
 * Уведомить исполнителей открытых задач, к которым привязан упавший пайплайн.
 * Вызывается только при реальном переходе пайплайна в статус failed (одно событие — одно уведомление).
 * Ошибки перехватываются и не ломают приём вебхука GitLab.
 */
export async function notifyPipelineFailed(input: FailedPipelineInput): Promise<number> {
  try {
    const acc = await accountId();
    const sha = input.sha.toLowerCase();
    const { rows } = await pool.query<{
      recordId: number | string;
      title: string;
      assigneeIds: Array<number | string> | null;
    }>(
      `SELECT r.id AS "recordId",
              r.title,
              COALESCE(
                ARRAY(
                  SELECT DISTINCT ra.user_id
                    FROM record_assignees ra
                   WHERE ra.record_id = r.id AND ra.role = 'assignee'
                ),
                ARRAY[]::bigint[]
              ) AS "assigneeIds"
         FROM records r
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.account_id = $1
          AND r.deleted_at IS NULL
          AND ${RECORD_OPEN_SQL}
          AND EXISTS (
            SELECT 1 FROM git_links l
             WHERE l.account_id = $1 AND l.record_id = r.id AND l.repo_id = $2
               AND (
                 (l.kind = 'commit' AND left($3, length(l.ref)) = l.ref)
                 OR (l.kind = 'mr' AND (($4::int IS NOT NULL AND l.ref = $4::text) OR l.head_sha = $3))
                 OR (l.kind = 'branch' AND $5 <> '' AND l.ref = $5)
               )
          )
        ORDER BY r.id`,
      [acc, input.repoId, sha, input.mrIid, input.ref],
    );
    if (!rows.length) return 0;

    const allUserIds = [...new Set(rows.flatMap((r) => (r.assigneeIds ?? []).map(Number)).filter((n) => n > 0))];
    if (!allUserIds.length) return 0;

    const users = (await pool.query<Viewer>(
      `SELECT id AS "userId", role, is_staff AS "isStaff"
         FROM users
        WHERE account_id = $1 AND id = ANY($2::bigint[]) AND status = 'active'`,
      [acc, allUserIds],
    )).rows;

    const recordIds = rows.map((r) => Number(r.recordId));
    const visibleByUser = new Map<number, Set<number>>();
    for (const viewer of users) {
      try {
        await runWithPermissionRole(viewer.userId, async () => {
          const params: unknown[] = [acc, recordIds];
          const scope = recordReadScopeSql(viewer, params);
          const vis = await pool.query<{ id: number | string }>(
            `SELECT r.id FROM records r
              WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
            params,
          );
          visibleByUser.set(viewer.userId, new Set(vis.rows.map((v) => Number(v.id))));
        });
      } catch (err) {
        if ((err as { status?: number } | null)?.status !== 403) throw err;
      }
    }

    let notified = 0;
    for (const row of rows) {
      const recordId = Number(row.recordId);
      const recipients = [...new Set((row.assigneeIds ?? []).map(Number))]
        .filter((uid) => visibleByUser.get(uid)?.has(recordId));
      if (!recipients.length) continue;
      const text = formatPipelineFailedMessage(input.pipelineId, input.ref, row.title);
      await notifyMany(acc, recipients, 'pipeline_failed', text, recordId);
      notified += 1;
    }
    return notified;
  } catch (err) {
    lg.warn({ err, pipelineId: input.pipelineId }, 'pipeline_failed notify skipped');
    return 0;
  }
}

/**
 * Проверить открытые релизы аккаунта и уведомить ответственных продуктов о риске срыва срока.
 * Дедупликация: не чаще 1 уведомления на (user, product, release) за 24 часа.
 * Прогноз считается под правами каждого получателя (правило product-releases.ts).
 */
export async function sweepReleasesAtRiskForAccount(acc: number, now: Date = new Date()): Promise<number> {
  const today = now.toISOString().slice(0, 10);
  const { rows: owners } = await pool.query<{
    productId: number | string;
    userId: number | string;
    role: Viewer['role'];
    isStaff: boolean;
  }>(
    `SELECT DISTINCT b.project_id AS "productId", u.id AS "userId", u.role, u.is_staff AS "isStaff"
       FROM dev_releases rel
       JOIN boards b ON b.id = rel.board_id AND b.archived_at IS NULL AND b.closed_at IS NULL
            AND b.ends_on IS NOT NULL AND b.project_id IS NOT NULL
       JOIN record_assignees ra ON ra.record_id = b.project_id AND ra.role = 'assignee'
       JOIN users u ON u.id = ra.user_id AND u.account_id = $1 AND u.status = 'active'
            AND u.is_staff = true AND u.kind = 'staff'
      WHERE rel.account_id = $1`,
    [acc],
  );
  if (!owners.length) return 0;

  const productsByUser = new Map<number, { viewer: Viewer; productIds: Set<number> }>();
  for (const row of owners) {
    const uid = Number(row.userId);
    const pid = Number(row.productId);
    const entry = productsByUser.get(uid) ?? {
      viewer: { userId: uid, role: row.role, isStaff: row.isStaff },
      productIds: new Set<number>(),
    };
    entry.productIds.add(pid);
    productsByUser.set(uid, entry);
  }

  let sent = 0;
  for (const { viewer, productIds } of productsByUser.values()) {
    try {
      const releases = await readReleases(viewer, { productIds: [...productIds] }, { openOnly: true });
      const withDue = releases.filter((r) => r.endsOn && r.total > r.closed);
      if (!withDue.length) continue;
      const forecasts = await forecastReleases(viewer, withDue, now);
      for (const rel of withDue) {
        const fc = forecasts.get(rel.id);
        const risk = evaluateReleaseRisk({
          endsOn: rel.endsOn,
          remainingTasks: rel.total - rel.closed,
          p85: fc?.p85 ?? null,
          today,
        });
        if (!risk.atRisk || !risk.reason || !rel.endsOn) continue;
        const releaseLabel = (rel.version ? `${rel.name} (${rel.version})` : rel.name).trim() || 'Релиз';
        const text = formatReleaseAtRiskMessage(releaseLabel, rel.endsOn, risk.reason, fc?.p85 ?? null);
        // Не повторяем то же предупреждение по тому же релизу в течение 24 часов.
        const existing = await pool.query(
          `SELECT 1 FROM notifications
            WHERE account_id = $1 AND user_id = $2 AND type = 'release_at_risk'
              AND record_id = $3 AND text LIKE $4 ESCAPE '\\'
              AND created_at > now() - interval '24 hours'
            LIMIT 1`,
          [acc, viewer.userId, rel.productId, `Релиз «${escapeLike(releaseLabel)}»%`],
        );
        if (existing.rowCount) continue;
        await notifyMany(acc, [viewer.userId], 'release_at_risk', text, rel.productId);
        sent += 1;
      }
    } catch (err) {
      lg.warn({ err, userId: viewer.userId, acc }, 'release_at_risk check failed for user');
    }
  }
  return sent;
}
