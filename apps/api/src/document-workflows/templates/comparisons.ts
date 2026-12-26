// Сверка вложения записи (экземпляра клиента) с редакциями карточки и
// шаблонами — запуск, хранение и чтение результата.
//
// Эталоны: редакции этой записи (текст их версии шаблона + снимок значений,
// так значения полей сверяются строго) и действующие шаблоны того же типа.
// Результат хранится с версией алгоритма и пишет событие в ленту: «клиент
// прислал договор с правками» — это новость для всей карточки.

import { pool, tx } from '../../db.js';
import { accountId } from '../../metamodel.js';
import { getRecord, type Viewer } from '../../records.js';
import { readStored } from '../../files/storage.js';
import { docxContent, type TextBlock } from './docx/text.js';
import { compareFile } from './compare/file.js';
import type { CompareResult, ReferenceCandidate } from './compare/types.js';
import { requireEditable } from './editions.js';
import { listDocxTemplates, templatesError, templateVersionBytes } from './store.js';

async function versionBlocks(cache: Map<number, readonly TextBlock[]>, versionId: number): Promise<readonly TextBlock[]> {
  const hit = cache.get(versionId);
  if (hit) return hit;
  const blocks = docxContent(await templateVersionBytes(versionId), 'template').blocks;
  cache.set(versionId, blocks);
  return blocks;
}

async function candidates(recordId: number, objectTypeKey: string, documentId: number | null): Promise<ReferenceCandidate[]> {
  const cache = new Map<number, readonly TextBlock[]>();
  const editions = (await pool.query(`SELECT id, template_version_id AS "versionId", snapshot FROM documents
    WHERE record_id = $1 AND template_version_id IS NOT NULL AND ($2::bigint IS NULL OR id = $2) ORDER BY id DESC LIMIT 20`,
  [recordId, documentId])).rows;
  if (documentId && !editions.length) templatesError('Редакция не найдена', 404);
  const out: ReferenceCandidate[] = [];
  for (const e of editions) {
    const fields = (e.snapshot?.fields ?? {}) as Record<string, string | null>;
    out.push({ id: `edition:${e.id}`, kind: 'edition', blocks: await versionBlocks(cache, Number(e.versionId)), expected: new Map(Object.entries(fields)) });
  }
  if (documentId) return out;
  for (const t of await listDocxTemplates(objectTypeKey)) {
    if (t.isActive && t.current) out.push({ id: `template:${t.current.id}`, kind: 'template', blocks: await versionBlocks(cache, t.current.id) });
  }
  return out;
}

async function referenceIds(referenceId: string | null): Promise<{ documentId: number | null; versionId: number | null }> {
  const [kind, raw] = (referenceId ?? '').split(':');
  const id = Number(raw);
  if (kind === 'template' && id) return { documentId: null, versionId: id };
  if (kind === 'edition' && id) {
    const row = (await pool.query('SELECT template_version_id AS v FROM documents WHERE id = $1', [id])).rows[0];
    return { documentId: id, versionId: row ? Number(row.v) : null };
  }
  return { documentId: null, versionId: null };
}

export interface StoredComparison extends CompareResult { id: number; attachmentId: number; documentId: number | null; templateVersionId: number | null; createdAt: string }

export async function runComparison(recordId: number, viewer: Viewer, input: { attachmentId: number; documentId?: number | null }): Promise<StoredComparison> {
  const { objectTypeKey } = await requireEditable(recordId, viewer, 'compare');
  const att = (await pool.query(`SELECT id, storage_key AS "storageKey" FROM record_attachments WHERE id = $1 AND record_id = $2 AND NOT is_hidden AND NOT is_draft`,
    [input.attachmentId, recordId])).rows[0];
  if (!att?.storageKey) templatesError('Вложение не найдено', 404);
  const result = await compareFile(await readStored(att.storageKey), await candidates(recordId, objectTypeKey, input.documentId ?? null));
  const ref = await referenceIds(result.referenceId);
  const id = await tx(async (c) => {
    const row = (await c.query(`INSERT INTO document_comparisons (account_id, record_id, attachment_id, document_id, template_version_id,
        verdict, coverage, summary, flags, counts, findings, notes, engine_version, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
    [await accountId(), recordId, input.attachmentId, ref.documentId, ref.versionId, result.verdict, result.coverage, result.summary,
      JSON.stringify({ ...result.flags, truncated: result.truncated, referenceId: result.referenceId }), JSON.stringify(result.counts),
      JSON.stringify(result.findings), JSON.stringify(result.notes), result.engineVersion, viewer.userId])).rows[0];
    await c.query(`INSERT INTO record_actions(record_id, author_id, type, payload) VALUES ($1, $2, 'system', $3)`,
      [recordId, viewer.userId, JSON.stringify({ kind: 'document_compared', comparisonId: row.id, attachmentId: input.attachmentId,
        verdict: result.verdict, summary: result.summary })]);
    return Number(row.id);
  });
  return (await getComparison(recordId, id, viewer))!;
}

export async function getComparison(recordId: number, comparisonId: number, viewer: Viewer): Promise<StoredComparison | null> {
  if (!(await getRecord(recordId, viewer))) templatesError('Запись не найдена', 404);
  const r = (await pool.query(`SELECT * FROM document_comparisons WHERE id = $1 AND record_id = $2`, [comparisonId, recordId])).rows[0];
  if (!r) return null;
  const flags = r.flags ?? {};
  return {
    id: Number(r.id), attachmentId: Number(r.attachment_id), documentId: r.document_id == null ? null : Number(r.document_id),
    templateVersionId: r.template_version_id == null ? null : Number(r.template_version_id), createdAt: new Date(r.created_at).toISOString(),
    engineVersion: r.engine_version, verdict: r.verdict, summary: r.summary, coverage: Number(r.coverage),
    referenceId: flags.referenceId ?? null, counts: r.counts, findings: r.findings, truncated: Boolean(flags.truncated),
    flags: { pdf: !!flags.pdf, ocr: !!flags.ocr, macros: !!flags.macros, externalLinks: flags.externalLinks ?? [], approximate: !!flags.approximate },
    notes: r.notes ?? [],
  };
}
