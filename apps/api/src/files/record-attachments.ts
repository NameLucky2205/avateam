// Вложения записи, загруженные из карточки: приложить, переименовать, удалить.
//
// Жучки №175–№177: у файла была только кнопка «Скачать» — ошибочно
// приложенный файл нельзя было ни удалить, ни переименовать, автор загрузки
// не показывался, а сама загрузка не попадала ни в ленту, ни в «Историю»:
// «кто и когда добавил вложение» было не узнать.
//
// Права на запись (видимость, наблюдатель — только чтение) проверяет маршрут;
// здесь — права на сам файл: свой файл правит загрузивший, любой — владелец и
// администратор аккаунта. Вложения писем, Planfix и мессенджеров из карточки
// не удаляются: это перенесённая переписка, а не чья-то загрузка.

import path from 'node:path';
import type pg from 'pg';
import { tx } from '../db.js';
import { dropUnreferenced } from './gc.js';
import { putVersionFile } from './storage.js';
import type { Role } from '../auth/sessions.js';
import { getRecord } from '../records.js';
import { runWithActorPermissions } from '../permission-context.js';
import { canReadAttachment } from './attachment-visibility.js';

const MAX_NAME = 200;
const MAX_EXT = 32;
/** Нарушение внешнего ключа: на вложение ссылается документ (documents.attachment_id). */
const FK_VIOLATION = '23503';

export interface AttachmentActor {
  userId: number;
  role: Role;
  isStaff?: boolean;
}

interface AttachmentRow {
  id: number;
  recordId: number;
  filename: string;
  source: string | null;
  uploadedBy: number | null;
  storageKey: string | null;
  isHidden: boolean;
  isDraft: boolean;
}

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

/**
 * Безопасное имя файла: только basename без путей (`/` и `\`) и управляющих
 * символов; буквальные `.` и `..` (и имена из одних точек) заменяются на `'file'`.
 * Ведущая точка (`.env`, `.gitignore`) и внутренние `..` (`Договор..финал.pdf`)
 * сохраняются. При обрезке длиннее MAX_NAME сохраняется расширение файла (#412).
 */
export function cleanFilename(raw: unknown): string {
  if (typeof raw !== 'string') return 'file';
  const stripped = raw.replace(/[\u0000-\u001f\u007f]/g, '');
  const segments = stripped.split(/[\\/]+/).filter(Boolean);
  const base = (segments.length ? segments[segments.length - 1]! : '').trim();
  if (!base || /^\.+$/.test(base)) return 'file';
  let safe = base;
  if (safe.length > MAX_NAME) {
    const ext = path.extname(safe);
    if (ext.length > 1 && ext.length <= MAX_EXT && ext.length < MAX_NAME) {
      const stem = safe.slice(0, safe.length - ext.length).slice(0, MAX_NAME - ext.length).trimEnd();
      safe = stem ? `${stem}${ext}` : safe.slice(0, MAX_NAME).trim();
    } else {
      safe = safe.slice(0, MAX_NAME).trim();
    }
  }
  return !safe || /^\.+$/.test(safe) ? 'file' : safe;
}

/** Вправе ли актор переименовать или удалить вложение. */
export function canManageAttachment(
  att: Pick<AttachmentRow, 'source' | 'uploadedBy'>, actor: AttachmentActor,
): boolean {
  if (att.source !== 'upload') return false;
  if (actor.role === 'owner' || actor.role === 'admin') return true;
  return att.uploadedBy != null && att.uploadedBy === actor.userId;
}

/** Строка ленты о файле: её же показывает «История» (records.recordHistory). */
async function logFileAction(
  c: pg.PoolClient, recordId: number, actorId: number,
  action: 'added' | 'renamed' | 'removed' | 'revised', text: string, attachmentId: number, isHidden = false,
): Promise<void> {
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload,is_hidden)
     VALUES ($1,$2,'system',$3,$4::jsonb,$5)`,
    [recordId, actorId, text, JSON.stringify({ kind: 'attachment', action, attachmentId }), isHidden]
  );
}

/** Приложить файл к записи и записать это в ленту. */
export async function addUploadedAttachment(args: {
  recordId: number; actorId: number; filename: string; mimeType: string | null;
  sizeBytes: number; storageKey: string; sha256: string; draft?: boolean;
}): Promise<{ id: number; filename: string; mimeType: string | null; sizeBytes: number }> {
  return tx(async (c) => {
    const row = (await c.query(
      `INSERT INTO record_attachments
         (account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source, uploaded_by,is_hidden,is_draft)
       VALUES ((SELECT account_id FROM records WHERE id=$1), $1, $2, $3, $4, $5, $6, 'upload', $7,$8,$8)
       RETURNING id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes"`,
      [args.recordId, args.filename, args.mimeType, args.sizeBytes, args.storageKey, args.sha256, args.actorId, args.draft === true]
    )).rows[0] as { id: number; filename: string; mimeType: string | null; sizeBytes: number };
    if (!args.draft) await logFileAction(c, args.recordId, args.actorId, 'added', `приложил файл «${row.filename}»`, row.id);
    return row;
  });
}

