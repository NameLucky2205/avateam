// Операции над комментариями ленты: правка (с историей), мягкое удаление,
// закрепление. Работают по id действия (record_actions), скоупятся по аккаунту
// через JOIN records, проверяют права (автор комментария или owner/admin).
//
// Зависимость comments.ts → records.ts (getRecord) однонаправленная — records.ts
// про comments.ts не знает, цикла нет.

import type pg from 'pg';
import { tx } from './db.js';
import { accountId } from './metamodel.js';
import { getRecord, linkMentionedRecords, recordVisibleTo, type Viewer } from './records.js';
import { withRecordActor } from './records/scope.js';
import { sanitizeCommentHtml, extractMentions, htmlToPlainText } from './comments/rich-text.js';
import type { Role } from './auth/sessions.js';
import { t } from '@avateam/shared';

const MAX_PINNED = 5;

interface CommentRow {
  id: number;
  recordId: number;
  authorId: number | null;
  type: string;
  text: string | null;
  isDeleted: boolean;
  editHistory: unknown;
  isPinned: boolean;
  payload: Record<string, unknown> | null;
}

/** Загрузить комментарий с проверкой принадлежности аккаунту; иначе 404. */
async function loadComment(c: pg.PoolClient, acc: number, actionId: number): Promise<CommentRow> {
  const row = (await c.query(
    `SELECT a.id, a.record_id AS "recordId", a.author_id AS "authorId", a.type, a.text,
            a.is_deleted AS "isDeleted", a.edit_history AS "editHistory", a.is_pinned AS "isPinned", a.payload
       FROM record_actions a JOIN records r ON r.id = a.record_id
      WHERE a.id=$1 AND r.account_id=$2`,
    [actionId, acc]
  )).rows[0] as CommentRow | undefined;
  if (!row) throw Object.assign(new Error('Комментарий не найден'), { status: 404 });
  return row;
}

/** Автор комментария или администратор аккаунта (модерация: удаление/закрепление). */
function canModify(authorId: number | null, actorId: number, role: Role): boolean {
  return authorId === actorId || role === 'owner' || role === 'admin';
}

/**
 * Редактировать ТЕКСТ комментария может ТОЛЬКО его автор — даже owner/admin не
 * правит чужие слова (подмена авторства). Админская модерация — это удаление.
 */
function canEdit(authorId: number | null, actorId: number): boolean {
  return authorId === actorId;
}

/** Только комментарии (не системные действия/письма/звонки). */
function assertComment(cm: CommentRow): void {
  if (cm.type !== 'comment') {
    throw Object.assign(new Error('Действие не является комментарием'), { status: 400 });
  }
}

/** RBAC: запись должна быть видна актору (иначе нельзя трогать её комментарии). 404. */
async function assertRecordVisible(recordId: number, viewer: Viewer): Promise<void> {
  if (!(await recordVisibleTo(recordId, viewer))) {
    throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  }
}

/**
 * Правка комментария: текущий текст уходит в edit_history (≤50 версий), edited_at=now.
 *
 * Правка шла простым текстом, и оформление снималось: жирное слово после
 * «Сохранить» становилось обычным (жучок №189). Теперь вместе с текстом может
 * прийти разметка редактора — она очищается здесь же, как у нового
 * комментария; упомянутые в ней записи связываются с этой.
 */
export async function editComment(
  actionId: number, text: string, viewer: Viewer, rawHtml?: string | null
): Promise<any | null> {
  return withRecordActor(viewer.userId, () => editCommentInPermissionContext(actionId, text, viewer, rawHtml));
}

