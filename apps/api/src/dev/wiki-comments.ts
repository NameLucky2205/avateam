/*
 * Комментарии к странице вики (жучок №238, GitLab #194).
 *
 * Зачем: править страницу может автор и те, кому он выдал правку. Остальным
 * читателям нужно место, где сказать «в пункте 3 устарел срок», не трогая текст.
 *
 * Правила — wiki-rights.ts: читает и пишет тот, кто читает страницу; свой
 * комментарий правит только автор; удаляют автор комментария, автор страницы
 * и администратор. Видимость страницы — wiki-access.ts, та же, что у текста:
 * не допущенному комментарии закрытой страницы не отдаются (404).
 *
 * Текст — простой, без разметки: сервер хранит его как есть, клиент выводит
 * как текст, так что вставить в него разметку нельзя.
 */
import { z } from 'zod';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import type { Verdict } from '../record-rights.js';
import { assertWikiReadable, assertWikiStaff, wikiFactsForViewer } from './wiki-access.js';
import { USER_NAME } from './wiki-page-access.js';
import {
  wikiCommentDeleteVerdict, wikiCommentEditVerdict, wikiCommentQuotaVerdict, wikiCommentSecretVerdict, wikiReadVerdict,
  WIKI_COMMENTS_PER_PAGE, WIKI_NOT_FOUND, type WikiPageFacts,
} from './wiki-rights.js';

/** Комментарий — реплика, а не статья: длинное место — на самой странице. */
export const WIKI_COMMENT_MAX = 4000;
const COMMENT_NOT_FOUND = 'Комментарий не найден';
const GONE_AUTHOR = 'Учётная запись удалена';

export const wikiCommentInputSchema = z.object({
  text: z.string().trim().min(1, 'Напишите текст комментария')
    .max(WIKI_COMMENT_MAX, `Комментарий длиннее ${WIKI_COMMENT_MAX} знаков — сократите или вынесите на страницу`),
});
export type WikiCommentInput = z.infer<typeof wikiCommentInputSchema>;

export interface WikiComment {
  id: number;
  pageId: number;
  authorId: number | null;
  authorName: string;
  text: string;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

interface CommentRow {
  id: number;
  pageId: number;
  authorId: number | null;
  authorName: string | null;
  text: string;
  createdAt: Date;
  editedAt: Date | null;
}

const COLUMNS = `c.id, c.page_id AS "pageId", c.author_id AS "authorId", ${USER_NAME} AS "authorName",
  c.body AS text, c.created_at AS "createdAt", c.edited_at AS "editedAt"`;
const FROM = 'dev_wiki_comments c LEFT JOIN users u ON u.id = c.author_id';

function throwUnless(verdict: Verdict): void {
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
}

function toComment(row: CommentRow, viewer: Viewer, page: WikiPageFacts): WikiComment {
  const authorId = row.authorId == null ? null : Number(row.authorId);
  return {
    id: Number(row.id),
    pageId: Number(row.pageId),
    authorId,
    authorName: row.authorName ?? GONE_AUTHOR,
    text: row.text,
    createdAt: new Date(row.createdAt).toISOString(),
    editedAt: row.editedAt ? new Date(row.editedAt).toISOString() : null,
    canEdit: wikiCommentEditVerdict(viewer, page, authorId).ok,
    canDelete: wikiCommentDeleteVerdict(viewer, page, authorId).ok,
  };
}

async function assertNoSecret(text: string, db: Db = pool): Promise<void> {
  const row = (await db.query('SELECT wiki_text_has_secret($1) AS secret', [text])).rows[0] as { secret: boolean };
  throwUnless(wikiCommentSecretVerdict(row.secret === true));
}

/** Потолок ленты и частоты — до вставки (правило — wikiCommentQuotaVerdict). */
async function assertQuota(pageId: number, acc: number, viewer: Viewer, db: Db = pool): Promise<void> {
  const row = (await db.query(
    `SELECT (SELECT count(*)::int FROM dev_wiki_comments WHERE account_id = $1 AND page_id = $2) AS "onPage",
            (SELECT count(*)::int FROM dev_wiki_comments
              WHERE account_id = $1 AND author_id = $3 AND created_at > now() - interval '1 minute') AS mine`,
    [acc, pageId, viewer.userId]
  )).rows[0] as { onPage: number; mine: number };
  throwUnless(wikiCommentQuotaVerdict(row.onPage, row.mine));
}

/** Комментарий и факты его страницы глазами смотрящего; чужой или невидимый — 404. */
async function loadForViewer(commentId: number, viewer: Viewer): Promise<{ row: CommentRow; page: WikiPageFacts; acc: number }> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE c.id = $1 AND c.account_id = $2`, [commentId, acc]
  )).rows[0] as CommentRow | undefined;
  if (!row) throw Object.assign(new Error(COMMENT_NOT_FOUND), { status: 404 });
  const page = await wikiFactsForViewer(Number(row.pageId), acc, viewer);
  // Страница не видна — комментария как будто нет: тот же ответ, что на несуществующий.
  if (!wikiReadVerdict(viewer, page).ok) throw Object.assign(new Error(COMMENT_NOT_FOUND), { status: 404 });
  return { row, page: page!, acc };
}

/** Комментарии страницы по времени, старые сверху. Потолок ленты — её полный размер. */
export async function listWikiComments(pageId: number, viewer: Viewer): Promise<WikiComment[]> {
  const page = await assertWikiReadable(pageId, viewer);
  const rows = (await pool.query(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE c.page_id = $1 AND c.account_id = $2
      ORDER BY c.created_at, c.id LIMIT ${WIKI_COMMENTS_PER_PAGE}`,
    [pageId, await accountId()]
  )).rows as CommentRow[];
  return rows.map((r) => toComment(r, viewer, page));
}

