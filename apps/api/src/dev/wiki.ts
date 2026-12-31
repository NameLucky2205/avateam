// Вики разработки: страницы из блоков, среди которых живут блоки состояния
// досок.
//
// Текстовые блоки чистятся тем же санитайзером, что и страницы записей, —
// раздельные правила для «той же самой разметки» со временем разъезжаются, и
// дыра появляется в том из двух мест, куда реже смотрят.
//
// Блоки досок хранятся ссылкой {boardId, view} и считаются при каждом чтении:
// смысл вики-блока — показывать доску такой, какая она сейчас, а не какой была
// при сохранении страницы.
import { z } from 'zod';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { sanitizePageHtml } from '../record-page/model.js';
import { listBoards, boardCards, boardSummary, type BoardSummary } from './boards.js';
import type { Viewer } from '../records.js';
import { dropUnreferenced } from '../files/gc.js';
import { assertHelpdeskKnowledgeManager, canReadHelpdeskKnowledge, helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import { placeAmongSiblings } from './wiki-order.js';
import {
  assertNoFreshWikiSecret, assertWikiBranchEditable, assertWikiDeletable, assertWikiEditable, assertWikiParentVisible, assertWikiReadable,
  assertWikiStaff, closedWikiIdsSql, deniedWikiIdsSql, editGrantWikiIdsSql, listedWikiIdsSql, lostRestrictedProjects,
  restrictedProjectsForIds, restrictedProjectSeedIds, wikiFactsForViewer, wikiPageFacts, wikiVisibleSql,
} from './wiki-access.js';
import {
  canEditWiki, canReadWiki, templateCopyAdminOnly, wikiAccessManageVerdict, wikiAdminOnlyVerdict, wikiDeleteVerdict,
  wikiTemplateProjectScopeVerdict, WIKI_PRIVATE_PROJECT_MOVE_DENIED, type WikiSpace,
} from './wiki-rights.js';
import { isManagerRole } from '../record-rights.js';
import { wikiBlockItemSchema, wikiBlocksSchema, wikiBoardsSchema } from '../security/bounded-array.js';
import { assertProjectAccess } from './project-access.js';
import { USER_NAME } from './wiki-page-access.js';
import { syncWikiLinks } from './wiki-links.js';
import { t } from '@avateam/shared';

export type WikiFreshnessStatus = 'unverified' | 'verified' | 'review_due' | 'stale';

const OWNER_NAME_SQL = `COALESCE(NULLIF(btrim(COALESCE(ou.name, '') || ' ' || COALESCE(ou.surname, '')), ''), ou.login)`;

const ALL_TASKS = { taskScope: 'all' as const };


// Предел на аккаунт. Двести хватало, пока вики вели руками; перенос базы знаний
// из Weeek привёз 423 статьи за раз и упёрся в него. Ограничение осталось — оно
// ловит зациклившийся импорт, — но поднято до величины, за которой уже видно
// намерение, а не обычную работу.
const MAX_PAGES = 5000;

export const wikiKindSchema = z.enum(['page', 'folder']);
export type WikiKind = z.infer<typeof wikiKindSchema>;
export const wikiSpaceSchema = z.enum(['wiki', 'helpdesk']);

/**
 * Иконка статьи: эмодзи, цветной кружок или картинка из нашего хранилища.
 *
 * Картинка задаётся ключом, а не адресом: адрес — это чужой сервер, следящий
 * пиксель и обращение наружу при каждом открытии дерева. Ключ проверяется тем
 * же правилом, что и в санитайзере страницы.
 *
 * Эмодзи ограничено длиной, а не перечнем: символов тысячи, и держать их список
 * пришлось бы обновлять к каждому релизу Unicode. Длина же отсекает попытку
 * положить в «иконку» строку текста.
 */
export const iconSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('emoji'), char: z.string().trim().min(1).max(8) }),
  z.object({ kind: z.literal('color'), hex: z.string().regex(/^#[0-9a-fA-F]{6}$/) }),
  z.object({ kind: z.literal('image'), key: z.string().regex(/^[a-f0-9]{64}$/) }),
]);

export type WikiIcon = z.infer<typeof iconSchema>;

export const pageInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  blocks: wikiBlocksSchema,
  // Родитель в дереве вики: null/пропущено — страница в корне.
  parentId: z.number().int().positive().nullable().optional(),
  // Папка — контейнер для страниц и папок; по умолчанию создаётся статья.
  kind: wikiKindSchema.optional(),
  space: wikiSpaceSchema.optional(),
  // Привязка к проекту (NULL — общая вики компании, GitLab #309).
  projectId: z.number().int().positive().nullable().optional(),
  // Признак шаблона вики (GitLab #309).
  isTemplate: z.boolean().optional(),
});

/**
 * Точечная правка: переименовать, перенести, заменить текст статьи из редактора
 * страницы или набор живых блоков досок. Каждое поле независимо — редактор
 * автосохраняет только текст и не должен знать про остальное.
 */
export const pagePatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  parentId: z.number().int().positive().nullable().optional(),
  html: z.string().max(400_000).optional(),
  boards: wikiBoardsSchema.optional(),
  // null — снять иконку; отсутствие поля — не трогать.
  icon: iconSchema.nullable().optional(),
  // «Только администраторам» — ставит и снимает администратор (GitLab #134, 0213).
  adminOnly: z.boolean().optional(),
  // Привязка к проекту (GitLab #309).
  projectId: z.number().int().positive().nullable().optional(),
  // Флаг шаблона вики (GitLab #309).
  isTemplate: z.boolean().optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

export type WikiPagePatch = z.infer<typeof pagePatchSchema>;

/** Создать статью (или ветку) из выбранного шаблона (GitLab #309). */
export const createFromTemplateSchema = z.object({
  templateId: z.number().int().positive().safe(),
  title: z.string().trim().min(1).max(200).optional(),
  parentId: z.number().int().positive().nullable().optional(),
  projectId: z.number().int().positive().nullable().optional(),
  confirmScopeExpansion: z.boolean().optional(),
});

export type CreateFromTemplateInput = z.infer<typeof createFromTemplateSchema>;

/**
 * Перенос в дереве с местом среди соседей (жучок №80): родитель (null — корень)
 * и сосед, перед которым встать (null или нет поля — в конец).
 *
 * Отдельно от PATCH: «куда среди соседей» имеет смысл только вместе с
 * родителем, а в точечной правке поля независимы.
 */
export const pageMoveSchema = z.object({
  parentId: z.number().int().positive().nullable(),
  beforeId: z.number().int().positive().nullable().optional(),
});

export type WikiPageMove = z.infer<typeof pageMoveSchema>;

export type WikiBlockInput = z.infer<typeof wikiBlockItemSchema>;

/** Блок доски в отдаче: помимо ссылки — посчитанное состояние. */
export interface WikiBoardData {
  boardId: number;
  name: string | null;
  closedAt: string | null;
  view: 'columns' | 'summary';
  summary: BoardSummary | null;
  columns: Array<{ name: string; cards: Array<{ id: number; seq: number | null; title: string }> }>;
}

export type WikiBlock =
  | { type: 'text'; html: string }
  | ({ type: 'board' } & WikiBoardData);

export interface WikiPageMeta {
  id: number;
  title: string;
  position: number;
  updatedAt: string;
  parentId: number | null;
  kind: WikiKind;
  space: WikiSpace;
  icon: WikiIcon | null;
  archivedAt: string | null;
  isFavorite: boolean;
  /** Пометка «только администраторам» на самой странице (GitLab #134). */
  adminOnly: boolean;
  /** Закрыта — сама или через предка: видят только администраторы. */
  restricted: boolean;
  /** Смотрящий вправе править, переносить, архивировать и удалять её. */
  canEdit: boolean;
  /** 'restricted' — страница (с вложенным) закрыта списком доступа (0277). */
  accessMode?: 'all' | 'restricted';
  /** Смотрящий вправе настраивать доступ: автор страницы или администратор. */
  canManageAccess?: boolean;
  /** Смотрящий вправе удалить страницу: автор или администратор, не редактор по списку. */
  canDelete?: boolean;
  /** Привязка к проекту (NULL — общая вики компании, GitLab #309). */
  projectId?: number | null;
  /** Признак шаблона вики (GitLab #309). */
  isTemplate?: boolean;
  /** Владелец статьи, ответственный за её актуальность (GitLab #309). */
  ownerId?: number | null;
  ownerName?: string | null;
  freshnessStatus?: WikiFreshnessStatus;
  verifiedAt?: string | null;
  reviewDueAt?: string | null;
  reviewIntervalDays?: number | null;
  viewCount?: number;
  lastViewedAt?: string | null;
}

export interface WikiTemplateItem {
  id: number;
  title: string;
  kind: WikiKind;
  space: WikiSpace;
  icon: WikiIcon | null;
  projectId: number | null;
  projectTitle?: string | null;
  projectRestricted?: boolean;
  restricted?: boolean;
  listed?: boolean;
  updatedAt: string;
  childCount: number;
  excerpt: string;
}

export interface WikiPage extends WikiPageMeta {
  blocks: WikiBlock[];
  createdAt: string;
  createdByName: string | null;
  updatedByName: string | null;
}

