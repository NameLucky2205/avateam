import type { Request } from 'express';
import { z } from 'zod';
import {
  recordCreateSchema, recordUpdateSchema, statusChangeSchema,
  recordSearchSchema, recordCountsSchema, recordMoveSchema,
  recordLinkSchema, recordImportSchema, RETURN_REASON_REQUIRED_CODE,
  taskReturnReasonSchema, MAX_RETURN_NOTE_LEN, type TaskReturnReason,
  t,
} from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { viewerOf } from '../auth/middleware.js';
import {
  assertMayChangeTask, cloneRecord, countRecordsByBuckets, createRecord, deleteRecord,
  getFunnel, getRecord, listRecordActionsBefore, listRecords, listTrash, moveRecord,
  recordHistory, recordReadScopeSql, recordVisibleTo, restoreRecord, searchRecordsByFilter,
  updateRecordWithoutResult,
} from '../records.js';
import { listTrashTypes } from '../records/trash.js';
import { mergeRecords } from '../records-merge.js';
import { cancelRecordDeletionRequest, requestRecordDeletion } from '../records-delete-request.js';
import { recordDependents } from '../record-dependents.js';
import { boundedArray, recordExportIdsSchema } from '../security/bounded-array.js';
import { makeLimiter } from '../security/rate-limit.js';
import { listLinks, addLink, deleteLink, ganttLinks } from '../links.js';
import { exportRecordsCsv, importRecordsCsv } from '../import-export.js';
import { can } from '../permissions.js';
import { listTags, createTag, updateTag, deleteTag } from '../tags.js';
import type { FilterGroup } from '../filter.js';
import { IDEMPOTENCY_HEADER, parseIdempotencyKey, runOnce } from '../idempotency.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { OPEN_CHILDREN_CODE, setStatusClosingChildren } from '../records-open-children.js';
import { getRecordPage, saveRecordPage } from '../record-page/model.js';
import { createApiRouter, recordIdSchema, recordObjectTypeKey, taskViewQuerySchema, wrap } from './shared.js';

export const recordsRouter = createApiRouter();

/*
 * Короткий справочник для выпадающих списков.
 *
 * Отдавал 500 новейших записей (53 КБ за три секунды) и игнорировал q: из
 * 28 тысяч задач в выборе были доступны только последние пятьсот, а поиск по
 * подстроке шёл в браузере по этой же полутысяче. Ищем на сервере.
 */
const LOOKUP_LIMIT = 50;

recordsRouter.get('/records/lookup', wrap(async (req, res) => {
  const key = z.string().parse(req.query.type);
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  // viewerOf, а не ручная сборка: в Viewer появился признак сотрудника, и без
  // него выборка применяла бы права не того круга лиц.
  const rows = await listRecords(key, viewerOf(req), { ...taskViewQuerySchema.parse(req.query), limit: LOOKUP_LIMIT, ...(q ? { q } : {}) });
  res.json(rows.map((r: { id: number; title: string | null }) => ({ id: r.id, title: r.title })));
}));

recordsRouter.get('/records', wrap(async (req, res) => {
  const key = z.string().parse(req.query.type);
  const viewer = viewerOf(req);
  const rawTeam = req.query.team;
  const teamId = rawTeam === undefined || rawTeam === ''
    ? undefined
    : z.coerce.number().int().positive().safe().parse(rawTeam);
  // Пагинация на границе HTTP: по умолчанию 200, максимум 1000 — эндпоинт НИКОГДА
  // не отдаёт всю таблицу типа (иначе ~55 МБ JSON на 43k задач). ?before= — курсор
  // «показать ещё» (keyset по убыванию id).
  const rawLimit = req.query.limit;
  const limit = rawLimit === undefined || rawLimit === ''
    ? 200
    : Math.min(1000, z.coerce.number().int().positive().safe().parse(rawLimit));
  const rawBefore = req.query.before;
  const beforeId = rawBefore === undefined || rawBefore === ''
    ? undefined
    : z.coerce.number().int().positive().safe().parse(rawBefore);
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
  res.json(await listRecords(key, viewer, {
    ...taskViewQuerySchema.parse(req.query),
    ...(teamId ? { teamId } : {}),
    limit,
    ...(beforeId ? { beforeId } : {}),
    ...(q ? { q } : {}),
  }));
}));

