// Переписка в багрепорте.
//
// Разбирающий отвечал репортёру одним уведомлением при закрытии — и всё:
// спросить «что именно вы нажали?» было негде, а ответить на такой вопрос
// репортёру тем более. Теперь у репорта есть лента: обе стороны пишут в неё, и
// история разбора остаётся рядом с самим репортом, а не в чужой переписке.
//
// Уведомление уходит второй стороне: пишет разбирающий — узнаёт репортёр,
// пишет репортёр — узнаёт назначенный (а если его нет, ответственный за баги).
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { notify } from '../notifications.js';
import { log } from '../logger.js';
import { displayNameSql } from '../user-name.js';

const lg = log('bugs');

/** Обрезка для уведомления: в списке уведомлений длинная реплика не читается. */
const NOTICE_GIST = 140;

export interface BugComment {
  id: number;
  text: string;
  authorId: number;
  authorName: string;
  createdAt: string;
}

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export async function listBugComments(reportId: number): Promise<BugComment[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT c.id, c.text, c.author_id AS "authorId",
            ${displayNameSql('u')} AS "authorName", c.created_at AS "createdAt"
       FROM bug_report_comments c
       JOIN users u ON u.id = c.author_id
      WHERE c.report_id = $1 AND c.account_id = $2
      ORDER BY c.created_at, c.id`,
    [reportId, acc]
  )).rows as Array<Omit<BugComment, 'createdAt'> & { createdAt: Date }>;
  return rows.map((r) => ({ ...r, id: Number(r.id), authorId: Number(r.authorId),
    createdAt: r.createdAt.toISOString() }));
}

/** Кому уходит уведомление о новой реплике: второй стороне разговора. */
async function otherSide(
  reportId: number, authorId: number
): Promise<{ userId: number | null; reporterId: number }> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT reporter_id AS "reporterId", assignee_id AS "assigneeId"
       FROM bug_reports WHERE id = $1 AND account_id = $2`,
    [reportId, acc]
  )).rows[0] as { reporterId: number; assigneeId: number | null } | undefined;
  if (!row) throw httpError(404, 'Репорт не найден');
  const reporterId = Number(row.reporterId);
  const assigneeId = row.assigneeId == null ? null : Number(row.assigneeId);
  // Писал репортёр — зовём разбирающего, писал разбирающий — репортёра.
  const target = authorId === reporterId ? assigneeId : reporterId;
  return { userId: target === authorId ? null : target, reporterId };
}

export async function addBugComment(
  actorId: number, reportId: number, rawText: string
): Promise<BugComment> {
  const text = rawText.trim();
  if (!text) throw httpError(400, 'Пустая реплика');
  const acc = await accountId();
  const { userId: notifyId } = await otherSide(reportId, actorId);

  const row = (await pool.query(
    `INSERT INTO bug_report_comments (account_id, report_id, author_id, text)
     VALUES ($1,$2,$3,$4)
     RETURNING id, text, author_id AS "authorId", created_at AS "createdAt"`,
    [acc, reportId, actorId, text]
  )).rows[0] as { id: number; text: string; authorId: number; createdAt: Date };

  const author = (await pool.query(
    `SELECT ${displayNameSql('u')} AS name FROM users u WHERE u.id = $1`, [actorId]
  )).rows[0] as { name: string } | undefined;

  if (notifyId != null) {
    // Сбой уведомления не отменяет уже написанную реплику — она в базе.
    try {
      await notify(
        acc, notifyId, 'bug_comment',
        `Багрепорт #${reportId}: ${author?.name ?? 'сотрудник'} — «${text.slice(0, NOTICE_GIST)}»`
      );
    } catch (e) {
      lg.warn({ err: e, reportId }, 'bug comment notify failed (non-fatal)');
    }
  }

  return {
    id: Number(row.id),
    text: row.text,
    authorId: Number(row.authorId),
    authorName: author?.name ?? '',
    createdAt: row.createdAt.toISOString(),
  };
}
