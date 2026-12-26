// Запросы «договоров по шаблонам» (apps/api/src/document-workflows/templates/routes.ts).
// Типы ответов повторяют серверные: сервер отдаёт ровно эти поля.

import type { TemplateFieldDef, TemplateFieldGroup, TemplateFieldGroupDef } from '@avateam/shared';
import { req } from '../../http';
import { i18n, t } from '@/i18n';

/** Предел файла шаблона — как на сервере (docx/inspect.ts): проверяем до загрузки, чтобы не ждать отказа. */
export const TEMPLATE_MAX_BYTES = 10 * 1024 * 1024;

const DEADLINE_MSG = i18n('Сервер долго не отвечает. Повторите попытку.');
const HEAVY_MSG = i18n('Документ обрабатывается дольше обычного. Обновите список через минуту.');
const deadlineOpts = () => ({ timeoutMs: 30_000, timeoutMessage: t(DEADLINE_MSG) });
const heavyOpts = () => ({ timeoutMs: 90_000, timeoutMessage: t(HEAVY_MSG) });

export interface TemplateTag { key: string; optional: boolean }
export interface TemplateSettings { series: string; numberRule: string }
export interface TemplateVersion {
  id: number; version: number; filename: string; sizeBytes: number; fields: TemplateTag[]; createdAt: string;
  /** 'attachment' — сделана из вложения записи: исходный файл скачивает только администратор. */
  source?: 'upload' | 'attachment';
}
export interface DocxTemplate {
  id: number; name: string; objectTypeKey: string | null; contractKind: string | null; isActive: boolean;
  settings: TemplateSettings; current: TemplateVersion | null;
}

export type FieldState = 'filled' | 'empty' | 'hidden';
/** Куда перейти за значением поля: карточка записи, дело Документооборота или настройки шаблонов. */
export type SourceLink = { kind: 'record'; id: number } | { kind: 'case'; id: number } | { kind: 'settings' };
export interface PreviewField {
  key: string; label: string; group: TemplateFieldGroup; source: string; sourceLink?: SourceLink | null;
  value: string | null; state: FieldState; optional: boolean;
}
export interface EditionPreview {
  templateId: number; templateName: string; templateVersionId: number; version: number; edition: number; docDate: string;
  number: { value: string | null; fromCard: boolean };
  fields: PreviewField[]; missing: string[]; hidden: string[];
  /** Заполнено, но похоже на ошибку (подписант = название организации). */
  warnings?: string[];
  canGenerate: boolean;
}

export interface EditionRow {
  id: number; edition: number; name: string; number: string | null; docDate: string | null;
  attachmentId: number | null; templateVersionId: number; version: number; createdAt: string;
}
export interface ComparisonBrief { id: number; verdict: CompareVerdict; summary: string; createdAt: string }
export interface DocumentLine {
  rootId: number; templateId: number | null; templateName: string | null; editions: EditionRow[];
  changedFields: Array<{ key: string; label: string }> | null; newTemplateVersion: boolean; lastComparison: ComparisonBrief | null;
}

export type CompareVerdict = 'match' | 'differs' | 'unrelated' | 'impossible';
export type FindingType = 'changed' | 'added' | 'removed' | 'value' | 'revision' | 'comment';
export interface WordSegment { op: 'same' | 'removed' | 'added'; text: string }
export interface CompareFinding {
  type: FindingType; part: 'body' | 'header' | 'footer' | 'footnote' | 'endnote'; reference?: string; document?: string; words?: WordSegment[];
  field?: { key: string; label: string; expected: string; actual: string }; author?: string | null; date?: string | null; text?: string;
}
export interface Comparison {
  id: number; attachmentId: number; documentId: number | null; verdict: CompareVerdict; summary: string; coverage: number;
  counts: Record<FindingType, number>; findings: CompareFinding[]; truncated: boolean; notes: string[]; createdAt: string;
  flags: { pdf: boolean; ocr: boolean; macros: boolean; externalLinks: string[]; approximate: boolean };
}

export interface DocumentDefaults { ownPartyId: number | null; vatRate?: number | null; city: string }

export interface EditionRequest { templateId: number; contactId?: number | null; docDate?: string | null; supersedesId?: number | null }

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const upload = (file: Blob): RequestInit => ({ method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });

