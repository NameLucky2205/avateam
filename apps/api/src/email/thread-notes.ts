/**
 * Заметки команды в переписке (GitLab #178, миграция 0282).
 *
 * Заметка — не письмо: её нет в «Исходящих», она не отправляется и не попадает
 * в ящик. Видят её сотрудники, у которых эта ветка есть в своём ящике. Если
 * ветка привязана к договору или сделке (crm/communication-links.ts), заметка
 * ложится и в их ленту внутренним комментарием — её видит тот, кто видит запись.
 * Внешнему пользователю аккаунта заметки не отдаются никогда.
 */
import { z } from 'zod';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { rightsOfViewer, type Viewer } from '../records.js';

export const THREAD_NOTE_MAX = 4000;
/** Сколько заметок держит одна ветка: обсуждение, а не лента. */
export const THREAD_NOTES_PER_THREAD = 200;
/** В сколько договоров и сделок уходит копия одной заметки. */
const NOTE_COPIES_MAX = 10;
/** Папки живой переписки: письмо в спаме или корзине веткой сотрудника не считается. */
const TALK_FOLDERS = `m.folder IN ('inbox','sent','archive')`;
export const threadKeySchema = z.string().trim().min(1).max(1000);
export const threadNoteInputSchema = z.object({
  threadKey: threadKeySchema,
  body: z.string().trim().min(1, 'Напишите заметку').max(THREAD_NOTE_MAX, `Заметка длиннее ${THREAD_NOTE_MAX} знаков`),
});
export type ThreadNoteInput = z.infer<typeof threadNoteInputSchema>;

export interface ThreadNote {
  id: number;
  authorId: number | null;
  authorName: string;
  body: string;
  createdAt: string;
  mine: boolean;
}

const SINGLE = /^single:(\d{1,15})$/;
const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });
const USER_NAME = `COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login, 'Сотрудник')`;

/** Условие «письмо этой ветки» по ключу; null — ключ не разобран. */
export function threadKeySql(threadKey: string, params: unknown[], alias = 'm'): string | null {
  const single = SINGLE.exec(threadKey);
  if (single) {
    params.push(Number(single[1]));
    return `${alias}.id=$${params.length} AND ${alias}.thread_id IS NULL`;
  }
  // «single:» с мусором — не настоящая ветка: искать по нему письма нельзя.
  if (threadKey.startsWith('single:')) return null;
  params.push(threadKey);
  return `${alias}.thread_id=$${params.length}`;
}

/**
 * Ветка есть в своём ящике сотрудника — только тогда заметки ему доступны.
 *
 * Возвращает, доверенная ли это ветка. Идентификатор ветки — Message-ID, его
 * задаёт отправитель: посторонний, знающий Message-ID чужой переписки, может
 * прислать сотруднику письмо «в ту же ветку». Поэтому чужие заметки отдаём,
 * только если в ветке сотрудника есть наше исходящее письмо или письмо,
 * привязанное к контакту; иначе он видит лишь собственные заметки.
 */
async function threadAccess(viewer: Viewer, threadKey: string, db: Db = pool): Promise<{ trusted: boolean }> {
  if (!viewer.isStaff) throw fail(403, 'Заметки команды доступны только сотрудникам');
  const params: unknown[] = [await accountId(), viewer.userId];
  const cond = threadKeySql(threadKey, params);
  const row = cond == null ? undefined : (await db.query<{ trusted: boolean }>(
    `SELECT bool_or(m.direction='out' OR m.contact_id IS NOT NULL) AS trusted
       FROM email_messages m
       JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id AND box.user_id=$2
      WHERE m.account_id=$1 AND ${TALK_FOLDERS} AND ${cond}
     HAVING count(*) > 0`, params,
  )).rows[0];
  if (!row) throw fail(404, 'Переписка не найдена');
  return { trusted: row.trusted === true };
}

