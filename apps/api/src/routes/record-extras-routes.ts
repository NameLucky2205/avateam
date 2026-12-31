import express, { type Request } from 'express';
import { z } from 'zod';
import { documentTemplateSchema, documentTemplatePatchSchema, documentGenerateSchema, statusChangeSchema, t } from '@avateam/shared';
import { pool } from '../db.js';
import { log } from '../logger.js';
import type { Role } from '../auth/sessions.js';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { accountId } from '../metamodel.js';
import {
  addAssignee, addComment, aiDraftForRecord, assertMayChangeTask, getRecord,
  recordVisibleTo, removeAssignee, toggleReaction,
} from '../records.js';
import { commentAttachmentIdsSchema } from '../security/bounded-array.js';
import {
  listTemplates, createTemplate, updateTemplate, deleteTemplate,
  generateDocument, listDocuments, getDocument, deleteDocument,
} from '../documents.js';
import { editComment, deleteComment, pinComment } from '../comments.js';
import { can } from '../permissions.js';
import { getChronicle } from '../chronicle.js';
import { runWorkflowForButton } from '../workflows/triggers.js';
import { getActiveWorkflowById } from '../workflows/model.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { countInboundLog, listInboundLog, type InboundLogQuery } from '../channels/inbound-log.js';
import { visibleButtons } from '../record-buttons.js';
import { addTimeEntry, listTime, deleteTimeEntry, updateTimeEntry, validateMinutes, MAX_MINUTES } from '../time.js';
import { setStatusClosingChildren } from '../records-open-children.js';
import { logTokens, usageOf } from '../agent-usage.js';
import { attachCommit, detachCommit } from '../record-commits.js';
import { recordGitPanel } from '../git/panel.js';
import { exists as fileExists } from '../files/storage.js';
import { sendStoredFile } from '../files/send-stored.js';
import { storeRecordImage, resolveImageForViewer, IMAGE_MAX_BYTES } from '../files/record-images.js';
import { safeDownloadMime, sanitizeUploadedAttachmentMime } from '../files/attachment-mime.js';
import { addAttachmentVersion, addUploadedAttachment, cleanFilename, renameAttachment, removeAttachment } from '../files/record-attachments.js';
import { getAttachmentVersion, listAttachmentFiles } from '../files/attachment-versions.js';
import { previewStoredOffice } from '../files/attachment-preview.js';
import { imagePointSchema, listImageComments } from '../files/attachment-points.js';
import { resolveWikiImage } from '../files/wiki-images.js';
import { exportRecord, exportRecordZip, exportFilename } from '../record-export.js';
import { resolveWikiAttachment } from '../files/wiki-attachments.js';
import { AiUnavailableError } from '../ai/provider.js';
import { createApiRouter, recordObjectTypeKey, wrap } from './shared.js';

export const recordExtrasRouter = createApiRouter();

// Документы: шаблоны (чтение — все роли для выбора при генерации; изменения —
// owner/admin) + генерация документа из шаблона по данным записи + версии.
recordExtrasRouter.get('/document-templates', wrap(async (req, res) => {
  res.json(await listTemplates(req.query.type ? String(req.query.type) : null));
}));
recordExtrasRouter.post('/document-templates', requireRole('owner', 'admin'), wrap(async (req, res) => {
  res.status(201).json(await createTemplate(documentTemplateSchema.parse(req.body), req.auth!.userId));
}));
recordExtrasRouter.patch('/document-templates/:id', requireRole('owner', 'admin'), wrap(async (req, res) => {
  res.json(await updateTemplate(Number(req.params.id), documentTemplatePatchSchema.parse(req.body)));
}));
recordExtrasRouter.delete('/document-templates/:id', requireRole('owner', 'admin'), wrap(async (req, res) => {
  await deleteTemplate(Number(req.params.id));
  res.json({ ok: true });
}));
recordExtrasRouter.get('/records/:id/documents', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  res.json(await listDocuments(Number(req.params.id), viewer));
}));
recordExtrasRouter.post('/records/:id/documents', wrap(async (req, res) => {
  const { templateId } = documentGenerateSchema.parse(req.body);
  const viewer = viewerOf(req);
  res.status(201).json(await generateDocument(Number(req.params.id), templateId, req.auth!.userId, viewer));
}));
recordExtrasRouter.get('/documents/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  res.json(await getDocument(Number(req.params.id), viewer));
}));
recordExtrasRouter.delete('/documents/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  await deleteDocument(Number(req.params.id), viewer);
  res.json({ ok: true });
}));

