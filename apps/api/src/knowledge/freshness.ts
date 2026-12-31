// База знаний · этап 5 (GitLab #309): владение статьями, проверка актуальности,
// фоновые напоминания владельцам и панель «Здоровье базы».
import { t } from '@avateam/shared';
import { pool, runWithAccount, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { canReadHelpdeskKnowledge, helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import { log } from '../logger.js';
import { notifyMany } from '../notifications.js';
import { isManagerRole } from '../record-rights.js';
import type { Viewer } from '../records.js';
import type { Scheduler } from '../runtime/scheduler.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from '../dev/intake-common.js';
import { assertProjectAccess } from '../dev/project-access.js';
import { visibleProjectTitles } from '../dev/visible-projects.js';
import {
  assertWikiEditable,
  assertWikiReadable,
  assertWikiStaff,
  editGrantWikiIdsSql,
  wikiVisibleSql,
} from '../dev/wiki-access.js';
import { canEditWiki, type WikiSpace } from '../dev/wiki-rights.js';

const lg = log('kb-freshness');

export const KB_FRESHNESS_STATUSES = ['unverified', 'verified', 'review_due', 'stale'] as const;
export type KbFreshnessStatus = (typeof KB_FRESHNESS_STATUSES)[number];

export const DEFAULT_REVIEW_INTERVAL_DAYS = 90;
export const MIN_REVIEW_INTERVAL_DAYS = 7;
export const MAX_REVIEW_INTERVAL_DAYS = 730;
/** Через сколько дней после просрочки `review_due` статья переходит в `stale`. */
export const STALE_GRACE_DAYS = 30;
const DAY_MS = 86_400_000;
export const MAX_BULK_ASSIGN_PAGES = 500;
export const KB_FRESHNESS_INTERVAL_MS = 6 * 60 * 60_000;

export interface KbPageFreshnessInfo {
  pageId: number;
  ownerId: number | null;
  ownerName: string | null;
  freshnessStatus: KbFreshnessStatus;
  verifiedAt: string | null;
  reviewDueAt: string | null;
  reviewIntervalDays: number | null;
  viewCount: number;
  lastViewedAt: string | null;
}

export interface UpdatePageOwnershipInput {
  ownerId?: number | null;
  reviewIntervalDays?: number | null;
  reviewDueAt?: string | null;
  freshnessStatus?: KbFreshnessStatus;
}

export interface VerifyPageInput {
  reviewIntervalDays?: number;
  resolveOutdatedFeedback?: boolean;
}

export interface BulkAssignOwnerInput {
  pageIds: number[];
  ownerId: number;
  reviewIntervalDays?: number | null;
}

export interface BulkAssignOwnerResult {
  updatedCount: number;
  pageIds: number[];
  ownerId: number;
  ownerName: string;
}

export interface KbHealthPageItem {
  id: number;
  title: string;
  space: WikiSpace;
  projectId: number | null;
  projectName: string | null;
  ownerId: number | null;
  ownerName: string | null;
  freshnessStatus: KbFreshnessStatus;
  verifiedAt: string | null;
  reviewDueAt: string | null;
  reviewIntervalDays: number | null;
  viewCount: number;
  lastViewedAt: string | null;
  updatedAt: string;
  openOutdatedCount: number;
  lastOutdatedComment: string | null;
  canEdit: boolean;
}

export interface KbHealthReport {
  totals: {
    totalPages: number;
    verifiedPages: number;
    overdueCount: number;
    ownerlessCount: number;
    zeroViewsCount: number;
    orphansCount: number;
    openOutdatedFeedbackCount: number;
  };
  overdue: KbHealthPageItem[];
  ownerless: KbHealthPageItem[];
  zeroViews: KbHealthPageItem[];
  orphans: KbHealthPageItem[];
  openOutdatedFeedback: KbHealthPageItem[];
  canBulkAssign: boolean;
}

export interface KbFreshnessTickResult {
  accountsChecked: number;
  markedReviewDue: number;
  markedStale: number;
  remindersSent: number;
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function deriveFreshnessStatus(
  verifiedAt: Date | string | null,
  reviewDueAt: Date | null,
  nowMs: number,
): KbFreshnessStatus {
  const baseStatus: KbFreshnessStatus = verifiedAt != null ? 'verified' : 'unverified';
  if (reviewDueAt == null) return baseStatus;
  const dueMs = reviewDueAt.getTime();
  if (dueMs > nowMs) return baseStatus;
  if (dueMs <= nowMs - STALE_GRACE_DAYS * DAY_MS) return 'stale';
  return 'review_due';
}

async function assertStaffUserInAccount(
  acc: number,
  userId: number,
  db: Db = pool,
): Promise<{ id: number; name: string }> {
  const row = (await db.query<{ id: number | string; name: string }>(
    `SELECT u.id, ${displayNameSql('u')} AS name
       FROM users u
      WHERE u.account_id = $1 AND u.id = $2 AND u.status = 'active' AND u.is_staff = true`,
    [acc, userId],
  )).rows[0];
  if (!row) {
    throw httpError(400, t('Владельцем статьи можно назначить только активного сотрудника аккаунта'));
  }
  return { id: Number(row.id), name: row.name };
}

async function readPageFreshness(acc: number, pageId: number, db: Db = pool): Promise<KbPageFreshnessInfo> {
  const row = (await db.query<{
    pageId: number | string;
    ownerId: number | string | null;
    ownerName: string | null;
    freshnessStatus: KbFreshnessStatus;
    verifiedAt: Date | string | null;
    reviewDueAt: Date | string | null;
    reviewIntervalDays: number | string | null;
    viewCount: number | string;
    lastViewedAt: Date | string | null;
  }>(
    `SELECT p.id AS "pageId",
            p.owner_id AS "ownerId",
            ${displayNameSql('ou')} AS "ownerName",
            p.freshness_status AS "freshnessStatus",
            p.verified_at AS "verifiedAt",
            p.review_due_at AS "reviewDueAt",
            p.review_interval_days AS "reviewIntervalDays",
            p.view_count AS "viewCount",
            p.last_viewed_at AS "lastViewedAt"
       FROM dev_wiki_pages p
       LEFT JOIN users ou ON ou.id = p.owner_id
      WHERE p.account_id = $1 AND p.id = $2`,
    [acc, pageId],
  )).rows[0];
  if (!row) throw httpError(404, t('Страница не найдена'));
  return {
    pageId: Number(row.pageId),
    ownerId: row.ownerId == null ? null : Number(row.ownerId),
    ownerName: row.ownerId == null ? null : (row.ownerName ?? null),
    freshnessStatus: row.freshnessStatus,
    verifiedAt: toIsoOrNull(row.verifiedAt),
    reviewDueAt: toIsoOrNull(row.reviewDueAt),
    reviewIntervalDays: row.reviewIntervalDays == null ? null : Number(row.reviewIntervalDays),
    viewCount: Number(row.viewCount ?? 0),
    lastViewedAt: toIsoOrNull(row.lastViewedAt),
  };
}

/**
 * Назначить/сменить владельца статьи и расписание пересмотра (`PATCH /api/kb/pages/:id/ownership`).
 */
export async function updatePageOwnership(
  pageId: number,
  input: UpdatePageOwnershipInput,
  viewer: Viewer,
): Promise<KbPageFreshnessInfo> {
  assertWikiStaff(viewer);
  await assertWikiEditable(pageId, viewer);
  const acc = await accountId();

  return tx(async (client) => {
    const current = (await client.query<{
      verifiedAt: Date | string | null;
      reviewDueAt: Date | string | null;
      reviewIntervalDays: number | string | null;
      freshnessStatus?: KbFreshnessStatus;
    }>(
      `SELECT verified_at AS "verifiedAt",
              review_due_at AS "reviewDueAt",
              review_interval_days AS "reviewIntervalDays",
              freshness_status AS "freshnessStatus"
         FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR UPDATE`,
      [pageId, acc],
    )).rows[0];
    if (!current) throw httpError(404, t('Страница не найдена'));

    if (input.ownerId != null) {
      await assertStaffUserInAccount(acc, input.ownerId, client);
    }

    const currentInterval = current.reviewIntervalDays == null ? null : Number(current.reviewIntervalDays);
    const currentDue = current.reviewDueAt != null ? new Date(current.reviewDueAt) : null;
    const currentStatus: KbFreshnessStatus = current.freshnessStatus
      ?? (current.verifiedAt != null ? 'verified' : 'unverified');

    const sets: string[] = [];
    const params: unknown[] = [pageId, acc];
    let dueUpdated = false;
    let nextDueAt: Date | null = currentDue;

    if (input.ownerId !== undefined) {
      params.push(input.ownerId);
      sets.push(`owner_id = $${params.length}::bigint`);
    }
    if (input.reviewIntervalDays !== undefined) {
      params.push(input.reviewIntervalDays);
      sets.push(`review_interval_days = $${params.length}::integer`);
    }
    if (input.reviewDueAt !== undefined) {
      nextDueAt = input.reviewDueAt == null ? null : new Date(input.reviewDueAt);
      params.push(nextDueAt);
      sets.push(`review_due_at = $${params.length}::timestamptz`);
      dueUpdated = true;
    } else if (input.reviewIntervalDays !== undefined) {
      if (input.reviewIntervalDays === null) {
        // #594: выбор «Без срока пересмотра» сбрасывает плановую дату проверки.
        nextDueAt = null;
        params.push(null);
        sets.push(`review_due_at = $${params.length}::timestamptz`);
        dueUpdated = true;
      } else if (input.reviewIntervalDays !== currentInterval || currentDue === null) {
        // #595: пересчитываем срок только при фактической смене периода (или если срока ещё не было),
        // чтобы смена владельца непроверенной статьи не отодвигала дедлайн от текущей даты.
        const base = current.verifiedAt != null
          ? new Date(current.verifiedAt)
          : (currentDue != null && currentInterval != null
            ? new Date(currentDue.getTime() - currentInterval * DAY_MS)
            : new Date());
        nextDueAt = new Date(base.getTime() + input.reviewIntervalDays * DAY_MS);
        params.push(nextDueAt);
        sets.push(`review_due_at = $${params.length}::timestamptz`);
        dueUpdated = true;
      }
    }
    if (input.freshnessStatus !== undefined) {
      params.push(input.freshnessStatus);
      sets.push(`freshness_status = $${params.length}`);
      if (input.freshnessStatus === 'verified') {
        sets.push('verified_at = COALESCE(verified_at, now())');
        sets.push('freshness_reminded_at = NULL');
      }
    } else if (dueUpdated) {
      // #594 & #596: при изменении или сбросе срока пересчитываем статус актуальности
      // и сбрасываем отметку напоминания, если статья перестала быть просроченной.
      const derived = deriveFreshnessStatus(current.verifiedAt, nextDueAt, Date.now());
      if (derived !== currentStatus) {
        params.push(derived);
        sets.push(`freshness_status = $${params.length}`);
      }
      if (
        derived === 'verified'
        || derived === 'unverified'
        || (currentStatus === 'stale' && derived === 'review_due')
      ) {
        sets.push('freshness_reminded_at = NULL');
      }
    }

    if (sets.length === 0) {
      throw httpError(400, t('Нечего менять'));
    }

    await client.query(
      `UPDATE dev_wiki_pages SET ${sets.join(', ')} WHERE id = $1 AND account_id = $2`,
      params,
    );

    return readPageFreshness(acc, pageId, client);
  });
}

/**
 * Подтвердить актуальность статьи (`POST /api/kb/pages/:id/verify`).
 *
 * Ставит `freshness_status = 'verified'`, `verified_at = now()`, пересчитывает
 * следующий срок `review_due_at`, сбрасывает `freshness_reminded_at` и при
 * отсутствии владельца назначает подтвердившего сотрудника владельцем.
 */
export async function verifyPageFreshness(
  pageId: number,
  input: VerifyPageInput,
  viewer: Viewer,
): Promise<KbPageFreshnessInfo> {
  assertWikiStaff(viewer);
  const facts = await assertWikiReadable(pageId, viewer);
  if (!canEditWiki(viewer, facts)) {
    throw httpError(403, t('Подтвердить актуальность статьи может её владелец, автор или администратор'));
  }
  const acc = await accountId();

  return tx(async (client) => {
    const row = (await client.query<{
      reviewIntervalDays: number | null;
      ownerId: number | string | null;
    }>(
      `SELECT review_interval_days AS "reviewIntervalDays", owner_id AS "ownerId"
         FROM dev_wiki_pages
        WHERE id = $1 AND account_id = $2
        FOR UPDATE`,
      [pageId, acc],
    )).rows[0];
    if (!row) throw httpError(404, t('Страница не найдена'));

    const intervalDays = input.reviewIntervalDays ?? row.reviewIntervalDays ?? DEFAULT_REVIEW_INTERVAL_DAYS;
    const ownerId = row.ownerId == null ? viewer.userId : Number(row.ownerId);

    await client.query(
      `UPDATE dev_wiki_pages
          SET freshness_status = 'verified',
              verified_at = now(),
              review_interval_days = $3,
              review_due_at = now() + make_interval(days => $3::int),
              freshness_reminded_at = NULL,
              owner_id = $4
        WHERE id = $1 AND account_id = $2`,
      [pageId, acc, intervalDays, ownerId],
    );

    if (input.resolveOutdatedFeedback === true) {
      await client.query(
        `UPDATE kb_article_feedback
            SET status = 'resolved', resolved_by = $3, resolved_at = now()
          WHERE account_id = $1 AND page_id = $2 AND kind = 'outdated' AND status = 'open'`,
        [acc, pageId, viewer.userId],
      );
    }

    return readPageFreshness(acc, pageId, client);
  });
}

/**
 * Массовое назначение владельца для бесхозных статей (`POST /api/kb/pages/bulk-assign-owner`).
 *
 * Доступно владельцу/администратору. Учитывает `wikiVisibleSql` (включая
 * приватные проекты), поэтому чужой приватный проект изменить нельзя.
 */
export async function bulkAssignPageOwner(
  input: BulkAssignOwnerInput,
  viewer: Viewer,
): Promise<BulkAssignOwnerResult> {
  assertWikiStaff(viewer);
  if (!isManagerRole(viewer.role)) {
    throw httpError(403, t('Массовое назначение владельцев статей доступно только администратору'));
  }
  const uniqueIds = [...new Set(input.pageIds)];
  if (!uniqueIds.length) {
    throw httpError(400, t('Выберите хотя бы одну страницу'));
  }
  const acc = await accountId();

  return tx(async (client) => {
    const owner = await assertStaffUserInAccount(acc, input.ownerId, client);
    const interval = input.reviewIntervalDays ?? null;
    const intervalSql = interval != null
      ? `, review_interval_days = $4::int, review_due_at = COALESCE(review_due_at, now() + make_interval(days => $4::int))`
      : '';
    const params: unknown[] = interval != null ? [acc, uniqueIds, owner.id, interval] : [acc, uniqueIds, owner.id];

    const { rows } = await client.query<{ id: number | string }>(
      `UPDATE dev_wiki_pages
          SET owner_id = $3${intervalSql}
        WHERE account_id = $1
          AND id = ANY($2::bigint[])
          AND archived_at IS NULL
          AND ${wikiVisibleSql('id', '$1', viewer)}
        RETURNING id`,
      params,
    );

    const updatedIds = rows.map((r) => Number(r.id));
    return {
      updatedCount: updatedIds.length,
      pageIds: updatedIds,
      ownerId: owner.id,
      ownerName: owner.name,
    };
  });
}

function normalizeRecipientRole(role: string | null | undefined): Viewer['role'] {
  if (role === 'owner' || role === 'admin') return role;
  return 'member';
}

/**
 * Возвращает подмножество `pageIds`, к которым у активного сотрудника `candidate`
 * сохранился доступ на чтение (admin_only, списки доступа, приватные проекты и
 * команды базы знаний поддержки).
 */
async function readablePageIdsForRecipient(
  acc: number,
  pageIds: readonly number[],
  candidate: Pick<Viewer, 'userId' | 'role'>,
  db: Db,
): Promise<Set<number>> {
  const uniqueIds = [...new Set(pageIds)];
  if (!uniqueIds.length) return new Set();
  const manager = isManagerRole(candidate.role);
  const spaceCheck = manager
    ? `p.space IN ('wiki', 'helpdesk')`
    : `(p.space = 'wiki' OR (p.space = 'helpdesk' AND ${helpdeskTeamAccessSql('$1', '$3::bigint')}))`;
  const params: unknown[] = manager ? [acc, uniqueIds] : [acc, uniqueIds, candidate.userId];
  const { rows } = await db.query<{ id: number | string }>(
    `SELECT p.id
       FROM dev_wiki_pages p
      WHERE p.account_id = $1
        AND p.id = ANY($2::bigint[])
        AND p.archived_at IS NULL
        AND ${spaceCheck}
        AND ${wikiVisibleSql('p.id', '$1', candidate)}`,
    params,
  );
  return new Set(rows.map((r) => Number(r.id)));
}

/**
 * Обработать просроченные проверки актуальности в одном аккаунте:
 *  - переводит статьи `review_due_at <= now()` в `review_due` (или `stale` после STALE_GRACE_DAYS);
 *  - отправляет уведомление владельцу (`owner_id`, либо `created_by` если владелец не задан)
 *    без повторов на каждом тике.
 */
export async function sweepKbFreshnessForAccount(
  acc: number,
): Promise<{ markedReviewDue: number; markedStale: number; remindersSent: number }> {
  return tx(async (client) => {
    // #596: если срок пересмотра уже перенесён в будущее, выводим статью из просроченного статуса.
    await client.query(
      `UPDATE dev_wiki_pages
          SET freshness_status = CASE WHEN verified_at IS NOT NULL THEN 'verified' ELSE 'unverified' END,
              freshness_reminded_at = NULL
        WHERE account_id = $1
          AND archived_at IS NULL
          AND is_template = false
          AND kind = 'page'
          AND review_due_at IS NOT NULL
          AND review_due_at > now()
          AND freshness_status IN ('review_due', 'stale')`,
      [acc],
    );

    const dueRes = await client.query<{ id: number | string }>(
      `UPDATE dev_wiki_pages
          SET freshness_status = 'review_due'
        WHERE account_id = $1
          AND archived_at IS NULL
          AND is_template = false
          AND kind = 'page'
          AND review_due_at IS NOT NULL
          AND review_due_at <= now()
          AND review_due_at > now() - make_interval(days => $2::int)
          AND freshness_status IN ('verified', 'unverified')
        RETURNING id`,
      [acc, STALE_GRACE_DAYS],
    );

    const staleRes = await client.query<{ id: number | string }>(
      `UPDATE dev_wiki_pages
          SET freshness_status = 'stale'
        WHERE account_id = $1
          AND archived_at IS NULL
          AND is_template = false
          AND kind = 'page'
          AND review_due_at IS NOT NULL
          AND review_due_at <= now() - make_interval(days => $2::int)
          AND freshness_status <> 'stale'
        RETURNING id`,
      [acc, STALE_GRACE_DAYS],
    );

    const toNotify = (await client.query<{
      id: number | string;
      title: string;
      freshnessStatus: 'review_due' | 'stale';
      recipientId: number | string | null;
      recipientRole: string | null;
    }>(
      `SELECT p.id, p.title, p.freshness_status AS "freshnessStatus",
              COALESCE(ou.id, cu.id) AS "recipientId",
              CASE WHEN ou.id IS NOT NULL THEN ou.role ELSE cu.role END AS "recipientRole"
         FROM dev_wiki_pages p
         LEFT JOIN users ou
           ON ou.id = p.owner_id
          AND ou.account_id = p.account_id
          AND ou.status = 'active'
          AND ou.is_staff = true
         LEFT JOIN users cu
           ON cu.id = p.created_by
          AND cu.account_id = p.account_id
          AND cu.status = 'active'
          AND cu.is_staff = true
        WHERE p.account_id = $1
          AND p.archived_at IS NULL
          AND p.is_template = false
          AND p.kind = 'page'
          AND p.freshness_status IN ('review_due', 'stale')
          AND (p.review_due_at IS NULL OR p.review_due_at <= now())
          AND COALESCE(ou.id, cu.id) IS NOT NULL
          AND (
            p.freshness_reminded_at IS NULL
            OR (
              p.freshness_status = 'stale'
              AND p.review_due_at IS NOT NULL
              AND p.freshness_reminded_at < p.review_due_at + make_interval(days => $2::int)
            )
          )
        ORDER BY p.review_due_at ASC NULLS LAST, p.id ASC
        LIMIT 200
        FOR UPDATE OF p SKIP LOCKED`,
      [acc, STALE_GRACE_DAYS],
    )).rows;

    const pagesByRecipient = new Map<number, { role: Viewer['role']; pageIds: number[] }>();
    for (const row of toNotify) {
      const recipientId = row.recipientId == null ? null : Number(row.recipientId);
      if (recipientId == null || !Number.isSafeInteger(recipientId) || recipientId <= 0) continue;
      const pageId = Number(row.id);
      const entry = pagesByRecipient.get(recipientId);
      if (entry) {
        entry.pageIds.push(pageId);
      } else {
        pagesByRecipient.set(recipientId, {
          role: normalizeRecipientRole(row.recipientRole),
          pageIds: [pageId],
        });
      }
    }

    const readableByRecipient = new Map<number, Set<number>>();
    for (const [recipientId, entry] of pagesByRecipient) {
      readableByRecipient.set(
        recipientId,
        await readablePageIdsForRecipient(acc, entry.pageIds, { userId: recipientId, role: entry.role }, client),
      );
    }

    let remindersSent = 0;
    const remindedIds: number[] = [];
    for (const row of toNotify) {
      const pageId = Number(row.id);
      const recipientId = row.recipientId == null ? null : Number(row.recipientId);
      if (recipientId == null || !readableByRecipient.get(recipientId)?.has(pageId)) continue;
      const text = row.freshnessStatus === 'stale'
        ? t('Статья базы знаний «{v0}» устарела — проверьте актуальность', { v0: row.title })
        : t('Пора проверить актуальность статьи базы знаний «{v0}»', { v0: row.title });
      await notifyMany(acc, [recipientId], 'kb_review_due', text, null, client);
      remindedIds.push(pageId);
      remindersSent += 1;
    }

    if (remindedIds.length > 0) {
      await client.query(
        `UPDATE dev_wiki_pages
            SET freshness_reminded_at = now()
          WHERE account_id = $1 AND id = ANY($2::bigint[])`,
        [acc, remindedIds],
      );
    }

    return {
      markedReviewDue: dueRes.rowCount ?? 0,
      markedStale: staleRes.rowCount ?? 0,
      remindersSent,
    };
  });
}

/**
 * Кросс-аккаунтный тик воркера: находит аккаунты с наступившим сроком пересмотра
 * и обрабатывает каждый в своём RLS-контексте (`runWithAccount`).
 */
export async function runKbFreshnessTick(queryFn: Db['query']): Promise<KbFreshnessTickResult> {
  const { rows } = await queryFn<{ accountId: number | string }>(
    `SELECT DISTINCT account_id AS "accountId"
       FROM dev_wiki_pages
      WHERE archived_at IS NULL
        AND is_template = false
        AND kind = 'page'
        AND (
          (review_due_at IS NOT NULL AND review_due_at <= now())
          OR (freshness_status IN ('review_due', 'stale') AND review_due_at IS NOT NULL AND review_due_at > now())
          OR (freshness_status IN ('review_due', 'stale') AND freshness_reminded_at IS NULL)
        )`,
  );

  let markedReviewDue = 0;
  let markedStale = 0;
  let remindersSent = 0;
  for (const row of rows) {
    const acc = Number(row.accountId);
    try {
      const res = await runWithAccount(acc, () => sweepKbFreshnessForAccount(acc));
      markedReviewDue += res.markedReviewDue;
      markedStale += res.markedStale;
      remindersSent += res.remindersSent;
    } catch (err) {
      lg.error({ err, accountId: acc }, 'kb freshness sweep failed for account');
    }
  }

  if (markedReviewDue || markedStale || remindersSent) {
    lg.info({ markedReviewDue, markedStale, remindersSent }, 'проверка актуальности БЗ выполнена');
  }
  return { accountsChecked: rows.length, markedReviewDue, markedStale, remindersSent };
}

/** Регистрация фонового цикла проверки актуальности БЗ в планировщике воркера. */
export function registerKbFreshnessLoop(
  scheduler: Scheduler,
  queryFn: Db['query'],
  startupDelayMs: number,
): void {
  const tick = () => runKbFreshnessTick(queryFn).catch((err) => lg.error({ err }, 'kb freshness loop tick failed'));
  scheduler.every(tick, KB_FRESHNESS_INTERVAL_MS);
  scheduler.after(tick, startupDelayMs);
}

interface HealthRow {
  id: number | string;
  title: string;
  space: WikiSpace;
  projectId: number | string | null;
  ownerId: number | string | null;
  ownerName: string | null;
  freshnessStatus: KbFreshnessStatus;
  verifiedAt: Date | string | null;
  reviewDueAt: Date | string | null;
  reviewIntervalDays: number | string | null;
  viewCount: number | string;
  lastViewedAt: Date | string | null;
  updatedAt: Date | string;
  openOutdatedCount: number | string;
  lastOutdatedComment: string | null;
  hasAnyLink: boolean;
  canEdit: boolean;
}

/**
 * Сводка «Здоровье базы» (`GET /api/kb/health`, GitLab #309):
 *  - просрочено (`overdue`);
 *  - без владельца (`ownerless`);
 *  - без просмотров (`zeroViews`);
 *  - сироты — без входящих и исходящих ссылок в `dev_wiki_links` (`orphans`);
 *  - открытые замечания «Устарело» в `kb_article_feedback` (`openOutdatedFeedback`).
 *
 * Строго фильтруется по `wikiVisibleSql` (скрытые ветки, списки доступа и
 * закрытые проекты не попадают ни в счётчики, ни в списки).
 */
export async function getKbHealth(
  viewer: Viewer,
  opts?: { space?: 'wiki' | 'helpdesk' | 'all'; projectId?: number | null; limit?: number },
): Promise<KbHealthReport> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const manager = isManagerRole(viewer.role);
  const requestedSpace = opts?.space ?? 'wiki';
  const projectId = opts?.projectId ?? null;
  const limit = Math.max(1, Math.min(200, Math.trunc(opts?.limit ?? 100)));

  if (projectId != null) {
    await assertProjectAccess(projectId, viewer);
  }

  let effectiveSpaces: WikiSpace[] = ['wiki'];
  if (requestedSpace === 'helpdesk') {
    if (!manager && !(await canReadHelpdeskKnowledge(viewer, acc))) {
      throw httpError(403, t('Нет доступа к базе знаний поддержки'));
    }
    effectiveSpaces = ['helpdesk'];
  } else if (requestedSpace === 'all') {
    const canHelpdesk = manager || (await canReadHelpdeskKnowledge(viewer, acc));
    effectiveSpaces = canHelpdesk ? ['wiki', 'helpdesk'] : ['wiki'];
  }

  const params: unknown[] = [acc, viewer.userId, manager, effectiveSpaces];
  let projectFilter = '';
  if (projectId != null) {
    params.push(projectId);
    projectFilter = ` AND p.project_id = $${params.length}`;
  }
  const spaceAccess = !manager && effectiveSpaces.includes('helpdesk')
    ? `AND (p.space = 'wiki' OR ${helpdeskTeamAccessSql('$1', '$2')})`
    : '';

  const { rows } = await pool.query<HealthRow>(
    `SELECT p.id,
            p.title,
            p.space,
            p.project_id AS "projectId",
            p.owner_id AS "ownerId",
            ${displayNameSql('ou')} AS "ownerName",
            p.freshness_status AS "freshnessStatus",
            p.verified_at AS "verifiedAt",
            p.review_due_at AS "reviewDueAt",
            p.review_interval_days AS "reviewIntervalDays",
            p.view_count AS "viewCount",
            p.last_viewed_at AS "lastViewedAt",
            p.updated_at AS "updatedAt",
            COALESCE(fb.open_outdated_count, 0)::int AS "openOutdatedCount",
            fb.last_outdated_comment AS "lastOutdatedComment",
            EXISTS (
              SELECT 1 FROM dev_wiki_links l
               WHERE l.account_id = p.account_id
                 AND (l.from_page_id = p.id OR l.to_page_id = p.id)
            ) AS "hasAnyLink",
            ($3::boolean OR (p.space = 'wiki' AND (p.created_by IS NOT DISTINCT FROM $2::bigint
              OR p.owner_id IS NOT DISTINCT FROM $2::bigint
              ${manager ? '' : `OR p.id IN ${editGrantWikiIdsSql('$1', viewer)}`}))) AS "canEdit"
       FROM dev_wiki_pages p
       LEFT JOIN users ou ON ou.id = p.owner_id
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS open_outdated_count,
                (ARRAY_AGG(NULLIF(btrim(f.comment), '') ORDER BY f.created_at DESC, f.id DESC))[1] AS last_outdated_comment
           FROM kb_article_feedback f
          WHERE f.account_id = p.account_id
            AND f.page_id = p.id
            AND f.kind = 'outdated'
            AND f.status = 'open'
       ) fb ON TRUE
      WHERE p.account_id = $1
        AND p.kind = 'page'
        AND p.archived_at IS NULL
        AND p.is_template = false
        AND p.space = ANY($4::text[])${projectFilter}
        ${spaceAccess}
        AND ${wikiVisibleSql('p.id', '$1', viewer)}
      ORDER BY p.updated_at ASC, p.id ASC`,
    params,
  );

  const projectIds = rows.map((r) => (r.projectId == null ? null : Number(r.projectId)));
  const projectTitles = await visibleProjectTitles(viewer, projectIds);

  const nowMs = Date.now();
  const mapped: Array<KbHealthPageItem & { hasAnyLink: boolean }> = rows.map((r) => {
    const pid = r.projectId == null ? null : Number(r.projectId);
    return {
      id: Number(r.id),
      title: r.title,
      space: r.space === 'helpdesk' ? 'helpdesk' : 'wiki',
      projectId: pid,
      projectName: pid != null ? (projectTitles.get(pid) ?? null) : null,
      ownerId: r.ownerId == null ? null : Number(r.ownerId),
      ownerName: r.ownerId == null ? null : (r.ownerName ?? null),
      freshnessStatus: r.freshnessStatus,
      verifiedAt: toIsoOrNull(r.verifiedAt),
      reviewDueAt: toIsoOrNull(r.reviewDueAt),
      reviewIntervalDays: r.reviewIntervalDays == null ? null : Number(r.reviewIntervalDays),
      viewCount: Number(r.viewCount ?? 0),
      lastViewedAt: toIsoOrNull(r.lastViewedAt),
      updatedAt: toIso(r.updatedAt),
      openOutdatedCount: Number(r.openOutdatedCount ?? 0),
      lastOutdatedComment: r.lastOutdatedComment ?? null,
      canEdit: r.canEdit === true,
      hasAnyLink: r.hasAnyLink === true,
    };
  });

  const stripInternal = (item: KbHealthPageItem & { hasAnyLink: boolean }): KbHealthPageItem => {
    const { hasAnyLink: _omit, ...rest } = item;
    return rest;
  };

  const overdueAll = mapped
    .filter((item) =>
      item.freshnessStatus === 'review_due'
      || item.freshnessStatus === 'stale'
      || (item.reviewDueAt != null && Date.parse(item.reviewDueAt) <= nowMs),
    )
    .sort((a, b) => {
      const da = a.reviewDueAt ? Date.parse(a.reviewDueAt) : Number.MAX_SAFE_INTEGER;
      const db = b.reviewDueAt ? Date.parse(b.reviewDueAt) : Number.MAX_SAFE_INTEGER;
      return da - db || Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
    });

  const ownerlessAll = mapped.filter((item) => item.ownerId == null);
  const zeroViewsAll = mapped.filter((item) => item.viewCount === 0);
  const orphansAll = mapped.filter((item) => !item.hasAnyLink);
  const openOutdatedAll = mapped
    .filter((item) => item.openOutdatedCount > 0)
    .sort((a, b) => b.openOutdatedCount - a.openOutdatedCount || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  return {
    totals: {
      totalPages: mapped.length,
      verifiedPages: mapped.filter((i) => i.freshnessStatus === 'verified').length,
      overdueCount: overdueAll.length,
      ownerlessCount: ownerlessAll.length,
      zeroViewsCount: zeroViewsAll.length,
      orphansCount: orphansAll.length,
      openOutdatedFeedbackCount: openOutdatedAll.length,
    },
    overdue: overdueAll.slice(0, limit).map(stripInternal),
    ownerless: ownerlessAll.slice(0, limit).map(stripInternal),
    zeroViews: zeroViewsAll.slice(0, limit).map(stripInternal),
    orphans: orphansAll.slice(0, limit).map(stripInternal),
    openOutdatedFeedback: openOutdatedAll.slice(0, limit).map(stripInternal),
    canBulkAssign: manager,
  };
}