/** Снимок версии страницы вики для просмотра истории и восстановления (GitLab #323). */
export interface WikiPageRevision {
  id: number;
  pageId: number;
  title: string;
  content: string;
  blocks: WikiBlockInput[];
  editedBy: number | null;
  editedByName: string | null;
  createdAt: string;
}

const MAX_REVISIONS_LIST = 100;

export function extractTextContent(blocks: readonly WikiBlockInput[]): string {
  return blocks
    .filter((b): b is { type: 'text'; html: string } => b.type === 'text')
    .map((b) => b.html)
    .join('');
}

function hasMeaningfulBlocks(blocks: readonly WikiBlockInput[]): boolean {
  return blocks.some((b) => (b.type === 'text' ? b.html.trim().length > 0 : true));
}

function blocksEqual(a: readonly WikiBlockInput[], b: readonly WikiBlockInput[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

interface WikiSnapshotRow {
  title: string;
  blocks: WikiBlockInput[];
  updatedAt: string | Date;
  updatedBy: number | null;
  createdBy: number | null;
}

/**
 * Записать ревизию при изменении заголовка, текста или блоков страницы.
 *
 * Если у страницы ещё не было снимков, но до правки уже было содержимое (или
 * сменился заголовок), сначала фиксируем исходное состояние, чтобы первую же
 * правку можно было откатить. На новой пустой странице две правки дают две
 * версии в истории. Повторное сохранение без изменений историю не засоряет.
 */
async function recordWikiRevision(
  client: Db,
  acc: number,
  pageId: number,
  prev: WikiSnapshotRow,
  nextTitle: string,
  nextBlocks: readonly WikiBlockInput[],
  actorId: number,
): Promise<void> {
  const prevBlocks = Array.isArray(prev.blocks) ? prev.blocks : [];
  const titleChanged = nextTitle !== prev.title;
  const blocksChanged = !blocksEqual(nextBlocks, prevBlocks);
  if (!titleChanged && !blocksChanged) return;

  const existing = (await client.query(
    'SELECT EXISTS (SELECT 1 FROM dev_wiki_revisions WHERE account_id = $1 AND page_id = $2) AS "hasAny"',
    [acc, pageId],
  )).rows[0] as { hasAny: boolean } | undefined;

  if (!existing?.hasAny && (hasMeaningfulBlocks(prevBlocks) || titleChanged)) {
    await client.query(
      `INSERT INTO dev_wiki_revisions (account_id, page_id, title, content, blocks, edited_by, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        acc, pageId, prev.title, extractTextContent(prevBlocks), JSON.stringify(prevBlocks),
        prev.updatedBy ?? prev.createdBy ?? null, prev.updatedAt,
      ],
    );
  }

  await client.query(
    `INSERT INTO dev_wiki_revisions (account_id, page_id, title, content, blocks, edited_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [acc, pageId, nextTitle, extractTextContent(nextBlocks), JSON.stringify(nextBlocks), actorId],
  );
}

/**
 * Всё дерево разом, включая архивные: прятать их — забота интерфейса, а второй
 * запрос за архивом означал бы два источника правды об одном дереве.
 * Избранное личное, поэтому считается от того, кто смотрит.
 *
 * Было (GitLab #134): фильтр только по аккаунту — клиентская учётка и любой
 * участник получали всё дерево, включая «Доступы». Стало: вики — сотрудникам,
 * закрытые ветки (admin_only, 0213) — только администраторам; права правки
 * считаются здесь же (canEdit), чтобы дерево не обещало лишнего.
 */
export async function listPages(
  viewer: Viewer,
  space: WikiSpace = 'wiki',
  opts?: { projectId?: number | null },
): Promise<WikiPageMeta[]> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  if (space === 'helpdesk' && !(await canReadHelpdeskKnowledge(viewer, acc))) {
    throw Object.assign(new Error('Нет доступа к базе знаний'), { status: 403 });
  }
  const projectId = opts?.projectId ?? null;
  if (projectId != null) {
    await assertProjectAccess(projectId, viewer);
  }
  const manager = isManagerRole(viewer.role);
  const teamAccess = space === 'helpdesk' && !manager ? helpdeskTeamAccessSql('$1', '$2') : 'TRUE';
  const params: unknown[] = [acc, viewer.userId, manager, space];
  let projectFilter = '';
  if (projectId != null) {
    params.push(projectId);
    projectFilter = ` AND p.project_id = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.position, p.updated_at AS "updatedAt", p.parent_id AS "parentId",
            p.kind, p.space, p.icon, p.archived_at AS "archivedAt",
            (f.user_id IS NOT NULL) AS "isFavorite",
            p.admin_only AS "adminOnly",
            (p.id IN ${closedWikiIdsSql('$1')}) AS restricted,
            ($3::boolean OR (p.space = 'wiki' AND (p.created_by IS NOT DISTINCT FROM $2::bigint
              OR p.owner_id IS NOT DISTINCT FROM $2::bigint
              ${manager ? '' : `OR p.id IN ${editGrantWikiIdsSql('$1', viewer)}`}))) AS "canEdit",
            p.access_mode AS "accessMode",
            (p.space = 'wiki' AND ($3::boolean OR p.created_by IS NOT DISTINCT FROM $2::bigint)) AS "canManageAccess",
            ($3::boolean OR (p.space = 'wiki' AND p.created_by IS NOT DISTINCT FROM $2::bigint)) AS "canDelete",
            p.project_id AS "projectId",
            p.is_template AS "isTemplate",
            p.owner_id AS "ownerId",
            ${OWNER_NAME_SQL} AS "ownerName",
            p.freshness_status AS "freshnessStatus",
            p.verified_at AS "verifiedAt",
            p.review_due_at AS "reviewDueAt",
            p.review_interval_days AS "reviewIntervalDays",
            p.view_count AS "viewCount",
            p.last_viewed_at AS "lastViewedAt"
       FROM dev_wiki_pages p
       LEFT JOIN users ou ON ou.id = p.owner_id
       LEFT JOIN dev_wiki_favorites f ON f.page_id = p.id AND f.user_id = $2
      WHERE p.account_id = $1 AND p.space = $4${projectFilter} AND ${wikiVisibleSql('p.id', '$1', viewer)} AND ${teamAccess}
      ORDER BY p.position, p.id`,
    params
  );
  return rows as WikiPageMeta[];
}

/**
 * Страница с посчитанными блоками досок.
 *
 * Удалённая доска не роняет страницу: блок остаётся с name=null, и читатель
 * видит «доска удалена», а не ошибку на всю вики.
 */
export async function getPage(id: number, viewer: Viewer, space: WikiSpace = 'wiki'): Promise<WikiPage | null> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  // Закрытая страница (или страница скрытого проекта) — как несуществующая (GitLab #134, #309).
  const facts = await wikiFactsForViewer(id, acc, viewer);
  if (!facts || facts.space !== space || !canReadWiki(viewer, facts)) return null;
  const teamAccess = space === 'helpdesk' && !isManagerRole(viewer.role) ? helpdeskTeamAccessSql('$2', '$3') : 'TRUE';
  const row = (await pool.query(
    `SELECT p.id, p.title, p.position, p.blocks, p.parent_id AS "parentId", p.kind,
            p.space, p.icon, p.archived_at AS "archivedAt", (f.user_id IS NOT NULL) AS "isFavorite",
            p.admin_only AS "adminOnly", p.access_mode AS "accessMode",
            p.project_id AS "projectId", p.is_template AS "isTemplate",
            p.owner_id AS "ownerId", ${OWNER_NAME_SQL} AS "ownerName",
            p.freshness_status AS "freshnessStatus",
            p.verified_at AS "verifiedAt", p.review_due_at AS "reviewDueAt",
            p.review_interval_days AS "reviewIntervalDays",
            p.view_count AS "viewCount", p.last_viewed_at AS "lastViewedAt",
            p.updated_at AS "updatedAt", p.created_at AS "createdAt",
            (cu.name || ' ' || cu.surname) AS "createdByName",
            (uu.name || ' ' || uu.surname) AS "updatedByName"
       FROM dev_wiki_pages p
       LEFT JOIN users cu ON cu.id = p.created_by
       LEFT JOIN users uu ON uu.id = p.updated_by
       LEFT JOIN users ou ON ou.id = p.owner_id
       LEFT JOIN dev_wiki_favorites f ON f.page_id = p.id AND f.user_id = $3
      WHERE p.id = $1 AND p.account_id = $2 AND p.space = $4 AND ${teamAccess}`,
    [id, acc, viewer.userId, space]
  )).rows[0] as (WikiPageMeta & {
    blocks: WikiBlockInput[]; createdAt: string;
    createdByName: string | null; updatedByName: string | null;
  }) | undefined;
  if (!row) return null;

  let viewCount = row.viewCount != null ? Number(row.viewCount) : undefined;
  let lastViewedAt = row.lastViewedAt ?? null;
  if (row.kind === 'page') {
    // Лёгкий учёт просмотров при открытии страницы (GitLab #309); best-effort.
    const bumped = await pool.query<{ viewCount: number; lastViewedAt: string }>(
      `UPDATE dev_wiki_pages
          SET view_count = view_count + 1,
              last_viewed_at = now()
        WHERE id = $1 AND account_id = $2
        RETURNING view_count AS "viewCount", last_viewed_at AS "lastViewedAt"`,
      [id, acc],
    ).catch(() => null);
    if (bumped?.rows?.[0]) {
      viewCount = Number(bumped.rows[0].viewCount);
      lastViewedAt = bumped.rows[0].lastViewedAt;
    }
  }

  // Блок доски в вики — общий итог доски, одинаковый для всех читателей, а не
  // личный срез «мои задачи» каждого (аудит 16.10.2026).
  const boards = row.blocks.some((block) => block.type === 'board')
    ? await listBoards(undefined, viewer, ALL_TASKS) : [];
  const blocks: WikiBlock[] = [];
  for (const b of row.blocks) {
    if (b.type === 'text') {
      blocks.push({ type: 'text', html: b.html });
      continue;
    }
    const board = boards.find((x) => x.id === b.boardId);
    if (!board) {
      blocks.push({
        type: 'board', boardId: b.boardId, name: null, closedAt: null,
        view: b.view, summary: null, columns: [],
      });
      continue;
    }
    const summary = await boardSummary(board.id, viewer, ALL_TASKS);
    let columns: WikiBoardData['columns'] = [];
    if (b.view === 'columns') {
      const cards = await boardCards(board.id, viewer, ALL_TASKS);
      columns = board.columns.map((c) => ({
        name: c.name,
        cards: cards
          .filter((card) => card.columnId === c.id)
          .map((card) => ({ id: card.id, seq: card.seq, title: card.title })),
      }));
    }
    blocks.push({
      type: 'board', boardId: board.id, name: board.name, closedAt: board.closedAt,
      view: b.view, summary, columns,
    });
  }

  return {
    id: row.id, title: row.title, position: row.position, updatedAt: row.updatedAt,
    parentId: row.parentId, kind: row.kind, space: row.space, icon: row.icon, archivedAt: row.archivedAt,
    isFavorite: row.isFavorite, adminOnly: row.adminOnly === true, restricted: facts.restricted,
    canEdit: canEditWiki(viewer, facts), accessMode: row.accessMode ?? 'all',
    canManageAccess: wikiAccessManageVerdict(viewer, facts).ok, canDelete: wikiDeleteVerdict(viewer, facts).ok,
    ...(row.projectId !== undefined ? { projectId: row.projectId == null ? null : Number(row.projectId) } : {}),
    ...(row.isTemplate !== undefined ? { isTemplate: row.isTemplate === true } : {}),
    ...(row.ownerId !== undefined ? { ownerId: row.ownerId == null ? null : Number(row.ownerId) } : {}),
    ...(row.ownerName !== undefined ? { ownerName: row.ownerName ?? null } : {}),
    ...(row.freshnessStatus !== undefined ? { freshnessStatus: row.freshnessStatus } : {}),
    ...(row.verifiedAt !== undefined ? { verifiedAt: row.verifiedAt ?? null } : {}),
    ...(row.reviewDueAt !== undefined ? { reviewDueAt: row.reviewDueAt ?? null } : {}),
    ...(row.reviewIntervalDays !== undefined ? { reviewIntervalDays: row.reviewIntervalDays == null ? null : Number(row.reviewIntervalDays) } : {}),
    ...(viewCount !== undefined ? { viewCount } : {}),
    ...(lastViewedAt !== null || row.lastViewedAt !== undefined ? { lastViewedAt } : {}),
    createdAt: row.createdAt,
    createdByName: row.createdByName, updatedByName: row.updatedByName,
    blocks,
  };
}

function cleanBlocks(blocks: WikiBlockInput[]): WikiBlockInput[] {
  return blocks.map((b) =>
    b.type === 'text' ? { type: 'text', html: sanitizePageHtml(b.html) } : b
  );
}

export async function createPage(
  input: z.infer<typeof pageInputSchema>, viewer: Viewer,
  options?: { accessMode: 'restricted'; onCreated: (client: Db, acc: number, pageId: number) => Promise<void> },
): Promise<WikiPageMeta> {
  assertWikiStaff(viewer);
  const actorId = viewer.userId;
  const acc = await accountId();
  const cleanedBlocks = cleanBlocks(input.blocks);
  const blocksJson = JSON.stringify(cleanedBlocks);
  return tx(async (client) => {
    let parentProjectId: number | null = null;
    if (input.parentId != null) {
      const parentRow = (await client.query<{ id: number; projectId: number | null }>(
        'SELECT id, project_id AS "projectId" FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR KEY SHARE',
        [input.parentId, acc],
      )).rows[0];
      parentProjectId = parentRow?.projectId == null ? null : Number(parentRow.projectId);
    }
    const parentSpace = await assertWikiParentVisible(input.parentId, viewer, client);
    const space = parentSpace ?? input.space ?? 'wiki';
    assertSameWikiSpace(input.space, space);
    if (space === 'helpdesk') assertHelpdeskKnowledgeManager(viewer);
    if (input.projectId != null) {
      await assertProjectAccess(input.projectId, viewer, client);
    }
    if (parentProjectId != null && input.projectId != null && parentProjectId !== input.projectId) {
      throw Object.assign(new Error('Страница не может принадлежать другому проекту, чем её родительская папка'), { status: 400 });
    }
    const resolvedProjectId = input.projectId !== undefined ? input.projectId : parentProjectId;
    // Пароль или ключ в названии и тексте — только руками администратора (GitLab #134, 0254).
    await assertNoFreshWikiSecret(client, viewer, { title: input.title, blocksJson }, null, acc);
    const row = (await client.query(
      `INSERT INTO dev_wiki_pages (
         account_id, title, blocks, position, updated_by, created_by, owner_id,
         parent_id, kind, space, access_mode, project_id, is_template
       )
       SELECT $1, $2, $3::jsonb,
              COALESCE((SELECT MAX(position)+1 FROM dev_wiki_pages WHERE account_id=$1 AND space=$8), 0),
              $4, $4, $4, $6, $7, $8, $9, $10, $11
        WHERE (SELECT COUNT(*) FROM dev_wiki_pages WHERE account_id=$1) < $5
       RETURNING id, title, position, updated_at AS "updatedAt", parent_id AS "parentId", kind, space,
                 icon, archived_at AS "archivedAt", false AS "isFavorite", admin_only AS "adminOnly",
                 project_id AS "projectId", is_template AS "isTemplate",
                 owner_id AS "ownerId", freshness_status AS "freshnessStatus",
                 view_count AS "viewCount"`,
      [acc, input.title, blocksJson, actorId, MAX_PAGES,
       input.parentId ?? null, input.kind ?? 'page', space, options?.accessMode ?? 'all',
       resolvedProjectId ?? null, input.isTemplate === true]
    )).rows[0] as Omit<WikiPageMeta, 'restricted' | 'canEdit'> | undefined;
    if (!row) throw Object.assign(new Error(t('Не больше {v0} страниц', { v0: MAX_PAGES })), { status: 400 });
    await syncWikiLinks(client, acc, row.id, cleanedBlocks, { isNew: true });
    await options?.onCreated(client, acc, row.id);
    const facts = await wikiPageFacts(row.id, acc, client);
    return { ...row, restricted: facts?.restricted === true, canEdit: true, ...(options && { accessMode: options.accessMode }) };
  });
}

/**
 * Перенос в дереве: родителем нельзя делать себя или своего потомка — иначе
 * ветка отрывается в цикл и пропадает из списка навсегда.
 */
/**
 * Родитель должен существовать и быть папкой.
 *
 * Список папок в форме мог устареть (папку удалили в другой вкладке), и статья
 * уезжала к несуществующему родителю: в дереве она пропадала, хотя запись
 * оставалась в базе.
 *
 * Раньше здесь требовалась именно папка. Требование снято: база знаний из Weeek
 * приехала деревом из статей внутри статей — «Продукт → Инциденты → Отчёт», и
 * запрет означал бы, что перенести такую ветку мышью нельзя, хотя она уже так
 * лежит. Папка осталась как отдельный вид узла (у неё нет текста), но родителем
 * теперь может быть любой узел.
 */
function assertSameWikiSpace(requested: WikiSpace | null | undefined, actual: WikiSpace): void {
  if (requested != null && requested !== actual) {
    throw Object.assign(new Error('Страницы разных разделов нельзя вложить друг в друга'), { status: 400 });
  }
}

async function assertParentFolder(db: Db, parentId: number | null | undefined, acc: number, space: WikiSpace): Promise<void> {
  if (parentId == null) return;
  const row = (await db.query(
    'SELECT space FROM dev_wiki_pages WHERE id = $1 AND account_id = $2', [parentId, acc]
  )).rows[0] as { space: WikiSpace } | undefined;
  if (!row) throw Object.assign(new Error('Родитель не найден — обновите список'), { status: 400 });
  assertSameWikiSpace(row.space, space);
}

async function assertNoCycle(db: Db, id: number, parentId: number | null | undefined, acc: number): Promise<void> {
  if (parentId == null) return;
  // path — страховка от уже испорченных данных: без неё рекурсия по кольцу
  // не заканчивается и держит соединение до таймаута.
  const cycle = (await db.query(
    `WITH RECURSIVE sub AS (
       SELECT id, ARRAY[id] AS path FROM dev_wiki_pages WHERE id = $1 AND account_id = $2
       UNION ALL
       SELECT p.id, sub.path || p.id FROM dev_wiki_pages p JOIN sub ON p.parent_id = sub.id
        WHERE p.account_id = $2 AND NOT p.id = ANY(sub.path)
     ) SELECT 1 FROM sub WHERE id = $3`,
    [id, acc, parentId]
  )).rowCount;
  if (cycle) throw Object.assign(new Error('Нельзя вложить страницу в саму себя или её подстраницу'), { status: 400 });
}

/**
 * Замок на переносимый узел и нового родителя в порядке id. Два встречных
 * переноса (A внутрь B и B внутрь A) иначе проверяют друг друга до записи и
 * вдвоём проходят — получается кольцо. Общий порядок замков исключает взаимную
 * блокировку.
 */
async function lockForMove(db: Db, id: number, parentId: number | null | undefined, acc: number): Promise<void> {
  const ids = parentId == null ? [id] : [id, parentId];
  await db.query(
    'SELECT id FROM dev_wiki_pages WHERE account_id = $1 AND id = ANY($2::bigint[]) ORDER BY id FOR UPDATE',
    [acc, ids]
  );
}

/** Родитель подставляется только из своих страниц: чужой id даёт NULL, а не утечку. */
function parentSetSql(paramIndex: number): string {
  return `parent_id = (SELECT id FROM dev_wiki_pages WHERE id = $${paramIndex} AND account_id = $2)`;
}

export async function updatePage(
  id: number, input: z.infer<typeof pageInputSchema>, viewer: Viewer
): Promise<boolean> {
  const acc = await accountId();
  const actorId = viewer.userId;
  // Править — автор и администратор; чужая закрытая — как несуществующая (GitLab #134).
  assertWikiStaff(viewer);
  if (!(await wikiPageFacts(id, acc))) return false;
  const facts = await assertWikiEditable(id, viewer);
  assertSameWikiSpace(input.space, facts.space);
  if (input.parentId !== undefined) await assertWikiParentVisible(input.parentId, viewer, pool, facts);

  return tx(async (client) => {
    let parentSet = '';
    const cleanedBlocks = cleanBlocks(input.blocks);
    const blocksJson = JSON.stringify(cleanedBlocks);
    // Замок до проверки: встречная правка не должна проскочить между ней и записью.
    const current = (await client.query(
      `SELECT title, blocks, updated_at AS "updatedAt", updated_by AS "updatedBy", created_by AS "createdBy"
         FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR UPDATE`,
      [id, acc],
    )).rows[0] as WikiSnapshotRow | undefined;
    if (!current) return false;
    await assertNoFreshWikiSecret(client, viewer, { title: input.title, blocksJson }, id, acc);
    const params: unknown[] = [id, acc, input.title, blocksJson, actorId];
    if (input.parentId !== undefined) {
      await lockForMove(client, id, input.parentId, acc);
      const lockedFacts = await assertWikiEditable(id, viewer, client);
      await assertWikiParentVisible(input.parentId, viewer, client, lockedFacts);
      await assertParentFolder(client, input.parentId, acc, facts.space);
      await assertNoCycle(client, id, input.parentId, acc);
      params.push(input.parentId);
      parentSet = `, ${parentSetSql(params.length)}`;
    }

    const res = await client.query(
      `UPDATE dev_wiki_pages
          SET title = $3, blocks = $4::jsonb, updated_at = now(), updated_by = $5${parentSet}
        WHERE id = $1 AND account_id = $2`,
      params
    );
    const updated = (res.rowCount ?? 0) > 0;
    if (updated) {
      await recordWikiRevision(client, acc, id, current, input.title, cleanedBlocks, actorId);
      await syncWikiLinks(client, acc, id, cleanedBlocks);
    }
    return updated;
  });
}

/**
 * Блоки после точечной правки: текст статьи — одним блоком впереди, живые
 * блоки досок — за ним. Что в правке не пришло, берётся из прежних блоков.
 */
export function mergeBlocks(
  existing: readonly WikiBlockInput[],
  patch: Pick<WikiPagePatch, 'html' | 'boards'>
): WikiBlockInput[] {
  const text: WikiBlockInput[] = patch.html !== undefined
    ? [{ type: 'text', html: patch.html }]
    : existing.filter((b) => b.type === 'text');
  const boards: WikiBlockInput[] = patch.boards !== undefined
    ? patch.boards.map((b) => ({ type: 'board', boardId: b.boardId, view: b.view }))
    : existing.filter((b) => b.type === 'board');
  return [...text, ...boards];
}

/** Точечная правка. null — страницы нет. */
export async function patchPage(
  id: number, patch: WikiPagePatch, viewer: Viewer
): Promise<{ updatedAt: string } | null> {
  const acc = await accountId();
  const actorId = viewer.userId;
  assertWikiStaff(viewer);
  if (!(await wikiPageFacts(id, acc))) return null;
  const facts = await assertWikiEditable(id, viewer);
  if (patch.adminOnly !== undefined) {
    const verdict = wikiAdminOnlyVerdict(viewer);
    if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
  }
  if (patch.parentId !== undefined) await assertWikiParentVisible(patch.parentId, viewer, pool, facts);
  if (patch.projectId !== undefined) {
    if (patch.projectId !== null) {
      await assertProjectAccess(patch.projectId, viewer);
    }
    const nextParentId = patch.parentId !== undefined ? patch.parentId : (facts.parentId ?? null);
    const nextParentFacts = nextParentId != null ? await wikiPageFacts(nextParentId, acc) : null;
    const nextProjectIds = [
      ...(patch.projectId != null ? [patch.projectId] : []),
      ...(nextParentFacts?.ancestorProjectIds ?? []),
    ];
    const lost = await lostRestrictedProjects(pool, facts.ancestorProjectIds ?? [], nextProjectIds);
    if (lost.some((s) => s.ownerId !== viewer.userId)) {
      throw Object.assign(new Error(WIKI_PRIVATE_PROJECT_MOVE_DENIED), { status: 403 });
    }
  }

  return tx(async (client) => {
    const sets: string[] = [];
    const params: unknown[] = [id, acc, actorId];
    if (patch.title !== undefined) {
      params.push(patch.title);
      sets.push(`title = $${params.length}`);
    }
    if (patch.parentId !== undefined) {
      await lockForMove(client, id, patch.parentId, acc);
      const lockedFacts = await assertWikiEditable(id, viewer, client);
      await assertWikiParentVisible(patch.parentId, viewer, client, lockedFacts);
      await assertParentFolder(client, patch.parentId, acc, facts.space);
      await assertNoCycle(client, id, patch.parentId, acc);
      params.push(patch.parentId);
      sets.push(parentSetSql(params.length));
    }
    if (patch.icon !== undefined) {
      params.push(patch.icon === null ? null : JSON.stringify(patch.icon));
      sets.push(`icon = $${params.length}::jsonb`);
    }
    if (patch.adminOnly !== undefined) {
      params.push(patch.adminOnly);
      sets.push(`admin_only = $${params.length}::boolean`);
    }
    if (patch.projectId !== undefined) {
      const lockedFacts = await assertWikiEditable(id, viewer, client);
      const nextParentId = patch.parentId !== undefined ? patch.parentId : (lockedFacts.parentId ?? null);
      const nextParentFacts = nextParentId != null ? await wikiPageFacts(nextParentId, acc, client) : null;
      const nextProjectIds = [
        ...(patch.projectId != null ? [patch.projectId] : []),
        ...(nextParentFacts?.ancestorProjectIds ?? []),
      ];
      const lost = await lostRestrictedProjects(client, lockedFacts.ancestorProjectIds ?? [], nextProjectIds);
      if (lost.some((s) => s.ownerId !== viewer.userId)) {
        throw Object.assign(new Error(WIKI_PRIVATE_PROJECT_MOVE_DENIED), { status: 403 });
      }
      params.push(patch.projectId);
      sets.push(`project_id = $${params.length}::bigint`);
    }
    if (patch.isTemplate !== undefined) {
      params.push(patch.isTemplate);
      sets.push(`is_template = $${params.length}::boolean`);
    }
    const blocksChanged = patch.html !== undefined || patch.boards !== undefined;
    let snapshotPrev: WikiSnapshotRow | undefined;
    let nextTitle = '';
    let nextBlocks: WikiBlockInput[] | undefined;
    if (blocksChanged || patch.title !== undefined) {
      // Чтение и запись — в одной транзакции под замком строки: две правки
      // (текст из редактора и блок доски) не должны затирать друг друга, а
      // встречная — проскочить между проверкой на пароль и записью.
      const current = (await client.query(
        `SELECT title, blocks, updated_at AS "updatedAt", updated_by AS "updatedBy", created_by AS "createdBy"
           FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR UPDATE`,
        [id, acc],
      )).rows[0] as WikiSnapshotRow | undefined;
      if (!current) return null;
      snapshotPrev = current;
      nextTitle = patch.title ?? current.title;
      nextBlocks = blocksChanged ? cleanBlocks(mergeBlocks(current.blocks, patch)) : current.blocks;
      const blocksJson = JSON.stringify(nextBlocks);
      await assertNoFreshWikiSecret(client, viewer, { title: nextTitle, blocksJson }, id, acc);
      if (blocksChanged) {
        params.push(blocksJson);
        sets.push(`blocks = $${params.length}::jsonb`);
      }
    }
    if (sets.length === 0) return null;

    const row = (await client.query(
      `UPDATE dev_wiki_pages
          SET ${sets.join(', ')}, updated_at = now(), updated_by = $3
        WHERE id = $1 AND account_id = $2
        RETURNING updated_at AS "updatedAt"`,
      params
    )).rows[0] as { updatedAt: string } | undefined;
    if (row && snapshotPrev && nextBlocks) {
      await recordWikiRevision(client, acc, id, snapshotPrev, nextTitle, nextBlocks, actorId);
      if (blocksChanged) {
        await syncWikiLinks(client, acc, id, nextBlocks);
      }
    }
    return row ?? null;
  });
}

/**
 * Перенос узла под родителя и на место среди соседей. null — страницы нет.
 *
 * Было: дерево умело только «вложить внутрь», порядок соседей не менялся
 * никак, а поднять подстатью наверх можно было лишь бросив её на полоску
 * «в корень» внизу длинного списка (жучок №80). Стало: узел встаёт перед
 * названным соседом, а соседи нового родителя перенумеровываются подряд.
 *
 * Права и проверки — те же, что у переноса через PATCH: свой аккаунт,
 * существующий родитель, не в себя и не в своего потомка. Соседей
 * перенумеровываем под замком: два одновременных переноса в одну ветку иначе
 * раздают одинаковые позиции, и порядок «прыгает» между перезагрузками.
 */
export async function movePage(
  id: number, move: WikiPageMove, viewer: Viewer
): Promise<boolean> {
  const acc = await accountId();
  const actorId = viewer.userId;
  const parentId = move.parentId;
  // Переносит автор и администратор, и только в видимую ветку (GitLab #134).
  assertWikiStaff(viewer);
  if (!(await wikiPageFacts(id, acc))) return false;
  const facts = await assertWikiEditable(id, viewer);
  await assertWikiParentVisible(parentId, viewer, pool, facts);

  return tx(async (client) => {
    // Переносы с перенумерацией идут по одному на аккаунт. Замки строк соседей
    // берутся после замка самого узла, и два встречных переноса в корне иначе
    // ловят взаимную блокировку. Переносят редко — очередь незаметна.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('dev_wiki_order'), $1::int)", [acc]);
    await lockForMove(client, id, parentId, acc);
    const exists = (await client.query(
      'SELECT 1 FROM dev_wiki_pages WHERE id = $1 AND account_id = $2', [id, acc]
    )).rowCount;
    if (!exists) return false;
    const lockedFacts = await assertWikiEditable(id, viewer, client);
    await assertWikiParentVisible(parentId, viewer, client, lockedFacts);
    await assertParentFolder(client, parentId, acc, facts.space);
    await assertNoCycle(client, id, parentId, acc);

    const siblings = (await client.query(
      `SELECT id FROM dev_wiki_pages
        WHERE account_id = $1 AND parent_id IS NOT DISTINCT FROM $2::bigint AND space = $3
        ORDER BY position, id FOR UPDATE`,
      [acc, parentId, facts.space]
    )).rows.map((r: { id: number }) => r.id);
    // Встать перед закрытым соседом нельзя — для не-администратора его нет:
    // иначе ответ выдавал бы, что закрытая страница у родителя есть.
    const hiddenBefore = move.beforeId != null && !isManagerRole(viewer.role) && (await client.query(
      `SELECT 1 WHERE $1::bigint IN ${closedWikiIdsSql('$2')} OR $1::bigint IN ${deniedWikiIdsSql('$2', viewer)}`,
      [move.beforeId, acc]
    )).rowCount;
    const order = hiddenBefore ? null : placeAmongSiblings(siblings, id, move.beforeId ?? null);
    if (!order) {
      throw Object.assign(new Error('Соседняя страница не найдена — обновите список'), { status: 400 });
    }

    // Сам узел меняет родителя и отметку правки; соседи — только позицию.
    await client.query(
      `UPDATE dev_wiki_pages p
          SET position = o.ord - 1,
              parent_id = CASE WHEN p.id = $3 THEN $4::bigint ELSE p.parent_id END,
              updated_at = CASE WHEN p.id = $3 THEN now() ELSE p.updated_at END,
              updated_by = CASE WHEN p.id = $3 THEN $5::bigint ELSE p.updated_by END
         FROM unnest($2::bigint[]) WITH ORDINALITY AS o(id, ord)
        WHERE p.id = o.id AND p.account_id = $1`,
      [acc, order, id, parentId, actorId]
    );
    return true;
  });
}

/**
 * Дети удалённого узла поднимаются к его родителю, а не в корень: удалили
 * папку «Разработка» внутри «Продукт» — её страницы остались в «Продукт».
 * Один оператор: подъём и удаление либо происходят вместе, либо никак.
 */
export async function deletePage(id: number, viewer: Viewer): Promise<boolean> {
  const acc = await accountId();
  // Удаляет автор и администратор (GitLab #134); дети не удаляются, а поднимаются.
  assertWikiStaff(viewer);
  if (!(await wikiPageFacts(id, acc))) return false;
  // «Правка» по списку удаления не даёт (0277): только автор и администратор.
  await assertWikiDeletable(id, viewer);
  // Ключи картинок запоминаем до удаления: строки уйдут каскадом вместе со
  // страницей, и спросить о них будет уже не у кого. Сам файл делится с
  // вложениями записей и писем, поэтому удаляет его уборка, а не мы.
  const images = (await pool.query(
    'SELECT storage_key AS "storageKey" FROM dev_wiki_images WHERE page_id = $1 AND account_id = $2',
    [id, acc]
  )).rows as Array<{ storageKey: string }>;

  const res = await pool.query(
    `WITH gone AS (
       SELECT id, parent_id, admin_only, access_mode, created_by FROM dev_wiki_pages WHERE id = $1 AND account_id = $2
     ), kids AS (
       SELECT c.id, c.access_mode AS was FROM dev_wiki_pages c JOIN gone ON c.parent_id = gone.id WHERE c.account_id = $2
     ), lifted AS (
       -- Закрытость удаляемого узла переходит на детей: она наследуется от
       -- предка, и без этого удаление закрытой папки открыло бы её содержимое
       -- всем сотрудникам. Так с пометкой «только администраторам» (GitLab
       -- #134) и с доступом по списку (0277).
       UPDATE dev_wiki_pages c
          SET parent_id = gone.parent_id, admin_only = c.admin_only OR gone.admin_only,
              access_mode = CASE WHEN gone.access_mode = 'restricted' THEN 'restricted' ELSE c.access_mode END,
              updated_at = now()
         FROM gone
        WHERE c.parent_id = gone.id AND c.account_id = $2
        RETURNING c.id
     ), carried AS (
       -- Список закрытой папки переходит на поднятые открытые подстраницы, а
       -- её автор остаётся с правкой: иначе их видели бы только их авторы.
       -- Подстраница со своим списком живёт по нему — чужой ей не добавляем.
       INSERT INTO dev_wiki_access (account_id, page_id, user_id, team_id, level, granted_by)
       SELECT DISTINCT ON (kids.id, s.user_id, s.team_id) $2::bigint, kids.id, s.user_id, s.team_id, s.level, s.granted_by
         FROM kids JOIN gone ON gone.access_mode = 'restricted' AND kids.was = 'all'
        CROSS JOIN LATERAL (
          SELECT g.user_id, g.team_id, g.level, g.granted_by FROM dev_wiki_access g
           WHERE g.page_id = gone.id AND g.account_id = $2
          UNION ALL
          SELECT gone.created_by, NULL::bigint, 'edit'::text, gone.created_by WHERE gone.created_by IS NOT NULL
        ) s
        ORDER BY kids.id, s.user_id, s.team_id, (s.level = 'edit') DESC
       ON CONFLICT DO NOTHING
       RETURNING 1
     )
     DELETE FROM dev_wiki_pages WHERE id = $1 AND account_id = $2`,
    [id, acc]
  );
  const deleted = (res.rowCount ?? 0) > 0;
  if (deleted && images.length) {
    await dropUnreferenced(images.map((i) => i.storageKey));
  }
  return deleted;
}

/**
 * В архив и обратно — вместе со всей веткой.
 *
 * Архивировать раздел, оставив его подстраницы в дереве, значит потерять их:
 * родителя в списке нет, а сами они висят без пути. Поэтому метка ставится
 * рекурсивно, и снимается так же.
 */
export async function setArchived(id: number, archived: boolean, viewer: Viewer): Promise<number> {
  const acc = await accountId();
  // Ветка уезжает целиком — не-администратору только своя целиком (GitLab #134).
  assertWikiStaff(viewer);
  if (!(await wikiPageFacts(id, acc))) return 0;
  await assertWikiBranchEditable(id, viewer);
  const res = await pool.query(
    `WITH RECURSIVE branch AS (
       SELECT id, ARRAY[id] AS path FROM dev_wiki_pages WHERE id = $1 AND account_id = $2
       UNION ALL
       SELECT p.id, branch.path || p.id FROM dev_wiki_pages p JOIN branch ON p.parent_id = branch.id
        WHERE p.account_id = $2 AND NOT p.id = ANY(branch.path)
     )
     UPDATE dev_wiki_pages SET archived_at = $3, updated_at = now()
      WHERE account_id = $2 AND id IN (SELECT id FROM branch)`,
    [id, acc, archived ? new Date() : null]
  );
  return res.rowCount ?? 0;
}

/** Личная отметка «избранное». Повторное добавление ничего не ломает. */
export async function setFavorite(id: number, viewer: Viewer, on: boolean): Promise<boolean> {
  const acc = await accountId();
  const userId = viewer.userId;
  // В избранное — только видимую: иначе отметка подтверждала бы, что закрытая страница есть.
  await assertWikiReadable(id, viewer);
  if (!on) {
    const res = await pool.query(
      'DELETE FROM dev_wiki_favorites WHERE page_id = $1 AND user_id = $2 AND account_id = $3',
      [id, userId, acc]
    );
    return (res.rowCount ?? 0) > 0;
  }
  const res = await pool.query(
    `INSERT INTO dev_wiki_favorites (account_id, page_id, user_id)
     SELECT $3, p.id, $2 FROM dev_wiki_pages p WHERE p.id = $1 AND p.account_id = $3
     ON CONFLICT (page_id, user_id) DO NOTHING`,
    [id, userId, acc]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Копия статьи рядом с оригиналом — со всей веткой подстраниц.
 *
 * Дублируют обычно шаблон: «Отчёт о встрече» с заголовками и таблицей. Копия
 * без подстраниц была бы половиной шаблона, поэтому ветка копируется целиком,
 * а связи родителей перекладываются на новые идентификаторы.
 *
 * Картинки не копируем как файлы: содержимое в хранилище одно на всех по
 * sha256, поэтому в копии те же ключи — но своя строка dev_wiki_images, иначе
 * удаление оригинала утащило бы картинки из копии.
 */
export async function duplicatePage(id: number, viewer: Viewer): Promise<WikiPageMeta | null> {
  const acc = await accountId();
  const actorId = viewer.userId;
  assertWikiStaff(viewer);
  if (!(await wikiPageFacts(id, acc))) return null;
  const facts = await assertWikiReadable(id, viewer);
  if (facts.space === 'helpdesk') assertHelpdeskKnowledgeManager(viewer);
  // Копия ложится рядом с оригиналом — это запись в ту же папку: в закрытой
  // списком папке «просмотр» её не даёт (иначе читатель становился автором
  // копии и получал на неё все права, ревью 22.11.2026).
  const sourceParent = (await pool.query(
    'SELECT parent_id AS "parentId" FROM dev_wiki_pages WHERE id = $1 AND account_id = $2', [id, acc]
  )).rows[0] as { parentId: number | null } | undefined;
  await assertWikiParentVisible(sourceParent?.parentId ?? null, viewer);
  // Корневая закрытая списком страница: у неё нет папки, чьё право записи
  // проверить, — копировать её может тот, кто вправе её править.
  if (sourceParent?.parentId == null && facts.listed === true && !canEditWiki(viewer, facts)) {
    throw Object.assign(new Error('У вас доступ на просмотр: копировать эту страницу может тот, кто вправе её править'), { status: 403 });
  }

  return tx(async (client) => {
    // Закрытые подстраницы не-администратор не видит — и не копирует (GitLab #134).
    const branch = (await client.query(
      `WITH RECURSIVE sub AS (
         SELECT id, parent_id, ARRAY[id] AS path FROM dev_wiki_pages
          WHERE id = $1 AND account_id = $2
         UNION ALL
         SELECT p.id, p.parent_id, sub.path || p.id FROM dev_wiki_pages p JOIN sub ON p.parent_id = sub.id
          WHERE p.account_id = $2 AND p.archived_at IS NULL AND NOT p.id = ANY(sub.path)
       )
       SELECT p.id, p.parent_id AS "parentId", p.title, p.blocks, p.kind, p.icon, p.admin_only AS "adminOnly",
              p.project_id AS "projectId",
              (p.id IN ${listedWikiIdsSql('$2')}) AS listed, p.access_mode AS "accessMode"
         FROM dev_wiki_pages p JOIN sub ON sub.id = p.id
        WHERE ${wikiVisibleSql('p.id', '$2', viewer)}
        ORDER BY array_length(sub.path, 1), p.id`,
      [id, acc]
    )).rows as Array<{
      id: number; parentId: number | null; title: string;
      blocks: WikiBlockInput[]; kind: WikiKind; icon: WikiIcon | null; adminOnly: boolean;
      projectId: number | null;
      listed: boolean; accessMode: 'all' | 'restricted';
    }>;
    if (branch.length === 0) return null;

    const room = (await client.query(
      'SELECT COUNT(*)::int AS n FROM dev_wiki_pages WHERE account_id = $1', [acc]
    )).rows[0] as { n: number };
    if (room.n + branch.length > MAX_PAGES) {
      throw Object.assign(new Error(t('Не больше {v0} страниц', { v0: MAX_PAGES })), { status: 400 });
    }

    const idMap = new Map<number, number>();
    let head: WikiPageMeta | null = null;
    for (const src of branch) {
      const srcId = Number(src.id);
      const srcParentId = src.parentId == null ? null : Number(src.parentId);
      const parent = srcId === id ? srcParentId : (srcParentId == null ? null : idMap.get(srcParentId) ?? null);
      const title = srcId === id ? `${src.title} — копия`.slice(0, 200) : src.title;
      // Пометка «только администраторам» переезжает в копию: копия секрета —
      // тот же секрет. То же со списком доступа (0277): голова копии закрытой
      // списком страницы закрыта — её видит копировавший (он автор копии), а
      // доступ другим он выдаёт заново. Иначе копия выносила бы закрытое всем.
      const restricted = srcId === id ? src.listed === true : src.accessMode === 'restricted';
      const srcBlocks = Array.isArray(src.blocks) ? src.blocks : [];
      const row = (await client.query(
        `INSERT INTO dev_wiki_pages
           (account_id, title, blocks, position, updated_by, created_by, owner_id, parent_id, kind, icon, admin_only, space, access_mode, project_id, is_template)
         SELECT $1, $2, $3::jsonb,
                COALESCE((SELECT MAX(position)+1 FROM dev_wiki_pages WHERE account_id=$1 AND space=$9), 0),
                $4, $4, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, false
         RETURNING id, title, position, updated_at AS "updatedAt", parent_id AS "parentId",
                   kind, space, icon, archived_at AS "archivedAt", false AS "isFavorite",
                   admin_only AS "adminOnly", true AS "canEdit",
                   project_id AS "projectId", is_template AS "isTemplate", owner_id AS "ownerId"`,
        [acc, title, JSON.stringify(srcBlocks), actorId, parent, src.kind,
         src.icon ? JSON.stringify(src.icon) : null, src.adminOnly === true, facts.space,
         restricted ? 'restricted' : 'all', src.projectId ?? null]
      )).rows[0] as Omit<WikiPageMeta, 'restricted'>;
      const newId = Number(row.id);
      idMap.set(srcId, newId);
      head ??= { ...row, restricted: false };

      await syncWikiLinks(client, acc, newId, srcBlocks, { isNew: true });

      await client.query(
        `INSERT INTO dev_wiki_images
           (account_id, page_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
         SELECT account_id, $2, filename, mime_type, size_bytes, storage_key, sha256, $3
           FROM dev_wiki_images WHERE page_id = $1 AND account_id = $4
         ON CONFLICT (page_id, sha256) DO NOTHING`,
        [srcId, newId, actorId, acc]
      );
      await client.query(
        `INSERT INTO dev_wiki_attachments
           (account_id, page_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
         SELECT account_id, $2, filename, mime_type, size_bytes, storage_key, sha256, $3
           FROM dev_wiki_attachments WHERE page_id = $1 AND account_id = $4
         ON CONFLICT (page_id, sha256) DO NOTHING`,
        [srcId, newId, actorId, acc]
      );
    }
    return head;
  }).then(async (copy) => {
    if (!copy) return copy;
    const facts = await wikiPageFacts(copy.id, acc);
    return { ...copy, restricted: facts?.restricted === true };
  });
}

interface WikiRevisionRow {
  id: number | string;
  pageId: number | string;
  title: string;
  content: string;
  blocks: WikiBlockInput[];
  editedBy: number | string | null;
  editedByName: string | null;
  createdAt: string | Date;
}

/** История версий страницы вики (от новых к старым). Видит тот, кто читает страницу. */
export async function listPageRevisions(pageId: number, viewer: Viewer): Promise<WikiPageRevision[]> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT r.id, r.page_id AS "pageId", r.title, r.content, r.blocks,
            r.edited_by AS "editedBy", ${USER_NAME} AS "editedByName",
            r.created_at AS "createdAt"
       FROM dev_wiki_revisions r
       LEFT JOIN users u ON u.id = r.edited_by
      WHERE r.account_id = $1 AND r.page_id = $2
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT $3`,
    [acc, pageId, MAX_REVISIONS_LIST],
  )).rows as WikiRevisionRow[];

  return rows.map((r) => ({
    id: Number(r.id),
    pageId: Number(r.pageId),
    title: r.title,
    content: r.content,
    blocks: Array.isArray(r.blocks) ? r.blocks : [],
    editedBy: r.editedBy == null ? null : Number(r.editedBy),
    editedByName: r.editedByName ?? null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

/**
 * Восстановить страницу из выбранной ревизии (GitLab #323).
 *
 * Перед откатом сохраняем текущее состояние (если его ещё нет вверху истории),
 * затем применяем заголовок и блоки выбранной версии и добавляем запись о
 * восстановлении — ни одна версия не теряется.
 */
export async function restorePageRevision(
  pageId: number, revisionId: number, viewer: Viewer,
): Promise<WikiPage | null> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  if (!(await wikiPageFacts(pageId, acc))) return null;
  const facts = await assertWikiEditable(pageId, viewer);
  const actorId = viewer.userId;

  const restored = await tx(async (client) => {
    const current = (await client.query(
      `SELECT title, blocks, updated_at AS "updatedAt", updated_by AS "updatedBy", created_by AS "createdBy"
         FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR UPDATE`,
      [pageId, acc],
    )).rows[0] as WikiSnapshotRow | undefined;
    if (!current) return false;

    const target = (await client.query(
      `SELECT id, title, content, blocks
         FROM dev_wiki_revisions
        WHERE id = $1 AND page_id = $2 AND account_id = $3`,
      [revisionId, pageId, acc],
    )).rows[0] as { id: number | string; title: string; content: string; blocks: WikiBlockInput[] } | undefined;
    if (!target) return false;

    const rawBlocks: WikiBlockInput[] = Array.isArray(target.blocks) && target.blocks.length > 0
      ? target.blocks
      : (target.content ? [{ type: 'text', html: target.content }] : []);
    const nextBlocks = cleanBlocks(rawBlocks);
    const nextBlocksJson = JSON.stringify(nextBlocks);
    await assertNoFreshWikiSecret(client, viewer, { title: target.title, blocksJson: nextBlocksJson }, pageId, acc);

    const currentBlocks = Array.isArray(current.blocks) ? current.blocks : [];
    const latest = (await client.query(
      `SELECT title, blocks
         FROM dev_wiki_revisions
        WHERE account_id = $1 AND page_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [acc, pageId],
    )).rows[0] as { title: string; blocks: WikiBlockInput[] } | undefined;
    const latestBlocks = latest && Array.isArray(latest.blocks) ? latest.blocks : [];
    if (!latest || latest.title !== current.title || !blocksEqual(latestBlocks, currentBlocks)) {
      await client.query(
        `INSERT INTO dev_wiki_revisions (account_id, page_id, title, content, blocks, edited_by, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
        [
          acc, pageId, current.title, extractTextContent(currentBlocks), JSON.stringify(currentBlocks),
          current.updatedBy ?? current.createdBy ?? null, current.updatedAt,
        ],
      );
    }

    await client.query(
      `UPDATE dev_wiki_pages
          SET title = $3, blocks = $4::jsonb, updated_at = now(), updated_by = $5
        WHERE id = $1 AND account_id = $2`,
      [pageId, acc, target.title, nextBlocksJson, actorId],
    );

    if (target.title !== current.title || !blocksEqual(nextBlocks, currentBlocks)) {
      await client.query(
        `INSERT INTO dev_wiki_revisions (account_id, page_id, title, content, blocks, edited_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
        [acc, pageId, target.title, extractTextContent(nextBlocks), nextBlocksJson, actorId],
      );
    }
    await syncWikiLinks(client, acc, pageId, nextBlocks);

    return true;
  });

  if (!restored) return null;
  return getPage(pageId, viewer, facts.space);
}

