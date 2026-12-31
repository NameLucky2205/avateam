// Документы: шаблоны (CRUD, owner/admin) + генерация из данных записи + версии.
// Merge-движок БЕЗОПАСНЫЙ: подстановка {{path}} по whitelist'у путей записи, без eval
// и без доступа к произвольным свойствам (как философия formula-движка).

import { t } from '@avateam/shared';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { getRecord, isRecordAuditor, recordVisibleTo, type Viewer } from './records.js';
import { can, type PermissionAction } from './permissions.js';

export const DOC_FORMATS = ['text', 'markdown', 'html'] as const;
export type DocFormat = (typeof DOC_FORMATS)[number];

/*
 * Шаблоны Word (.docx) живут в той же таблице document_templates, но тело у них
 * пустое — текст лежит файлом версии (document-workflows/templates).
 *
 * Было (аудит 16.10.2026): этот модуль про них не знал. Шаблон Word попадал в
 * список «Сгенерировать» карточки и в конструктор текстовых шаблонов, и
 * «формирование» по нему давало пустой документ с сообщением «Документ
 * сгенерирован». Редакции нового генератора дублировались в списке документов
 * карточки, а их скачивание давало файл «.undefined». Стало: шаблоны Word и
 * редакции нового генератора этот модуль не видит и не трогает; формирование
 * по шаблону Word — понятный отказ с указанием, где его формировать.
 */
const NOT_WORD = `t.format <> 'docx'`;
const WORD_TEMPLATE_HERE = 'Это шаблон Word — договор по нему формируется в разделе «Договоры по шаблонам»';

export interface DocumentTemplate {
  id: number;
  name: string;
  objectTypeKey: string | null;
  body: string;
  format: DocFormat;
  isActive: boolean;
  createdAt: string;
}

export interface GeneratedDocument {
  id: number;
  recordId: number;
  templateId: number | null;
  name: string;
  content: string;
  /** 'docx' — Word-файл старого генератора окна сделки: сам файл во вложении attachmentId. */
  format: DocFormat | 'docx';
  /** Вложение с файлом документа, если документ — файл (Word), а не текст. */
  attachmentId: number | null;
  createdAt: string;
}

function bad(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

// ─── Безопасный merge ────────────────────────────────────────────────────────

/** Лёгкое форматирование ISO-даты → ДД.ММ.ГГГГ (пустая строка если нет). */
function fmtDate(v: unknown): string {
  if (!v) return '';
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

/** Разрешить путь плейсхолдера по whitelist'у. Неизвестный путь → '' (не падаем). */
function resolvePath(path: string, rec: Record<string, unknown>): string {
  const parts = path.split('.');
  if (parts[0] === 'data') {
    const key = parts[1];
    if (!key || !/^[a-zA-Z0-9_]+$/.test(key)) return '';
    const data = (rec.data ?? {}) as Record<string, unknown>;
    const v = data[key];
    return v == null ? '' : String(v);
  }
  switch (path) {
    case 'id': return String(rec.id ?? '');
    case 'title': return String(rec.title ?? '');
    case 'status':
    case 'statusName': return String(rec.statusName ?? '');
    case 'statusKey': return String(rec.statusKey ?? '');
    case 'objectType':
    case 'objectTypeName': return String(rec.objectTypeName ?? '');
    case 'createdAt': return fmtDate(rec.createdAt);
    case 'dueAt': return fmtDate(rec.dueAt);
    case 'startAt': return fmtDate(rec.startAt);
    default: return '';
  }
}

/** Подставить {{path}} (только [a-zA-Z0-9_.]) значениями записи. Без eval/брэкетов. */
export function renderTemplate(body: string, rec: Record<string, unknown>): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_m, path: string) => resolvePath(path, rec));
}

// ─── Шаблоны (CRUD) ──────────────────────────────────────────────────────────

const TEMPLATE_SELECT = `
  SELECT t.id, t.name, ot.key AS "objectTypeKey", t.body, t.format,
         t.is_active AS "isActive", t.created_at AS "createdAt"
    FROM document_templates t
    LEFT JOIN object_types ot ON ot.id = t.object_type_id
`;

/** id типа объекта по ключу в аккаунте; null если ключ пуст; 400 если не найден. */
async function objectTypeIdByKey(acc: number, key: string | null | undefined): Promise<number | null> {
  if (!key) return null;
  const row = (await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1 AND key=$2', [acc, key]
  )).rows[0] as { id: number } | undefined;
  if (!row) bad(`Тип объекта «${key}» не найден`);
  return row.id;
}

export async function listTemplates(objectTypeKey?: string | null): Promise<DocumentTemplate[]> {
  const acc = await accountId();
  // Шаблон применим к записи, если он без типа (любой) ИЛИ совпадает по типу.
  const rows = (await pool.query(
    `${TEMPLATE_SELECT} WHERE t.account_id=$1 AND ${NOT_WORD}
       ${objectTypeKey ? 'AND (ot.key=$2 OR t.object_type_id IS NULL)' : ''}
      ORDER BY t.id DESC`,
    objectTypeKey ? [acc, objectTypeKey] : [acc]
  )).rows as DocumentTemplate[];
  return rows;
}

