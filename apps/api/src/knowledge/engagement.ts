// База знаний: «Ознакомлен» по ревизиям, ролевые наборы для новичков (#438)
// и обратная связь читателей «Помогло» / «Устарело» со статистикой качества статей (#439).
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { canReadHelpdeskKnowledge } from '../helpdesk/knowledge-access.js';
import { notifyMany } from '../notifications.js';
import { isManagerRole } from '../record-rights.js';
import type { Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from '../dev/intake-common.js';
import { assertWikiEditable, assertWikiReadable, assertWikiStaff, wikiVisibleSql } from '../dev/wiki-access.js';
import type { WikiSpace } from '../dev/wiki-rights.js';
import { t } from '@avateam/shared';

export const KB_FEEDBACK_KINDS = ['helpful', 'outdated'] as const;
export type KbFeedbackKind = (typeof KB_FEEDBACK_KINDS)[number];
export type KbFeedbackStatus = 'open' | 'resolved';

export const MAX_ACK_USERS = 200;
export const MAX_PACK_PAGES = 100;
export const MAX_NOTE_LEN = 2000;
export const MAX_ROLE_KEY_LEN = 80;
export const MAX_PACK_TITLE_LEN = 200;

export interface KbAckReceiptItem {
  userId: number;
  userName: string;
  acknowledgedAt: string | null;
}

export interface KbAckRequestItem {
  id: number;
  pageId: number;
  revisionVersion: number;
  requestedBy: number | null;
  requestedByName: string | null;
  requestedAt: string;
  note: string;
  totalCount: number;
  acknowledgedCount: number;
  pendingCount: number;
  receipts: KbAckReceiptItem[];
}

export interface KbPageAckSummary {
  pageId: number;
  latestRequest: KbAckRequestItem | null;
  history: KbAckRequestItem[];
  myPending: boolean;
  myAcknowledgedAt: string | null;
  canRequest: boolean;
}

export interface KbOnboardingPackPage {
  id: number;
  title: string;
  space: WikiSpace;
  acknowledgedByMe: boolean;
}

export interface KbOnboardingPackItem {
  id: number;
  roleKey: string;
  title: string;
  pageIds: number[];
  pages: KbOnboardingPackPage[];
  completedCount: number;
  totalCount: number;
  percent: number;
  createdBy: number | null;
  createdByName: string | null;
  updatedAt: string;
}

export interface KbOnboardingPackListResult {
  items: KbOnboardingPackItem[];
  canManage: boolean;
}

export interface KbFeedbackItem {
  id: number;
  pageId: number;
  userId: number;
  userName: string;
  kind: KbFeedbackKind;
  comment: string;
  status: KbFeedbackStatus;
  resolvedBy: number | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface KbPageFeedbackSummary {
  pageId: number;
  helpfulCount: number;
  outdatedCount: number;
  openOutdatedCount: number;
  userMarkedHelpful: boolean;
  canResolve: boolean;
  openOutdated: KbFeedbackItem[];
  recentResolved: KbFeedbackItem[];
}

export interface KbPageEngagement {
  pageId: number;
  acknowledgements: KbPageAckSummary;
  feedback: KbPageFeedbackSummary;
}

export interface KbFeedbackStatItem {
  pageId: number;
  title: string;
  space: WikiSpace;
  helpfulCount: number;
  outdatedCount: number;
  openOutdatedCount: number;
  totalVotes: number;
  helpfulRatio: number | null;
  lastOutdatedAt: string | null;
  lastOutdatedComment: string | null;
}

export interface KbFeedbackStatsResult {
  items: KbFeedbackStatItem[];
  totals: {
    helpful: number;
    outdated: number;
    openOutdated: number;
    pagesWithOpenOutdated: number;
  };
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function assertManager(viewer: Viewer): void {
  assertWikiStaff(viewer);
  if (!isManagerRole(viewer.role)) {
    throw httpError(403, 'Управлять наборами статей для новичков может только администратор');
  }
}

async function canEditPageBool(pageId: number, viewer: Viewer): Promise<boolean> {
  return assertWikiEditable(pageId, viewer).then(() => true, () => false);
}

async function assertUsersInAccount(acc: number, userIds: readonly number[], db: Db = pool): Promise<number[]> {
  const unique = [...new Set(userIds)];
  if (!unique.length) throw httpError(400, 'Выберите хотя бы одного сотрудника');
  if (unique.length > MAX_ACK_USERS) {
    throw httpError(400, t('За раз можно назначить ознакомление не более чем {v0} сотрудникам', { v0: MAX_ACK_USERS }));
  }
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE account_id = $1 AND id = ANY($2::bigint[]) AND status = 'active'`,
    [acc, unique],
  );
  if (rows.length !== unique.length) {
    throw httpError(400, 'Один или несколько выбранных сотрудников не найдены или неактивны');
  }
  return unique;
}

function normalizePageIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const item of raw) {
    const n = Number(item);
    if (Number.isSafeInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

async function assertReadablePagesInAccount(
  acc: number,
  pageIds: readonly number[],
  viewer: Viewer,
): Promise<number[]> {
  const unique = normalizePageIds(pageIds);
  if (unique.length > MAX_PACK_PAGES) {
    throw httpError(400, t('В наборе может быть не более {v0} статей', { v0: MAX_PACK_PAGES }));
  }
  if (!unique.length) return [];
  const canHelpdesk = await canReadHelpdeskKnowledge(viewer, acc);
  const spaceClause = canHelpdesk ? `p.space IN ('wiki', 'helpdesk')` : `p.space = 'wiki'`;
  const { rows } = await pool.query<{ id: string }>(
    `SELECT p.id
       FROM dev_wiki_pages p
      WHERE p.account_id = $1
        AND p.id = ANY($2::bigint[])
        AND p.kind = 'page'
        AND p.archived_at IS NULL
        AND ${spaceClause}
        AND ${wikiVisibleSql('p.id', '$1', viewer)}`,
    [acc, unique],
  );
  if (rows.length !== unique.length) {
    throw httpError(400, 'Одна или несколько выбранных статей не найдены или недоступны');
  }
  return unique;
}

async function loadAckRequestsForPage(acc: number, pageId: number, viewer: Viewer): Promise<KbPageAckSummary> {
  const [reqRes, canRequest] = await Promise.all([
    pool.query<{
      id: string;
      pageId: string;
      revisionVersion: number;
      requestedBy: string | null;
      requestedByName: string | null;
      requestedAt: Date | string;
      note: string;
    }>(
      `SELECT r.id,
              r.page_id AS "pageId",
              r.revision_version AS "revisionVersion",
              r.requested_by AS "requestedBy",
              ${displayNameSql('u')} AS "requestedByName",
              r.requested_at AS "requestedAt",
              r.note
         FROM kb_ack_requests r
         LEFT JOIN users u ON u.id = r.requested_by AND u.account_id = r.account_id
        WHERE r.account_id = $1 AND r.page_id = $2
        ORDER BY r.revision_version DESC, r.id DESC
        LIMIT 20`,
      [acc, pageId],
    ),
    canEditPageBool(pageId, viewer),
  ]);

  const requestIds = reqRes.rows.map((r) => Number(r.id));
  const receiptsByReq = new Map<number, KbAckReceiptItem[]>();
  if (requestIds.length) {
    const recRes = await pool.query<{
      requestId: string;
      userId: string;
      userName: string | null;
      acknowledgedAt: Date | string | null;
    }>(
      `SELECT rc.request_id AS "requestId",
              rc.user_id AS "userId",
              ${displayNameSql('u')} AS "userName",
              rc.acknowledged_at AS "acknowledgedAt"
         FROM kb_ack_receipts rc
         LEFT JOIN users u ON u.id = rc.user_id AND u.account_id = rc.account_id
        WHERE rc.account_id = $1 AND rc.request_id = ANY($2::bigint[])
        ORDER BY (rc.acknowledged_at IS NULL) DESC, rc.acknowledged_at DESC NULLS LAST, rc.user_id ASC`,
      [acc, requestIds],
    );
    for (const row of recRes.rows) {
      const rid = Number(row.requestId);
      const list = receiptsByReq.get(rid) ?? [];
      list.push({
        userId: Number(row.userId),
        userName: row.userName?.trim() || `#${row.userId}`,
        acknowledgedAt: row.acknowledgedAt ? toIso(row.acknowledgedAt) : null,
      });
      receiptsByReq.set(rid, list);
    }
  }

  const mapped: KbAckRequestItem[] = reqRes.rows.map((r) => {
    const id = Number(r.id);
    const receipts = receiptsByReq.get(id) ?? [];
    const acknowledgedCount = receipts.filter((x) => x.acknowledgedAt !== null).length;
    return {
      id,
      pageId: Number(r.pageId),
      revisionVersion: Number(r.revisionVersion),
      requestedBy: r.requestedBy != null ? Number(r.requestedBy) : null,
      requestedByName: r.requestedByName?.trim() || null,
      requestedAt: toIso(r.requestedAt),
      note: r.note ?? '',
      totalCount: receipts.length,
      acknowledgedCount,
      pendingCount: receipts.length - acknowledgedCount,
      receipts,
    };
  });

  const latestRequest = mapped[0] ?? null;
  const myReceipt = latestRequest?.receipts.find((x) => x.userId === viewer.userId) ?? null;

  return {
    pageId,
    latestRequest,
    history: mapped.slice(1),
    myPending: myReceipt !== null && myReceipt.acknowledgedAt === null,
    myAcknowledgedAt: myReceipt?.acknowledgedAt ?? null,
    canRequest,
  };
}

