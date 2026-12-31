// Формирование договора из шаблона: предпросмотр полей и редакция.
//
// Каждое формирование — новая редакция. «Сформировать заново» — редакция N+1
// со ссылкой на N; две одновременные «заново» упираются в уникальный индекс
// documents(supersedes_id) и дают 201 и 409, а не две «третьих» редакции.
// Сервер пересчитывает поля сам и сверяет версию шаблона с той, что видел
// человек в предпросмотре: шаблон, обновлённый между предпросмотром и
// нажатием, дал бы договор, которого человек не видел.

import { createHash } from 'node:crypto';
import {
  resolveContractVendorDefaults, contractKindOf, describeMissing, templateAppliesTo, templateFieldByKey, type ContractTemplateRevision, type TemplateFieldGroup,
} from '@avateam/shared';
import { pool, tx } from '../../db.js';
import { accountId } from '../../metamodel.js';
import { getRecord, isRecordAuditor, type Viewer } from '../../records.js';
import { can } from '../../permissions.js';
import { putFile } from '../../files/storage.js';
import { fillTemplate } from './docx/fill.js';
import { docxContent } from './docx/text.js';
import type { FieldValues } from './field-values.js';
import { fieldSourceOf, signerWarnings, type SourceLink } from './field-sources.js';
import { assignNumber, previewNumber } from './numbers.js';
import { previewContractNumber, recordGeneration, registerContract, writeNumberToCard } from '../../contracts/register.js';
import { loadSource, type LoadedSource } from './source.js';
import { getDocxTemplate, safeFilename, templatesError, templateVersionBytes, type DocxTemplate } from './store.js';

export interface EditionInput {
  readonly templateId: number;
  readonly contactId?: number | null;
  readonly docDate?: string | null;
  readonly supersedesId?: number | null;
}

export type FieldState = 'filled' | 'empty' | 'hidden';

export interface PreviewField {
  key: string; label: string; group: TemplateFieldGroup; source: string;
  /** Куда перейти, чтобы заполнить: карточка, дело или настройки шаблонов. */
  sourceLink: SourceLink | null;
  value: string | null; state: FieldState; optional: boolean;
}

export interface EditionPreview {
  templateId: number; templateName: string; templateVersionId: number; version: number;
  edition: number; docDate: string;
  number: { value: string | null; fromCard: boolean };
  fields: PreviewField[];
  /** Пустые обязательные; где заполнить — source поля (карточка, настройки, правило номера). */
  missing: string[];
  /** Обязательные, скрытые правами: сформирует тот, кому они видны. */
  hidden: string[];
  /** Заполнено, но похоже на ошибку (подписант = название организации); формированию не мешает. */
  warnings: string[];
  canGenerate: boolean;
}

/** Что делают с документами записи: от этого зависит текст отказа. */
export type DocumentAction = 'generate' | 'compare';

const FORBIDDEN: Record<DocumentAction, string> = {
  generate: 'Формировать документы этой записи вам не разрешено',
  // Было: сверка отказывала словами про формирование — человек, нажавший
  // «Сверить», не понимал, при чём тут формирование (аудит 16.10.2026).
  compare: 'Сверять документы этой записи вам не разрешено',
};

/** Право правки типа записи и не наблюдатель на ней — то, что требуют формирование и сверка. */
async function canWorkWithDocuments(recordId: number, objectTypeKey: string, viewer: Viewer): Promise<boolean> {
  return (await can(objectTypeKey, viewer.role, 'edit')) && !(await isRecordAuditor(recordId, viewer.userId));
}

/** Формировать и сверять вправе тот, кто может править запись, и не наблюдатель на ней. */
export async function requireEditable(recordId: number, viewer: Viewer, action: DocumentAction = 'generate'): Promise<{ objectTypeKey: string }> {
  const record = await getRecord(recordId, viewer);
  if (!record) templatesError('Запись не найдена', 404);
  if (!(await canWorkWithDocuments(recordId, record.objectTypeKey, viewer))) templatesError(FORBIDDEN[action], 403);
  return { objectTypeKey: record.objectTypeKey };
}