// Воронка по типу объекта (?type=deal&team=:id?): агрегат по статусам + конверсия.
// Регистрируется ДО '/records/:id', иначе ':id' перехватит путь 'funnel'.
recordsRouter.get('/records/funnel', wrap(async (req, res) => {
  const key = z.string().parse(req.query.type);
  const viewer = viewerOf(req);
  const teamId = z.coerce.number().int().positive().optional().parse(req.query.team);
  const overviewScope = z.enum(['mine', 'team', 'all']).optional().parse(req.query.overviewScope);
  const funnel = await getFunnel(key, viewer, { ...taskViewQuerySchema.parse(req.query), teamId, overviewScope });
  if (!funnel) return res.status(404).json({ error: t('Тип объекта не найден') });
  res.json(funnel);
}));

// Те же фильтры, что у списка. Воронку без типа построить нельзя.
const funnelSearchSchema = recordSearchSchema.extend({ objectTypeKey: z.string().trim().min(1) });
recordsRouter.post('/records/funnel', wrap(async (req, res) => {
  const search = funnelSearchSchema.parse(req.body ?? {});
  const funnel = await getFunnel(search.objectTypeKey, viewerOf(req), { search });
  if (!funnel) return res.status(404).json({ error: t('Тип объекта не найден') });
  res.json(funnel);
}));

// Поиск по Filter DSL (POST — тело {objectTypeKey?, filter, sort?, page?, limit?}).
// RBAC применяется внутри searchRecords. Регистрируется ДО '/records/:id' (POST,
// поэтому конфликта с GET :id нет, но держим рядом для наглядности).
recordsRouter.post('/records/search', wrap(async (req, res) => {
  const input = recordSearchSchema.parse(req.body ?? {});
  const viewer = viewerOf(req);
  res.json(await searchRecordsByFilter(viewer, input));
}));

/*
 * Справочник тегов: читают все сотрудники, правят владелец и администратор.
 *
 * Тег на записи остаётся строкой; справочник даёт цвет, подсказку при вводе и
 * переименование разом везде.
 */
const tagInputSchema = z.object({
  name: z.string().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
});
const tagPatchSchema = tagInputSchema.partial().refine(
  (v) => v.name !== undefined || v.color !== undefined,
  { message: 'Нечего менять' }
);

function requireTagAdmin(req: Request): void {
  const role = req.auth?.role;
  if (role !== 'owner' && role !== 'admin') {
    throw Object.assign(new Error('Справочник тегов правят владелец и администратор'), { status: 403 });
  }
}

recordsRouter.get('/tags', wrap(async (req, res) => res.json(await listTags(viewerOf(req)))));

recordsRouter.post('/tags', wrap(async (req, res) => {
  requireTagAdmin(req);
  res.status(201).json(await createTag(tagInputSchema.parse(req.body ?? {})));
}));

recordsRouter.patch('/tags/:id', wrap(async (req, res) => {
  requireTagAdmin(req);
  res.json(await updateTag(Number(req.params.id), tagPatchSchema.parse(req.body ?? {})));
}));

recordsRouter.delete('/tags/:id', wrap(async (req, res) => {
  requireTagAdmin(req);
  // withRecords=1 — снять тег и с записей; по умолчанию чистим только справочник.
  res.json(await deleteTag(Number(req.params.id), String(req.query.withRecords ?? '') === '1'));
}));

// Счётчики папок одним проходом: {objectTypeKey?, filter?, buckets:{имя: filter}}.
// RBAC и общий фильтр — те же, что у /records/search, поэтому цифра в меню и
// содержимое папки не могут разойтись.
recordsRouter.post('/records/counts', wrap(async (req, res) => {
  const input = recordCountsSchema.parse(req.body ?? {});
  const viewer = viewerOf(req);
  res.json(await countRecordsByBuckets(viewer, input));
}));