// Учёт времени по записи/задаче (Planfix «Затраченное время»). Под-пути
// /records/:id/time регистрируются ПОСЛЕ /records/funnel и /records/:id —
// конфликта нет, т.к. это вложенный сегмент. Все роли (видимость — по RBAC выше).
const timeAddSchema = z.object({
  minutes: z.number(),
  // Длину примечания проверяет time.ts одним правилом для POST и PATCH
  // (GitLab #85): там отказ называет предел и сколько сейчас символов.
  note: z.string().optional(),
  /** День, за который засчитано время: часы отмечают и задним числом. */
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Чьё время. По умолчанию — своё; за коллегу вносит руководитель (жучок №227). */
  userId: z.number().int().positive().optional(),
});
recordExtrasRouter.post('/records/:id/time', wrap(async (req, res) => {
  const { minutes, note, spentOn, userId } = timeAddSchema.parse(req.body);
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const safeMinutes = validateMinutes(minutes); // целое >0, ≤ предела — иначе 400
  // Участник списывал время за любого коллегу (жучок №227): за других — только
  // владелец и администратор (проверка в addTimeEntry по actorRole).
  res.status(201).json(await addTimeEntry(
    id, userId ?? req.auth!.userId, safeMinutes, note,
    { spentOn, actorId: req.auth!.userId, actorRole: req.auth!.role },
  ));
}));
recordExtrasRouter.get('/records/:id/time', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  res.json(await listTime(id, { userId: req.auth!.userId, role: req.auth!.role }));
}));

// Расход токенов агентами по записи: «какой агент делал и во что обошлось».
// Списывает агент со своим ключом; человек может отметить чужой расход, указав
// agentId, — иначе цену работы пришлось бы искать вне системы.
const tokensAddSchema = z.object({
  tokensIn: z.number().int().nonnegative().optional(),
  tokensOut: z.number().int().nonnegative().optional(),
  tokensCached: z.number().int().nonnegative().optional(),
  model: z.string().optional(),
  note: z.string().optional(),
  agentId: z.number().int().positive().optional(),
}).strict();
recordExtrasRouter.post('/records/:id/tokens', wrap(async (req, res) => {
  const body = tokensAddSchema.parse(req.body);
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const typeKey = await recordObjectTypeKey(id);
  if (!typeKey || !(await can(typeKey, viewer.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  res.status(201).json(await logTokens({
    recordId: id,
    agentId: body.agentId ?? req.auth!.userId,
    tokensIn: body.tokensIn,
    tokensOut: body.tokensOut,
    tokensCached: body.tokensCached,
    model: body.model,
    note: body.note,
  }));
}));
recordExtrasRouter.get('/records/:id/tokens', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  res.json(await usageOf(id));
}));

// Ссылки на код. Вебхук GitLab связывает коммиты сам; здесь — то же самое
// руками, для правок из другого репозитория и коммитов до подключения связки.
// Хранится хеш и репозиторий (git_links), адрес строится из настройки (#163).
// Права — права на правку задачи: наблюдатель ссылок не прикладывает и не снимает.
const commitAddSchema = z.object({
  url: z.string().optional(),
  sha: z.string().optional(),
  title: z.string().optional(),
}).strict();
recordExtrasRouter.post('/records/:id/commits', wrap(async (req, res) => {
  const body = commitAddSchema.parse(req.body);
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  await assertMayChangeTask(id, req.auth!.userId);
  res.status(201).json(await attachCommit({ recordId: id, ...body, actorId: req.auth!.userId }));
}));
recordExtrasRouter.delete('/records/:id/commits/:sha', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  await assertMayChangeTask(id, req.auth!.userId);
  res.json(await detachCommit(id, String(req.params.sha)));
}));
// Панель «Разработка» карточки: коммиты, ветки, MR (и далее пайплайн, выкладки).
recordExtrasRouter.get('/records/:id/git', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  res.json(await recordGitPanel(id, viewer));
}));

// Вложения записи (перенесены при конвертации письма): только метаданные.
// Доступ — через ту же RBAC-видимость записи, что и GET /api/records/:id.
// Загрузка вложения к записи из карточки. Права — права на запись; тело
// сырое, как у картинок: один файл, multipart не нужен.
const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
export { safeDownloadMime, sanitizeUploadedAttachmentMime };