/** Получить статус ознакомлений по статье (#438). */
export async function getPageAcknowledgements(pageId: number, viewer: Viewer): Promise<KbPageAckSummary> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  return loadAckRequestsForPage(acc, pageId, viewer);
}

/**
 * Запросить ознакомление со статьёй у списка сотрудников (#438).
 * Повторный запрос после правки автоматически увеличивает `revision_version`.
 */
export async function requestPageAcknowledgements(
  pageId: number,
  input: { userIds: number[]; note?: string },
  viewer: Viewer,
): Promise<KbAckRequestItem> {
  await assertWikiEditable(pageId, viewer);
  const acc = await accountId();
  const userIds = await assertUsersInAccount(acc, input.userIds);
  const note = (input.note ?? '').trim().slice(0, MAX_NOTE_LEN);

  const created = await tx(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('kb_ack_request'), $1::int)`, [pageId % 2147483647]);
    const pageRow = (await client.query<{ title: string }>(
      `SELECT title FROM dev_wiki_pages WHERE account_id = $1 AND id = $2`,
      [acc, pageId],
    )).rows[0];
    if (!pageRow) throw httpError(404, 'Страница не найдена');

    const verRes = await client.query<{ nextVersion: number }>(
      `SELECT (COALESCE(MAX(revision_version), 0) + 1)::int AS "nextVersion"
         FROM kb_ack_requests
        WHERE account_id = $1 AND page_id = $2`,
      [acc, pageId],
    );
    const revisionVersion = Number(verRes.rows[0]?.nextVersion ?? 1);

    const ins = await client.query<{ id: string }>(
      `INSERT INTO kb_ack_requests (account_id, page_id, revision_version, requested_by, note)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [acc, pageId, revisionVersion, viewer.userId, note],
    );
    const requestId = Number(ins.rows[0]!.id);

    await client.query(
      `INSERT INTO kb_ack_receipts (account_id, request_id, user_id, acknowledged_at)
       SELECT $1, $2, u_id, NULL FROM unnest($3::bigint[]) AS u_id
       ON CONFLICT (request_id, user_id) DO NOTHING`,
      [acc, requestId, userIds],
    );

    const recipients = userIds.filter((uid) => uid !== viewer.userId);
    if (recipients.length) {
      const suffix = note ? `: ${note.slice(0, 140)}` : '';
      const text = `Нужно ознакомиться со статьёй «${pageRow.title}» (ред. ${revisionVersion})${suffix}`;
      await notifyMany(acc, recipients, 'kb_ack_requested', text, null, client);
    }

    return requestId;
  });

  const summary = await loadAckRequestsForPage(acc, pageId, viewer);
  const found = [summary.latestRequest, ...summary.history].find((r) => r && r.id === created);
  if (!found) throw httpError(500, 'Запрос на ознакомление не найден после сохранения');
  return found;
}