export const templatesApi = {
  fields(): Promise<{ groups: Record<TemplateFieldGroup, TemplateFieldGroupDef>; fields: TemplateFieldDef[] }> {
    return req('/api/document-templates/fields', undefined, deadlineOpts());
  },
  list(type?: string): Promise<DocxTemplate[]> {
    return req(`/api/document-templates/docx${type ? `?type=${encodeURIComponent(type)}` : ''}`, undefined, deadlineOpts());
  },
  create(file: File, meta: { name: string; type?: string | null; kind?: string | null; isActive?: boolean }): Promise<DocxTemplate> {
    const params = new URLSearchParams({ name: meta.name, filename: file.name });
    if (meta.type) params.set('type', meta.type);
    if (meta.kind) params.set('kind', meta.kind);
    if (meta.isActive !== undefined) params.set('isActive', String(meta.isActive));
    return req(`/api/document-templates/docx?${params}`, upload(file), heavyOpts());
  },
  addVersion(id: number, file: File): Promise<DocxTemplate> {
    return req(`/api/document-templates/${id}/versions?filename=${encodeURIComponent(file.name)}`, upload(file), heavyOpts());
  },
  fromAttachment(attachmentId: number, name: string, type?: string | null): Promise<DocxTemplate> {
    return req('/api/document-templates/from-attachment', json('POST', { attachmentId, name, type: type ?? null }), heavyOpts());
  },
  updateSettings(id: number, patch: { name?: string; contractKind?: string | null; isActive?: boolean; settings?: Partial<TemplateSettings> }): Promise<DocxTemplate> {
    return req(`/api/document-templates/${id}/settings`, json('PATCH', patch), deadlineOpts());
  },
  /** Следующий номер при этих (не сохранённых) серии и правиле; ошибка правила — исключением. */
  numberPreview(id: number, settings: Partial<TemplateSettings>): Promise<{ number: string | null }> {
    return req(`/api/document-templates/${id}/number-preview`, json('POST', { settings }), deadlineOpts());
  },
  versions(id: number): Promise<TemplateVersion[]> {
    return req(`/api/document-templates/${id}/versions`, undefined, deadlineOpts());
  },
  versionFileUrl(id: number, versionId: number): string {
    return `/api/document-templates/${id}/versions/${versionId}/file`;
  },
  defaults(): Promise<DocumentDefaults> {
    return req('/api/document-settings', undefined, deadlineOpts());
  },
  saveDefaults(value: DocumentDefaults): Promise<DocumentDefaults> {
    return req('/api/document-settings', json('PUT', value), deadlineOpts());
  },
  /** Может ли смотрящий формировать и сверять документы записи — та же проверка, что у сервера при действии. */
  access(recordId: number): Promise<{ canEdit: boolean }> {
    return req(`/api/records/${recordId}/template-documents/access`, undefined, deadlineOpts());
  },
  lines(recordId: number): Promise<DocumentLine[]> {
    return req(`/api/records/${recordId}/template-documents`, undefined, deadlineOpts());
  },
  preview(recordId: number, body: EditionRequest): Promise<EditionPreview> {
    return req(`/api/records/${recordId}/template-documents/preview`, json('POST', body), deadlineOpts());
  },
  generate(recordId: number, body: EditionRequest & { templateVersionId: number }): Promise<{ documentId: number; attachmentId: number; edition: number }> {
    return req(`/api/records/${recordId}/template-documents`, json('POST', body), heavyOpts());
  },
  compare(recordId: number, attachmentId: number, documentId?: number | null): Promise<Comparison> {
    return req(`/api/records/${recordId}/comparisons`, json('POST', { attachmentId, documentId: documentId ?? null }), heavyOpts());
  },
  comparison(recordId: number, comparisonId: number): Promise<Comparison> {
    return req(`/api/records/${recordId}/comparisons/${comparisonId}`, undefined, deadlineOpts());
  },
  /** Экземпляр клиента — обычным вложением записи, затем сверка. */
  async uploadAttachment(recordId: number, file: File): Promise<{ id: number }> {
    return req(`/api/records/${recordId}/attachments?name=${encodeURIComponent(file.name)}`, upload(file), heavyOpts());
  },
};
