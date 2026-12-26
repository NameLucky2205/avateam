// HTTP договоров по шаблонам. Маршрут разбирает вход схемой, проверяет роль
// и зовёт функцию модуля; права на запись (правка, наблюдатель, видимость)
// проверяют сами функции — так их не обойти другим маршрутом.
//
// Пути выбраны так, чтобы не пересекаться со старым текстовым генератором
// (GET/POST /api/records/:id/documents, /api/document-templates/:id в
// server.ts): после переноса интерфейса старые маршруты можно убрать.

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { TEMPLATE_FIELD_GROUPS, TEMPLATE_FIELDS } from '@avateam/shared';
import { requireRole, viewerOf } from '../../auth/middleware.js';
import { sendStoredFile } from '../../files/send-stored.js';
import { runComparison, getComparison } from './comparisons.js';
import { documentRights, generateEdition, previewEdition } from './editions.js';
import { documentLines } from './lines.js';
import { previewNumber } from './numbers.js';
import { documentDefaultsSchema, getDocumentDefaults, saveDocumentDefaults } from './settings.js';
import {
  addTemplateVersion, createDocxTemplate, getDocxTemplate, listDocxTemplates, listTemplateVersions, requireSeriesForRule,
  templateFromAttachment, templateSettingsSchema, templatesError, templateVersionFile, updateTemplateSettings,
} from './store.js';
import { accountTimezone } from '../../metamodel.js';
import { dateInZone } from './ru-format.js';
import { DOCX_SIZE_LIMITS } from './docx/inspect.js';
import { sampleTemplateDocx } from './sample.js';
import { rawUpload, templateUploadQuery, TEMPLATE_TOO_BIG } from './upload.js';

export const contractTemplatesRouter: Router = Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const id = z.coerce.number().int().positive().safe();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, 'Укажите существующую дату');
const rawDocx = rawUpload(DOCX_SIZE_LIMITS.template * 2, TEMPLATE_TOO_BIG);

/** Шаблоны и их поля — для сотрудников; клиенту с личным кабинетом они ни к чему. */
function staffOnly(req: Request): void {
  if (!viewerOf(req).isStaff) templatesError('Недостаточно прав', 403);
}

function uploaded(req: Request): Buffer {
  const body = req.body as unknown;
  if (!Buffer.isBuffer(body) || body.length === 0) templatesError('Пустой файл');
  return body;
}

contractTemplatesRouter.get('/document-templates/fields', wrap(async (req, res) => {
  staffOnly(req);
  res.json({ groups: TEMPLATE_FIELD_GROUPS, fields: TEMPLATE_FIELDS });
}));