/** Отметить «Ознакомлен» по статье (#438). Идемпотентно. */
export async function acknowledgePage(
  pageId: number,
  viewer: Viewer,
  requestId?: number,
): Promise<KbPageAckSummary> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();

  await tx(async (client) => {
    let targetId: number | null = null;
    if (requestId != null) {
      const row = (await client.query<{ id: string }>(
        `SELECT id FROM kb_ack_requests WHERE account_id = $1 AND page_id = $2 AND id = $3`,
        [acc, pageId, requestId],
      )).rows[0];
      if (!row) throw httpError(404, 'Запрос на ознакомление не найден');
      targetId = Number(row.id);
    } else {
      const latest = (await client.query<{ id: string }>(
        `SELECT id FROM kb_ack_requests
          WHERE account_id = $1 AND page_id = $2
          ORDER BY revision_version DESC, id DESC
          LIMIT 1`,
        [acc, pageId],
      )).rows[0];
      if (latest) {
        targetId = Number(latest.id);
      } else {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('kb_ack_request'), $1::int)`, [pageId % 2147483647]);
        const again = (await client.query<{ id: string }>(
          `SELECT id FROM kb_ack_requests
            WHERE account_id = $1 AND page_id = $2
            ORDER BY revision_version DESC, id DESC
            LIMIT 1`,
          [acc, pageId],
        )).rows[0];
        if (again) {
          targetId = Number(again.id);
        } else {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO kb_ack_requests (account_id, page_id, revision_version, requested_by, note)
             VALUES ($1, $2, 1, $3, '')
             RETURNING id`,
            [acc, pageId, viewer.userId],
          );
          targetId = Number(ins.rows[0]!.id);
        }
      }
    }

    await client.query(
      `INSERT INTO kb_ack_receipts (account_id, request_id, user_id, acknowledged_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (request_id, user_id)
       DO UPDATE SET acknowledged_at = COALESCE(kb_ack_receipts.acknowledged_at, now())`,
      [acc, targetId, viewer.userId],
    );
  });

  return loadAckRequestsForPage(acc, pageId, viewer);
}