const batchStatusItemSchema = z.object({
  id: z.number().int().positive(),
  statusKey: z.string().min(1),
  comment: z.string().max(2000).optional(),
  closeChildren: z.boolean().optional(),
  cascadeFrom: z.number().int().positive().optional(),
  returnReason: taskReturnReasonSchema.optional(),
  returnNote: z.string().max(MAX_RETURN_NOTE_LEN).optional(),
});

const recordBatchRouteSchema = z.object({
  silent: z.boolean().optional(),
  create: boundedArray(recordCreateSchema, 100).optional(),
  update: boundedArray(z.object({ id: z.number().int().positive(), patch: recordUpdateSchema }), 100).optional(),
  status: boundedArray(batchStatusItemSchema, 100).optional(),
  delete: boundedArray(z.number().int().positive(), 100).optional(),
  requestDelete: boundedArray(z.number().int().positive(), 100).optional(),
}).strict().refine(
  (b) => !!(b.create?.length || b.update?.length || b.status?.length || b.delete?.length || b.requestDelete?.length),
  { message: 'Пустой пакет: укажите create, update, status, delete или requestDelete' },
);

// Пакетные операции (create/update/status). Частичный успех: по каждому элементу
// возвращаем {ok, id?} либо {ok:false, error}. RBAC проверяется на КАЖДЫЙ элемент.
// silent — подавляет уведомления (импорт/массовые правки без спама в ленте).
recordsRouter.post('/records/batch', wrap(async (req, res) => {
  const role = req.auth!.role;
  const userId = req.auth!.userId;
  const parsedBatch = recordBatchRouteSchema.safeParse(req.body ?? {});
  if (!parsedBatch.success) {
    // Как в POST /api/records (#129, #183, #774): до раскрытия ошибок схемы проверяем права на parentId.
    const rawCreate = (req.body as { create?: unknown } | null)?.create;
    if (Array.isArray(rawCreate)) {
      for (const item of rawCreate.slice(0, 100)) {
        const rawParentId = (item as { parentId?: unknown } | null)?.parentId;
        if (rawParentId == null) continue;
        const parentParsed = z.number().int().positive().safe().safeParse(rawParentId);
        if (!parentParsed.success) continue;
        await assertMayChangeTask(parentParsed.data, userId, { requireExisting: true });
        await assertMayHandleTicket(parentParsed.data, { userId, role });
      }
    }
    throw parsedBatch.error;
  }
  const input = parsedBatch.data;
  const viewer = viewerOf(req);
  const silent = input.silent === true;
  const results: { op: string; ok: boolean; id?: number; error?: string; code?: string }[] = [];
  // Наружу отдаём только клиентские ошибки (status<500); pg-детали схемы (500) — обобщаем.
  const errMsg = (e: unknown): string => {
    const st = (e as { status?: number })?.status;
    return e instanceof Error && typeof st === 'number' && st < 500 ? t(e.message) : t('Ошибка операции');
  };

  for (const create of input.create ?? []) {
    try {
      // Пакет — не обход прав родителя (#129, #774), как в POST /api/records и batch update.
      if (create.parentId != null) {
        await assertMayChangeTask(create.parentId, userId, { requireExisting: true });
        await assertMayHandleTicket(create.parentId, { userId, role });
      }
      if (!(await can(create.objectTypeKey, role, 'create'))) {
        results.push({ op: 'create', ok: false, error: t('Нет прав на создание этого типа') });
        continue;
      }
      const rec = await createRecord(create, userId);
      results.push({ op: 'create', ok: true, id: rec.id });
    } catch (e) {
      results.push({ op: 'create', ok: false, error: errMsg(e) });
    }
  }
  for (const u of input.update ?? []) {
    try {
      const typeKey = await recordObjectTypeKey(u.id);
      if (typeKey && !(await can(typeKey, role, 'edit'))) {
        results.push({ op: 'update', ok: false, id: u.id, error: t('Нет прав на редактирование') });
        continue;
      }
      if (!(await recordVisibleTo(u.id, viewer))) {
        results.push({ op: 'update', ok: false, id: u.id, error: t('Запись не найдена') });
        continue;
      }
      // Пакет — не обход: наблюдатель и посторонний задачу не меняют (жучок №230).
      await assertMayChangeTask(u.id, userId);
      await assertMayHandleTicket(u.id, { userId, role });
      await updateRecordWithoutResult(u.id, u.patch, userId);
      results.push({ op: 'update', ok: true, id: u.id });
    } catch (e) {
      results.push({ op: 'update', ok: false, id: u.id, error: errMsg(e) });
    }
  }
  /*
   * Родитель и его подзадачи в одном пакете: родитель мог прийти раньше
   * подзадач и получить «открытые подзадачи» (жучок №226), хотя следующими
   * строками пакета они закрываются. Такие повторяем один раз в конце.
   */
  type StatusRow = {
    id: number; statusKey: string; comment?: string; closeChildren?: boolean; cascadeFrom?: number;
    returnReason?: TaskReturnReason; returnNote?: string;
  };
  const statusOne = async (st: StatusRow): Promise<void> => {
    const typeKey = await recordObjectTypeKey(st.id);
    if (typeKey && !(await can(typeKey, role, 'edit'))) throw Object.assign(new Error('Нет прав на смену статуса'), { status: 403 });
    if (!(await recordVisibleTo(st.id, viewer))) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    await assertMayChangeTask(st.id, userId);
    // Обращение, которое ведёт другой, — отказ с его именем, как в карточке
    // (POST /api/records/:id/status). Пакетная смена правило обходила (GitLab #91).
    await assertMayHandleTicket(st.id, { userId, role });
    // Без согласия задача с открытыми подзадачами не закрывается (жучок №226).
    // closeChildren у строки — согласие закрыть и её подзадачи (так закрывает
    // подзадачи вопрос «завершить вместе», close-children.ts в браузере).
    // cascadeFrom — строку закрывают вместе с её родителем: след в ленте
    // подзадачи «закрыта вместе с #…» (GitLab #116, record-cascade.ts).
    // Обе ветки (и с closeChildren, и с автозакрытием доски auto_close_children)
    // обязаны выполняться одной транзакцией (#604): при отказе перехода родителя
    // подзадачи откатываются вместе с ним.
    await setStatusClosingChildren(st.id, st.statusKey, viewer, {
      closeChildren: st.closeChildren === true,
      silent,
      comment: st.comment,
      cascadeFrom: st.cascadeFrom,
      returnReason: st.returnReason,
      returnNote: st.returnNote,
    });
  };
  const deferred: StatusRow[] = [];
  for (const st of input.status ?? []) {
    try {
      await statusOne(st);
      results.push({ op: 'status', ok: true, id: st.id });
    } catch (e) {
      const errCode = (e as { code?: string }).code;
      if (errCode === OPEN_CHILDREN_CODE) { deferred.push(st); continue; }
      const extra = errCode === RETURN_REASON_REQUIRED_CODE ? { code: RETURN_REASON_REQUIRED_CODE } : {};
      results.push({ op: 'status', ok: false, id: st.id, error: errMsg(e), ...extra });
    }
  }
  for (const st of deferred) {
    try {
      await statusOne(st);
      results.push({ op: 'status', ok: true, id: st.id });
    } catch (e) {
      // Код отказа — чтобы список спросил «закрыть вместе с подзадачами» (GitLab #87)
      // или причину возврата (GitLab #404) и повторил строку, а не показывал «не удалось: 1».
      const errCode = (e as { code?: string }).code;
      const code = errCode === OPEN_CHILDREN_CODE
        ? { code: OPEN_CHILDREN_CODE }
        : errCode === RETURN_REASON_REQUIRED_CODE
          ? { code: RETURN_REASON_REQUIRED_CODE }
          : {};
      results.push({ op: 'status', ok: false, id: st.id, error: errMsg(e), ...code });
    }
  }
  for (const delId of input.delete ?? []) {
    try {
      // RBAC can-delete + видимость — внутри deleteRecord.
      await deleteRecord(delId, viewer);
      results.push({ op: 'delete', ok: true, id: delId });
    } catch (e) {
      results.push({ op: 'delete', ok: false, id: delId, error: errMsg(e) });
    }
  }
  for (const markId of input.requestDelete ?? []) {
    try {
      // Права (правка, не наблюдатель) и видимость — внутри requestRecordDeletion.
      await requestRecordDeletion(markId, viewer);
      results.push({ op: 'requestDelete', ok: true, id: markId });
    } catch (e) {
      results.push({ op: 'requestDelete', ok: false, id: markId, error: errMsg(e) });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  res.json({ total: results.length, ok: okCount, failed: results.length - okCount, results });
}));

// Экспорт записей типа в CSV (РЕГИСТРИРУЕТСЯ ДО '/records/:id', иначе ':id' перехватит).
// RBAC: видимость обеспечивает listRecords внутри (member видит только своё).
const exportLimitSchema = z.coerce.number().int().positive().max(10000).optional();

/*
 * Выгрузка принимает тот же фильтр, что и список.
 *
 * Была GET-ссылкой без фильтра: человек отбирал записи в списке и получал
 * файл со всем типом подряд. Фильтр — дерево условий, в query его не уложить,
 * поэтому POST. Тело необязательно: настройки выгружают тип целиком.
 */
// ids — строки, которые человек видит после отбора в браузере (жучок №160):
// только сужают выборку списка, права те же.
recordsRouter.post('/records/export', wrap(async (req, res) => {
  const body = (req.body ?? {}) as { type?: unknown; limit?: unknown; filter?: unknown; taskScope?: unknown; taskUserId?: unknown; ids?: unknown };
  const key = z.string().parse(body.type ?? req.query.type);
  const viewer = viewerOf(req);
  const limit = exportLimitSchema.parse(body.limit ?? req.query.limit);
  const filter = body.filter ? (body.filter as FilterGroup) : undefined;
  const ids = recordExportIdsSchema.parse(body.ids);
  const taskOptions = taskViewQuerySchema.parse({
    taskScope: body.taskScope ?? req.query.taskScope,
    taskUserId: body.taskUserId ?? req.query.taskUserId,
  });
  const out = await exportRecordsCsv(key, viewer, { limit, filter, ids, ...taskOptions });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${key}.csv"`);
  // Обрезанную выгрузку помечаем заголовком: молчаливая недостача строк
  // выглядит как «записей столько и есть».
  res.setHeader('X-Export-Rows', String(out.rows));
  if (out.truncated) res.setHeader('X-Export-Truncated', 'true');
  res.send('﻿' + out.csv); // BOM — корректная кириллица в Excel
}));

// Ограничение частоты CSV-импорта (защита от DoS на массовых вставках).
const importLimiter = makeLimiter(60_000, 10);

// Импорт записей из CSV (dryRun — предпросмотр без создания). RBAC: can(create).
recordsRouter.post('/records/import', importLimiter, wrap(async (req, res) => {
  const { objectTypeKey, csv, dryRun } = recordImportSchema.parse(req.body);
  const viewer = viewerOf(req);
  if (!(await can(objectTypeKey, viewer.role, 'create'))) {
    return res.status(403).json({ error: t('Недостаточно прав: создание записей этого типа запрещено') });
  }
  res.json(await importRecordsCsv(objectTypeKey, csv, viewer.userId, dryRun === true, viewer));
}));

// Корзина: мягко удалённые записи, видимые viewer'у (та же RBAC-видимость, что
// у cross-type поиска). РЕГИСТРИРУЕТСЯ ДО '/records/:id', иначе ':id' перехватит 'trash'.
recordsRouter.get('/records/trash/types', wrap(async (req, res) => {
  res.json(await listTrashTypes(viewerOf(req)));
}));
recordsRouter.get('/records/trash', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const limit = req.query.limit ? Math.trunc(Number(req.query.limit)) : undefined;
  const before = req.query.before == null && req.query.beforeId == null ? undefined : z.object({
    at: z.string().datetime({ precision: 6 }).refine(value => !value.startsWith('0000')),
    id: z.coerce.number().int().positive().safe(),
  }).parse({ at: req.query.before, id: req.query.beforeId });
  const search = z.object({
    q: z.string().trim().max(200).optional(),
    type: z.string().trim().max(200).optional(),
  }).parse(req.query);
  res.json(await listTrash(viewer, { ...search, limit: limit && Number.isFinite(limit) ? limit : undefined, before }));
}));