// Образец шаблона с полями каталога (sample.ts): скачать, поправить в Word, загрузить.
contractTemplatesRouter.get('/document-templates/sample', wrap(async (req, res) => {
  staffOnly(req);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('Образец шаблона договора.docx')}`);
  res.send(sampleTemplateDocx());
}));

contractTemplatesRouter.get('/document-templates/docx', wrap(async (req, res) => {
  staffOnly(req);
  const { type } = z.object({ type: z.string().trim().max(50).optional() }).parse(req.query);
  res.json(await listDocxTemplates(type));
}));

contractTemplatesRouter.post('/document-templates/docx', requireRole('owner', 'admin'), rawDocx, wrap(async (req, res) => {
  const q = templateUploadQuery.parse(req.query);
  const template = await createDocxTemplate({ name: q.name, objectTypeKey: q.type || null, contractKind: q.kind || null, isActive: q.isActive },
    uploaded(req), q.filename || `${q.name}.docx`, viewerOf(req).userId);
  res.status(201).json(template);
}));

contractTemplatesRouter.post('/document-templates/from-attachment', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const input = z.object({ attachmentId: id, name: z.string().trim().min(1).max(200), type: z.string().trim().max(50).nullable().optional(),
    kind: z.string().trim().max(100).nullable().optional() }).strict().parse(req.body);
  res.status(201).json(await templateFromAttachment(input.attachmentId,
    { name: input.name, objectTypeKey: input.type ?? null, contractKind: input.kind ?? null }, viewerOf(req)));
}));

contractTemplatesRouter.post('/document-templates/:id/versions', requireRole('owner', 'admin'), rawDocx, wrap(async (req, res) => {
  const { filename } = z.object({ filename: z.string().trim().max(200).optional() }).parse(req.query);
  res.status(201).json(await addTemplateVersion(id.parse(req.params.id), uploaded(req), filename || 'шаблон.docx', viewerOf(req).userId));
}));

contractTemplatesRouter.patch('/document-templates/:id/settings', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const patch = z.object({ name: z.string().trim().min(1).max(200).optional(), contractKind: z.string().trim().max(100).nullable().optional(),
    isActive: z.boolean().optional(), settings: templateSettingsSchema.partial().optional() }).strict().parse(req.body);
  res.json(await updateTemplateSettings(id.parse(req.params.id), patch));
}));

/**
 * Каким будет следующий номер при этих (ещё не сохранённых) серии и правиле —
 * пример под полем «Правило номера» в настройках шаблона. Счётчик не трогает.
 * Ошибка правила приходит тем же текстом, что и при сохранении.
 */
contractTemplatesRouter.post('/document-templates/:id/number-preview', wrap(async (req, res) => {
  staffOnly(req);
  const template = await getDocxTemplate(id.parse(req.params.id));
  if (!template) templatesError('Шаблон не найден', 404);
  const { settings: patch } = z.object({ settings: templateSettingsSchema.partial() }).strict().parse(req.body);
  const settings = requireSeriesForRule(templateSettingsSchema.parse({ ...template.settings, ...patch }));
  const today = dateInZone(new Date(), await accountTimezone());
  res.json({ number: await previewNumber(settings, Number(today.slice(0, 4)), template.objectTypeKey ?? 'contract', Number(today.slice(5, 7))) });
}));

contractTemplatesRouter.get('/document-templates/:id/versions', wrap(async (req, res) => {
  staffOnly(req);
  const templateId = id.parse(req.params.id);
  if (!(await getDocxTemplate(templateId))) templatesError('Шаблон не найден', 404);
  res.json(await listTemplateVersions(templateId));
}));

/*
 * Исходный файл версии, сделанной из вложения записи, — только владельцу и
 * администратору. Вложение видели лишь те, кому видна запись (договор клиента
 * с его реквизитами, правками рецензирования и комментариями), а список
 * версий шаблонов открыт всем сотрудникам (аудит 16.10.2026). Текст шаблона
 * сотрудники и так видят в договорах по нему — закрываем сам файл как есть.
 * Тот, кто делает шаблон, получает предупреждение (RecordFilesTab).
 */
contractTemplatesRouter.get('/document-templates/:id/versions/:vid/file', wrap(async (req, res) => {
  staffOnly(req);
  const file = await templateVersionFile(id.parse(req.params.vid));
  if (!file || file.templateId !== id.parse(req.params.id)) templatesError('Версия шаблона не найдена', 404);
  const { role } = viewerOf(req);
  if (file.source === 'attachment' && role !== 'owner' && role !== 'admin') {
    templatesError('Файл шаблона, сделанного из вложения записи, скачивает только администратор', 403);
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  sendStoredFile(res, file.storageKey);
}));

contractTemplatesRouter.get('/document-settings', wrap(async (req, res) => {
  staffOnly(req);
  res.json(await getDocumentDefaults());
}));

contractTemplatesRouter.put('/document-settings', requireRole('owner', 'admin'), wrap(async (req, res) => {
  res.json(await saveDocumentDefaults(documentDefaultsSchema.parse(req.body)));
}));

const editionInput = z.object({
  templateId: id, contactId: id.nullable().optional(), docDate: isoDate.nullable().optional(), supersedesId: id.nullable().optional(),
});

/** Может ли смотрящий формировать и сверять документы записи — кнопки карточки по правде сервера. */
contractTemplatesRouter.get('/records/:id/template-documents/access', wrap(async (req, res) => {
  res.json(await documentRights(id.parse(req.params.id), viewerOf(req)));
}));

contractTemplatesRouter.get('/records/:id/template-documents', wrap(async (req, res) => {
  res.json(await documentLines(id.parse(req.params.id), viewerOf(req)));
}));

contractTemplatesRouter.post('/records/:id/template-documents/preview', wrap(async (req, res) => {
  res.json(await previewEdition(id.parse(req.params.id), viewerOf(req), editionInput.strict().parse(req.body)));
}));

contractTemplatesRouter.post('/records/:id/template-documents', wrap(async (req, res) => {
  const input = editionInput.extend({ templateVersionId: id }).strict().parse(req.body);
  res.status(201).json(await generateEdition(id.parse(req.params.id), viewerOf(req), input));
}));

/*
 * Было: POST /records/:id/number — «присвоить номер» отдельно от формирования.
 * Интерфейс его не вызывал, а сам маршрут не проверял ни активность шаблона, ни
 * его тип: номер по правилу выключенного шаблона чужого типа (аудит 16.10.2026).
 * Номер присваивается при формировании (editions.ts) — маршрут удалён.
 */

contractTemplatesRouter.post('/records/:id/comparisons', wrap(async (req, res) => {
  const input = z.object({ attachmentId: id, documentId: id.nullable().optional() }).strict().parse(req.body);
  res.status(201).json(await runComparison(id.parse(req.params.id), viewerOf(req), input));
}));

contractTemplatesRouter.get('/records/:id/comparisons/:cid', wrap(async (req, res) => {
  const found = await getComparison(id.parse(req.params.id), id.parse(req.params.cid), viewerOf(req));
  if (!found) templatesError('Сверка не найдена', 404);
  res.json(found);
}));