recordExtrasRouter.post(
  '/records/:id/attachments',
  express.raw({ type: '*/*', limit: ATTACHMENT_MAX_BYTES }),
  wrap(async (req, res) => {
    const recordId = Number(req.params.id);
    const viewer = viewerOf(req);
    const record = Number.isInteger(recordId) ? await getRecord(recordId, viewer) : null;
    if (!record) { res.status(404).json({ error: t('Запись не найдена') }); return; }
    const draft = z.enum(['0', '1']).optional().parse(req.query.draft) === '1';
    if (!(draft ? record.rights?.comment : record.rights?.edit)) { res.status(403).json({ error: t('Прикрепление файлов запрещено') }); return; }
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: t('Пустой файл') }); return;
    }
    const rawName = typeof req.query.name === 'string' && req.query.name.trim()
      ? req.query.name : 'file';
    const name = cleanFilename(rawName);
    const { putFile } = await import('../files/storage.js');
    const stored = await putFile(body);
    const rawMime = typeof req.headers['x-file-type'] === 'string' ? req.headers['x-file-type'] : null;
    const mime = sanitizeUploadedAttachmentMime(rawMime, body);
    // Кто приложил — помним (0155) и пишем в ленту: жучки №175, №176.
    const row = await addUploadedAttachment({
      recordId, actorId: req.auth!.userId, filename: name, mimeType: mime,
      sizeBytes: body.length, storageKey: stored.storageKey, sha256: stored.sha256, draft,
    });
    res.status(201).json(row);
  })
);

/*
 * Выгрузка одной задачи: json — сама задача с описанием, лентой и списком
 * вложений; zip — то же плюс сами файлы (жучок №53).
 *
 * Права те же, что на чтение карточки: exportRecord начинает с getRecord.
 */
recordExtrasRouter.get('/records/:id/export', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Запись не найдена') }); return; }

  const attach = (filename: string): void => {
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  };

  if (req.query.format === 'zip') {
    const archive = await exportRecordZip(id, viewer);
    if (!archive) { res.status(404).json({ error: t('Запись не найдена') }); return; }
    res.setHeader('Content-Type', 'application/zip');
    attach(archive.filename);
    res.end(archive.data);
    return;
  }

  const data = await exportRecord(id, viewer);
  if (!data) { res.status(404).json({ error: t('Запись не найдена') }); return; }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  attach(exportFilename(data.record as { id: number; seq?: number | null; title?: string }, 'json'));
  res.end(JSON.stringify(data, null, 2));
}));

const versionNumber = z.coerce.number().int().positive().max(2147483647);
const attachmentIdParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
recordExtrasRouter.get('/records/:id/attachments', wrap(async (req, res) => {
  const latest = z.enum(['0', '1']).optional().parse(req.query.latest) === '1';
  res.json(await listAttachmentFiles(attachmentIdParam.parse(req.params.id), viewerOf(req), { latest }));
}));

recordExtrasRouter.get('/records/:id/attachments/:attachmentId/versions', wrap(async (req, res) => {
  const ids = attachmentRoute(req);
  if (!ids) return res.status(400).json({ error: t('Неверный номер файла') });
  res.json(await listAttachmentFiles(ids.recordId, viewerOf(req), { attachmentId: ids.attachmentId }));
}));

recordExtrasRouter.post('/records/:id/attachments/:attachmentId/versions',
  express.raw({ type: '*/*', limit: ATTACHMENT_MAX_BYTES }), wrap(async (req, res) => {
    const ids = attachmentRoute(req);
    if (!ids) return res.status(400).json({ error: t('Неверный номер файла') });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: t('Пустой файл') });
    const rawMime = typeof req.headers['x-file-type'] === 'string' ? req.headers['x-file-type'] : null;
    const mimeType = sanitizeUploadedAttachmentMime(rawMime, req.body) ?? 'application/octet-stream';
    res.status(201).json(await addAttachmentVersion(ids.recordId, ids.attachmentId, viewerOf(req), {
      filename: z.string().min(1).parse(req.query.name), mimeType, body: req.body,
      baseVersion: versionNumber.parse(req.query.baseVersion),
    }));
  }));

recordExtrasRouter.get('/attachments/:id/preview', wrap(async (req, res) => {
  const file = await getAttachmentVersion(attachmentIdParam.parse(req.params.id), versionNumber.parse(req.query.version ?? 1), viewerOf(req));
  res.json(await previewStoredOffice(file));
}));