/**
 * Права на документы записи для интерфейса — та же проверка, что у
 * requireEditable. Было: карточка показывала кнопки «Сформировать» и «Сверить»
 * всем сотрудникам, а сервер отказывал наблюдателю и роли без права правки —
 * кнопка была, действие нет (аудит 16.10.2026).
 */
export async function documentRights(recordId: number, viewer: Viewer): Promise<{ canEdit: boolean }> {
  const record = await getRecord(recordId, viewer);
  if (!record) templatesError('Запись не найдена', 404);
  return { canEdit: await canWorkWithDocuments(recordId, record.objectTypeKey, viewer) };
}

async function applicableTemplate(templateId: number, objectTypeKey: string): Promise<DocxTemplate & { current: NonNullable<DocxTemplate['current']> }> {
  const template = await getDocxTemplate(templateId);
  if (!template || !template.isActive || !template.current || !templateAppliesTo(template.objectTypeKey, objectTypeKey)) {
    templatesError('Действующий шаблон для этого типа записи не найден', 404);
  }
  return template as DocxTemplate & { current: NonNullable<DocxTemplate['current']> };
}

interface Previous { id: number; edition: number; rootId: number }

/** Редакция, которую заменяем: этой записи и последняя в своей линии. */
async function previousEdition(recordId: number, supersedesId: number | null | undefined): Promise<Previous | null> {
  if (!supersedesId) return null;
  const row = (await pool.query(`SELECT d.id, d.edition, COALESCE(d.root_id, d.id) AS "rootId",
      EXISTS (SELECT 1 FROM documents n WHERE n.supersedes_id = d.id) AS replaced
    FROM documents d WHERE d.id = $1 AND d.record_id = $2 AND d.edition IS NOT NULL`, [supersedesId, recordId])).rows[0];
  if (!row) templatesError('Редакция не найдена', 404);
  if (row.replaced) templatesError('Эту редакцию уже заменили — обновите список документов', 409);
  return { id: Number(row.id), edition: Number(row.edition), rootId: Number(row.rootId) };
}

function previewFields(template: DocxTemplate & { current: NonNullable<DocxTemplate['current']> }, loaded: LoadedSource): PreviewField[] {
  const ctx = { recordId: loaded.record.id, counterpartyId: loaded.record.counterpartyId, contactId: loaded.contactId, ourParty: loaded.ourParty };
  return template.current.fields.map((tag) => {
    const def = templateFieldByKey(tag.key);
    const group = def?.group ?? 'doc';
    const isHidden = loaded.hidden.has(tag.key);
    const value = isHidden ? null : (loaded.values.get(tag.key) ?? null);
    const state: FieldState = isHidden ? 'hidden' : value ? 'filled' : 'empty';
    const { source, link } = fieldSourceOf(tag.key, ctx);
    return { key: tag.key, label: def?.label ?? tag.key, group, source, sourceLink: link, value, state, optional: tag.optional };
  });
}

interface Prepared { preview: EditionPreview; loaded: LoadedSource; template: DocxTemplate & { current: NonNullable<DocxTemplate['current']> }; previous: Previous | null }

