import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { WorkflowCaseDetail, WorkflowTerms } from '@avateam/shared';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord, type Viewer } from '../records.js';
import { putFile } from '../files/storage.js';
import { caseDetail, getTerms, iso, requireCase, workflowError } from './model.js';
import { planAmount } from './home-calc.js';

type TemplateContext = Record<string, unknown>;
/** Only explicit scalar paths are usable; no evaluation or prototype traversal. */
export function renderWorkflowTemplate(body: string, context: TemplateContext): string {
  const missing = new Set<string>();
  const result = body.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_match, path: string) => {
    const parts = path.split('.');
    if (parts.length > 2 || parts.some(part => ['__proto__', 'constructor', 'prototype'].includes(part))) {
      missing.add(path); return '';
    }
    let value: unknown = context;
    for (const part of parts) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) { value = undefined; break; }
      value = (value as TemplateContext)[part];
    }
    if (value == null || value === '' || !['string', 'number', 'boolean'].includes(typeof value)) { missing.add(path); return ''; }
    return String(value);
  });
  if (missing.size) workflowError(`Заполните поля шаблона: ${[...missing].slice(0, 12).join(', ')}`);
  return result;
}

/** Existing HTML templates become editable Word paragraphs, never active HTML. */
export function templateText(content: string, format: string): string {
  if (format !== 'html') return content;
  return content.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/(p|div|h[1-6]|tr|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
}

export async function buildWord(content: string): Promise<Buffer> {
  return Packer.toBuffer(new Document({ sections: [{ children: content.split(/\r?\n/).map(line =>
    new Paragraph({ children: [new TextRun({ text: line, font: 'Times New Roman', size: 24 })], spacing: { after: 120 } })) }] }));
}

type Fields = Record<string, unknown>;
/** Что из карточки, условий, клиента и контакта попадает в шаблон договора. */
export interface TemplateSource {
  record: { id: number; title: string; statusName?: string | null; statusKey?: string | null; objectTypeName?: string | null;
    createdAt?: unknown; dueAt?: unknown; startAt?: unknown; data?: Fields | null };
  workflow: WorkflowTerms;
  party: { title: string; data?: Fields | null } | null;
  contact: { title: string; data?: Fields | null } | null;
}

/**
 * Значения плейсхолдеров шаблона договора. Без базы — чтобы проверялось тестами;
 * какие ключи обещаны конструктору шаблонов — WORKFLOW_TEMPLATE_FIELDS.
 *
 * Корр. счёт искали под ключом bank_corr_account, а 1С и карточка контрагента
 * пишут bank_corr: договор с этим реквизитом не формировался вовсе. Старый ключ
 * читается запасным: если поле под ним заводили в карточке вручную, значение не
 * пропадёт. Сумма — тот же план, что в окне сделки: раньше пустая сумма условий
 * затирала поле «Сумма» карточки, и договор требовал заполнить то, что заполнено.
 */
export function templateContext({ record, workflow, party, contact }: TemplateSource): TemplateContext {
  const partyData = party?.data ?? {};
  const contactData = contact?.data ?? {};
  return {
    id: record.id, title: record.title, status: record.statusName, statusName: record.statusName, statusKey: record.statusKey,
    objectType: record.objectTypeName, objectTypeName: record.objectTypeName,
    createdAt: iso(record.createdAt)?.slice(0, 10), dueAt: workflow.plannedDueAt ?? iso(record.dueAt)?.slice(0, 10), startAt: iso(record.startAt)?.slice(0, 10),
    data: { ...record.data, amount: planAmount(workflow.amount, record.data?.amount).amount, currency: workflow.currency, payment_terms: workflow.paymentTerms,
      party_name: party?.title, party_inn: partyData.inn, party_kpp: partyData.kpp, party_address: partyData.legal_address ?? partyData.address,
      contact_name: contact?.title, contact_email: contactData.email, bank_name: partyData.bank_name,
      bank_bik: partyData.bank_bik, bank_account: partyData.bank_account, bank_corr_account: partyData.bank_corr || partyData.bank_corr_account },
    party: { ...partyData, name: party?.title }, contact: { ...contactData, name: contact?.title },
    workflow: { amount: workflow.amount, currency: workflow.currency, paymentTerms: workflow.paymentTerms, plannedDueAt: workflow.plannedDueAt },
  };
}

export async function generateWord(id: number, templateId: number, viewer: Viewer, contactId?: number | null): Promise<WorkflowCaseDetail> {
  const record = await requireCase(id, viewer, true);
  const workflow = await getTerms(id);
  const selectedContactId = contactId === undefined ? workflow.contactId : contactId;
  const party = record.counterpartyId ? await getRecord(record.counterpartyId, viewer) : null;
  const contact = selectedContactId ? await getRecord(selectedContactId, viewer) : null;
  if (selectedContactId && (!contact || contact.objectTypeKey !== 'contact' || !party || contact.counterpartyId !== party.id)) {
    workflowError('Выберите доступное контактное лицо этого контрагента');
  }
  // Шаблон Word (.docx) — не текстовый: тело у него пустое, текст в файле версии.
  // Раньше он проходил сюда и давал пустой «успешный» документ (аудит 16.10.2026);
  // формирует его templates/editions.ts.
  const template = (await pool.query(`SELECT t.id,t.name,t.body,t.format,t.updated_at,ot.key AS type_key
    FROM document_templates t LEFT JOIN object_types ot ON ot.id=t.object_type_id
    WHERE t.id=$1 AND t.is_active=true AND t.format<>'docx'`, [templateId])).rows[0];
  if (!template || template.type_key && template.type_key !== record.objectTypeKey) workflowError('Действующий шаблон для этого типа записи не найден', 404);
  const context = templateContext({ record, workflow, party, contact });
  // Strip template markup before interpolation so a legal name containing < or > remains literal text.
  const content = renderWorkflowTemplate(templateText(template.body, template.format), context);
  const bytes = await buildWord(content);
  const stored = await putFile(bytes);
  const filename = `${template.name} — ${record.title}`.replace(/[\\/:*?"<>|\r\n]/g, ' ').slice(0, 180) + '.docx';
  const snapshot = { record: { id, title: record.title, updatedAt: iso(record.updatedAt) },
    party: party ? { id:party.id,updatedAt:iso(party.updatedAt) } : null,
    contact: contact ? { id:contact.id,updatedAt:iso(contact.updatedAt) } : null,
    template: { id:templateId,updatedAt:iso(template.updated_at) }, workflow, context };
  const acc = await accountId();
  await tx(async c => {
    const expected = [snapshot.record, snapshot.party, snapshot.contact].filter((row): row is NonNullable<typeof row> => row !== null);
    const current = (await c.query('SELECT id,updated_at FROM records WHERE id=ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY id FOR SHARE', [expected.map(row=>row.id)])).rows;
    if (expected.some(row => !current.some(live=>live.id===row.id && iso(live.updated_at)===row.updatedAt))) {
      workflowError('Данные изменились во время формирования. Обновите карточку и повторите.', 409);
    }
    const latestTerms = (await c.query('SELECT revision FROM document_workflow_cases WHERE record_id=$1 FOR SHARE', [id])).rows[0];
    if (Number(latestTerms?.revision ?? 0)!==workflow.revision) workflowError('Условия изменились во время формирования. Повторите после обновления.', 409);
    const attachment = (await c.query(`INSERT INTO record_attachments(account_id,record_id,filename,mime_type,size_bytes,storage_key,sha256,source)
      VALUES($1,$2,$3,'application/vnd.openxmlformats-officedocument.wordprocessingml.document',$4,$5,$6,'generated') RETURNING id`,
    [acc,id,filename,stored.size,stored.storageKey,stored.sha256])).rows[0];
    const document = (await c.query(`INSERT INTO documents(account_id,record_id,template_id,name,content,format,created_by,attachment_id,snapshot,sha256,workflow_revision)
      VALUES($1,$2,$3,$4,$5,'docx',$6,$7,$8,$9,$10) RETURNING id`,
    [acc,id,templateId,filename,content,viewer.userId,attachment.id,JSON.stringify(snapshot),stored.sha256,workflow.revision])).rows[0];
    await c.query(`INSERT INTO record_actions(record_id,author_id,type,payload) VALUES($1,$2,'system',$3)`,
      [id,viewer.userId,JSON.stringify({ kind:'document_generated',documentId:document.id,attachmentId:attachment.id,name:filename,sha256:stored.sha256 })]);
  });
  return caseDetail(id,viewer);
}
