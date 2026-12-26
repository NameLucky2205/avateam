// Шаблоны договоров .docx и их версии в базе и хранилище файлов.
//
// Версия шаблона неизменяема: редакция договора ссылается на ту версию, из
// которой собрана, и сверка через год должна взять ровно тот же текст. Новая
// загрузка — новая версия, «текущая» — указатель current_version_id. Файл
// версии лежит в общем хранилище по sha256 (storage.ts), поэтому шаблон,
// сделанный из вложения записи, не копирует файл, а делит его — и уборка
// (gc.ts) обязана знать про эту таблицу.

import { z } from 'zod';
import { contractKindOf, templateTypesFor } from '@avateam/shared';
import { pool, tx, type Db } from '../../db.js';
import { accountId } from '../../metamodel.js';
import { getRecord, type Viewer } from '../../records.js';
import { putFile, readStored } from '../../files/storage.js';
import { analyzeTemplate } from './docx/fill.js';
import type { TemplateTag } from './fields.js';
import { checkNumberRule, DEFAULT_NUMBER_RULE, ruleNeedsSeries, workingNumberRule } from './numbering.js';

export function templatesError(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

/** Настройки шаблона: серия и правило номера. */
export const templateSettingsSchema = z.object({
  series: z.string().trim().max(10).regex(/^[\p{L}\p{N}._-]*$/u, 'Серия — буквы, цифры, точка, дефис').default(''),
  numberRule: z.string().trim().max(60).default(DEFAULT_NUMBER_RULE).superRefine((rule, ctx) => {
    const check = checkNumberRule(rule);
    if (!check.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: check.message });
  }),
}).strict();
export type TemplateSettings = z.infer<typeof templateSettingsSchema>;

/** Правило с {серия} при пустой серии номер не выдаст — сохранять такое нельзя. */
export function requireSeriesForRule(settings: TemplateSettings): TemplateSettings {
  if (ruleNeedsSeries(settings.numberRule) && !settings.series) {
    templatesError('В правиле номера есть {серия}, а серия не задана: укажите серию или уберите {серия} из правила');
  }
  return settings;
}

/**
 * Настройки из базы: битые — по умолчанию, прежнее правило без серии — рабочее (numbering.ts).
 * Чтение строго read-only без записи в БД (#411): для встроенных типовых шаблонов
 * (partner, nda) подставляем fallback из CONTRACT_KINDS только если settings.numberRule
 * отсутствует или пустое — явно сохранённое правило (включая DEFAULT_NUMBER_RULE) сохраняется.
 */
function storedSettings(raw: unknown, systemKey?: string | null): TemplateSettings {
  const builtin = contractKindOf(systemKey);
  const fallbackRule = builtin?.numberRule ?? DEFAULT_NUMBER_RULE;
  const rawObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const rawRule = rawObj?.numberRule;
  const hasExplicitRule = typeof rawRule === 'string' && rawRule.trim().length > 0;
  const candidate = hasExplicitRule
    ? rawObj
    : { ...(rawObj ?? {}), numberRule: fallbackRule };
  const parsed = templateSettingsSchema.safeParse(candidate);
  const settings = parsed.success
    ? parsed.data
    : templateSettingsSchema.parse({ numberRule: fallbackRule });
  return { ...settings, numberRule: workingNumberRule(settings.series, settings.numberRule) };
}

/**
 * Откуда версия: загружена файлом, сделана из вложения записи или взята из
 * файла репозитория (builtin — типовые договоры, contracts/builtin-templates.ts).
 */
export type VersionSourceKind = 'upload' | 'attachment' | 'builtin';

export interface TemplateVersionInfo {
  id: number; version: number; filename: string; sizeBytes: number; fields: TemplateTag[]; createdAt: string;
  /** Есть только в списке версий: по нему интерфейс решает, кому показывать «Скачать». */
  source?: VersionSourceKind;
}

function sourceKind(raw: unknown): VersionSourceKind {
  const kind = (raw as { kind?: unknown } | null)?.kind;
  return kind === 'attachment' || kind === 'builtin' ? kind : 'upload';
}

export interface DocxTemplate {
  id: number; name: string; objectTypeKey: string | null; contractKind: string | null; isActive: boolean;
  settings: TemplateSettings; current: TemplateVersionInfo | null;
  /** Ключ типового договора (partner, nda): шаблон ведёт сервер по файлу из репозитория; у обычных — null. */
  systemKey: string | null;
}