export async function listThreadNotes(viewer: Viewer, threadKey: string): Promise<ThreadNote[]> {
  const { trusted } = await threadAccess(viewer, threadKey);
  const rows = (await pool.query(
    `SELECT n.id, n.author_id AS "authorId", ${USER_NAME} AS "authorName", n.body, n.created_at AS "createdAt"
       FROM mail_thread_notes n LEFT JOIN users u ON u.id=n.author_id
      WHERE n.account_id=$1 AND n.thread_key=$2 AND ($3::boolean OR n.author_id=$4)
      ORDER BY n.created_at, n.id LIMIT ${THREAD_NOTES_PER_THREAD}`, [await accountId(), threadKey, trusted, viewer.userId],
  )).rows;
  return rows.map((r): ThreadNote => ({
    id: Number(r.id), authorId: r.authorId == null ? null : Number(r.authorId), authorName: r.authorName, body: r.body,
    createdAt: new Date(r.createdAt).toISOString(), mine: r.authorId != null && Number(r.authorId) === viewer.userId,
  }));
}

/**
 * Записать заметку. Копия уходит внутренним комментарием в договор или сделку,
 * к которым привязаны письма ветки и которые видит автор. Клиенту не уходит ничего.
 */
export async function addThreadNote(viewer: Viewer, input: ThreadNoteInput, outer?: Db): Promise<ThreadNote> {
  const acc = await accountId();
  const write = async (db: Db): Promise<ThreadNote> => {
    await threadAccess(viewer, input.threadKey, db);
    const count = Number((await db.query(
      'SELECT count(*) AS n FROM mail_thread_notes WHERE account_id=$1 AND thread_key=$2', [acc, input.threadKey],
    )).rows[0].n);
    if (count >= THREAD_NOTES_PER_THREAD) throw fail(400, `В переписке уже ${THREAD_NOTES_PER_THREAD} заметок — больше добавить нельзя`);
    const row = (await db.query(
      `INSERT INTO mail_thread_notes (account_id, thread_key, author_id, body) VALUES ($1,$2,$3,$4)
       RETURNING id, created_at AS "createdAt"`, [acc, input.threadKey, viewer.userId, input.body],
    )).rows[0] as { id: number | string; createdAt: string };
    // Копия — в договоры и сделки писем ЭТОЙ ветки из своего ящика автора и только
    // туда, где автору разрешено комментировать (то же право, что у обычного комментария).
    const params: unknown[] = [acc, viewer.userId];
    const cond = threadKeySql(input.threadKey, params)!;
    const linked = (await db.query<{ id: number | string }>(
      `SELECT DISTINCT l.record_id AS id FROM communication_links l
         JOIN email_messages m ON m.id=l.message_id AND m.account_id=l.account_id
         JOIN email_mailboxes box ON box.id=m.mailbox_id AND box.account_id=m.account_id AND box.user_id=$2
        WHERE l.account_id=$1 AND l.state='linked' AND ${cond} ORDER BY 1 LIMIT ${NOTE_COPIES_MAX}`, params,
    )).rows.map((r) => Number(r.id));
    const payload = JSON.stringify({ by: 'user', source: 'mail-note', noteId: Number(row.id) });
    for (const recordId of linked) {
      if (!(await rightsOfViewer(recordId, viewer))?.comment) continue;
      await db.query(
        `INSERT INTO record_actions (record_id, author_id, type, text, payload, is_hidden) VALUES ($1,$2,'comment',$3,$4::jsonb,TRUE)`,
        [recordId, viewer.userId, input.body, payload],
      );
    }
    const name = (await db.query(`SELECT ${USER_NAME} AS name FROM users u WHERE u.id=$1`, [viewer.userId])).rows[0]?.name ?? 'Сотрудник';
    return {
      id: Number(row.id), authorId: viewer.userId, authorName: name, body: input.body,
      createdAt: new Date(row.createdAt).toISOString(), mine: true,
    };
  };
  return outer ? write(outer) : tx(write);
}

/**
 * Убрать заметку: свою — автор, любую — администратор. Копия в ленте договора
 * или сделки остаётся как история обсуждения.
 */
export async function removeThreadNote(viewer: Viewer, noteId: number): Promise<void> {
  if (!viewer.isStaff) throw fail(403, 'Заметки команды доступны только сотрудникам');
  const admin = viewer.role === 'owner' || viewer.role === 'admin';
  const res = await pool.query(
    'DELETE FROM mail_thread_notes WHERE id=$1 AND account_id=$2 AND (author_id=$3 OR $4)',
    [noteId, await accountId(), viewer.userId, admin],
  );
  if (!res.rowCount) throw fail(404, 'Заметка не найдена');
}
