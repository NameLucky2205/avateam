// Роутер «Метки данных» (Data Tags). Монтируется под '/api' в server.ts (без
// префикса здесь). Аутентификацию обеспечивает внешний requireAuth (общий гейт),
// поэтому req.auth уже заполнен. Конфиг меток меняют только owner/admin; чтение и
// работа со строками данных — все авторизованные.

import express, { type NextFunction, type Request, type Response } from 'express';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { getRecord } from '../records.js';
import {
  listDataTags, createDataTag, updateDataTag, deleteDataTag,
  listEntriesForRecord, getSummariesForRecord, addEntry, updateEntry, deleteEntry,
  type CreateDataTagInput, type UpdateDataTagPatch, type DataTagField, type SummaryConfig,
} from './model.js';
import { t } from '@avateam/shared';

export const dataTagsRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const onlyAdmins = requireRole('owner', 'admin');

// ─────────────────────────────────────────────────────────────────────────
// Хелперы чтения тела/параметров
// ─────────────────────────────────────────────────────────────────────────

/** id из параметра маршрута; NaN/неположительное → 400. */
function readId(raw: string | undefined, res: Response): number | null {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: t('Некорректный идентификатор') });
    return null;
  }
  return id;
}

function asObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function readString(body: Record<string, unknown>, field: string): string | undefined {
  const raw = body[field];
  return typeof raw === 'string' ? raw : undefined;
}

function readStringArray(body: Record<string, unknown>, field: string): string[] | undefined {
  const raw = body[field];
  if (Array.isArray(raw)) return raw.map((v) => String(v));
  return undefined;
}

function readFields(body: Record<string, unknown>): DataTagField[] | undefined {
  const raw = body.fields;
  return Array.isArray(raw) ? (raw as DataTagField[]) : undefined;
}

function readSummaryConfig(body: Record<string, unknown>): SummaryConfig | undefined {
  const raw = body.summaryConfig;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SummaryConfig) : undefined;
}

function readValues(body: Record<string, unknown>): Record<string, unknown> {
  const raw = body.values;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** Текущий пользователь из сессии (заполнен внешним requireAuth); иначе null. */
function actorIdOf(req: Request): number | null {
  return req.auth?.userId ?? null;
}


/**
 * Проверяет, что запись видна текущему пользователю (та же RBAC-видимость, что в
 * GET /api/records/:id: account + team/author/assignee + can_view). Если нет —
 * отвечает 404 и возвращает false (предотвращает доступ к меткам чужой/невидимой записи).
 */
async function ensureRecordVisible(req: Request, res: Response, recordId: number): Promise<boolean> {
  const rec = await getRecord(recordId, viewerOf(req));
  if (!rec) { res.status(404).json({ error: t('Запись не найдена') }); return false; }
  return true;
}

// ─────────────────────────────────────────────────────────────────────────
// Конфиг меток
// ─────────────────────────────────────────────────────────────────────────

// Список меток аккаунта (все авторизованные).
dataTagsRouter.get('/data-tags', wrap(async (_req, res) => {
  res.json(await listDataTags());
}));

// Создать метку (owner/admin).
dataTagsRouter.post('/data-tags', onlyAdmins, wrap(async (req, res) => {
  const body = asObject(req.body);
  const name = readString(body, 'name')?.trim() ?? '';
  if (!name) return res.status(400).json({ error: t('Нужно название метки') });
  const input: CreateDataTagInput = {
    name,
    color: readString(body, 'color'),
    icon: readString(body, 'icon'),
    appliesTo: readStringArray(body, 'appliesTo'),
    fields: readFields(body),
    summaryConfig: readSummaryConfig(body),
  };
  res.status(201).json(await createDataTag(input));
}));

// Обновить метку (owner/admin).
dataTagsRouter.put('/data-tags/:id', onlyAdmins, wrap(async (req, res) => {
  const id = readId(req.params.id, res);
  if (id === null) return;
  const body = asObject(req.body);
  const patch: UpdateDataTagPatch = {};
  if ('name' in body) patch.name = readString(body, 'name');
  if ('color' in body) patch.color = readString(body, 'color') ?? null;
  if ('icon' in body) patch.icon = readString(body, 'icon') ?? null;
  if ('appliesTo' in body) patch.appliesTo = readStringArray(body, 'appliesTo');
  if ('fields' in body) patch.fields = readFields(body);
  if ('summaryConfig' in body) patch.summaryConfig = readSummaryConfig(body);
  if ('isActive' in body && typeof body.isActive === 'boolean') patch.isActive = body.isActive;
  res.json(await updateDataTag(id, patch));
}));

// Удалить метку (owner/admin).
dataTagsRouter.delete('/data-tags/:id', onlyAdmins, wrap(async (req, res) => {
  const id = readId(req.params.id, res);
  if (id === null) return;
  await deleteDataTag(id);
  res.json({ ok: true });
}));

// ─────────────────────────────────────────────────────────────────────────
// Строки данных у записи
// ─────────────────────────────────────────────────────────────────────────

// Строки данных + сводки по записи.
dataTagsRouter.get('/records/:id/data-tags', wrap(async (req, res) => {
  const recordId = readId(req.params.id, res);
  if (recordId === null) return;
  if (!(await ensureRecordVisible(req, res, recordId))) return;
  const [entries, summaries] = await Promise.all([
    listEntriesForRecord(recordId),
    getSummariesForRecord(recordId),
  ]);
  res.json({ entries, summaries });
}));

// Добавить строку данных к записи.
dataTagsRouter.post('/records/:id/data-tags', wrap(async (req, res) => {
  const recordId = readId(req.params.id, res);
  if (recordId === null) return;
  if (!(await ensureRecordVisible(req, res, recordId))) return;
  const body = asObject(req.body);
  const dataTagId = Number(body.dataTagId);
  if (!Number.isInteger(dataTagId) || dataTagId <= 0) {
    return res.status(400).json({ error: t('Некорректный dataTagId') });
  }
  const entry = await addEntry(recordId, dataTagId, readValues(body), actorIdOf(req));
  res.status(201).json(entry);
}));

// Обновить строку данных.
dataTagsRouter.put('/records/:id/data-tags/:entryId', wrap(async (req, res) => {
  const recordId = readId(req.params.id, res);
  if (recordId === null) return;
  const entryId = readId(req.params.entryId, res);
  if (entryId === null) return;
  if (!(await ensureRecordVisible(req, res, recordId))) return;
  const entry = await updateEntry(recordId, entryId, readValues(asObject(req.body)), actorIdOf(req));
  res.json(entry);
}));

// Удалить строку данных.
dataTagsRouter.delete('/records/:id/data-tags/:entryId', wrap(async (req, res) => {
  const recordId = readId(req.params.id, res);
  if (recordId === null) return;
  const entryId = readId(req.params.entryId, res);
  if (entryId === null) return;
  if (!(await ensureRecordVisible(req, res, recordId))) return;
  await deleteEntry(recordId, entryId, actorIdOf(req));
  res.json({ ok: true });
}));