/** Список ролевых наборов чтения для новичков (#438). */
export async function listOnboardingPacks(
  viewer: Viewer,
  opts: { roleKey?: string } = {},
): Promise<KbOnboardingPackListResult> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const params: unknown[] = [acc];
  let filterSql = '';
  if (opts.roleKey?.trim()) {
    params.push(opts.roleKey.trim());
    filterSql = `AND op.role_key = $${params.length}`;
  }

  const { rows } = await pool.query<{
    id: string;
    roleKey: string;
    title: string;
    pageIds: unknown;
    createdBy: string | null;
    createdByName: string | null;
    updatedAt: Date | string;
  }>(
    `SELECT op.id,
            op.role_key AS "roleKey",
            op.title,
            op.page_ids AS "pageIds",
            op.created_by AS "createdBy",
            ${displayNameSql('u')} AS "createdByName",
            op.updated_at AS "updatedAt"
       FROM kb_onboarding_packs op
       LEFT JOIN users u ON u.id = op.created_by AND u.account_id = op.account_id
      WHERE op.account_id = $1 ${filterSql}
      ORDER BY op.role_key ASC, op.title ASC, op.id ASC`,
    params,
  );

  const allPageIds = [...new Set(rows.flatMap((r) => normalizePageIds(r.pageIds)))];
  const visiblePageMap = new Map<number, { id: number; title: string; space: WikiSpace }>();
  const ackedPageIds = new Set<number>();

  if (allPageIds.length) {
    const canHelpdesk = await canReadHelpdeskKnowledge(viewer, acc);
    const spaceClause = canHelpdesk ? `p.space IN ('wiki', 'helpdesk')` : `p.space = 'wiki'`;
    const [pagesRes, ackRes] = await Promise.all([
      pool.query<{ id: string; title: string; space: WikiSpace }>(
        `SELECT p.id, p.title, p.space
           FROM dev_wiki_pages p
          WHERE p.account_id = $1
            AND p.id = ANY($2::bigint[])
            AND p.archived_at IS NULL
            AND ${spaceClause}
            AND ${wikiVisibleSql('p.id', '$1', viewer)}`,
        [acc, allPageIds],
      ),
      pool.query<{ pageId: string }>(
        `WITH latest AS (
           SELECT DISTINCT ON (page_id) id, page_id
             FROM kb_ack_requests
            WHERE account_id = $1 AND page_id = ANY($2::bigint[])
            ORDER BY page_id, revision_version DESC, id DESC
         )
         SELECT l.page_id AS "pageId"
           FROM latest l
           JOIN kb_ack_receipts rc
             ON rc.account_id = $1
            AND rc.request_id = l.id
            AND rc.user_id = $3
            AND rc.acknowledged_at IS NOT NULL`,
        [acc, allPageIds, viewer.userId],
      ),
    ]);
    for (const p of pagesRes.rows) {
      const pid = Number(p.id);
      visiblePageMap.set(pid, { id: pid, title: p.title, space: p.space });
    }
    for (const a of ackRes.rows) {
      ackedPageIds.add(Number(a.pageId));
    }
  }

  const items: KbOnboardingPackItem[] = rows.map((r) => {
    const rawIds = normalizePageIds(r.pageIds);
    const pages: KbOnboardingPackPage[] = [];
    for (const pid of rawIds) {
      const meta = visiblePageMap.get(pid);
      if (!meta) continue;
      pages.push({
        ...meta,
        acknowledgedByMe: ackedPageIds.has(pid),
      });
    }
    const totalCount = pages.length;
    const completedCount = pages.filter((p) => p.acknowledgedByMe).length;
    return {
      id: Number(r.id),
      roleKey: r.roleKey,
      title: r.title,
      pageIds: pages.map((p) => p.id),
      pages,
      completedCount,
      totalCount,
      percent: totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0,
      createdBy: r.createdBy != null ? Number(r.createdBy) : null,
      createdByName: r.createdByName?.trim() || null,
      updatedAt: toIso(r.updatedAt),
    };
  });

  return {
    items,
    canManage: isManagerRole(viewer.role),
  };
}