const SELECT = `
  SELECT t.id, t.name, ot.key AS "objectTypeKey", t.contract_kind AS "contractKind", t.is_active AS "isActive",
         t.settings, t.system_key AS "systemKey", v.id AS "versionId", v.version, v.filename, v.size_bytes AS "sizeBytes", v.fields,
         v.created_at AS "versionCreatedAt"
    FROM document_templates t
    LEFT JOIN object_types ot ON ot.id = t.object_type_id
    LEFT JOIN document_template_versions v ON v.id = t.current_version_id`;

function toTemplate(row: Record<string, unknown>): DocxTemplate {
  const systemKey = (row.systemKey as string | null) ?? null;
  return {
    id: Number(row.id), name: String(row.name), objectTypeKey: (row.objectTypeKey as string | null) ?? null,
    contractKind: (row.contractKind as string | null) ?? null, isActive: Boolean(row.isActive),
    settings: storedSettings(row.settings, systemKey), systemKey,
    current: row.versionId == null ? null : {
      id: Number(row.versionId), version: Number(row.version), filename: String(row.filename),
      sizeBytes: Number(row.sizeBytes), fields: (row.fields as TemplateTag[]) ?? [],
      createdAt: new Date(String(row.versionCreatedAt)).toISOString(),
    },
  };
}

/**
 * Шаблоны .docx; type — только применимые к типу записи: свои, «для любого
 * типа» и у сделки — договорные (templateTypesFor, жучок №202).
 */
export async function listDocxTemplates(typeKey?: string): Promise<DocxTemplate[]> {
  const params: unknown[] = [await accountId()];
  const byType = typeKey ? ` AND (ot.key = ANY($${params.push(templateTypesFor(typeKey))}::text[]) OR t.object_type_id IS NULL)` : '';
  const rows = (await pool.query(`${SELECT} WHERE t.account_id = $1 AND t.format = 'docx'${byType} ORDER BY t.name, t.id`, params)).rows;
  return rows.map(toTemplate);
}

export async function getDocxTemplate(id: number): Promise<DocxTemplate | null> {
  const row = (await pool.query(`${SELECT} WHERE t.id = $1 AND t.format = 'docx'`, [id])).rows[0];
  return row ? toTemplate(row) : null;
}

async function objectTypeId(key: string | null | undefined): Promise<number | null> {
  if (!key) return null;
  const row = (await pool.query('SELECT id FROM object_types WHERE key = $1', [key])).rows[0];
  if (!row) templatesError(`Тип записи «${key}» не найден`);
  return Number(row.id);
}

export interface NewTemplate {
  name: string; objectTypeKey?: string | null; contractKind?: string | null; settings?: Partial<TemplateSettings>;
  isActive?: boolean;
  /** Ключ типового договора; уникален в аккаунте (0287). */
  systemKey?: string | null;
}

export interface VersionSource { kind: VersionSourceKind; attachmentId?: number; recordId?: number; /** sha256 файла репозитория. */ sha256?: string }

interface VersionInput { buf: Buffer; filename: string; fields: TemplateTag[]; userId: number; source: VersionSource }