/** Список доступных шаблонов вики (GitLab #309). */
export async function listTemplates(viewer: Viewer, space: WikiSpace = 'wiki'): Promise<WikiTemplateItem[]> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  if (space === 'helpdesk' && !(await canReadHelpdeskKnowledge(viewer, acc))) {
    throw Object.assign(new Error('Нет доступа к базе знаний'), { status: 403 });
  }
  const manager = isManagerRole(viewer.role);
  const teamAccess = space === 'helpdesk' && !manager ? helpdeskTeamAccessSql('$1', '$3') : 'TRUE';
  const visible = wikiVisibleSql('p.id', '$1', viewer);
  const { rows } = await pool.query<{
    id: number | string;
    title: string;
    kind: WikiKind;
    space: WikiSpace;
    icon: WikiIcon | null;
    projectId: number | string | null;
    ancestorProjectIds: Array<number | string> | null;
    projectTitle: string | null;
    restricted: boolean;
    listed: boolean;
    updatedAt: string | Date;
    childCount: number | string;
    excerpt: string | null;
  }>(
    `SELECT p.id, p.title, p.kind, p.space, p.icon,
            COALESCE(p.project_id, anc.inherited_project_id) AS "projectId",
            anc.ancestor_project_ids AS "ancestorProjectIds",
            pr.title AS "projectTitle",
            (p.id IN ${closedWikiIdsSql('$1')}) AS restricted,
            (p.id IN ${listedWikiIdsSql('$1')}) AS listed,
            p.updated_at AS "updatedAt",
            (
              SELECT COUNT(*)::int FROM dev_wiki_pages c
               WHERE c.account_id = p.account_id
                 AND c.parent_id = p.id
                 AND c.archived_at IS NULL
                 AND ${wikiVisibleSql('c.id', '$1', viewer)}
            ) AS "childCount",
            left(btrim(public.dev_wiki_blocks_plain_text(p.blocks)), 180) AS excerpt
       FROM dev_wiki_pages p
       LEFT JOIN LATERAL (
         WITH RECURSIVE up AS (
           SELECT a.id, a.parent_id, a.project_id, ARRAY[a.id] AS path
             FROM dev_wiki_pages a
            WHERE a.id = p.id AND a.account_id = p.account_id
           UNION ALL
           SELECT a.id, a.parent_id, a.project_id, up.path || a.id
             FROM dev_wiki_pages a JOIN up ON a.id = up.parent_id
            WHERE a.account_id = p.account_id AND NOT a.id = ANY(up.path)
         )
         SELECT (
                  SELECT u.project_id FROM up u
                   WHERE u.project_id IS NOT NULL
                   ORDER BY array_length(u.path, 1)
                   LIMIT 1
                ) AS inherited_project_id,
                ARRAY(SELECT DISTINCT u.project_id FROM up u WHERE u.project_id IS NOT NULL) AS ancestor_project_ids
       ) anc ON TRUE
       LEFT JOIN records pr
         ON pr.id = COALESCE(p.project_id, anc.inherited_project_id)
        AND pr.account_id = p.account_id
        AND pr.deleted_at IS NULL
      WHERE p.account_id = $1
        AND p.space = $2
        AND p.is_template = true
        AND p.archived_at IS NULL
        AND ${visible}
        AND ${teamAccess}
      ORDER BY p.title, p.id`,
    space === 'helpdesk' && !manager ? [acc, space, viewer.userId] : [acc, space],
  );
  const allProjectIds = rows.flatMap((r) =>
    Array.isArray(r.ancestorProjectIds)
      ? r.ancestorProjectIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
      : [],
  );
  const restrictedProjects = await restrictedProjectSeedIds(pool, allProjectIds);
  return rows.map((r) => {
    const ancestorIds = Array.isArray(r.ancestorProjectIds)
      ? r.ancestorProjectIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
      : [];
    return {
      id: Number(r.id),
      title: r.title,
      kind: r.kind === 'folder' ? 'folder' : 'page',
      space: r.space === 'helpdesk' ? 'helpdesk' : 'wiki',
      icon: r.icon ?? null,
      projectId: r.projectId == null ? null : Number(r.projectId),
      projectTitle: r.projectTitle ?? null,
      projectRestricted: ancestorIds.some((pid) => restrictedProjects.has(pid)),
      restricted: r.restricted === true,
      listed: r.listed === true,
      updatedAt: new Date(r.updatedAt).toISOString(),
      childCount: Number(r.childCount ?? 0),
      excerpt: (r.excerpt ?? '').replace(/\s+/g, ' ').trim(),
    };
  });
}