export async function createTemplate(
  input: { name: string; objectTypeKey?: string | null; body?: string; format?: DocFormat },
  createdBy: number | null
): Promise<DocumentTemplate> {
  const acc = await accountId();
  const name = input.name?.trim();
  if (!name) bad('Нужно название шаблона');
  const format: DocFormat = DOC_FORMATS.includes(input.format as DocFormat) ? (input.format as DocFormat) : 'markdown';
  const objectTypeId = await objectTypeIdByKey(acc, input.objectTypeKey);
  const id = (await pool.query(
    `INSERT INTO document_templates (account_id, name, object_type_id, body, format, created_by)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [acc, name, objectTypeId, input.body ?? '', format, createdBy]
  )).rows[0].id as number;
  return (await pool.query(`${TEMPLATE_SELECT} WHERE t.id=$1`, [id])).rows[0] as DocumentTemplate;
}

export async function updateTemplate(
  id: number,
  patch: { name?: string; objectTypeKey?: string | null; body?: string; format?: DocFormat; isActive?: boolean }
): Promise<DocumentTemplate> {
  const acc = await accountId();
  const sets: string[] = []; const vals: unknown[] = [];
  if (patch.name !== undefined) { const n = patch.name.trim(); if (!n) bad('Нужно название шаблона'); sets.push(`name=$${vals.push(n)}`); }
  if (patch.body !== undefined) sets.push(`body=$${vals.push(patch.body)}`);
  if (patch.format !== undefined && DOC_FORMATS.includes(patch.format)) sets.push(`format=$${vals.push(patch.format)}`);
  if (patch.isActive !== undefined) sets.push(`is_active=$${vals.push(!!patch.isActive)}`);
  if (patch.objectTypeKey !== undefined) sets.push(`object_type_id=$${vals.push(await objectTypeIdByKey(acc, patch.objectTypeKey))}`);
  if (!sets.length) bad('Нужно хотя бы одно поле для обновления');
  sets.push('updated_at=now()');
  vals.push(id); const idIdx = vals.length;
  vals.push(acc);
  // Шаблон Word этим путём не правится: тело и формат у него — файл версии.
  const res = await pool.query(
    `UPDATE document_templates t SET ${sets.join(', ')} WHERE id=$${idIdx} AND account_id=$${vals.length} AND ${NOT_WORD}`, vals
  );
  if (!res.rowCount) bad('Шаблон не найден', 404);
  return (await pool.query(`${TEMPLATE_SELECT} WHERE t.id=$1`, [id])).rows[0] as DocumentTemplate;
}

/**
 * Удалить шаблон. По использованному шаблону уже сформированы документы, и
 * удалить его не даёт внешний ключ — раньше человек видел «Внутренняя ошибка».
 * Теперь — понятный отказ: такой шаблон выключают, а не удаляют.
 */
export async function deleteTemplate(id: number): Promise<void> {
  const acc = await accountId();
  try {
    // Шаблон Word удаляется не здесь: у него версии и редакции договоров.
    await pool.query(`DELETE FROM document_templates t WHERE id=$1 AND account_id=$2 AND ${NOT_WORD}`, [id, acc]);
  } catch (err) {
    if ((err as { code?: string }).code === '23503') {
      bad('Шаблон уже использован в документах — удалить его нельзя, его можно выключить', 409);
    }
    throw err;
  }
}

// ─── Сгенерированные документы ───────────────────────────────────────────────

const DOC_SELECT = `
  SELECT id, record_id AS "recordId", template_id AS "templateId", name, content, format,
         attachment_id AS "attachmentId", created_at AS "createdAt"
    FROM documents
`;
/** Редакции договоров по шаблонам Word показывает и отдаёт их панель, а не этот список. */
const NOT_EDITION = 'edition IS NULL AND template_version_id IS NULL';

/*
 * Права на документы записи.
 *
 * Было: формирование и удаление проверяли только видимость записи. Маршрут
 * DELETE /api/documents/:id лежит вне /api/records/:id, и гейт наблюдателя в
 * server.ts его не видит: удалить документ мог любой, кто видит запись, включая
 * наблюдателя. Стало: проверка здесь, а не в маршруте, — так её не обойти
 * другим путём. Формирование — право правки типа записи; удаление — owner/admin
 * или право удаления типа (как у записей, у member его по умолчанию нет).
 * Наблюдатель записи не делает ни того, ни другого.
 */
async function assertDocumentRight(recordId: number, typeKey: string, viewer: Viewer, action: PermissionAction): Promise<void> {
  if (await isRecordAuditor(recordId, viewer.userId)) {
    bad('Роль «наблюдатель» на этой записи — доступно только чтение', 403);
  }
  const byRole = action === 'delete' && (viewer.role === 'owner' || viewer.role === 'admin');
  if (!byRole && !(await can(typeKey, viewer.role, action))) {
    bad(action === 'delete' ? 'Недостаточно прав на удаление документа' : 'Недостаточно прав: редактирование записей этого типа запрещено', 403);
  }
}

/** Ключ типа записи; null — записи нет. */
async function recordTypeKey(recordId: number): Promise<string | null> {
  const row = (await pool.query(
    'SELECT ot.key FROM records r JOIN object_types ot ON ot.id = r.object_type_id WHERE r.id=$1', [recordId]
  )).rows[0] as { key: string } | undefined;
  return row?.key ?? null;
}

/** Сгенерировать документ из шаблона по данным записи (видимой актору). Версия = новая строка. */
export async function generateDocument(
  recordId: number, templateId: number, actorId: number | null, viewer: Viewer
): Promise<GeneratedDocument> {
  const acc = await accountId();
  const rec = await getRecord(recordId, viewer);
  if (!rec) bad(t('Запись не найдена'), 404);
  const typeKey = String((rec as { objectTypeKey?: unknown }).objectTypeKey ?? '');
  await assertDocumentRight(recordId, typeKey, viewer, 'edit');
  const tpl = (await pool.query(
    `SELECT t.name, t.body, t.format
       FROM document_templates t
       LEFT JOIN object_types ot ON ot.id = t.object_type_id AND ot.account_id = t.account_id
      WHERE t.id=$1 AND t.account_id=$2
        AND t.is_active = true
        AND ${NOT_WORD}
        AND (t.object_type_id IS NULL OR ot.key=$3)`,
    [templateId, acc, typeKey]
  )).rows[0] as { name: string; body: string; format: DocFormat } | undefined;
  if (!tpl) {
    const existing = (await pool.query(
      `SELECT t.format, t.is_active AS "isActive", ot.key AS "objectTypeKey"
         FROM document_templates t
         LEFT JOIN object_types ot ON ot.id = t.object_type_id AND ot.account_id = t.account_id
        WHERE t.id=$1 AND t.account_id=$2`,
      [templateId, acc]
    )).rows[0] as { format: DocFormat | 'docx'; isActive: boolean; objectTypeKey: string | null } | undefined;
    if (!existing) bad(t('Шаблон не найден'), 404);
    if (existing.format === 'docx') bad(WORD_TEMPLATE_HERE, 400);
    if (!existing.isActive) bad(t('Шаблон выключен — генерация по нему недоступна'), 400);
    bad(t('Шаблон предназначен для другого типа записей'), 400);
  }

  const content = renderTemplate(tpl.body, rec as Record<string, unknown>);
  const name = `${tpl.name} — ${(rec as { title?: string }).title || `#${recordId}`}`;
  const id = (await pool.query(
    `INSERT INTO documents (account_id, record_id, template_id, name, content, format, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [acc, recordId, templateId, name, content, tpl.format, actorId]
  )).rows[0].id as number;
  return (await pool.query(`${DOC_SELECT} WHERE id=$1`, [id])).rows[0] as GeneratedDocument;
}

/** Документы записи (новые сверху). Требует видимости записи. */
export async function listDocuments(recordId: number, viewer: Viewer): Promise<GeneratedDocument[]> {
  if (!(await recordVisibleTo(recordId, viewer))) bad('Запись не найдена', 404);
  return (await pool.query(
    `${DOC_SELECT} WHERE record_id=$1 AND ${NOT_EDITION} ORDER BY id DESC`, [recordId]
  )).rows as GeneratedDocument[];
}

/** Один документ (с проверкой видимости его записи). */
export async function getDocument(id: number, viewer: Viewer): Promise<GeneratedDocument> {
  const doc = (await pool.query(`${DOC_SELECT} WHERE id=$1`, [id])).rows[0] as GeneratedDocument | undefined;
  if (!doc) bad('Документ не найден', 404);
  if (!(await recordVisibleTo(doc.recordId, viewer))) bad('Документ не найден', 404);
  return doc;
}

export async function deleteDocument(id: number, viewer: Viewer): Promise<void> {
  const doc = (await pool.query(
    'SELECT record_id AS "recordId", edition, template_version_id AS "templateVersionId" FROM documents WHERE id=$1',
    [id],
  )).rows[0] as { recordId: number; edition?: number | null; templateVersionId?: number | null } | undefined;
  if (!doc) return;
  if (!(await recordVisibleTo(doc.recordId, viewer))) bad('Документ не найден', 404);
  const typeKey = await recordTypeKey(doc.recordId);
  if (!typeKey) bad('Документ не найден', 404);
  await assertDocumentRight(doc.recordId, typeKey, viewer, 'delete');
  // Редакции нового генератора Word (.docx) неизменяемы — удаление запрещено.
  if (doc.edition != null || doc.templateVersionId != null) {
    throw Object.assign(
      new Error('Редакция документа по шаблону Word неизменяема и не может быть удалена'),
      { status: 409, code: 'edition_immutable' },
    );
  }
  await pool.query('DELETE FROM documents WHERE id=$1', [id]);
}