// Переименовать и удалить своё вложение (жучок №175). Видимость записи — здесь,
// наблюдателя отсекает общий гейт /api/records/:id, права на файл — в модуле.
const attachmentRenameSchema = z.object({ filename: z.string().min(1).max(200), baseVersion: versionNumber.optional() });
/** Номера записи и вложения из адреса; не числа — 404, а не ошибка базы (500). */
function attachmentRoute(req: Request): { recordId: number; attachmentId: number } | null {
  const recordId = Number(req.params.id);
  const attachmentId = Number(req.params.attachmentId);
  return Number.isInteger(recordId) && recordId > 0 && Number.isInteger(attachmentId) && attachmentId > 0
    ? { recordId, attachmentId } : null;
}
recordExtrasRouter.patch('/records/:id/attachments/:attachmentId', wrap(async (req, res) => {
  const { filename, baseVersion } = attachmentRenameSchema.parse(req.body);
  const ids = attachmentRoute(req);
  if (!ids || !(await getRecord(ids.recordId, viewerOf(req)))) return res.status(404).json({ error: t('Файл не найден') });
  res.json(await renameAttachment(ids.recordId, ids.attachmentId, filename, viewerOf(req), baseVersion));
}));
recordExtrasRouter.delete('/records/:id/attachments/:attachmentId', wrap(async (req, res) => {
  const ids = attachmentRoute(req);
  if (!ids || !(await getRecord(ids.recordId, viewerOf(req)))) return res.status(404).json({ error: t('Файл не найден') });
  await removeAttachment(ids.recordId, ids.attachmentId, viewerOf(req), versionNumber.optional().parse(req.query.baseVersion));
  res.json({ ok: true });
}));

// ─── Картинки страницы записи ─────────────────────────────────────────────────
//
// Санитайзер страницы пропускает <img> ТОЛЬКО с адресом /api/files/<sha256>.
// Логика приёма и выдачи — в files/record-images.ts (там же её и проверяют);
// здесь остаётся только HTTP-обвязка.
//
// Тело принимаем сырым, без multipart: браузер шлёт один файл, а лишний парсер
// многочастной формы — это лишняя зависимость и лишняя поверхность разбора
// недоверенных данных.
recordExtrasRouter.post(
  '/records/:id/files',
  express.raw({ type: '*/*', limit: IMAGE_MAX_BYTES }),
  wrap(async (req, res) => {
    const image = await storeRecordImage(
      viewerOf(req),
      Number(req.params.id),
      req.body as Buffer,
      typeof req.query.name === 'string' ? req.query.name : undefined,
    );
    res.status(201).json(image);
  })
);

recordExtrasRouter.get('/files/:key', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const key = String(req.params.key);
  const recordImage = await resolveImageForViewer(viewer, key);
  const found = recordImage ?? await resolveWikiImage(viewer, key);
  if (!found) return res.status(404).json({ error: t('Файл не найден') });

  // Тип берём из базы — он определён по содержимому при загрузке. nosniff, чтобы
  // браузер не передумал и не решил, что перед ним HTML.
  res.setHeader('Content-Type', found.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Disposition',
    `inline; filename*=UTF-8''${encodeURIComponent(found.filename)}`);
  // Доступ к статье может исчезнуть после смены команды или закрытия ветки.
  res.setHeader('Cache-Control', recordImage ? 'private, max-age=86400' : 'private, no-store');
  sendStoredFile(res, found.storageKey);
}));

/**
 * Вложение статьи вики: договор, ТЗ, приказ. Отдельный маршрут от /api/files —
 * там картинки, и они показываются в странице. Здесь наоборот: всегда загрузка
 * и никогда показ, поэтому и адрес другой, и заголовки другие. Так документ,
 * который окажется чужим HTML, останется файлом на диске у того, кто его
 * скачал, и не станет страницей нашего домена.
 */
