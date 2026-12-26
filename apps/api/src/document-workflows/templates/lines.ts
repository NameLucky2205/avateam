// Документы записи по линиям: договор и его редакции, актуальность последней.
//
// «Актуален» считается по полям, а не по времени правки карточки: раньше
// любой комментарий или смена этапа «старили» договор. Теперь для последней
// редакции поля пересчитываются и сравниваются со снимком — наружу уходит
// список изменившихся полей (только тех, что смотрящему видны). Дата и номер
// редакции не участвуют: они меняются при каждом формировании. Новая версия
// шаблона — отдельный признак: договор не устарел, но его можно пересобрать.

import { templateFieldByKey } from '@avateam/shared';
import { pool } from '../../db.js';
import { getRecord, type Viewer } from '../../records.js';
import { loadSource } from './source.js';
import { templatesError, type TemplateVersionInfo } from './store.js';

export interface EditionRow {
  id: number; edition: number; name: string; number: string | null; docDate: string | null;
  attachmentId: number | null; templateVersionId: number; version: number; createdAt: string;
}

export interface ComparisonBrief { id: number; verdict: string; summary: string; createdAt: string }

export interface DocumentLine {
  rootId: number; templateId: number | null; templateName: string | null;
  editions: EditionRow[];
  /** Поля, изменившиеся в карточке после последней редакции; null — проверить нельзя. */
  changedFields: Array<{ key: string; label: string }> | null;
  newTemplateVersion: boolean;
  lastComparison: ComparisonBrief | null;
}

const UNTRACKED = new Set(['doc.date', 'doc.date_text', 'doc.date_quoted', 'doc.edition']);

interface Row extends EditionRow { rootId: number; templateId: number | null; templateName: string | null;
  currentVersionId: number | null; snapshot: { fields?: Record<string, string | null>; contactId?: number | null } | null; fields: TemplateVersionInfo['fields'] }

async function rowsOf(recordId: number): Promise<Row[]> {
  return (await pool.query(`SELECT d.id, d.edition, d.name, d.number, to_char(d.doc_date, 'YYYY-MM-DD') AS "docDate",
      d.attachment_id AS "attachmentId", d.template_version_id AS "templateVersionId", v.version, d.created_at AS "createdAt",
      COALESCE(d.root_id, d.id) AS "rootId", d.template_id AS "templateId", t.name AS "templateName",
      t.current_version_id AS "currentVersionId", d.snapshot, v.fields
    FROM documents d JOIN document_template_versions v ON v.id = d.template_version_id
    LEFT JOIN document_templates t ON t.id = d.template_id
    WHERE d.record_id = $1 AND d.edition IS NOT NULL ORDER BY "rootId", d.edition`, [recordId])).rows.map((r) => ({
    ...r, id: Number(r.id), edition: Number(r.edition), version: Number(r.version), rootId: Number(r.rootId),
    attachmentId: r.attachmentId == null ? null : Number(r.attachmentId), templateVersionId: Number(r.templateVersionId),
    templateId: r.templateId == null ? null : Number(r.templateId),
    currentVersionId: r.currentVersionId == null ? null : Number(r.currentVersionId),
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

async function changedFields(recordId: number, viewer: Viewer, latest: Row): Promise<Array<{ key: string; label: string }> | null> {
  const before = latest.snapshot?.fields ?? {};
  // Контакт редакции удалили или он стал недоступен — пересчитать нельзя, и это
  // не «ничего не изменилось» (null, а не пустой список). Остальные ошибки — наружу.
  const now = await loadSource(recordId, viewer, { edition: latest.edition, contactId: latest.snapshot?.contactId ?? null })
    .catch((e: { status?: number }) => { if (e?.status === 400 || e?.status === 404) return null; throw e; });
  if (!now) return null;
  return latest.fields
    .filter((f) => !UNTRACKED.has(f.key) && !now.hidden.has(f.key) && (now.values.get(f.key) ?? null) !== (before[f.key] ?? null))
    .map((f) => ({ key: f.key, label: templateFieldByKey(f.key)?.label ?? f.key }));
}

async function lastComparisons(recordId: number): Promise<Map<number, ComparisonBrief>> {
  const rows = (await pool.query(`SELECT DISTINCT ON (document_id) id, document_id AS "documentId", verdict, summary, created_at AS "createdAt"
    FROM document_comparisons WHERE record_id = $1 AND document_id IS NOT NULL ORDER BY document_id, id DESC`, [recordId])).rows;
  return new Map(rows.map((r) => [Number(r.documentId), { id: Number(r.id), verdict: r.verdict, summary: r.summary,
    createdAt: new Date(r.createdAt).toISOString() }]));
}

export async function documentLines(recordId: number, viewer: Viewer): Promise<DocumentLine[]> {
  if (!(await getRecord(recordId, viewer))) templatesError('Запись не найдена', 404);
  const rows = await rowsOf(recordId);
  const comparisons = await lastComparisons(recordId);
  const roots = [...new Set(rows.map((r) => r.rootId))];
  return Promise.all(roots.map(async (rootId) => {
    const line = rows.filter((r) => r.rootId === rootId);
    const latest = line[line.length - 1]!;
    return {
      rootId, templateId: latest.templateId, templateName: latest.templateName,
      editions: line.map(({ id, edition, name, number, docDate, attachmentId, templateVersionId, version, createdAt }) =>
        ({ id, edition, name, number, docDate, attachmentId, templateVersionId, version, createdAt })),
      changedFields: await changedFields(recordId, viewer, latest),
      newTemplateVersion: latest.currentVersionId != null && latest.currentVersionId !== latest.templateVersionId,
      lastComparison: comparisons.get(latest.id) ?? null,
    };
  }));
}