recordsRouter.get('/records/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const rec = await getRecord(Number(req.params.id), viewer);
  if (!rec) return res.status(404).json({ error: t('Запись не найдена') });
  res.json(rec);
}));

// ─── Страница записи (развёрнутое описание) ───────────────────────────────────
// Читать может тот, кому видна запись; править — тот же круг лиц, что и
// комментировать: страница живёт внутри записи и её правами.
// Очистку разметки делает сервер (record-page/model), поэтому здесь ограничиваем только размер.
const pageSchema = z.object({ content: z.string().max(500000) });

recordsRouter.get('/records/:id/page', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await getRecord(id, viewer))) {
    return res.status(404).json({ error: t('Запись не найдена') });
  }
  res.json(await getRecordPage(id));
}));

recordsRouter.put('/records/:id/page', wrap(async (req, res) => {
  const { content } = pageSchema.parse(req.body);
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await getRecord(id, viewer))) {
    return res.status(404).json({ error: t('Запись не найдена') });
  }
  const typeKey = await recordObjectTypeKey(id);
  if (!typeKey || !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  // Описание — такая же правка задачи, как название: постановщик, исполнитель,
  // администратор (GitLab #129, проверка всех путей правки чужой записи).
  await assertMayChangeTask(id, req.auth!.userId);
  await assertMayHandleTicket(id, { userId: req.auth!.userId, role: req.auth!.role });
  res.json(await saveRecordPage(id, content, req.auth!.userId));
}));