async function prepare(recordId: number, viewer: Viewer, input: EditionInput): Promise<Prepared> {
  const { objectTypeKey } = await requireEditable(recordId, viewer);
  const template = await applicableTemplate(input.templateId, objectTypeKey);
  const previous = await previousEdition(recordId, input.supersedesId);
  const edition = previous ? previous.edition + 1 : 1;
  const usesContact = template.current.fields.some((f) => f.key.startsWith('contact.'));
  // Типовой договор вендора: наша сторона и город — из shared/contracts.ts, пока не заданы в настройках.
  const kind = contractKindOf(template.systemKey);
  const vendor = kind ? resolveContractVendorDefaults() : null;
  const ourFallback = vendor ? { party: { title: vendor.title, data: vendor.data }, city: vendor.city } : null;
  const options = { contactId: input.contactId, usesContact, docDate: input.docDate, edition, ourFallback };
  const first = await loadSource(recordId, viewer, options);
  const docDate = /^\d{4}-\d{2}-\d{2}$/.test(input.docDate ?? '') ? input.docDate! : '';
  const dated = docDate || dateIsoFrom(first.values);
  const year = Number(dated.slice(0, 4)) || new Date().getUTCFullYear();
  const month = Number(dated.slice(5, 7)) || undefined;
  // Есть ли номер — по полной карточке: пустота, которую видит формирующий без
  // прав на поле «Номер», — не повод присваивать новый (source.ts, cardNumber).
  const cardNumber = first.cardNumber;
  const usesNumber = template.current.fields.some((f) => f.key === 'doc.number');
  // Типовой договор нумерует реестр (contracts/register.ts), а не правило шаблона:
  // у него свой счётчик вида и запись в журнале с уникальным номером.
  const planned = cardNumber || !usesNumber ? null
    : kind && dated ? await previewContractNumber(kind.key, dated)
      : await previewNumber(template.settings, year, objectTypeKey, month);
  const loaded = planned ? await loadSource(recordId, viewer, { ...options, numberPreview: planned }) : first;
  // Номер карточки, скрытый от формирующего правами, в предпросмотре не показываем.
  const shownNumber = loaded.hidden.has('doc.number') ? null : cardNumber ?? planned;
  const fields = previewFields(template, loaded);
  const missing = fields.filter((f) => !f.optional && f.state === 'empty').map((f) => f.label);
  const hidden = fields.filter((f) => !f.optional && f.state === 'hidden').map((f) => f.label);
  const preview: EditionPreview = {
    templateId: template.id, templateName: template.name, templateVersionId: template.current.id, version: template.current.version,
    edition, docDate: docDate || dateIsoFrom(loaded.values), number: { value: shownNumber, fromCard: !!cardNumber },
    fields, missing, hidden, canGenerate: missing.length === 0 && hidden.length === 0,
    warnings: signerWarnings(loaded.values, new Set(fields.map((f) => f.key))),
  };
  return { preview, loaded, template, previous };
}