async function loadAttachment(c: pg.PoolClient, recordId: number, attachmentId: number): Promise<AttachmentRow> {
  const row = (await c.query(
    `SELECT id, record_id AS "recordId", filename, source, uploaded_by AS "uploadedBy", storage_key AS "storageKey",is_hidden AS "isHidden",is_draft AS "isDraft"
       FROM record_attachments a WHERE a.id=$1 AND a.record_id=$2
        AND EXISTS (SELECT 1 FROM records r WHERE r.id=a.record_id AND r.account_id=a.account_id AND r.deleted_at IS NULL)
        FOR UPDATE`,
    [attachmentId, recordId]
  )).rows[0] as AttachmentRow | undefined;
  if (!row) fail(404, 'Файл не найден');
  return row;
}

async function assertCanManage(att: AttachmentRow, actor: AttachmentActor): Promise<void> {
  const viewer = { userId: actor.userId, role: actor.role, isStaff: actor.isStaff === true };
  if (!canReadAttachment(att, viewer)) fail(404, 'Файл не найден');
  const record = await getRecord(att.recordId, viewer);
  if (!record) fail(404, 'Запись не найдена');
  const ownDraft = att.isDraft && att.uploadedBy === actor.userId;
  if (record.rights?.edit !== true && !(ownDraft && record.rights?.comment === true)) {
    fail(403, 'Изменение вложений этой записи запрещено');
  }
  if (att.isDraft && att.uploadedBy !== actor.userId) fail(403, 'Черновик файла доступен только загрузившему');
  if (att.source !== 'upload') {
    fail(403, 'Файл пришёл с письмом или из переписки — его нельзя удалить или переименовать из карточки');
  }
  if (!canManageAttachment(att, actor)) {
    fail(403, 'Удалять и переименовывать файл может тот, кто его приложил, или администратор');
  }
}

// Родитель уже захвачен FOR UPDATE. Отдельный запрос видит версию, которую
// могла добавить другая транзакция, пока мы ждали блокировку.
async function latestVersion(c: pg.PoolClient, att: AttachmentRow): Promise<{ version: number; filename: string }> {
  const row = (await c.query<{ version: number; filename: string }>(
    `SELECT v.version_no AS version, v.filename FROM record_attachment_versions v
       JOIN record_attachments a ON a.id=v.attachment_id AND a.account_id=v.account_id
      WHERE a.id=$1 ORDER BY v.version_no DESC LIMIT 1`, [att.id]
  )).rows[0];
  return row ?? { version: 1, filename: att.filename };
}

export async function addAttachmentVersion(
  recordId: number, attachmentId: number, actor: AttachmentActor,
  input: { filename: string; mimeType: string | null; body: Buffer; baseVersion: number },
): Promise<{ id: number; filename: string; version: number }> {
  const filename = cleanFilename(input.filename);
  if (!input.body.length) fail(400, 'Пустой файл');
  let versionKey: string | undefined;
  return runWithActorPermissions(actor.userId, () => tx(async (c) => {
    const att = await loadAttachment(c, recordId, attachmentId);
    await assertCanManage(att, actor);
    if (att.isDraft || !att.storageKey) fail(409, 'Нужен опубликованный файл с содержимым');
    const latest = await latestVersion(c, att);
    if (latest.version !== input.baseVersion) fail(409, 'У файла есть новая версия. Обновите список перед загрузкой.');
    const version = latest.version + 1;
    const stored = await putVersionFile(input.body);
    versionKey = stored.storageKey;
    await c.query(
      `INSERT INTO record_attachment_versions
         (account_id, attachment_id, version_no, filename, mime_type, size_bytes, storage_key, sha256, uploaded_by)
       SELECT a.account_id, a.id, $2, $3, $4, $5, $6, $7, $8 FROM record_attachments a WHERE a.id=$1`,
      [att.id, version, filename, input.mimeType, input.body.length, stored.storageKey, stored.sha256, actor.userId]
    );
    await logFileAction(c, recordId, actor.userId, 'revised',
      `добавил версию ${version} файла «${filename}»`, att.id, att.isHidden);
    return { id: att.id, filename, version };
  })).catch(async (error: unknown) => {
    // При неопределённом исходе COMMIT сначала проверяем, нет ли ссылки в БД.
    if (versionKey) await dropUnreferenced([versionKey]);
    throw error;
  });
}