// Догрузка более ранних действий ленты (пагинация карточки): ?before=<id>&limit=.
recordsRouter.get('/records/:id/actions', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const before = Math.trunc(Number(req.query.before) || 0);
  if (!before) return res.status(400).json({ error: t('Не указан курсор before') });
  const limit = req.query.limit ? Math.trunc(Number(req.query.limit)) : undefined;
  res.json(await listRecordActionsBefore(id, before, limit, viewer));
}));

// Родитель — отдельный объект прав. До отказа не подсказываем, какие поля
// нужно заполнить у подзадачи. После этого применяется полная строгая схема.
recordsRouter.post('/records', wrap(async (req, res) => {
  const parsed = req.body?.parentId == null ? recordCreateSchema.parse(req.body) : null;
  if (!parsed) {
    const parentId = z.number().int().positive().safe().parse(req.body.parentId);
    await assertMayChangeTask(parentId, req.auth!.userId, { requireExisting: true });
    await assertMayHandleTicket(parentId, { userId: req.auth!.userId, role: req.auth!.role });
  }
  const typeKey = parsed?.objectTypeKey ?? recordCreateSchema.shape.objectTypeKey.parse(req.body.objectTypeKey);
  if (!(await can(typeKey, req.auth!.role, 'create'))) {
    return res.status(403).json({ error: t('Недостаточно прав: создание записей этого типа запрещено') });
  }
  const input = parsed ?? recordCreateSchema.parse(req.body);
  // Двойной клик «Создать» — одна запись: повтор с тем же ключом формы
  // получает первую (idempotency.ts, GitLab #112).
  const auth = req.auth!;
  const { value, replayed } = await runOnce(
    `${auth.accountId}:${auth.userId}:POST /api/records`,
    parseIdempotencyKey(req.headers[IDEMPOTENCY_HEADER]),
    JSON.stringify(input),
    () => createRecord(input, auth.userId),
  );
  if (replayed) res.setHeader('Idempotent-Replayed', 'true');
  res.status(201).json(value);
}));