/** Создать ролевой набор статей для новичка (#438). */
export async function createOnboardingPack(
  input: { roleKey: string; title: string; pageIds?: number[] },
  viewer: Viewer,
): Promise<KbOnboardingPackItem> {
  assertManager(viewer);
  const acc = await accountId();
  const roleKey = input.roleKey.trim().slice(0, MAX_ROLE_KEY_LEN);
  const title = input.title.trim().slice(0, MAX_PACK_TITLE_LEN);
  if (!roleKey) throw httpError(400, 'Укажите роль набора');
  if (!title) throw httpError(400, 'Укажите название набора');

  const pageIds = await assertReadablePagesInAccount(acc, input.pageIds ?? [], viewer);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO kb_onboarding_packs (account_id, role_key, title, page_ids, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING id`,
    [acc, roleKey, title, JSON.stringify(pageIds), viewer.userId],
  );
  const createdId = Number(rows[0]!.id);
  const all = await listOnboardingPacks(viewer);
  const item = all.items.find((p) => p.id === createdId);
  if (!item) throw httpError(500, 'Набор статей не найден после сохранения');
  return item;
}

/** Обновить ролевой набор статей (#438). */
export async function updateOnboardingPack(
  packId: number,
  input: { roleKey?: string; title?: string; pageIds?: number[] },
  viewer: Viewer,
): Promise<KbOnboardingPackItem> {
  assertManager(viewer);
  const acc = await accountId();
  const existing = (await pool.query<{
    id: string;
    roleKey: string;
    title: string;
    pageIds: unknown;
  }>(
    `SELECT id, role_key AS "roleKey", title, page_ids AS "pageIds"
       FROM kb_onboarding_packs
      WHERE account_id = $1 AND id = $2`,
    [acc, packId],
  )).rows[0];
  if (!existing) throw httpError(404, 'Набор статей не найден');

  const nextRoleKey = input.roleKey !== undefined ? input.roleKey.trim().slice(0, MAX_ROLE_KEY_LEN) : existing.roleKey;
  const nextTitle = input.title !== undefined ? input.title.trim().slice(0, MAX_PACK_TITLE_LEN) : existing.title;
  if (!nextRoleKey) throw httpError(400, 'Роль набора не может быть пустой');
  if (!nextTitle) throw httpError(400, 'Название набора не может быть пустым');

  const nextPageIds = input.pageIds !== undefined
    ? await assertReadablePagesInAccount(acc, input.pageIds, viewer)
    : normalizePageIds(existing.pageIds);

  await pool.query(
    `UPDATE kb_onboarding_packs
        SET role_key = $3,
            title = $4,
            page_ids = $5::jsonb,
            updated_at = now()
      WHERE account_id = $1 AND id = $2`,
    [acc, packId, nextRoleKey, nextTitle, JSON.stringify(nextPageIds)],
  );

  const all = await listOnboardingPacks(viewer);
  const item = all.items.find((p) => p.id === packId);
  if (!item) throw httpError(404, 'Набор статей не найден');
  return item;
}

/** Удалить ролевой набор статей (#438). */
export async function deleteOnboardingPack(packId: number, viewer: Viewer): Promise<{ ok: true }> {
  assertManager(viewer);
  const acc = await accountId();
  const res = await pool.query(
    `DELETE FROM kb_onboarding_packs WHERE account_id = $1 AND id = $2`,
    [acc, packId],
  );
  if (!res.rowCount) throw httpError(404, 'Набор статей не найден');
  return { ok: true };
}

/** Назначить набор новичка сотрудникам (создаёт запросы на ознакомление по всем статьям набора). */
export async function assignOnboardingPack(
  packId: number,
  input: { userIds: number[]; note?: string },
  viewer: Viewer,
): Promise<{ packId: number; assignedPages: number }> {
  assertManager(viewer);
  const acc = await accountId();
  const pack = (await pool.query<{ title: string; pageIds: unknown }>(
    `SELECT title, page_ids AS "pageIds"
       FROM kb_onboarding_packs
      WHERE account_id = $1 AND id = $2`,
    [acc, packId],
  )).rows[0];
  if (!pack) throw httpError(404, 'Набор статей не найден');

  const pageIds = await assertReadablePagesInAccount(acc, normalizePageIds(pack.pageIds), viewer);
  const userIds = await assertUsersInAccount(acc, input.userIds);
  const note = input.note?.trim() || `Набор новичка «${pack.title}»`;

  for (const pageId of pageIds) {
    await requestPageAcknowledgements(pageId, { userIds, note }, viewer);
  }
  return { packId, assignedPages: pageIds.length };
}

function mapFeedbackRow(r: {
  id: string;
  pageId: string;
  userId: string;
  userName: string | null;
  kind: KbFeedbackKind;
  comment: string;
  status: KbFeedbackStatus;
  resolvedBy: string | null;
  resolvedByName: string | null;
  resolvedAt: Date | string | null;
  createdAt: Date | string;
}): KbFeedbackItem {
  return {
    id: Number(r.id),
    pageId: Number(r.pageId),
    userId: Number(r.userId),
    userName: r.userName?.trim() || `#${r.userId}`,
    kind: r.kind,
    comment: r.comment ?? '',
    status: r.status,
    resolvedBy: r.resolvedBy != null ? Number(r.resolvedBy) : null,
    resolvedByName: r.resolvedByName?.trim() || null,
    resolvedAt: r.resolvedAt ? toIso(r.resolvedAt) : null,
    createdAt: toIso(r.createdAt),
  };
}