/** «12.10.2026» → «2026-10-12». */
function dateIsoFrom(values: FieldValues): string {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(values.get('doc.date') ?? '');
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

export async function previewEdition(recordId: number, viewer: Viewer, input: EditionInput): Promise<EditionPreview> {
  return (await prepare(recordId, viewer, input)).preview;
}

const UNSTABLE = new Set(['doc.date', 'doc.date_text', 'doc.date_quoted', 'doc.edition']);

/** Отпечаток значений без даты и номера редакции: по нему видно, что поменялось в карточке. */
export function fieldsHash(fields: Readonly<Record<string, string | null>>): string {
  const stable = Object.keys(fields).filter((k) => !UNSTABLE.has(k)).sort().map((k) => [k, fields[k]]);
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

function editionFilename(p: Prepared, number: string | null): string {
  const party = p.loaded.values.get('party.name');
  const date = p.loaded.values.get('doc.date');
  const head = number ? `Договор № ${number}${date ? ` от ${date}` : ''}` : p.template.name;
  return safeFilename(`${head} — ${party ?? p.loaded.record.title} (ред. ${p.preview.edition})`);
}

export interface GenerateInput extends EditionInput { readonly templateVersionId: number }

export interface GeneratedEdition {
  documentId: number; attachmentId: number; edition: number;
  /** Редакция шаблона типового договора, записанная в реестр; у обычных шаблонов и у договора без строки реестра — null. */
  contractTemplate: ContractTemplateRevision | null;
}

/** Сформировать редакцию. Возвращает id документа и вложения. */
export async function generateEdition(recordId: number, viewer: Viewer, input: GenerateInput): Promise<GeneratedEdition> {
  let p = await prepare(recordId, viewer, input);
  if (p.preview.templateVersionId !== input.templateVersionId) {
    templatesError('Шаблон обновился, пока вы смотрели поля. Проверьте предпросмотр и сформируйте снова.', 409);
  }
  if (p.preview.hidden.length) templatesError(`Часть полей скрыта правами: ${p.preview.hidden.join(', ')}. Сформирует администратор.`, 422);
  // Было «Заполните в карточке: …» — и про город, НДС и номер, которые в карточке не заполняются.
  const empty = p.preview.fields.filter((f) => !f.optional && f.state === 'empty');
  if (empty.length) templatesError(describeMissing(empty), 422);
  if (!p.preview.number.fromCard && p.preview.number.value) {
    const kind = contractKindOf(p.template.systemKey);
    if (kind) {
      const { number } = await registerContract({ kind: kind.key, recordId, docDate: p.preview.docDate, userId: viewer.userId,
        partyTitle: p.loaded.values.get('party.name') ?? null, partyInn: p.loaded.values.get('party.inn') ?? null });
      await writeNumberToCard(recordId, number, viewer.userId);
    } else {
      await assignNumber(p.loaded.record, p.template.settings, Number(p.preview.docDate.slice(0, 4)), viewer,
        Number(p.preview.docDate.slice(5, 7)) || undefined);
    }
    p = await prepare(recordId, viewer, input);
  }
  const buf = fillTemplate(await templateVersionBytes(p.template.current.id), p.loaded.values);
  const content = docxContent(buf).blocks.map((b) => b.text).join('\n');
  const stored = await putFile(buf);
  const fields = Object.fromEntries(p.loaded.values);
  const filename = editionFilename(p, p.loaded.values.get('doc.number') ?? null);
  return saveEdition(recordId, viewer, p, { stored, fields, filename, content, contactId: p.loaded.contactId });
}

interface SaveInput {
  stored: { storageKey: string; sha256: string; size: number };
  fields: Record<string, string | null>; filename: string; content: string; contactId: number | null;
}

async function saveEdition(recordId: number, viewer: Viewer, p: Prepared, s: SaveInput): Promise<GeneratedEdition> {
  const acc = await accountId();
  try {
    return await tx(async (c) => {
      const attachment = Number((await c.query(`INSERT INTO record_attachments(account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source)
        VALUES ($1, $2, $3, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', $4, $5, $6, 'generated') RETURNING id`,
      [acc, recordId, s.filename, s.stored.size, s.stored.storageKey, s.stored.sha256])).rows[0].id);
      const snapshot = { fields: s.fields, contactId: s.contactId, templateVersionId: p.template.current.id };
      const doc = Number((await c.query(`INSERT INTO documents(account_id, record_id, template_id, template_version_id, name, content, format,
          created_by, attachment_id, snapshot, sha256, root_id, edition, supersedes_id, number, doc_date, fields_hash)
        VALUES ($1, $2, $3, $4, $5, $6, 'docx', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
      [acc, recordId, p.template.id, p.template.current.id, s.filename, s.content, viewer.userId, attachment, JSON.stringify(snapshot),
        s.stored.sha256, p.previous?.rootId ?? null, p.preview.edition, p.previous?.id ?? null, s.fields['doc.number'] ?? null,
        p.preview.docDate || null, fieldsHash(s.fields)])).rows[0].id);
      if (!p.previous) await c.query('UPDATE documents SET root_id = id WHERE id = $1', [doc]);
      await c.query(`INSERT INTO record_actions(record_id, author_id, type, payload) VALUES ($1, $2, 'system', $3)`,
        [recordId, viewer.userId, JSON.stringify({ kind: 'document_generated', documentId: doc, attachmentId: attachment,
          name: s.filename, edition: p.preview.edition, templateId: p.template.id, version: p.template.current.version, sha256: s.stored.sha256,
          templateVersionId: p.template.current.id })]);
      // Типовой договор: редакция шаблона — в реестр, той же транзакцией, что и сам документ.
      const contractTemplate = contractKindOf(p.template.systemKey)
        ? await recordGeneration(c, { recordId, templateId: p.template.id, templateVersionId: p.template.current.id,
          edition: p.preview.edition, documentSha256: s.stored.sha256, userId: viewer.userId })
        : null;
      return { documentId: doc, attachmentId: attachment, edition: p.preview.edition, contractTemplate };
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') templatesError('Новую редакцию уже сформировали — обновите список документов', 409);
    throw error;
  }
}