recordsRouter.patch('/records/:id', wrap(async (req, res) => {
  const patch = recordUpdateSchema.parse(req.body);
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  // Детальные права: редактирование записи данного типа. Тип берём из самой записи.
  const typeKey = await recordObjectTypeKey(id);
  if (typeKey && !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  // Row-scope: member не правит запись вне своей видимости (даже при can_edit по типу).
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  await assertMayHandleTicket(id, { userId: req.auth!.userId, role: req.auth!.role });
  await updateRecordWithoutResult(id, patch, req.auth!.userId);
  res.json(await getRecord(id, viewer));
}));

recordsRouter.post('/records/:id/status', wrap(async (req, res) => {
  const { statusKey, comment, closeChildren, resolution, returnReason, returnNote } = statusChangeSchema.parse(req.body);
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  // Смена статуса — это редактирование записи: те же детальные права.
  const typeKey = await recordObjectTypeKey(id);
  if (typeKey && !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование записей этого типа запрещено') });
  }
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  await assertMayChangeTask(id, req.auth!.userId);
  // Роль актора + комментарий перехода — для гвардов перехода (allowed_roles/require_comment).
  // Обращение с исполнителем меняют только он и owner/admin (helpdesk/rights.ts).
  await assertMayHandleTicket(id, { userId: req.auth!.userId, role: req.auth!.role });
  // Открытые подзадачи — только с согласием закрыть их вместе, и одной
  // транзакцией с самой записью (жучок №226, records-open-children.ts).
  await setStatusClosingChildren(id, statusKey, viewer, { closeChildren, comment, resolution, returnReason, returnNote });
  res.json(await getRecord(id, viewer));
}));

// Move-It = Change-It: сменить тип записи. Нужны edit исходного типа + create целевого + видимость.
recordsRouter.post('/records/:id/move', wrap(async (req, res) => {
  const { targetTypeKey, statusKey } = recordMoveSchema.parse(req.body);
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  // Видимость — ПЕРВОЙ проверкой: иначе по коду 403 vs 404 можно узнать о существовании
  // невидимой записи. После неё fromTypeKey гарантированно не null.
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Запись не найдена') });
  const fromTypeKey = await recordObjectTypeKey(id);
  if (fromTypeKey && !(await can(fromTypeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: редактирование исходного типа запрещено') });
  }
  if (!(await can(targetTypeKey, req.auth!.role, 'create'))) {
    return res.status(403).json({ error: t('Недостаточно прав: создание записей целевого типа запрещено') });
  }
  // Смена типа меняет запись: правило задачи и наблюдатель — как у статуса.
  await assertMayChangeTask(id, req.auth!.userId);
  await assertMayHandleTicket(id, { userId: req.auth!.userId, role: req.auth!.role });
  await moveRecord(id, targetTypeKey, req.auth!.userId, statusKey !== undefined ? { statusKey } : {});
  res.json(await getRecord(id, viewer));
}));

// Подзадачи записи — нужны и для показа, и чтобы «удалить со всеми подзадачами»
// работало по фактическому списку, а не наугад.
recordsRouter.get('/records/:id/children', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const parent = await getRecord(Number(req.params.id), viewer);
  if (!parent) return res.status(404).json({ error: t('Запись не найдена') });
  const params: unknown[] = [Number(req.params.id), await accountId()];
  const readScope = recordReadScopeSql(viewer, params);
  const rows = (await pool.query(
    // Исполнители подзадачи отдаются вместе с ней: у подзадач эпика они свои,
    // и назначать их надо прямо в списке, не открывая каждую.
    // Тип нужен, чтобы при закрытии родителя завершить и подзадачи — у
    // подзадачи другого типа свой набор статусов (жучки №124, №128).
    `SELECT r.id, r.title, ot.key AS "objectTypeKey", s.key AS "statusKey", s.name AS "statusName", s.color AS "statusColor",
            s.active AS "statusActive", r.due_at AS "dueAt",
            COALESCE((
              SELECT json_agg(json_build_object('id', u.id, 'name', btrim(u.name || ' ' || u.surname)) ORDER BY ra.assigned_seq)
                FROM record_assignees ra JOIN users u ON u.id = ra.user_id
               WHERE ra.record_id = r.id AND ra.role = 'assignee'
            ), '[]'::json) AS assignees
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.parent_id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL ${readScope}
      ORDER BY r.id`,
    params
  )).rows;
  res.json(rows);
}));

/**
 * Объединить запись-источник с целевой (records-merge.ts): лента, вложения,
 * подзадачи и исполнители переезжают в цель, источник удаляется необратимо.
 * Нужны правка цели и удаление источника по типу; обращения разных клиентов
 * не объединяются; ссылка на источник из другой записи — 409, а не 500.
 */
recordsRouter.post('/records/:id/merge', wrap(async (req, res) => {
  const targetId = Number((req.body ?? {}).targetId);
  res.json(await mergeRecords(Number(req.params.id), targetId, viewerOf(req)));
}));

// Удаление записи (RBAC can-delete + видимость — внутри deleteRecord).
recordsRouter.delete('/records/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  await deleteRecord(Number(req.params.id), viewer);
  res.json({ ok: true });
}));