async function loadPageFeedback(acc: number, pageId: number, viewer: Viewer): Promise<KbPageFeedbackSummary> {

  const [countsRes, itemsRes, canResolve] = await Promise.all([
    pool.query<{
      helpfulCount: number;
      outdatedCount: number;
      openOutdatedCount: number;
      userMarkedHelpful: boolean;
    }>(
      `SELECT COUNT(*) FILTER (WHERE kind = 'helpful')::int AS "helpfulCount",
              COUNT(*) FILTER (WHERE kind = 'outdated')::int AS "outdatedCount",
              COUNT(*) FILTER (WHERE kind = 'outdated' AND status = 'open')::int AS "openOutdatedCount",
              COALESCE(bool_or(kind = 'helpful' AND user_id = $3), false) AS "userMarkedHelpful"
         FROM kb_article_feedback
        WHERE account_id = $1 AND page_id = $2`,
      [acc, pageId, viewer.userId],
    ),
    pool.query<{
      id: string;
      pageId: string;
      userId: string;
      userName: string | null;
      kind: KbFeedbackKind;
      comment: string;
      status: KbFeedbackStatus;
      resolvedBy: string | null;
      resolvedByName: string | null;
      resolvedAt: Date | string | null;
      createdAt: Date | string;
    }>(
      `SELECT f.id,
              f.page_id AS "pageId",
              f.user_id AS "userId",
              ${displayNameSql('u')} AS "userName",
              f.kind,
              f.comment,
              f.status,
              f.resolved_by AS "resolvedBy",
              ${displayNameSql('ru')} AS "resolvedByName",
              f.resolved_at AS "resolvedAt",
              f.created_at AS "createdAt"
         FROM kb_article_feedback f
         LEFT JOIN users u ON u.id = f.user_id AND u.account_id = f.account_id
         LEFT JOIN users ru ON ru.id = f.resolved_by AND ru.account_id = f.account_id
        WHERE f.account_id = $1 AND f.page_id = $2 AND f.kind = 'outdated'
        ORDER BY (f.status = 'open') DESC, f.created_at DESC, f.id DESC
        LIMIT 50`,
      [acc, pageId],
    ),
    canEditPageBool(pageId, viewer),
  ]);

  const stats = countsRes.rows[0];
  const allOutdated = itemsRes.rows.map(mapFeedbackRow);

  return {
    pageId,
    helpfulCount: Number(stats?.helpfulCount ?? 0),
    outdatedCount: Number(stats?.outdatedCount ?? 0),
    openOutdatedCount: Number(stats?.openOutdatedCount ?? 0),
    userMarkedHelpful: Boolean(stats?.userMarkedHelpful),
    canResolve,
    openOutdated: allOutdated.filter((f) => f.status === 'open'),
    recentResolved: allOutdated.filter((f) => f.status === 'resolved').slice(0, 10),
  };
}

/** Получить сводку «Помогло» / «Устарело» по статье (#439). */
export async function getPageFeedback(pageId: number, viewer: Viewer): Promise<KbPageFeedbackSummary> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  return loadPageFeedback(acc, pageId, viewer);
}