recordExtrasRouter.get('/wiki-files/:key', wrap(async (req, res) => {
  const found = await resolveWikiAttachment(viewerOf(req), String(req.params.key));
  if (!found) return res.status(404).json({ error: t('Файл не найден') });

  res.setHeader('Content-Type', found.mimeType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(found.filename)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  sendStoredFile(res, found.storageKey);
}));

// Скачивание файла вложения. Права — те же, что и на саму запись: файл договора
// не должен быть доступен тому, кто не видит договор.
recordExtrasRouter.get('/attachments/:id/download', wrap(async (req, res) => {
  const row = await getAttachmentVersion(attachmentIdParam.parse(req.params.id), versionNumber.parse(req.query.version ?? 1), viewerOf(req));
  if (!(await fileExists(row.storageKey))) {
    return res.status(410).json({ error: t('Содержимое файла недоступно') });
  }
  res.setHeader('Content-Type', safeDownloadMime(row.mimeType));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // filename* по RFC 5987 — иначе кириллица в имени файла ломает заголовок.
  const downloadName = cleanFilename(row.filename);
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`);
  sendStoredFile(res, row.storageKey);
}));

// Правка записи времени: минуты, примечание, день. Права — как на удаление.
const timePatchSchema = z.object({
  minutes: z.number().int().positive().max(MAX_MINUTES).optional(),
  note: z.string().optional(),
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

recordExtrasRouter.patch('/time/:id', wrap(async (req, res) => {
  const patch = timePatchSchema.parse(req.body ?? {});
  res.json(await updateTimeEntry(req.auth!.userId, req.auth!.role, Number(req.params.id), patch));
}));

recordExtrasRouter.delete('/time/:id', wrap(async (req, res) => {
  await deleteTimeEntry(req.auth!.userId, req.auth!.role, Number(req.params.id));
  res.json({ ok: true });
}));

// Кнопки, видимые на карточке записи (с учётом условий показа).
// Права — те же, что и на саму запись (как у вложений): иначе member вне
// row-scope по перебору id отличал бы существующие записи и биты их состояния.
recordExtrasRouter.get('/records/:id/buttons', wrap(async (req, res) => {
  if (!(await getRecord(Number(req.params.id), viewerOf(req)))) {
    return res.status(404).json({ error: t('Запись не найдена') });
  }
  const rec = (await pool.query(
    `SELECT r.object_type_id, r.title, r.data, r.status_id, s.key AS status_key, s.status_set_id
     FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`,
    [Number(req.params.id)]
  )).rows[0];
  if (!rec) return res.status(404).json({ error: t('Запись не найдена') });
  const all = (await pool.query(
    `SELECT b.id, b.label, b.color, s.key AS "targetStatusKey", b.scenario_id AS "scenarioId",
            b.workflow_id AS "workflowId",
            b.in_menu AS "inMenu", b.silent, b.show_conditions AS "showConditions", b.position
     FROM buttons b LEFT JOIN statuses s ON s.id = b.target_status_id
     WHERE b.object_type_id = $1 ORDER BY b.position, b.id`,
    [rec.object_type_id]
  )).rows;
  // Кнопка — это правка: кто не вправе править запись (только просмотр), кнопок
  // не видит — нажатие всё равно вернуло бы 403 (те же проверки, что у нажатия).
  if (!(await mayPressButtons(Number(req.params.id), req.auth!.userId, req.auth!.role))) return res.json([]);
  const ctx = { status: rec.status_key ?? null, title: rec.title ?? '', data: rec.data ?? {} };
  res.json(visibleButtons(all, ctx, await reachableStatuses(rec.status_set_id, rec.status_id, req.auth!.role)));
}));

/** Вправе ли актор нажимать кнопки записи: право правки типа, правило задач и обращений. */
async function mayPressButtons(recordId: number, userId: number, role: Role): Promise<boolean> {
  const typeKey = await recordObjectTypeKey(recordId);
  if (typeKey && !(await can(typeKey, role, 'edit'))) return false;
  try {
    await assertMayChangeTask(recordId, userId);
    await assertMayHandleTicket(recordId, { userId, role });
    return true;
  } catch (e) {
    if ((e as { status?: number }).status === 403) return false;
    throw e;
  }
}

/**
 * Статусы, в которые можно перейти из текущего по графу процесса (с учётом
 * роли); null — граф для набора не задан. Тем же правилом переход проверяет
 * changeStatus — кнопка не обещает того, что сервер отклонит (жучок №201).
 */
async function reachableStatuses(
  statusSetId: number | null, statusId: number | null, role: string,
): Promise<Set<string> | null> {
  if (statusSetId == null) return null;
  const hasGraph = (await pool.query('SELECT 1 FROM status_transitions WHERE status_set_id=$1 LIMIT 1', [statusSetId])).rowCount;
  if (!hasGraph) return null;
  // На каждый целевой статус — самый конкретный переход (из текущего главнее
  // «из любого»), как выбирает setStatus; роль сверяется уже с ним.
  const rows = (await pool.query(
    `SELECT tr.key FROM (
       SELECT DISTINCT ON (t.to_status_id) s.key, t.allowed_roles
         FROM status_transitions t JOIN statuses s ON s.id = t.to_status_id
        WHERE t.status_set_id = $1
          AND (t.from_status_id = $2 OR t.from_status_id IS NULL)
        ORDER BY t.to_status_id, (t.from_status_id IS NULL) ASC
     ) tr
     WHERE tr.allowed_roles IS NULL OR cardinality(tr.allowed_roles) = 0 OR $3 = ANY(tr.allowed_roles)`,
    [statusSetId, statusId, role]
  )).rows as { key: string }[];
  return new Set(rows.map((r) => r.key));
}

// Журнал входящих по каналам (омниканал)
// Журнал входящих — те же права, что у хроники: она показывает тот же текст
// сообщений. Без скоупа рядовой сотрудник читал всю переписку аккаунта, хотя
// сами записи ему закрыты (проверено на боевом: 404 на запись, 200 на её письмо).
// Отбор, склейка копий одного письма и отправитель — channels/inbound-log.ts.
function inboundLogQuery(req: Request): InboundLogQuery {
  /*
   * Фильтр команды из шапки журнал прежде не замечал: человек переключал
   * область видимости, а список входящих оставался прежним — и числа на
   * экране переставали сходиться с остальными разделами.
   */
  const teamId = /^[1-9][0-9]*$/.test(String(req.query.teamId ?? '')) ? Number(req.query.teamId) : null;
  return { channel: req.query.channel ? String(req.query.channel) : null, teamId };
}

recordExtrasRouter.get('/inbound/log', wrap(async (req, res) => {
  const limit = Number(req.query.limit) || 100;
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listInboundLog(viewerOf(req), inboundLogQuery(req), limit));
}));

// Сколько входящих всего и по каналам: счётчики журнала считались по
// загруженной странице и упирались в её размер (жучок №112).
recordExtrasRouter.get('/inbound/log/counts', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await countInboundLog(viewerOf(req), inboundLogQuery(req)));
}));

// Общая хроника аккаунта (Planfix «Действия/Хроника»): единая лента всех действий
// по видимым записям. RBAC и валидация значений — внутри getChronicle.
// ВСЕ фильтры панели серверные: пока поиск и автор считались во фронте по уже
// загруженной странице, они не находили ничего старше отсечки лимита — при
// том что период выбран шире.
/** Списочный query-параметр «a,b,c» → массив непустых значений. */
function csvParam(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

recordExtrasRouter.get('/chronicle', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  /*
   * limit проверяем, а не «понимаем как получится».
   *
   * `?limit=abc` превращался в NaN и молча отдавал ленту целиком — 217 КБ за
   * три секунды. Неверное значение — ошибка, отсутствующее — умолчание.
   */
  const limitRaw = req.query.limit;
  if (limitRaw !== undefined && !/^\d+$/.test(String(limitRaw))) {
    res.status(400).json({ error: t('Параметр limit должен быть целым числом') });
    return;
  }
  const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
  const channel = req.query.channel ? String(req.query.channel) : undefined;
  const type = req.query.type ? String(req.query.type) : undefined;
  const periodDays = req.query.periodDays ? Number(req.query.periodDays) : undefined;
  const authorId = req.query.authorId ? Number(req.query.authorId) : undefined;
  const q = req.query.q ? String(req.query.q) : undefined;
  res.json(await getChronicle(viewer, {
    limit, channel, type, periodDays, q,
    authorId: Number.isFinite(authorId) ? authorId : undefined,
    eventGroups: csvParam(req.query.eventGroups),
    objectTypeKeys: csvParam(req.query.objectTypes),
  }));
}));

// Нажатие кнопки на карточке записи: сменить статус и/или выполнить сценарий
const buttonBodySchema = statusChangeSchema.pick({
  closeChildren: true,
  comment: true,
  returnReason: true,
  returnNote: true,
});
recordExtrasRouter.post('/records/:id/buttons/:buttonId', wrap(async (req, res) => {
  const recordId = Number(req.params.id);
  const viewer = viewerOf(req);
  if (!(await getRecord(recordId, viewer))) {
    return res.status(404).json({ error: t('Запись не найдена') });
  }
  const acc = await accountId();
  // Кнопка — только своего типа: по одному id запускалась кнопка любого типа
  // против любой видимой записи.
  const btn = (await pool.query(
    `SELECT b.object_type_id, b.workflow_id, s.key AS target_key
       FROM buttons b
       JOIN records r ON r.id = $2 AND r.object_type_id = b.object_type_id
       LEFT JOIN statuses s ON s.id = b.target_status_id
      WHERE b.id = $1`,
    [Number(req.params.buttonId), recordId]
  )).rows[0];
  if (!btn) return res.status(404).json({ error: t('Кнопка не найдена') });
  const userId = req.auth!.userId;
  const role = req.auth!.role;
  /*
   * Кнопка — это правка записи: те же проверки, что у POST /status. Было:
   * нажатие меняло статус и запускало сценарий без права «редактирование» по
   * типу, мимо правила «менять вправе админ, автор и исполнитель» и прав на
   * обращение, а без роли переход с allowed_roles отклонялся даже у владельца
   * (найдено ревью жучка №201).
   */
  const typeKey = await recordObjectTypeKey(recordId);
  if (typeKey && !(await can(typeKey, role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  await assertMayChangeTask(recordId, userId);
  await assertMayHandleTicket(recordId, { userId, role });
  const options = buttonBodySchema.parse(req.body ?? {});
  const workflow = btn.workflow_id ? await getActiveWorkflowById(acc, Number(btn.workflow_id)) : null;
  if (btn.workflow_id ? !workflow?.steps.length : !btn.target_key) {
    return res.status(409).json({
      error: t('Действие кнопки недоступно. Попросите администратора проверить привязку и включить правило.'),
      status: 'unavailable', statusApplied: false,
    });
  }
  if (btn.target_key) {
    // Кнопка «Выполнить» — то же закрытие: открытые подзадачи только с согласием (жучок №226).
    await setStatusClosingChildren(recordId, btn.target_key, viewer, options);
  }
  const statusApplied = Boolean(btn.target_key);
  let automation;
  try {
    if (workflow) {
      const result = await runWorkflowForButton(workflow.id, recordId, viewer);
      // Детали шагов и ошибки внешних сервисов доступны только в журнале администратора.
      automation = {
        runId: result?.runId ?? null, status: result?.status ?? 'unavailable', statusApplied,
        steps: result?.steps.map(({ stepId, status }) => ({ stepId, status })) ?? [],
      };
      if (result?.status !== 'success') {
        const reason = result ? `Сбой автоматизации №${result.runId}.` : 'Автоматизация отключена.';
        return res.status(409).json({
          ...automation,
          error: t('{v0} Часть изменений могла сохраниться. Перед повтором сверьте карточку и журнал запусков с администратором.', { v0: reason }),
        });
      }
    }
    const record = await getRecord(recordId, viewer);
    if (!record) return res.status(409).json({
      error: t('Кнопка выполнена, но запись больше недоступна. Проверьте права перед повтором.'), automation, statusApplied,
    });
    res.json(automation ? { ...record, automation } : record);
  } catch (err) {
    log('record-buttons').error({ err, recordId, buttonId: req.params.buttonId, statusApplied }, 'button execution failed');
    return res.status(409).json({
      status: 'failed', statusApplied, automation,
      error: t('Действие кнопки не завершено. Часть изменений могла сохраниться. Перед повтором сверьте карточку и журнал с администратором.'),
    });
  }
}));

// ─────────────────────────────────────────────────────────────────────────
// Комментарии, ИИ-черновики, реакции, исполнители.
// Все роли (видимость — внутри функций по RBAC).
// ─────────────────────────────────────────────────────────────────────────

recordExtrasRouter.get('/records/:id/attachments/:attachmentId/versions/:version/points', wrap(async (req, res) => {
  const recordId = attachmentIdParam.parse(req.params.id);
  const attachmentId = attachmentIdParam.parse(req.params.attachmentId);
  const version = versionNumber.parse(req.params.version);
  res.json(await listImageComments(recordId, { attachmentId, version }, viewerOf(req)));
}));

const commentSchema = z.object({
  imagePoint: imagePointSchema.optional(),
  text: z.string().min(1).max(20000),
  parentActionId: z.number().int().positive().nullable().optional(),
  isHidden: z.boolean().optional(),
  // Оформленный текст из редактора. Очистку делает сервер (comments/rich-text),
  // поэтому здесь ограничиваем только размер.
  html: z.string().max(100000).nullable().optional(),
  attachmentIds: commentAttachmentIdsSchema,
});
const aiDraftSchema = z.object({ prompt: z.string().optional() });
const assigneeSchema = z.object({
  userId: z.number().int().positive(),
  role: z.enum(['assignee', 'participant', 'auditor']).default('assignee'),
});

// Комментарий в ленту записи (эмитит record.comment_added — может тригерить сценарии).
// Опц.: parentActionId (ответ в треде), isHidden (внутренний/скрытый комментарий).
recordExtrasRouter.post('/records/:id/comment', wrap(async (req, res) => {
  const { text, parentActionId, isHidden, html, attachmentIds, imagePoint } = commentSchema.parse(req.body);
  // RBAC: писать комментарий можно только в видимую запись (как edit/delete/pin).
  const viewer = viewerOf(req);
  if (isHidden && viewer.isStaff !== true) return res.status(403).json({ error: t('Внутренние комментарии доступны сотрудникам') });
  if (!(await getRecord(Number(req.params.id), viewer))) {
    return res.status(404).json({ error: t('Запись не найдена') });
  }
  const rec = await addComment(Number(req.params.id), text, req.auth!.userId, { parentActionId, isHidden, html, attachmentIds, imagePoint, viewer });
  if (!rec) return res.status(404).json({ error: t('Запись не найдена') });
  res.status(201).json(rec);
}));

// Правка / мягкое удаление / закрепление комментария (по id действия ленты).
// Права (автор комментария или owner/admin) + видимость записи — внутри comments.ts.
// html — разметка редактора: правка сохраняет оформление (жучок №189). Очистку
// делает сервер (comments/rich-text), здесь ограничиваем только размер.
const commentEditSchema = z.object({
  text: z.string().min(1).max(20000),
  html: z.string().max(100000).nullable().optional(),
});
const pinSchema = z.object({ pinned: z.boolean() });
recordExtrasRouter.put('/actions/:id/comment', wrap(async (req, res) => {
  const { text, html } = commentEditSchema.parse(req.body);
  res.json(await editComment(Number(req.params.id), text, viewerOf(req), html));
}));
recordExtrasRouter.delete('/actions/:id/comment', wrap(async (req, res) => {
  res.json(await deleteComment(Number(req.params.id), viewerOf(req)));
}));
recordExtrasRouter.post('/actions/:id/pin', wrap(async (req, res) => {
  const { pinned } = pinSchema.parse(req.body);
  res.json(await pinComment(Number(req.params.id), pinned, viewerOf(req)));
}));

// ИИ-черновик ответа по контексту записи (НЕ сохраняется в ленту).
recordExtrasRouter.post('/records/:id/ai-draft', wrap(async (req, res) => {
  const { prompt } = aiDraftSchema.parse(req.body);
  try {
    res.json(await aiDraftForRecord(Number(req.params.id), viewerOf(req), prompt));
  } catch (err) {
    if (!(err instanceof AiUnavailableError) && !(err instanceof Error && err.name === 'AiUnavailableError')) throw err;
    const rawStatus = (err as { status?: unknown }).status;
    const rawDetail = (err as { detail?: unknown }).detail;
    const status = typeof rawStatus === 'number' ? rawStatus : 503;
    const detail = typeof rawDetail === 'string' ? rawDetail : err.message;
    log('ai').error({ detail, recordId: Number(req.params.id) }, 'ИИ-шлюз не ответил на запрос черновика');
    res.status(status).json({ error: err.message });
  }
}));

// Реакции на действие/комментарий ленты (toggle текущего пользователя).
// Принадлежность действия аккаунту проверяется в toggleReaction (JOIN records).
const reactSchema = z.object({ emoji: z.string().min(1).max(16) });
recordExtrasRouter.post('/actions/:id/react', wrap(async (req, res) => {
  const { emoji } = reactSchema.parse(req.body);
  const reactions = await toggleReaction(Number(req.params.id), req.auth!.userId, emoji);
  res.json({ reactions });
}));

// Исполнители записи: назначить / снять. Возвращают обновлённый список.
recordExtrasRouter.post('/records/:id/assignees', wrap(async (req, res) => {
  const { userId, role } = assigneeSchema.parse(req.body);
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  // Row-scope: нельзя менять исполнителей записи вне своей видимости (record_assignees
  // не под RLS — изоляция через видимость записи, как у status/move/comment).
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const typeKey = await recordObjectTypeKey(id);
  if (!typeKey || !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  // Состав задачи — её изменение: постановщик, исполнитель, администратор.
  await assertMayChangeTask(id, req.auth!.userId);
  await assertMayHandleTicket(id, { userId: req.auth!.userId, role: req.auth!.role });
  res.status(201).json(await addAssignee(id, userId, role, req.auth!.userId));
}));
// Роль снимаемого — из того же перечня: строка мимо него снимала бы «ничего»,
// а в ленту писалось бы «снят исполнитель» (жучок №113, наблюдатели).
const assigneeRoleQuery = z.enum(['assignee', 'participant', 'auditor']).optional();
recordExtrasRouter.delete('/records/:id/assignees/:userId', wrap(async (req, res) => {
  const role = assigneeRoleQuery.parse(req.query.role ? String(req.query.role) : undefined);
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const typeKey = await recordObjectTypeKey(id);
  if (!typeKey || !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  // Себя снимает любой участник задачи, других — постановщик и администратор,
  // последнего исполнителя — никто (жучок №229, проверка в removeAssignee).
  await assertMayHandleTicket(id, { userId: req.auth!.userId, role: req.auth!.role });
  res.json(await removeAssignee(id, Number(req.params.userId), role, req.auth!.userId));
}));