/*
 * «На удаление»: без права удаления типа запись помечается, удаляет её тот,
 * у кого право есть (решение владельца 18.10.2026, жучки №163, №172). Права
 * и видимость — в records-delete-request.ts; наблюдатель записи отсечён
 * общей проверкой не-GET маршрутов /api/records/:id выше.
 */
recordsRouter.post('/records/:id/delete-request', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  await requestRecordDeletion(id, viewer);
  res.json(await getRecord(id, viewer));
}));
recordsRouter.delete('/records/:id/delete-request', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = Number(req.params.id);
  await cancelRecordDeletionRequest(id, viewer);
  res.json(await getRecord(id, viewer));
}));

// Что ссылается на запись — подтверждение «На удаление»/«Удалить» называет
// связанные сделки, контакты, подзадачи (GitLab #103). Только видимые viewer.
recordsRouter.get('/records/:id/dependents', wrap(async (req, res) => {
  res.json(await recordDependents(Number(req.params.id), viewerOf(req)));
}));

// Восстановить из Корзины (RBAC — та же, что на удаление: can-delete + видимость).
recordsRouter.post('/records/:id/restore', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  await restoreRecord(Number(req.params.id), viewer);
  res.json({ ok: true });
}));

// Дублирование записи (RBAC: can-create исходного типа + видимость).
recordsRouter.post('/records/:id/clone', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  const typeKey = await recordObjectTypeKey(id);
  if (typeKey && !(await can(typeKey, req.auth!.role, 'create'))) {
    return res.status(403).json({ error: t('Недостаточно прав: создание записей этого типа запрещено') });
  }
  res.status(201).json(await cloneRecord(id, req.auth!.userId, viewer));
}));

// Связи записей (зависимости/блокировки/связи) — для Gantt и карточки. Видимость
// записей проверяется внутри links.ts (recordVisibleTo).
recordsRouter.get('/gantt/links', wrap(async (req, res) => {
  const key = z.string().parse(req.query.type);
  res.json(await ganttLinks(key, viewerOf(req)));
}));
recordsRouter.get('/records/:id/links', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  res.json(await listLinks(Number(req.params.id), viewer));
}));
recordsRouter.post('/records/:id/links', wrap(async (req, res) => {
  const { toId, kind } = recordLinkSchema.parse(req.body);
  const viewer = viewerOf(req);
  res.status(201).json(await addLink(Number(req.params.id), toId, kind, viewer));
}));
recordsRouter.delete('/links/:id', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const rawRecordId = req.query.recordId;
  const recordId = rawRecordId === undefined || rawRecordId === ''
    ? undefined
    : recordIdSchema.parse(rawRecordId);
  res.json(await deleteLink(Number(req.params.id), viewer, recordId));
}));

// История изменений записи (audit-таймлайн: поля было→стало, смены статуса, перемещения).
recordsRouter.get('/records/:id/changes', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  res.json(await recordHistory(Number(req.params.id), viewer));
}));