/** Отправить отметку «Помогло» или замечание «Устарело» под статьёй (#439). */
export async function submitArticleFeedback(
  pageId: number,
  input: { kind: KbFeedbackKind; comment?: string },
  viewer: Viewer,
): Promise<KbFeedbackItem> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  const comment = (input.comment ?? '').trim().slice(0, MAX_NOTE_LEN);

  if (input.kind === 'outdated' && !comment) {
    throw httpError(400, 'Укажите кратко, что устарело в статье');
  }

  let feedbackId: number;
  if (input.kind === 'helpful') {
    const existing = (await pool.query<{ id: string }>(
      `SELECT id FROM kb_article_feedback
        WHERE account_id = $1 AND page_id = $2 AND user_id = $3 AND kind = 'helpful'
        ORDER BY id DESC LIMIT 1`,
      [acc, pageId, viewer.userId],
    )).rows[0];
    if (existing) {
      feedbackId = Number(existing.id);
    } else {
      const ins = await pool.query<{ id: string }>(
        `INSERT INTO kb_article_feedback (
           account_id, page_id, user_id, kind, comment, status, resolved_by, resolved_at
         ) VALUES ($1, $2, $3, 'helpful', $4, 'resolved', $3, now())
         RETURNING id`,
        [acc, pageId, viewer.userId, comment],
      );
      feedbackId = Number(ins.rows[0]!.id);
    }
  } else {
    feedbackId = await tx(async (client) => {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO kb_article_feedback (
           account_id, page_id, user_id, kind, comment, status
         ) VALUES ($1, $2, $3, 'outdated', $4, 'open')
         RETURNING id`,
        [acc, pageId, viewer.userId, comment],
      );
      const id = Number(ins.rows[0]!.id);

      const ownerRow = (await client.query<{ title: string; createdBy: string | null; updatedBy: string | null }>(
        `SELECT title, created_by AS "createdBy", updated_by AS "updatedBy"
           FROM dev_wiki_pages
          WHERE account_id = $1 AND id = $2`,
        [acc, pageId],
      )).rows[0];
      if (ownerRow) {
        const owners = [...new Set(
          [ownerRow.createdBy, ownerRow.updatedBy]
            .filter((x): x is string => x != null)
            .map(Number)
            .filter((uid) => uid !== viewer.userId),
        )];
        if (owners.length) {
          const text = `Статья «${ownerRow.title}» отмечена как устаревшая: ${comment.slice(0, 180)}`;
          await notifyMany(acc, owners, 'kb_article_outdated', text, null, client);
        }
      }
      return id;
    });
  }

  const row = (await pool.query<{
    id: string;
    pageId: string;
    userId: string;
    userName: string | null;
    kind: KbFeedbackKind;
    comment: string;
    status: KbFeedbackStatus;
    resolvedBy: string | null;
    resolvedByName: string | null;
    resolvedAt: Date | string | null;
    createdAt: Date | string;
  }>(
    `SELECT f.id,
            f.page_id AS "pageId",
            f.user_id AS "userId",
            ${displayNameSql('u')} AS "userName",
            f.kind,
            f.comment,
            f.status,
            f.resolved_by AS "resolvedBy",
            ${displayNameSql('ru')} AS "resolvedByName",
            f.resolved_at AS "resolvedAt",
            f.created_at AS "createdAt"
       FROM kb_article_feedback f
       LEFT JOIN users u ON u.id = f.user_id AND u.account_id = f.account_id
       LEFT JOIN users ru ON ru.id = f.resolved_by AND ru.account_id = f.account_id
      WHERE f.account_id = $1 AND f.id = $2`,
    [acc, feedbackId],
  )).rows[0];
  if (!row) throw httpError(500, 'Отзыв не найден после сохранения');
  return mapFeedbackRow(row);
}

/** Закрыть замечание «Устарело» владельцем/редактором статьи (#439). */
export async function resolveArticleFeedback(feedbackId: number, viewer: Viewer): Promise<KbFeedbackItem> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const existing = (await pool.query<{ id: string; pageId: string }>(
    `SELECT id, page_id AS "pageId" FROM kb_article_feedback WHERE account_id = $1 AND id = $2`,
    [acc, feedbackId],
  )).rows[0];
  if (!existing) throw httpError(404, 'Замечание не найдено');

  await assertWikiEditable(Number(existing.pageId), viewer);

  await pool.query(
    `UPDATE kb_article_feedback
        SET status = 'resolved',
            resolved_by = $3,
            resolved_at = COALESCE(resolved_at, now())
      WHERE account_id = $1 AND id = $2`,
    [acc, feedbackId, viewer.userId],
  );

  const row = (await pool.query<{
    id: string;
    pageId: string;
    userId: string;
    userName: string | null;
    kind: KbFeedbackKind;
    comment: string;
    status: KbFeedbackStatus;
    resolvedBy: string | null;
    resolvedByName: string | null;
    resolvedAt: Date | string | null;
    createdAt: Date | string;
  }>(
    `SELECT f.id,
            f.page_id AS "pageId",
            f.user_id AS "userId",
            ${displayNameSql('u')} AS "userName",
            f.kind,
            f.comment,
            f.status,
            f.resolved_by AS "resolvedBy",
            ${displayNameSql('ru')} AS "resolvedByName",
            f.resolved_at AS "resolvedAt",
            f.created_at AS "createdAt"
       FROM kb_article_feedback f
       LEFT JOIN users u ON u.id = f.user_id AND u.account_id = f.account_id
       LEFT JOIN users ru ON ru.id = f.resolved_by AND ru.account_id = f.account_id
      WHERE f.account_id = $1 AND f.id = $2`,
    [acc, feedbackId],
  )).rows[0];
  if (!row) throw httpError(404, 'Замечание не найдено');
  return mapFeedbackRow(row);
}

/** Сводный рейтинг качества статей: сначала с открытыми «Устарело» и наименьшей долей «Помогло» (#439). */
export async function getKbFeedbackStats(
  viewer: Viewer,
  opts: { space?: 'wiki' | 'helpdesk' | 'all'; limit?: number } = {},
): Promise<KbFeedbackStatsResult> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const canHelpdesk = await canReadHelpdeskKnowledge(viewer, acc);

  let spaceFilter = `p.space = 'wiki'`;
  if (opts.space === 'helpdesk') {
    if (!canHelpdesk) {
      return {
        items: [],
        totals: { helpful: 0, outdated: 0, openOutdated: 0, pagesWithOpenOutdated: 0 },
      };
    }
    spaceFilter = `p.space = 'helpdesk'`;
  } else if (opts.space === 'all') {
    spaceFilter = canHelpdesk ? `p.space IN ('wiki', 'helpdesk')` : `p.space = 'wiki'`;
  }

  const { rows } = await pool.query<{
    pageId: string;
    title: string;
    space: WikiSpace;
    helpfulCount: number;
    outdatedCount: number;
    openOutdatedCount: number;
    lastOutdatedAt: Date | string | null;
    lastOutdatedComment: string | null;
  }>(
    `WITH agg AS (
       SELECT f.page_id,
              COUNT(*) FILTER (WHERE f.kind = 'helpful')::int AS helpful_count,
              COUNT(*) FILTER (WHERE f.kind = 'outdated')::int AS outdated_count,
              COUNT(*) FILTER (WHERE f.kind = 'outdated' AND f.status = 'open')::int AS open_outdated_count,
              MAX(f.created_at) FILTER (WHERE f.kind = 'outdated') AS last_outdated_at
         FROM kb_article_feedback f
        WHERE f.account_id = $1
        GROUP BY f.page_id
     )
     SELECT p.id AS "pageId",
            p.title,
            p.space,
            agg.helpful_count AS "helpfulCount",
            agg.outdated_count AS "outdatedCount",
            agg.open_outdated_count AS "openOutdatedCount",
            agg.last_outdated_at AS "lastOutdatedAt",
            (SELECT f2.comment
               FROM kb_article_feedback f2
              WHERE f2.account_id = $1 AND f2.page_id = p.id AND f2.kind = 'outdated'
              ORDER BY (f2.status = 'open') DESC, f2.created_at DESC, f2.id DESC
              LIMIT 1) AS "lastOutdatedComment"
       FROM agg
       JOIN dev_wiki_pages p ON p.id = agg.page_id AND p.account_id = $1 AND p.archived_at IS NULL
      WHERE ${spaceFilter}
        AND ${wikiVisibleSql('p.id', '$1', viewer)}
      ORDER BY agg.open_outdated_count DESC,
               CASE WHEN (agg.helpful_count + agg.outdated_count) = 0 THEN 1.0
                    ELSE agg.helpful_count::float / (agg.helpful_count + agg.outdated_count)
               END ASC,
               agg.outdated_count DESC,
               p.id ASC
      LIMIT $2`,
    [acc, limit],
  );

  let totalHelpful = 0;
  let totalOutdated = 0;
  let totalOpenOutdated = 0;
  let pagesWithOpenOutdated = 0;

  const items: KbFeedbackStatItem[] = rows.map((r) => {
    const helpfulCount = Number(r.helpfulCount ?? 0);
    const outdatedCount = Number(r.outdatedCount ?? 0);
    const openOutdatedCount = Number(r.openOutdatedCount ?? 0);
    const totalVotes = helpfulCount + outdatedCount;
    totalHelpful += helpfulCount;
    totalOutdated += outdatedCount;
    totalOpenOutdated += openOutdatedCount;
    if (openOutdatedCount > 0) pagesWithOpenOutdated += 1;

    return {
      pageId: Number(r.pageId),
      title: r.title,
      space: r.space,
      helpfulCount,
      outdatedCount,
      openOutdatedCount,
      totalVotes,
      helpfulRatio: totalVotes > 0 ? Math.round((helpfulCount / totalVotes) * 100) : null,
      lastOutdatedAt: r.lastOutdatedAt ? toIso(r.lastOutdatedAt) : null,
      lastOutdatedComment: r.lastOutdatedComment?.trim() || null,
    };
  });

  return {
    items,
    totals: {
      helpful: totalHelpful,
      outdated: totalOutdated,
      openOutdated: totalOpenOutdated,
      pagesWithOpenOutdated,
    },
  };
}

/** Полная сводка вовлечённости по статье (ознакомления + обратная связь) за один запрос. */
export async function getPageEngagement(pageId: number, viewer: Viewer): Promise<KbPageEngagement> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  const [acknowledgements, feedback] = await Promise.all([
    loadAckRequestsForPage(acc, pageId, viewer),
    loadPageFeedback(acc, pageId, viewer),
  ]);
  return { pageId, acknowledgements, feedback };
}