/**
 * Создать статью (или ветку) из шаблона (GitLab #309, #762, #763).
 *
 * Копирует сам шаблон и видимые подстраницы в выбранную папку/проект,
 * сбрасывает флаг `is_template = false`, назначает автора владельцем,
 * переносит ссылки на картинки/вложения и пересчитывает `dev_wiki_links`.
 * Сохраняет унаследованные ограничения «только администраторам» (#762),
 * доступ по списку и приватный проект шаблона и его подстраниц (#763).
 */
export async function createFromTemplate(
  input: CreateFromTemplateInput,
  viewer: Viewer,
): Promise<WikiPageMeta> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const actorId = viewer.userId;
  const facts = await assertWikiReadable(input.templateId, viewer);
  if (facts.space === 'helpdesk') assertHelpdeskKnowledgeManager(viewer);

  return tx(async (client) => {
    const tplFacts = await wikiFactsForViewer(input.templateId, acc, viewer, client);
    if (!tplFacts || !canReadWiki(viewer, tplFacts)) {
      throw Object.assign(new Error('Шаблон не найден'), { status: 404 });
    }
    const tplRow = (await client.query<{ isTemplate: boolean; space: WikiSpace }>(
      'SELECT is_template AS "isTemplate", space FROM dev_wiki_pages WHERE id = $1 AND account_id = $2',
      [input.templateId, acc],
    )).rows[0];
    if (!tplRow) {
      throw Object.assign(new Error('Шаблон не найден'), { status: 404 });
    }
    if (!tplRow.isTemplate) {
      throw Object.assign(new Error('Выбранная страница не отмечена как шаблон'), { status: 400 });
    }

    let parentAncestorProjectIds: number[] = [];
    let parentEffectiveProjectId: number | null = null;
    if (input.parentId != null) {
      await client.query(
        'SELECT id FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR KEY SHARE',
        [input.parentId, acc],
      );
    }
    const parentSpace = await assertWikiParentVisible(input.parentId ?? null, viewer, client);
    if (parentSpace != null) assertSameWikiSpace(tplRow.space, parentSpace);
    if (input.parentId != null) {
      const parentFacts = await wikiPageFacts(input.parentId, acc, client);
      parentAncestorProjectIds = parentFacts?.ancestorProjectIds ?? [];
      parentEffectiveProjectId = parentAncestorProjectIds[0] ?? null;
    }
    if (input.projectId != null) {
      await assertProjectAccess(input.projectId, viewer, client);
    }
    if (parentEffectiveProjectId != null && input.projectId != null && parentEffectiveProjectId !== input.projectId) {
      throw Object.assign(new Error('Страница не может принадлежать другому проекту, чем её родительская папка'), { status: 400 });
    }

    // #763: если шаблон принадлежит закрытому проекту (напрямую или через папку),
    // по умолчанию сохраняем этот проект, а вынос в более открытое место
    // разрешаем только создателю проекта с явным подтверждением.
    const sourceProjectIds = tplFacts.ancestorProjectIds ?? [];
    const sourceEffectiveProjectId = sourceProjectIds[0] ?? null;
    const sourceRestrictedProjects = await restrictedProjectsForIds(client, sourceProjectIds);
    const confirmScopeExpansion = input.confirmScopeExpansion === true;

    let targetProjectId: number | null;
    if (input.projectId !== undefined) {
      targetProjectId = input.projectId;
    } else if (parentEffectiveProjectId != null) {
      targetProjectId = parentEffectiveProjectId;
    } else if (sourceRestrictedProjects.length > 0 && sourceEffectiveProjectId != null) {
      targetProjectId = sourceEffectiveProjectId;
    } else {
      targetProjectId = null;
    }

    const destinationProjectIds = [
      ...(targetProjectId != null ? [targetProjectId] : []),
      ...parentAncestorProjectIds,
    ];
    if (sourceRestrictedProjects.length > 0) {
      const lost = await lostRestrictedProjects(client, sourceProjectIds, destinationProjectIds);
      const scopeVerdict = wikiTemplateProjectScopeVerdict(
        viewer,
        lost.map((s) => s.ownerId),
        confirmScopeExpansion,
      );
      if (!scopeVerdict.ok) {
        throw Object.assign(new Error(scopeVerdict.error), { status: scopeVerdict.status });
      }
    }

    const branch = (await client.query(
      `WITH RECURSIVE sub AS (
         SELECT id, parent_id, ARRAY[id] AS path FROM dev_wiki_pages
          WHERE id = $1 AND account_id = $2
         UNION ALL
         SELECT p.id, p.parent_id, sub.path || p.id FROM dev_wiki_pages p JOIN sub ON p.parent_id = sub.id
          WHERE p.account_id = $2 AND p.archived_at IS NULL AND NOT p.id = ANY(sub.path)
       )
       SELECT p.id, p.parent_id AS "parentId", p.title, p.blocks, p.kind, p.icon,
              p.admin_only AS "adminOnly",
              (p.id IN ${closedWikiIdsSql('$2')}) AS "closedRestricted",
              p.project_id AS "projectId",
              (p.id IN ${listedWikiIdsSql('$2')}) AS listed,
              p.access_mode AS "accessMode"
         FROM dev_wiki_pages p JOIN sub ON sub.id = p.id
        WHERE ${wikiVisibleSql('p.id', '$2', viewer)}
        ORDER BY array_length(sub.path, 1), p.id`,
      [input.templateId, acc],
    )).rows as Array<{
      id: number; parentId: number | null; title: string;
      blocks: WikiBlockInput[]; kind: WikiKind; icon: WikiIcon | null;
      adminOnly: boolean; closedRestricted: boolean;
      projectId: number | null;
      listed: boolean; accessMode: 'all' | 'restricted';
    }>;
    if (branch.length === 0) {
      throw Object.assign(new Error('Шаблон не найден'), { status: 404 });
    }

    const room = (await client.query(
      'SELECT COUNT(*)::int AS n FROM dev_wiki_pages WHERE account_id = $1',
      [acc],
    )).rows[0] as { n: number };
    if (room.n + branch.length > MAX_PAGES) {
      throw Object.assign(new Error(t('Не больше {v0} страниц', { v0: MAX_PAGES })), { status: 400 });
    }

    const idMap = new Map<number, number>();
    const inheritedPrivateProjectByNewId = new Map<number, number>();
    let head: WikiPageMeta | null = null;
    for (const src of branch) {
      const isRoot = Number(src.id) === input.templateId;
      const parent = isRoot ? (input.parentId ?? null) : (idMap.get(Number(src.parentId!)) ?? null);
      const title = isRoot ? (input.title?.trim() || src.title).slice(0, 200) : src.title;
      const restricted = isRoot ? src.listed === true : src.accessMode === 'restricted';
      // #762: унаследованное «только администраторам» сохраняется на корне копии.
      const adminOnly = templateCopyAdminOnly(
        isRoot,
        src.adminOnly === true,
        src.closedRestricted === true || tplFacts.restricted === true,
      );
      // #763: отдельная привязка подстраницы к закрытому проекту тоже не теряется.
      let nodeProjectId: number | null = targetProjectId ?? null;
      let preserveForDescendants: number | null = null;
      if (!isRoot) {
        const parentPrivateProject = parent != null ? (inheritedPrivateProjectByNewId.get(parent) ?? null) : null;
        const srcProjectId = src.projectId == null ? null : Number(src.projectId);
        if (srcProjectId != null) {
          const retainedForNode = [
            ...destinationProjectIds,
            ...(parentPrivateProject != null ? [parentPrivateProject] : []),
          ];
          const lostSub = await lostRestrictedProjects(client, [srcProjectId], retainedForNode);
          if (lostSub.length > 0) {
            const subRelease = wikiTemplateProjectScopeVerdict(
              viewer,
              lostSub.map((s) => s.ownerId),
              confirmScopeExpansion,
            );
            if (subRelease.ok) {
              nodeProjectId = parentPrivateProject ?? targetProjectId ?? null;
              preserveForDescendants = parentPrivateProject;
            } else {
              nodeProjectId = srcProjectId;
              preserveForDescendants = srcProjectId;
            }
          } else {
            nodeProjectId = parentPrivateProject ?? targetProjectId ?? null;
            preserveForDescendants = parentPrivateProject;
          }
        } else if (parentPrivateProject != null) {
          nodeProjectId = parentPrivateProject;
          preserveForDescendants = parentPrivateProject;
        }
      }
      const cleanedBlocks = cleanBlocks(Array.isArray(src.blocks) ? src.blocks : []);
      const row = (await client.query(
        `INSERT INTO dev_wiki_pages
           (account_id, title, blocks, position, updated_by, created_by, owner_id,
            parent_id, kind, icon, admin_only, space, access_mode, project_id, is_template, freshness_status)
         SELECT $1, $2, $3::jsonb,
                COALESCE((SELECT MAX(position)+1 FROM dev_wiki_pages WHERE account_id=$1 AND space=$9), 0),
                $4, $4, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, false, 'unverified'
         RETURNING id, title, position, updated_at AS "updatedAt", parent_id AS "parentId",
                   kind, space, icon, archived_at AS "archivedAt", false AS "isFavorite",
                   admin_only AS "adminOnly", true AS "canEdit",
                   project_id AS "projectId", is_template AS "isTemplate",
                   owner_id AS "ownerId", freshness_status AS "freshnessStatus", view_count AS "viewCount"`,
        [acc, title, JSON.stringify(cleanedBlocks), actorId, parent, src.kind,
         src.icon ? JSON.stringify(src.icon) : null, adminOnly, tplRow.space,
         restricted ? 'restricted' : 'all', nodeProjectId],
      )).rows[0] as Omit<WikiPageMeta, 'restricted'>;

      const newId = Number(row.id);
      idMap.set(Number(src.id), newId);
      if (preserveForDescendants != null) {
        inheritedPrivateProjectByNewId.set(newId, preserveForDescendants);
      }
      head ??= { ...row, restricted: false };

      await syncWikiLinks(client, acc, newId, cleanedBlocks, { isNew: true });
      await client.query(
        `INSERT INTO dev_wiki_images
           (account_id, page_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
         SELECT account_id, $2, filename, mime_type, size_bytes, storage_key, sha256, $3
           FROM dev_wiki_images WHERE page_id = $1 AND account_id = $4
         ON CONFLICT (page_id, sha256) DO NOTHING`,
        [src.id, row.id, actorId, acc],
      );
      await client.query(
        `INSERT INTO dev_wiki_attachments
           (account_id, page_id, filename, mime_type, size_bytes, storage_key, sha256, created_by)
         SELECT account_id, $2, filename, mime_type, size_bytes, storage_key, sha256, $3
           FROM dev_wiki_attachments WHERE page_id = $1 AND account_id = $4
         ON CONFLICT (page_id, sha256) DO NOTHING`,
        [src.id, row.id, actorId, acc],
      );
    }

    const headFacts = await wikiPageFacts(Number(head!.id), acc, client);
    return { ...head!, restricted: headFacts?.restricted === true };
  });
}
