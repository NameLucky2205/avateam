// Авто-страница релиза в вики проекта (GitLab #398, Figma 461:6210):
//   * список релизов проекта для папки «Релизы» в дереве вики;
//   * живая сборка страницы релиза (KPI Состояние/Срок/На тесте, «Что вошло» по эпикам,
//     паспорт релиза «Зачем этот релиз» / «Технические изменения» / «Что сломалось по дороге»,
//     блок «Связано»);
//   * атомарное создание реальной страницы dev_wiki_pages при первом редактировании с учётом
//     приватности продукта (project_access → access_mode = 'restricted' + dev_wiki_access),
//     проверки секретов (0254) и лимита страниц.
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { visibleDataSql } from '../permissions.js';
import { isManagerRole } from '../record-rights.js';
import { assertMayChangeTask, recordReadScopeSql, rightsOfViewer, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { isTestDeploySql, stageOf } from '../git/deployments.js';
import { httpError } from './intake-common.js';
import { readScopeForRecords } from './project-access.js';
import { projectsOfProduct } from './products.js';
import { readReleaseList, type ReleaseListItem } from './release-list.js';
import { readReleaseCard } from './release-passport.js';
import { readReleaseTasks } from './release-tasks.js';
import { visibleProjectsAmong, visibleProjectTitles } from './visible-projects.js';
import { assertNoFreshWikiSecret, assertWikiReadable, assertWikiStaff, wikiFactsForViewer, wikiVisibleSql } from './wiki-access.js';
import { wikiEditVerdict } from './wiki-rights.js';
import { syncWikiLinks } from './wiki-links.js';
import { t as tr } from '@avateam/shared';

const MAX_WIKI_PAGES = 5000;

export interface ProjectWikiReleaseItem {
  boardId: number;
  releaseId: number;
  productId: number;
  productName: string;
  name: string;
  version: string | null;
  state: ReleaseListItem['state'];
  endsOn: string | null;
  closed: number;
  total: number;
  percent: number;
  pageId: number | null;
}

export interface WikiReleaseGroup {
  epicId: number | null;
  title: string;
  subtitle: string;
  closed: number;
  total: number;
  percent: number;
}

export interface WikiReleaseRelatedLink {
  kind: 'release' | 'version' | 'wiki' | 'record';
  title: string;
  subtitle: string;
  boardId?: number;
  productId?: number;
  versionKey?: string;
  pageId?: number;
  recordId?: number;
}

export interface WikiReleasePageData {
  boardId: number;
  releaseId: number;
  productId: number;
  productName: string;
  title: string;
  version: string | null;
  state: ReleaseListItem['state'];
  pageId: number | null;
  canEdit: boolean;
  updatedAt: string;
  updatedByName: string | null;
  kpi: {
    percent: number;
    closed: number;
    total: number;
    pointsDone: number;
    pointsTotal: number;
    endsOn: string | null;
    forecastDate: string | null;
    testVersion: string | null;
    testVersionAt: string | null;
    testVersionKey: string | null;
  };
  goal: string;
  groups: WikiReleaseGroup[];
  technicalChanges: string;
  incidents: string;
  related: WikiReleaseRelatedLink[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeTagOrSha(ref: string | null, sha: string): string {
  const clean = (ref ?? '').replace(/^refs\/(tags|heads)\//i, '').trim();
  const match = clean.match(/^v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)$/);
  if (match?.[1]) return match[1];
  return sha.slice(0, 8);
}

/** Список релизов проекта (и его продукта) для раздела «Релизы» в дереве вики. */
export async function listProjectWikiReleases(
  projectId: number,
  viewer: Viewer,
): Promise<{ projectId: number; projectName: string; items: ProjectWikiReleaseItem[] }> {
  assertWikiStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const titles = await visibleProjectTitles(viewer, [projectId]);
    const projectName = titles.get(projectId);
    if (!projectName) throw httpError(404, 'Проект не найден');

    const releaseList = await readReleaseList(viewer, projectId);
    const boardIds = releaseList.items.map((r) => r.boardId);
    const linkedPages = new Map<number, number>();
    if (boardIds.length) {
      const visibleSql = wikiVisibleSql('p.id', '$1', viewer);
      const { rows } = await pool.query<{ id: string; release_board_id: string }>(
        `SELECT p.id, p.release_board_id
           FROM dev_wiki_pages p
          WHERE p.account_id = $1
            AND p.space = 'wiki'
            AND p.archived_at IS NULL
            AND p.release_board_id = ANY($2::bigint[])
            AND ${visibleSql}`,
        [acc, boardIds],
      );
      for (const r of rows) linkedPages.set(Number(r.release_board_id), Number(r.id));
    }

    return {
      projectId,
      projectName,
      items: releaseList.items.map((r) => ({
        boardId: r.boardId,
        releaseId: r.id,
        productId: r.productId,
        productName: r.productName,
        name: r.name,
        version: r.version,
        state: r.state,
        endsOn: r.endsOn,
        closed: r.closed,
        total: r.total,
        percent: r.percent,
        pageId: linkedPages.get(r.boardId) ?? null,
      })),
    };
  });
}

async function readLatestTestDeployForProduct(
  acc: number,
  viewer: Viewer,
  productId: number,
): Promise<{ version: string; at: string; versionKey: string } | null> {
  const family = await projectsOfProduct(productId);
  const visible = await visibleProjectsAmong(viewer, family);
  const allowed = family.filter((id) => visible.has(id));
  if (!allowed.length) return null;
  const { rows } = await pool.query<{
    id: string; environment: string; tier: string; ref: string; sha: string; at: Date;
  }>(
    `SELECT d.id, d.environment, d.tier, d.ref, d.sha, COALESCE(d.status_changed_at, d.created_at) AS at
       FROM git_deployments d
      WHERE d.account_id = $1
        AND d.status = 'success'
        AND ${isTestDeploySql('d')}
        AND EXISTS (
          SELECT 1 FROM project_repos pr
           WHERE pr.repo_id = d.repo_id
             AND pr.account_id = d.account_id
             AND pr.project_id = ANY($2::bigint[])
        )
      ORDER BY COALESCE(d.status_changed_at, d.created_at) DESC, d.id DESC
      LIMIT 1`,
    [acc, allowed],
  );
  const testDep = rows.find((r) => stageOf(r.environment, r.tier) === 'test') ?? null;
  if (!testDep) return null;
  return {
    version: safeTagOrSha(testDep.ref, testDep.sha),
    at: new Date(testDep.at).toISOString(),
    versionKey: `deploy:${Number(testDep.id)}`,
  };
}

function buildDefaultReleaseHtml(data: {
  goal: string;
  technicalChanges: string;
  incidents: string;
}): string {
  const sections = [
    `<h2>Зачем этот релиз</h2><p>${escapeHtml(data.goal || 'Опишите бизнес-цель релиза и критерий успеха.')}</p>`,
    `<h2>Технические изменения</h2><p>${escapeHtml(data.technicalChanges || 'Миграции, зависимости и важные архитектурные изменения.')}</p>`,
    `<h2>Что сломалось по дороге</h2><p>${escapeHtml(data.incidents || 'Откаты, баги, найденные на проверке и после выкладки.')}</p>`,
  ];
  return sections.join('\n');
}

function composeReleaseGoal(card: {
  name: string;
  productName: string;
  why?: string | null;
  audience?: string | null;
  success?: string | null;
}): string {
  const parts: string[] = [];
  if (card.why?.trim()) parts.push(card.why.trim());
  if (card.audience?.trim()) parts.push(`Для кого: ${card.audience.trim()}`);
  if (card.success?.trim()) parts.push(`Критерий успеха: ${card.success.trim()}`);
  return parts.length
    ? parts.join('\n')
    : `Сборка и выпуск релиза «${card.name}» продукта «${card.productName}».`;
}

/** Прочитать живую страницу релиза для вики проекта (GitLab #398, Figma 461:6210). */
export async function readWikiReleasePage(boardId: number, viewer: Viewer): Promise<WikiReleasePageData | null> {
  assertWikiStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const [card, tasksData] = await Promise.all([
      readReleaseCard(viewer, boardId),
      readReleaseTasks(viewer, boardId),
    ]);
    if (!card || !tasksData) return null;

    const taskIds = tasksData.tasks.map((t) => t.id);
    const parentByTask = new Map<number, number | null>();
    const pointsByTask = new Map<number, number>();
    if (taskIds.length) {
      const params: unknown[] = [acc, taskIds];
      const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, taskIds));
      const { rows } = await pool.query<{ id: string; parent_id: string | null; est: string | null }>(
        `SELECT r.id, r.parent_id,
                COALESCE(
                  ${visibleDataSql(viewer.role, 'r.object_type_id', 'estimate', "NULLIF(btrim(COALESCE(r.data->>'estimate', '')), '')")},
                  ${visibleDataSql(viewer.role, 'r.object_type_id', 'storyPoints', "NULLIF(btrim(COALESCE(r.data->>'storyPoints', '')), '')")}
                ) AS est
           FROM records r
          WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
        params,
      );
      for (const r of rows) {
        const id = Number(r.id);
        parentByTask.set(id, r.parent_id ? Number(r.parent_id) : null);
        const pts = r.est ? Number(r.est) : 0;
        if (Number.isFinite(pts) && pts > 0) pointsByTask.set(id, pts);
      }
    }

    const parentIds = [...new Set([...parentByTask.values()].filter((id): id is number => id != null))];
    const parentTitles = new Map<number, string>();
    if (parentIds.length) {
      const pParams: unknown[] = [acc, parentIds];
      const pScope = recordReadScopeSql(viewer, pParams, await readScopeForRecords(viewer, parentIds));
      const { rows } = await pool.query<{ id: string; title: string }>(
        `SELECT r.id, r.title FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${pScope}`,
        pParams,
      );
      for (const r of rows) parentTitles.set(Number(r.id), r.title);
    }

    const groupBuckets = new Map<string, { epicId: number | null; title: string; subtitle: string; closed: number; total: number }>();
    let pointsTotal = 0;
    let pointsDone = 0;
    let foundBugsCount = 0;
    let openFoundBugsCount = 0;
    for (const t of tasksData.tasks) {
      const pts = pointsByTask.get(t.id) ?? 0;
      pointsTotal += pts;
      if (t.closed) pointsDone += pts;
      if (t.foundIn) {
        foundBugsCount += 1;
        if (!t.closed) openFoundBugsCount += 1;
      }
      const parentId = parentByTask.get(t.id) ?? null;
      const visibleParentTitle = parentId != null ? parentTitles.get(parentId) ?? null : null;
      const key = visibleParentTitle ? `epic:${parentId}` : (t.projectName && t.projectName !== card.productName ? `proj:${t.projectName}` : 'other');
      const bucket = groupBuckets.get(key) ?? {
        epicId: visibleParentTitle ? parentId : null,
        title: visibleParentTitle ?? (key.startsWith('proj:') ? t.projectName! : 'Остальное'),
        subtitle: visibleParentTitle ? 'эпик релиза' : key.startsWith('proj:') ? 'задачи проекта' : 'задачи без эпика',
        closed: 0,
        total: 0,
      };
      bucket.total += 1;
      if (t.closed) bucket.closed += 1;
      groupBuckets.set(key, bucket);
    }

    const groups: WikiReleaseGroup[] = [...groupBuckets.values()]
      .sort((a, b) => Number(a.title === 'Остальное') - Number(b.title === 'Остальное') || b.total - a.total)
      .map((g) => ({
        ...g,
        percent: g.total > 0 ? Math.round((g.closed / g.total) * 100) : 0,
      }));

    const visibleSql = wikiVisibleSql('p.id', '$1', viewer);
    const [boardMetaRes, linkedPageRes, testDeploy, productRights] = await Promise.all([
      pool.query<{ updated_at: Date }>(
        `SELECT COALESCE(updated_at, created_at) AS updated_at FROM boards WHERE account_id = $1 AND id = $2`,
        [acc, boardId],
      ),
      pool.query<{ id: string; updated_at: Date; updated_by_name: string | null }>(
        `SELECT p.id, p.updated_at, ${displayNameSql('u')} AS updated_by_name
           FROM dev_wiki_pages p
           LEFT JOIN users u ON u.id = p.updated_by AND u.account_id = p.account_id
          WHERE p.account_id = $1 AND p.space = 'wiki' AND p.archived_at IS NULL AND p.release_board_id = $2 AND ${visibleSql}
          LIMIT 1`,
        [acc, boardId],
      ),
      readLatestTestDeployForProduct(acc, viewer, card.productId),
      rightsOfViewer(card.productId, viewer),
    ]);

    const linked = linkedPageRes.rows[0] ?? null;
    const pageId = linked ? Number(linked.id) : null;
    let canEdit = card.canRun || isManagerRole(viewer.role) || productRights?.edit === true;
    if (pageId != null) {
      const facts = await wikiFactsForViewer(pageId, acc, viewer);
      canEdit = wikiEditVerdict(viewer, facts).ok;
    }

    const incidents = foundBugsCount > 0
      ? `Найдено багов в релизе: ${foundBugsCount}${openFoundBugsCount > 0 ? `, из них открыто ${openFoundBugsCount}` : ', все закрыты'}.`
      : 'Критических инцидентов и откатов по релизу не зафиксировано.';
    const technicalChanges = `В релизе ${card.total} задач (закрыто ${card.closed}). Подробности технических изменений можно дописать кнопкой «Править».`;

    const related: WikiReleaseRelatedLink[] = [
      {
        kind: 'release',
        title: `Релиз ${card.version || card.name}`,
        subtitle: 'сборка и задачи',
        boardId: card.boardId,
      },
    ];
    if (testDeploy) {
      related.push({
        kind: 'version',
        title: `Версия ${testDeploy.version}`,
        subtitle: 'что на тесте',
        productId: card.productId,
        versionKey: testDeploy.versionKey,
      });
    }

    const title = card.version ? `${card.version} · ${card.name}` : card.name;
    return {
      boardId: card.boardId,
      releaseId: card.id,
      productId: card.productId,
      productName: card.productName,
      title,
      version: card.version,
      state: card.state,
      pageId,
      canEdit,
      updatedAt: new Date(linked?.updated_at ?? boardMetaRes.rows[0]?.updated_at ?? new Date()).toISOString(),
      updatedByName: linked?.updated_by_name || card.owner?.name || null,
      kpi: {
        percent: card.percent,
        closed: card.closed,
        total: card.total,
        pointsDone,
        pointsTotal,
        endsOn: card.endsOn,
        forecastDate: card.forecast?.p85 ?? card.forecast?.p50 ?? null,
        testVersion: testDeploy?.version ?? null,
        testVersionAt: testDeploy?.at ?? null,
        testVersionKey: testDeploy?.versionKey ?? null,
      },
      goal: composeReleaseGoal(card),
      groups,
      technicalChanges,
      incidents,
      related,
    };
  });
}

/**
 * Гарантирует существование реальной страницы в dev_wiki_pages для релиза:
 *   * требует прав на правку релиза/продукта (наблюдатели не материализуют страницу);
 *   * для приватного продукта создаёт страницу с access_mode = 'restricted' и правами
 *     только допущенным участникам, исключая утечку в общую вики;
 *   * выдаёт level = 'edit' владельцу релиза и редакторам продукта, чтобы не запирать правку на одном авторе;
 *   * проходит проверку секретов (0254) и лимит страниц;
 *   * не раскрывает ID скрытой (admin_only/restricted) страницы.
 */
export async function ensureWikiReleasePage(boardId: number, viewer: Viewer): Promise<{ pageId: number; created: boolean }> {
  assertWikiStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const [card, pageData] = await Promise.all([
      readReleaseCard(viewer, boardId),
      readWikiReleasePage(boardId, viewer),
    ]);
    if (!card || !pageData) throw httpError(404, 'Релиз не найден');
    if (pageData.pageId != null) return { pageId: pageData.pageId, created: false };

    if (!card.canRun && !isManagerRole(viewer.role)) {
      await assertMayChangeTask(card.productId, viewer.userId);
    }

    const html = buildDefaultReleaseHtml({
      goal: pageData.goal,
      technicalChanges: pageData.technicalChanges,
      incidents: pageData.incidents,
    });
    const blocks = [{ type: 'text' as const, html }];
    const blocksJson = JSON.stringify(blocks);
    const safeTitle = pageData.title.slice(0, 200);
    const lockKey = `${acc}:${boardId}`;

    return tx(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('dev_wiki_release_page'), hashtext($1))`, [lockKey]);
      const existing = (await client.query<{ id: string }>(
        `SELECT id FROM dev_wiki_pages
          WHERE account_id = $1 AND release_board_id = $2 AND archived_at IS NULL
          LIMIT 1`,
        [acc, boardId],
      )).rows[0];
      if (existing) {
        const existingId = Number(existing.id);
        await assertWikiReadable(existingId, viewer, client);
        return { pageId: existingId, created: false };
      }

      await assertNoFreshWikiSecret(client, viewer, { title: safeTitle, blocksJson }, null, acc);

      // Проверяем приватность продукта: закрытый продукт никогда не попадает в открытую вики.
      const accessRow = (await client.query<{ mode: 'all' | 'private' | 'selected'; owner_id: string | null }>(
        `SELECT mode, owner_id FROM project_access WHERE account_id = $1 AND project_id = $2`,
        [acc, card.productId],
      )).rows[0];
      const isRestricted = accessRow != null && accessRow.mode !== 'all';
      const editorGrantIds = new Set<number>();
      if (isRestricted) {
        if (accessRow.owner_id) {
          const ownerId = Number(accessRow.owner_id);
          if (ownerId !== viewer.userId) editorGrantIds.add(ownerId);
        }
        if (accessRow.mode === 'selected') {
          const { rows: allowedUsers } = await client.query<{ user_id: string }>(
            `SELECT user_id FROM project_access_users WHERE account_id = $1 AND project_id = $2`,
            [acc, card.productId],
          );
          for (const u of allowedUsers) {
            const uid = Number(u.user_id);
            if (uid !== viewer.userId) editorGrantIds.add(uid);
          }
        }
      } else {
        if (card.owner?.active && card.owner.id !== viewer.userId) editorGrantIds.add(card.owner.id);
        if (accessRow?.owner_id) {
          const ownerId = Number(accessRow.owner_id);
          if (ownerId !== viewer.userId) editorGrantIds.add(ownerId);
        }
        // В открытом продукте выдаём право правки участникам/ответственным продукта (не наблюдателям),
        // чтобы страница релиза не замыкалась на первом нажавшем «Править».
        const { rows: teamEditors } = await client.query<{ user_id: string }>(
          `SELECT DISTINCT user_id FROM record_assignees WHERE record_id = $1 AND role <> 'auditor'`,
          [card.productId],
        );
        for (const u of teamEditors) {
          const uid = Number(u.user_id);
          if (uid !== viewer.userId) editorGrantIds.add(uid);
        }
      }

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO dev_wiki_pages (
           account_id, title, blocks, position, parent_id, kind, space,
           access_mode, project_id, release_board_id, created_by, updated_by
         )
         SELECT $1, $2, $3::jsonb,
                COALESCE((SELECT MAX(position) + 1 FROM dev_wiki_pages WHERE account_id = $1 AND space = 'wiki' AND parent_id IS NULL), 0),
                NULL, 'page', 'wiki', $4, $5, $6, $7, $7
          WHERE (SELECT COUNT(*) FROM dev_wiki_pages WHERE account_id = $1) < $8
         RETURNING id`,
        [acc, safeTitle, blocksJson, isRestricted ? 'restricted' : 'all', card.productId, boardId, viewer.userId, MAX_WIKI_PAGES],
      );
      if (!rows[0]) throw httpError(400, tr('Не больше {v0} страниц', { v0: MAX_WIKI_PAGES }));
      const pageId = Number(rows[0].id);

      const grants = [...editorGrantIds];
      if (grants.length) {
        await client.query(
          `INSERT INTO dev_wiki_access (account_id, page_id, user_id, level, granted_by)
           SELECT $1, $2, u.uid, 'edit', $3
             FROM unnest($4::bigint[]) AS u(uid)
             JOIN users usr
               ON usr.id = u.uid
              AND usr.account_id = $1
              AND usr.status = 'active'
              AND usr.kind = 'staff'
              AND usr.type = 'user'
           ON CONFLICT DO NOTHING`,
          [acc, pageId, viewer.userId, grants],
        );
      }

      await syncWikiLinks(client, acc, pageId, blocks, { isNew: true });
      return { pageId, created: true };
    });
  });
}