/** Переименовать вложение. */
export async function renameAttachment(
  recordId: number, attachmentId: number, rawName: unknown, actor: AttachmentActor, baseVersion = 1,
): Promise<{ id: number; filename: string }> {
  return runWithActorPermissions(actor.userId, () => renameAttachmentInContext(recordId, attachmentId, rawName, actor, baseVersion));
}

async function renameAttachmentInContext(
  recordId: number, attachmentId: number, rawName: unknown, actor: AttachmentActor, baseVersion = 1,
): Promise<{ id: number; filename: string }> {
  if (typeof rawName !== 'string' || !rawName.trim()) fail(400, 'Укажите имя файла');
  const filename = cleanFilename(rawName);
  return tx(async (c) => {
    const att = await loadAttachment(c, recordId, attachmentId);
    await assertCanManage(att, actor);
    const latest = await latestVersion(c, att);
    if (latest.version !== baseVersion) fail(409, 'Файл изменился. Обновите список перед переименованием.');
    if (latest.filename === filename) return { id: att.id, filename };
    if (latest.version === 1) {
      await c.query('UPDATE record_attachments SET filename=$1 WHERE id=$2', [filename, att.id]);
    } else {
      await c.query('UPDATE record_attachment_versions SET filename=$1 WHERE attachment_id=$2 AND version_no=$3',
        [filename, att.id, latest.version]);
    }
    if (!att.isDraft) await logFileAction(c, recordId, actor.userId, 'renamed',
      `переименовал файл «${latest.filename}» → «${filename}»`, att.id, att.isHidden);
    return { id: att.id, filename };
  });
}

/**
 * Удалить вложение. Документ, сформированный по этому файлу, держит его
 * (documents.attachment_id, RESTRICT) — тогда отказ с объяснением, а не 500.
 * Само содержимое убирает уборка, если на него больше никто не ссылается.
 */
export async function removeAttachment(
  recordId: number, attachmentId: number, actor: AttachmentActor, baseVersion = 1,
): Promise<void> {
  return runWithActorPermissions(actor.userId, () => removeAttachmentInContext(recordId, attachmentId, actor, baseVersion));
}

async function removeAttachmentInContext(
  recordId: number, attachmentId: number, actor: AttachmentActor, baseVersion = 1,
): Promise<void> {
  const storageKeys: string[] = [];
  try {
    await tx(async (c) => {
      const att = await loadAttachment(c, recordId, attachmentId);
      await assertCanManage(att, actor);
      let latest = att.filename;
      if (att.storageKey) storageKeys.push(att.storageKey);
      if (!att.isDraft) {
        const versions = await c.query<{ key: string; version: number; filename: string }>(
          `SELECT storage_key AS key, version_no AS version, filename FROM record_attachment_versions
            WHERE attachment_id=$1 ORDER BY version_no DESC`, [att.id]);
        if ((versions.rows[0]?.version ?? 1) !== baseVersion) fail(409, 'Файл изменился. Обновите список перед удалением.');
        latest = versions.rows[0]?.filename ?? latest;
        for (const row of versions.rows) storageKeys.push(row.key);
      }
      await c.query('DELETE FROM record_attachments WHERE id=$1', [att.id]);
      if (!att.isDraft) await logFileAction(c, recordId, actor.userId, 'removed', `удалил файл «${latest}»`, att.id, att.isHidden);
    });
  } catch (e) {
    if ((e as { code?: string }).code === FK_VIOLATION) {
      fail(409, 'По этому файлу сформирован документ — сначала удалите документ во вкладке «Документы»');
    }
    throw e;
  }
  if (storageKeys.length) await dropUnreferenced(storageKeys);
}