async function editCommentInPermissionContext(
  actionId: number, text: string, viewer: Viewer, rawHtml?: string | null
): Promise<any | null> {
  const acc = await accountId();
  const actorId = viewer.userId;
  let recordId = 0;
  await tx(async (c) => {
    const cm = await loadComment(c, acc, actionId);
    recordId = cm.recordId;
    assertComment(cm);
    await assertRecordVisible(recordId, viewer);
    if (cm.isDeleted) throw Object.assign(new Error('Комментарий удалён'), { status: 400 });
    if (!canEdit(cm.authorId, actorId)) {
      throw Object.assign(new Error('Редактировать можно только свои комментарии'), { status: 403 });
    }
    const history = Array.isArray(cm.editHistory) ? cm.editHistory : [];
    const prevHtml = typeof cm.payload?.html === 'string' ? cm.payload.html : undefined;
    // Текущий текст уходит в историю; держим не более 50 последних версий (анти-DoS).
    const nextHistory = [...history, {
      text: cm.text, ...(prevHtml ? { html: prevHtml } : {}), editedAt: new Date().toISOString(), editorId: actorId,
    }].slice(-50);
    const html = sanitizeCommentHtml(rawHtml);
    const plainText = html ? (htmlToPlainText(html) || text) : text;
    const mentionedRecords = html
      ? await linkMentionedRecords(
          c, acc, recordId,
          extractMentions(html).filter((m) => m.kind === 'record').map((m) => m.id),
          viewer,
        )
      : [];
    // Без разметки прежнее оформление снимаем: иначе лента показывала бы старый
    // оформленный вариант вместо исправленного.
    await c.query(
      `UPDATE record_actions
          SET text=$1, edited_at=now(), edit_history=$2,
              payload = CASE WHEN $4::text IS NULL THEN COALESCE(payload, '{}'::jsonb) - 'html' - 'records'
                             ELSE COALESCE(payload, '{}'::jsonb) || jsonb_build_object('html', $4::text, 'records', $5::jsonb) END
        WHERE id=$3`,
      [plainText, JSON.stringify(nextHistory), actionId, html || null, JSON.stringify(mentionedRecords)]
    );
  });
  return getRecord(recordId, viewer);
}

/** Мягкое удаление: is_deleted=true (текст скрывается на чтении), снимаем закрепление. */
export async function deleteComment(
  actionId: number, viewer: Viewer
): Promise<any | null> {
  const acc = await accountId();
  const actorId = viewer.userId;
  let recordId = 0;
  await tx(async (c) => {
    const cm = await loadComment(c, acc, actionId);
    recordId = cm.recordId;
    assertComment(cm);
    await assertRecordVisible(recordId, viewer);
    if (!canModify(cm.authorId, actorId, viewer.role)) {
      throw Object.assign(new Error('Нет прав на удаление комментария'), { status: 403 });
    }
    await c.query('UPDATE record_actions SET is_deleted=true, is_pinned=false WHERE id=$1', [actionId]);
  });
  return getRecord(recordId, viewer);
}

/** Закрепить/открепить комментарий (не более MAX_PINNED на запись). */
export async function pinComment(
  actionId: number, pinned: boolean, viewer: Viewer
): Promise<any | null> {
  const acc = await accountId();
  const actorId = viewer.userId;
  let recordId = 0;
  await tx(async (c) => {
    const cm = await loadComment(c, acc, actionId);
    recordId = cm.recordId;
    assertComment(cm);
    await assertRecordVisible(recordId, viewer);
    if (cm.isDeleted) throw Object.assign(new Error('Комментарий удалён'), { status: 400 });
    if (!canModify(cm.authorId, actorId, viewer.role)) {
      throw Object.assign(new Error('Нет прав на закрепление комментария'), { status: 403 });
    }
    if (pinned && !cm.isPinned) {
      // Сериализуем подсчёт закреплённых для записи (advisory-xact-lock per record_id),
      // иначе параллельные закрепления могут превысить лимит (гонка count→update).
      await c.query('SELECT pg_advisory_xact_lock($1)', [cm.recordId]);
      const cnt = (await c.query(
        'SELECT count(*)::int AS n FROM record_actions WHERE record_id=$1 AND is_pinned', [cm.recordId]
      )).rows[0].n as number;
      if (cnt >= MAX_PINNED) {
        throw Object.assign(new Error(t('Можно закрепить не более {v0} комментариев', { v0: MAX_PINNED })), { status: 400 });
      }
    }
    await c.query('UPDATE record_actions SET is_pinned=$1 WHERE id=$2', [pinned, actionId]);
  });
  return getRecord(recordId, viewer);
}