export async function addWikiComment(pageId: number, input: WikiCommentInput, viewer: Viewer): Promise<WikiComment> {
  const page = await assertWikiReadable(pageId, viewer);
  await assertNoSecret(input.text);
  const acc = await accountId();
  await assertQuota(pageId, acc, viewer);
  // Страницу могли удалить между проверкой и вставкой: тогда строки не будет — 404, а не сбой внешнего ключа.
  const row = (await pool.query(
    `WITH c AS (
       INSERT INTO dev_wiki_comments (account_id, page_id, author_id, body)
       SELECT $1, p.id, $3, $4 FROM dev_wiki_pages p WHERE p.id = $2 AND p.account_id = $1
       RETURNING *
     )
     SELECT ${COLUMNS} FROM c LEFT JOIN users u ON u.id = c.author_id`,
    [acc, pageId, viewer.userId, input.text]
  )).rows[0] as CommentRow | undefined;
  if (!row) throw Object.assign(new Error(WIKI_NOT_FOUND), { status: 404 });
  return toComment(row, viewer, page);
}

export async function editWikiComment(commentId: number, input: WikiCommentInput, viewer: Viewer): Promise<WikiComment> {
  const { row, page, acc } = await loadForViewer(commentId, viewer);
  throwUnless(wikiCommentEditVerdict(viewer, page, row.authorId == null ? null : Number(row.authorId)));
  await assertNoSecret(input.text);
  // author_id в условии — на случай встречной правки прав между чтением и записью.
  const saved = (await pool.query(
    `UPDATE dev_wiki_comments SET body = $3, edited_at = now()
      WHERE id = $1 AND account_id = $2 AND author_id = $4 RETURNING edited_at AS "editedAt"`,
    [commentId, acc, input.text, viewer.userId]
  )).rows[0] as { editedAt: Date } | undefined;
  if (!saved) throw Object.assign(new Error(COMMENT_NOT_FOUND), { status: 404 });
  return toComment({ ...row, text: input.text, editedAt: saved.editedAt }, viewer, page);
}

export async function deleteWikiComment(commentId: number, viewer: Viewer): Promise<void> {
  const { row, page, acc } = await loadForViewer(commentId, viewer);
  throwUnless(wikiCommentDeleteVerdict(viewer, page, row.authorId == null ? null : Number(row.authorId)));
  await pool.query('DELETE FROM dev_wiki_comments WHERE id = $1 AND account_id = $2', [commentId, acc]);
}