/** Положить файл версии и вставить строку версии; поля — из разбора шаблона. */
async function insertVersion(c: Db, templateId: number, input: VersionInput): Promise<number> {
  const { buf, filename, fields, userId, source } = input;
  const stored = await putFile(buf);
  const next = Number((await c.query('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM document_template_versions WHERE template_id = $1',
    [templateId])).rows[0].v);
  const id = Number((await c.query(`INSERT INTO document_template_versions
      (account_id, template_id, version, storage_key, sha256, size_bytes, filename, fields, source, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
  [await accountId(), templateId, next, stored.storageKey, stored.sha256, stored.size, safeFilename(filename),
    JSON.stringify(fields), JSON.stringify(source), userId])).rows[0].id);
  await c.query('UPDATE document_templates SET current_version_id = $2, updated_at = now() WHERE id = $1', [templateId, id]);
  return id;
}

export function safeFilename(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|\r\n\0]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
  return clean.toLowerCase().endsWith('.docx') ? clean : `${clean || 'шаблон'}.docx`;
}

/** Новый шаблон из .docx: строка шаблона и версия 1 — одной транзакцией. */
export async function createDocxTemplate(input: NewTemplate, buf: Buffer, filename: string, userId: number,
  source: VersionSource = { kind: 'upload' }): Promise<DocxTemplate> {
  const name = input.name.trim();
  if (!name) templatesError('Укажите название шаблона');
  const { fields } = analyzeTemplate(buf);   // отказ — до того, как что-то записано
  const settings = requireSeriesForRule(templateSettingsSchema.parse(input.settings ?? {}));
  const typeId = await objectTypeId(input.objectTypeKey);
  const id = await tx(async (c) => {
    const templateId = Number((await c.query(`INSERT INTO document_templates
        (account_id, name, object_type_id, body, format, created_by, contract_kind, settings, is_active, system_key)
      VALUES ($1, $2, $3, '', 'docx', $4, $5, $6, $7, $8) RETURNING id`,
    [await accountId(), name.slice(0, 200), typeId, userId, input.contractKind?.trim() || null, JSON.stringify(settings),
      input.isActive === undefined ? true : input.isActive, input.systemKey ?? null])).rows[0].id);
    await insertVersion(c, templateId, { buf, filename, fields, userId, source });
    return templateId;
  });
  return (await getDocxTemplate(id))!;
}

export async function addTemplateVersion(templateId: number, buf: Buffer, filename: string, userId: number,
  source: VersionSource = { kind: 'upload' }): Promise<DocxTemplate> {
  if (!(await getDocxTemplate(templateId))) templatesError('Шаблон не найден', 404);
  const { fields } = analyzeTemplate(buf);
  await tx(async (c) => {
    await c.query('SELECT id FROM document_templates WHERE id = $1 FOR UPDATE', [templateId]);
    await insertVersion(c, templateId, { buf, filename, fields, userId, source });
  });
  return (await getDocxTemplate(templateId))!;
}

export async function updateTemplateSettings(templateId: number, patch: { name?: string; contractKind?: string | null;
  isActive?: boolean; settings?: Partial<TemplateSettings> }): Promise<DocxTemplate> {
  const current = await getDocxTemplate(templateId);
  if (!current) templatesError('Шаблон не найден', 404);
  const settings = requireSeriesForRule(templateSettingsSchema.parse({ ...current.settings, ...(patch.settings ?? {}) }));
  await pool.query(`UPDATE document_templates SET name = $2, contract_kind = $3, is_active = $4, settings = $5, updated_at = now()
    WHERE id = $1`, [templateId, (patch.name ?? current.name).trim().slice(0, 200), patch.contractKind === undefined
    ? current.contractKind : patch.contractKind?.trim() || null, patch.isActive ?? current.isActive, JSON.stringify(settings)]);
  return (await getDocxTemplate(templateId))!;
}

export async function listTemplateVersions(templateId: number): Promise<TemplateVersionInfo[]> {
  const rows = (await pool.query(`SELECT id, version, filename, size_bytes AS "sizeBytes", fields, created_at AS "createdAt", source
    FROM document_template_versions WHERE template_id = $1 ORDER BY version DESC`, [templateId])).rows;
  return rows.map((r) => ({ id: Number(r.id), version: Number(r.version), filename: r.filename, sizeBytes: Number(r.sizeBytes),
    fields: r.fields ?? [], createdAt: new Date(r.createdAt).toISOString(), source: sourceKind(r.source) }));
}

export interface VersionFile { filename: string; storageKey: string; templateId: number; fields: TemplateTag[]; source: VersionSourceKind }

export async function templateVersionFile(versionId: number): Promise<VersionFile | null> {
  const row = (await pool.query(`SELECT filename, storage_key AS "storageKey", template_id AS "templateId", fields, source
    FROM document_template_versions WHERE id = $1`, [versionId])).rows[0];
  return row ? { filename: row.filename, storageKey: row.storageKey, templateId: Number(row.templateId), fields: row.fields ?? [],
    source: sourceKind(row.source) } : null;
}

export async function templateVersionBytes(versionId: number): Promise<Buffer> {
  const file = await templateVersionFile(versionId);
  if (!file) templatesError('Версия шаблона не найдена', 404);
  return readStored(file.storageKey);
}

/**
 * «Сделать шаблоном» из вложения записи. Вложение видно только тому, кто видит
 * запись: без этой проверки администратор чужой команды забрал бы в шаблоны
 * договор, который ему не показывают.
 */
export async function templateFromAttachment(attachmentId: number, input: NewTemplate, viewer: Viewer): Promise<DocxTemplate> {
  const att = (await pool.query(`SELECT id, record_id AS "recordId", filename, storage_key AS "storageKey"
    FROM record_attachments WHERE id = $1 AND NOT is_hidden AND NOT is_draft`, [attachmentId])).rows[0];
  if (!att || !att.storageKey || !(await getRecord(Number(att.recordId), viewer))) templatesError('Вложение не найдено', 404);
  const buf = await readStored(att.storageKey);
  return createDocxTemplate(input, buf, att.filename, viewer.userId,
    { kind: 'attachment', attachmentId: Number(att.id), recordId: Number(att.recordId) });
}
