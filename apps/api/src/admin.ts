// CRUD метамодели для конструкторов (поля/статусы) + сценарии (Ф1/Ф2)
// + field-level / row-level права доступа.
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import {
  adminUserSectionsSchema,
  fieldPermissionsSchema,
  rolePermissionsWithScopeSchema,
} from './security/bounded-array.js';
import { pool, tx } from './db.js';
import { auditPermissionChange } from './permission-context.js';
import { accountId, accountTimezone, forgetTimezoneCache } from './metamodel.js';
import { reanchorSprintDues } from './dev/sprint-due-reanchor.js';
import { clientIp } from './security/login-guard.js';
import { makeLimiter } from './security/rate-limit.js';
import { log } from './logger.js';
import { revokeUserSessions } from './auth/session-admin.js';
import {
  DEFAULT_TIMEZONE, FIELD_TYPE_BY_KEY, extractIdentifiers, isValidTimezone, topoSortCalc,
  t,
} from '@avateam/shared';
import {
  getFieldPermissions,
  setFieldPermissions,
  getPermissions,
  setPermissions,
  type FieldPermissionInput,
  type PermissionInput,
} from './permissions.js';
import {
  listUsers,
  createUser,
  updateUser,
  resetPassword,
  deleteUser,
  ensureMailbox,
  listMailboxes, renameMailbox, assertMayManageUser, assertMayCreateWithRole } from './users.js';
import {
  listSignupRequests,
  approveSignupRequest,
  rejectSignupRequest,
} from './signup-requests.js';
import { recomputeCalcForObjectType, type CalcRecomputeResult } from './calc-recompute.js';

export const adminRouter: express.Router = express.Router();

const lg = log('admin');
const FIELD_KEY_RE = /^[a-zA-Z0-9_]{1,64}$/;
const FORBIDDEN_FIELD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Лёгкий rate-limit на триггеры массового пересчёта calc-полей (защита БД от спама).
const calcRecomputeLimiter = makeLimiter(60_000, 20);

const limitCalcFieldCreate = (req: Request, res: Response, next: NextFunction): void => {
  if (req.body?.type === 'calc') {
    calcRecomputeLimiter(req, res, next);
    return;
  }
  next();
};

const limitCalcFieldPatch = (req: Request, res: Response, next: NextFunction): void => {
  const opts = req.body?.options;
  if (req.body?.recalculate === true || (opts !== undefined && typeof opts === 'object' && opts !== null && 'formula' in opts)) {
    calcRecomputeLimiter(req, res, next);
    return;
  }
  next();
};

async function triggerCalcRecompute(objectTypeKey: string): Promise<CalcRecomputeResult> {
  try {
    return await recomputeCalcForObjectType(objectTypeKey);
  } catch (err) {
    lg.error({ err, objectTypeKey }, 'calc recompute after field mutation failed');
    return { processed: 0, updated: 0, pending: true };
  }
}

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

async function objectTypeId(key: string): Promise<{ id: number; statusSetId: number | null } | null> {
  const acc = await accountId();
  const r = (await pool.query(
    'SELECT id, status_set_id AS "statusSetId" FROM object_types WHERE account_id=$1 AND key=$2', [acc, key]
  )).rows[0];
  return r ?? null;
}

/**
 * Валидация формулы calc-поля при сохранении: синтаксис (парсер shared) + отсутствие
 * цикла среди calc-полей типа. Бросает Error со status:400 при нарушении.
 */
async function validateCalcField(
  objTypeId: number, fieldKey: string, options: unknown
): Promise<void> {
  const opts = (options ?? {}) as Record<string, unknown>;
  const formula = typeof opts.formula === 'string' ? opts.formula.trim() : '';
  if (!formula) throw Object.assign(new Error('У вычисляемого поля нужна формула (options.formula)'), { status: 400 });
  // Синтаксис: extractIdentifiers парсит формулу и бросит FormulaError при ошибке.
  try {
    extractIdentifiers(formula);
  } catch (e) {
    throw Object.assign(new Error(t('Ошибка в формуле: {v0}', { v0: (e as Error).message })), { status: 400 });
  }
  // Цикл: собрать остальные calc-поля типа, добавить текущее, топологически отсортировать.
  const rows = (await pool.query(
    `SELECT key, options FROM fields WHERE object_type_id=$1 AND type='calc' AND key<>$2`,
    [objTypeId, fieldKey]
  )).rows as { key: string; options: Record<string, unknown> | null }[];
  const defs = rows
    .map((r) => ({ key: r.key, formula: typeof r.options?.formula === 'string' ? r.options.formula : '' }))
    .filter((d) => d.formula.trim());
  defs.push({ key: fieldKey, formula });
  // Любой цикл среди calc-полей типа — недопустимое состояние (не только тот, что
  // включает текущее поле): блокируем сохранение, чтобы не оставить сломанный подграф.
  const { cycle } = topoSortCalc(defs);
  if (cycle && cycle.length > 0) {
    throw Object.assign(new Error(t('Циклическая зависимость формул: {v0}', { v0: cycle.join(' → ') })), { status: 400 });
  }
}

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

/** Нормализация options поля перед сохранением (например, код валюты в верхний регистр). */
export function normalizeFieldOptions(type: string | undefined, options: unknown): Record<string, unknown> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return {};
  const raw = options as Record<string, unknown>;
  if ((type === 'money' || type === 'currency') && raw.currency !== undefined && raw.currency !== null) {
    if (typeof raw.currency !== 'string') {
      throw Object.assign(new Error(t('Некорректный код валюты: ожидается 3-буквенный код ISO 4217')), { status: 400 });
    }
    const cleaned = raw.currency.trim().toUpperCase();
    if (!cleaned) {
      const { currency: _dropped, ...rest } = raw;
      return rest;
    }
    if (!CURRENCY_CODE_RE.test(cleaned)) {
      throw Object.assign(new Error(t('Некорректный код валюты: ожидается 3-буквенный код ISO 4217')), { status: 400 });
    }
    return { ...raw, currency: cleaned };
  }
  return raw;
}

// ---------- Поля ----------
adminRouter.post('/object-types/:key/fields', limitCalcFieldCreate, wrap(async (req, res) => {
  const ot = await objectTypeId(String(req.params.key));
  if (!ot) return res.status(404).json({ error: t('Тип объекта не найден') });
  const { key, name, type, options } = req.body ?? {};
  if (typeof key !== 'string' || typeof name !== 'string' || !key.trim() || !name.trim()) {
    return res.status(400).json({ error: t('Нужны key и name') });
  }
  if (!FIELD_KEY_RE.test(key) || FORBIDDEN_FIELD_KEYS.has(key)) {
    return res.status(400).json({ error: t('Недопустимый ключ поля') });
  }
  if (typeof type !== 'string' || !Object.hasOwn(FIELD_TYPE_BY_KEY, type)) return res.status(400).json({ error: t('Неизвестный тип поля: {v0}', { v0: type }) });
  const normalizedOptions = normalizeFieldOptions(type, options);
  if (type === 'calc') await validateCalcField(ot.id, String(key), normalizedOptions);
  const acc = await accountId();
  const pos = (await pool.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM fields WHERE object_type_id=$1', [ot.id])).rows[0].p;
  const row = (await pool.query(
    `INSERT INTO fields (account_id, object_type_id, key, name, type, options, position)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, key, name, type, options, position`,
    [acc, ot.id, key, name, type, JSON.stringify(normalizedOptions), pos]
  )).rows[0];
  if (type === 'calc') {
    const recalculation = await triggerCalcRecompute(String(req.params.key));
    return res.status(201).json({ ...row, recalculation });
  }
  res.status(201).json(row);
}));

adminRouter.patch('/fields/:id', limitCalcFieldPatch, wrap(async (req, res) => {
  const acc = await accountId();
  const fieldId = Number(req.params.id);
  const body = req.body ?? {};
  // При изменении options у calc-поля — провалидировать формулу (синтаксис + цикл)
  // и определить, нужно ли пересчитать существующие записи типа (#575).
  let recalcObjectTypeKey: string | null = null;
  let nextOptions: Record<string, unknown> | undefined;
  if (body.options !== undefined) {
    const fld = (await pool.query(
      `SELECT f.object_type_id AS "objectTypeId", f.key, f.type, f.options, ot.key AS "objectTypeKey"
         FROM fields f
         JOIN object_types ot ON ot.id = f.object_type_id
        WHERE f.id = $1 AND f.account_id = $2`,
      [fieldId, acc]
    )).rows[0] as {
      objectTypeId: number;
      key: string;
      type: string;
      options: Record<string, unknown> | null;
      objectTypeKey: string;
    } | undefined;
    nextOptions = normalizeFieldOptions(fld?.type, body.options);
    if (fld?.type === 'calc') {
      await validateCalcField(fld.objectTypeId, fld.key, nextOptions);
      const prevOpts = (fld.options ?? {}) as Record<string, unknown>;
      const prevFormula = typeof prevOpts.formula === 'string' ? prevOpts.formula.trim() : '';
      const nextFormula = typeof nextOptions.formula === 'string' ? nextOptions.formula.trim() : '';
      const prevOutput = typeof prevOpts.output === 'string' ? prevOpts.output : '';
      const nextOutput = typeof nextOptions.output === 'string' ? nextOptions.output : '';
      if (prevFormula !== nextFormula || prevOutput !== nextOutput || body.recalculate === true) {
        recalcObjectTypeKey = fld.objectTypeKey;
      }
    }
  }
  const sets: string[] = []; const vals: unknown[] = [];
  if (body.name !== undefined) sets.push(`name=$${vals.push(body.name)}`);
  if (nextOptions !== undefined) sets.push(`options=$${vals.push(JSON.stringify(nextOptions))}`);
  if (!sets.length) return res.json({ ok: true });
  const idIdx = vals.push(fieldId);
  const accIdx = vals.push(acc);
  await pool.query(`UPDATE fields SET ${sets.join(', ')} WHERE id=$${idIdx} AND account_id=$${accIdx}`, vals);
  if (recalcObjectTypeKey) {
    const recalculation = await triggerCalcRecompute(recalcObjectTypeKey);
    return res.json({ ok: true, recalculation });
  }
  res.json({ ok: true });
}));

adminRouter.delete('/fields/:id', wrap(async (req, res) => {
  const acc = await accountId();
  await pool.query('DELETE FROM fields WHERE id=$1 AND account_id=$2', [Number(req.params.id), acc]);
  res.json({ ok: true });
}));

// ---------- Field-level права (поля × роль → просмотр/редактирование) ----------
// adminRouter смонтирован под requireRole('owner','admin') — доступ только им.
const fieldPermissionsBodySchema = z.object({
  permissions: fieldPermissionsSchema,
});

adminRouter.get('/object-types/:key/field-permissions', wrap(async (req, res) => {
  res.json(await getFieldPermissions(String(req.params.key)));
}));

adminRouter.put('/object-types/:key/field-permissions', wrap(async (req, res) => {
  const { permissions } = fieldPermissionsBodySchema.parse(req.body ?? {});
  res.json(await setFieldPermissions(String(req.params.key), permissions as FieldPermissionInput[]));
}));

// ---------- Row-level: видимость записей (row_scope) per роль ----------
// Отдельный роут (PUT /permissions в server.ts не трогаем). Принимает объектные
// права с дополнительным полем rowScope и сохраняет их через setPermissions.
const permissionsWithScopeBodySchema = z.object({
  permissions: rolePermissionsWithScopeSchema,
});

adminRouter.get('/object-types/:key/row-scopes', wrap(async (req, res) => {
  res.json(await getPermissions(String(req.params.key)));
}));

adminRouter.put('/object-types/:key/row-scopes', wrap(async (req, res) => {
  const { permissions } = permissionsWithScopeBodySchema.parse(req.body ?? {});
  res.json(await setPermissions(String(req.params.key), permissions as PermissionInput[]));
}));

// ---------- Аккаунт (организация) ----------

const accountPatchSchema = z.object({
  timezone: z.string().min(1).max(80).optional(),
});

// Часовой пояс аккаунта: в нём считаются «сегодня» и время суток в расписаниях.
adminRouter.get('/admin/account', wrap(async (_req, res) => {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT id, name, COALESCE(timezone, $2) AS timezone FROM accounts WHERE id = $1',
    [acc, DEFAULT_TIMEZONE]
  )).rows[0] as { id: number; name: string; timezone: string } | undefined;
  if (!row) return res.status(404).json({ error: t('Аккаунт не найден') });
  res.json(row);
}));

adminRouter.patch('/admin/account', wrap(async (req, res) => {
  const patch = accountPatchSchema.parse(req.body ?? {});
  if (patch.timezone === undefined) return res.status(400).json({ error: t('Нечего обновлять') });

  const tz = patch.timezone.trim();
  // Пояс, которого платформа не знает, принимать нельзя: расчёт «сегодня»
  // молча уехал бы на UTC, а настройка выглядела бы сохранённой.
  if (!isValidTimezone(tz)) {
    return res.status(400).json({ error: t('Неизвестный часовой пояс «{v0}»', { v0: tz }) });
  }

  const acc = await accountId();
  // Сроки, поставленные спринтом в прежнем поясе, переезжают на конец спринта
  // в новом — вместе со сменой пояса, одной транзакцией (жучок №214).
  const fromTz = await accountTimezone();
  const reanchored = await tx(async (c) => {
    const before = (await c.query('SELECT timezone FROM accounts WHERE id=$1 FOR UPDATE', [acc])).rows[0];
    await c.query('UPDATE accounts SET timezone = $2 WHERE id = $1', [acc, tz]);
    if (before?.timezone !== tz) await auditPermissionChange('settings.changed', 'account:timezone',
      { changedKeys: ['timezone'] }, { changedKeys: ['timezone'] }, c);
    return reanchorSprintDues(c, { accountId: acc, fromTz, toTz: tz, actorId: req.auth?.userId ?? null });
  });
  forgetTimezoneCache();
  res.json({ ok: true, timezone: tz, sprintDuesMoved: reanchored.length });
}));

// ---------- Статусы ----------

/** Пометка исхода из тела запроса: только 'won'/'lost', остальное — снять. */
function readOutcomeInput(raw: unknown): 'won' | 'lost' | null {
  return raw === 'won' || raw === 'lost' ? raw : null;
}

/** Совместимость: наборы со старыми ключами получают пометку автоматически. */
function legacyOutcome(key: string): 'won' | 'lost' | null {
  return key === 'won' || key === 'lost' ? key : null;
}

adminRouter.post('/object-types/:key/statuses', wrap(async (req, res) => {
  const ot = await objectTypeId(String(req.params.key));
  if (!ot) return res.status(404).json({ error: t('Тип объекта не найден') });
  const acc = await accountId();
  let setId = ot.statusSetId;
  if (!setId) {
    setId = (await pool.query('INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id',
      [acc, `Статусы: ${req.params.key}`])).rows[0].id as number;
    await pool.query('UPDATE object_types SET status_set_id=$1 WHERE id=$2', [setId, ot.id]);
  }
  const { key, name, color, active } = req.body ?? {};
  if (!key || !name) return res.status(400).json({ error: t('Нужны key и name') });
  // Исход воронки: явная пометка. Прежние ключи won/lost помечаем сами —
  // иначе набор, заведённый по старой схеме, потерял бы конверсию.
  const outcome = readOutcomeInput(req.body?.outcome) ?? legacyOutcome(String(key));
  const pos = (await pool.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM statuses WHERE status_set_id=$1', [setId])).rows[0].p;
  const isInitial = (await pool.query('SELECT count(*)::int AS n FROM statuses WHERE status_set_id=$1', [setId])).rows[0].n === 0;
  const row = (await pool.query(
    `INSERT INTO statuses (status_set_id, key, name, color, active, is_initial, position, outcome)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id, key, name, color, active, is_initial, position, outcome`,
    [setId, key, name, color ?? '#7f7f7f', active !== false, isInitial, pos, outcome]
  )).rows[0];
  res.status(201).json(row);
}));

adminRouter.patch('/statuses/:id', wrap(async (req, res) => {
  const sets: string[] = []; const vals: unknown[] = [];
  if (req.body.name !== undefined) sets.push(`name=$${vals.push(req.body.name)}`);
  if (req.body.color !== undefined) sets.push(`color=$${vals.push(req.body.color)}`);
  if (req.body.active !== undefined) sets.push(`active=$${vals.push(!!req.body.active)}`);
  // Архивный статус: записи его сохраняют, в выборе он не предлагается (жучок №116).
  if (req.body.archived !== undefined) sets.push(`archived=$${vals.push(req.body.archived === true)}`);
  // SLA-лимит пребывания в статусе (мин). null/0/некорректное → снять контроль (NULL).
  let limitChanged = false;
  let limitValue: number | null = null;
  if (req.body.time_limit_minutes !== undefined) {
    const raw = Number(req.body.time_limit_minutes);
    limitValue = Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : null;
    limitChanged = true;
    sets.push(`time_limit_minutes=$${vals.push(limitValue)}`);
  }
  // Пометка исхода воронки: 'won' | 'lost' | null (снять пометку).
  if (req.body.outcome !== undefined) {
    sets.push(`outcome=$${vals.push(readOutcomeInput(req.body.outcome))}`);
  }
  // WIP-лимит колонки Kanban. null/0/некорректное → без лимита (NULL).
  if (req.body.wip_limit !== undefined) {
    const raw = Number(req.body.wip_limit);
    const wip = Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : null;
    sets.push(`wip_limit=$${vals.push(wip)}`);
  }
  if (!sets.length) return res.json({ ok: true });
  const acc = await accountId();
  const statusId = Number(req.params.id);
  vals.push(statusId);
  const idIdx = vals.length;
  vals.push(acc);
  // statuses не под RLS (нет account_id) → скоупим через RLS-родителя status_sets.
  await pool.query(
    `UPDATE statuses SET ${sets.join(', ')}
       WHERE id=$${idIdx} AND status_set_id IN (SELECT id FROM status_sets WHERE account_id=$${vals.length})`,
    vals
  );
  // Изменение лимита пересчитывает дедлайн SLA уже сидящих в этом статусе (ещё не
  // уведомлённых) записей: now-отсчёт не сбрасываем — считаем от их status_since.
  if (limitChanged) {
    await pool.query(
      `UPDATE records
          SET sla_deadline_at = CASE WHEN $2::int IS NULL THEN NULL
                                     ELSE status_since + make_interval(mins => $2::int) END
        WHERE status_id=$1 AND sla_notified_at IS NULL`,
      [statusId, limitValue]
    );
  }
  res.json({ ok: true });
}));

adminRouter.delete('/statuses/:id', wrap(async (req, res) => {
  const acc = await accountId();
  await pool.query(
    `DELETE FROM statuses WHERE id=$1 AND status_set_id IN (SELECT id FROM status_sets WHERE account_id=$2)`,
    [Number(req.params.id), acc]
  );
  res.json({ ok: true });
}));

// ---------- Переходы статусов (граф процесса + гварды require_comment/allowed_roles) ----------
const VALID_ROLES = ['owner', 'admin', 'member'];

/** Нормализует allowed_roles: оставляет только валидные роли; пусто → null (без ограничения). */
function normalizeRoles(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const roles = [...new Set(raw.filter((r): r is string => typeof r === 'string' && VALID_ROLES.includes(r)))];
  return roles.length ? roles : null;
}

// Чтение графа переходов (GET /api/object-types/:key/transitions) доступно всем
// авторизованным пользователям с правом просмотра типа — см. routes/bootstrap-routes.ts.
// Здесь остаются только админские операции записи (POST/PATCH/DELETE).

adminRouter.post('/object-types/:key/transitions', wrap(async (req, res) => {
  const ot = await objectTypeId(String(req.params.key));
  if (!ot || !ot.statusSetId) return res.status(404).json({ error: t('У типа нет набора статусов') });
  const { fromKey, toKey, requireComment, allowedRoles } = req.body ?? {};
  const toId = await statusIdByKey(ot.statusSetId, toKey);
  if (!toId) return res.status(400).json({ error: t('Неизвестный целевой статус (toKey)') });
  const fromId = fromKey ? await statusIdByKey(ot.statusSetId, fromKey) : null;
  if (fromKey && !fromId) return res.status(400).json({ error: t('Неизвестный исходный статус (fromKey)') });
  const roles = normalizeRoles(allowedRoles);
  const rc = !!requireComment;
  // NULL-ы в from_status_id различимы в UNIQUE, поэтому upsert делаем вручную
  // (IS NOT DISTINCT FROM корректно матчит wildcard from=NULL).
  const existing = (await pool.query(
    `SELECT id FROM status_transitions
      WHERE status_set_id=$1 AND to_status_id=$2 AND from_status_id IS NOT DISTINCT FROM $3`,
    [ot.statusSetId, toId, fromId]
  )).rows[0];
  if (existing) {
    await pool.query(
      'UPDATE status_transitions SET require_comment=$1, allowed_roles=$2 WHERE id=$3',
      [rc, roles, existing.id]
    );
    return res.json({ id: existing.id, updated: true });
  }
  const row = (await pool.query(
    `INSERT INTO status_transitions (status_set_id, from_status_id, to_status_id, require_comment, allowed_roles)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [ot.statusSetId, fromId, toId, rc, roles]
  )).rows[0];
  res.status(201).json({ id: row.id, created: true });
}));

adminRouter.patch('/transitions/:id', wrap(async (req, res) => {
  const sets: string[] = []; const vals: unknown[] = [];
  if (req.body.requireComment !== undefined) sets.push(`require_comment=$${vals.push(!!req.body.requireComment)}`);
  if (req.body.allowedRoles !== undefined) sets.push(`allowed_roles=$${vals.push(normalizeRoles(req.body.allowedRoles))}`);
  if (!sets.length) return res.json({ ok: true });
  const acc = await accountId();
  vals.push(Number(req.params.id));
  const idIdx = vals.length;
  vals.push(acc);
  // status_transitions не под RLS → скоупим через RLS-родителя status_sets.
  await pool.query(
    `UPDATE status_transitions SET ${sets.join(', ')}
       WHERE id=$${idIdx} AND status_set_id IN (SELECT id FROM status_sets WHERE account_id=$${vals.length})`,
    vals
  );
  res.json({ ok: true });
}));

adminRouter.delete('/transitions/:id', wrap(async (req, res) => {
  const acc = await accountId();
  await pool.query(
    `DELETE FROM status_transitions WHERE id=$1 AND status_set_id IN (SELECT id FROM status_sets WHERE account_id=$2)`,
    [Number(req.params.id), acc]
  );
  res.json({ ok: true });
}));

// ---------- Кнопки ----------
async function statusIdByKey(setId: number | null, key: string | null | undefined): Promise<number | null> {
  if (!setId || !key) return null;
  const r = (await pool.query('SELECT id FROM statuses WHERE status_set_id=$1 AND key=$2', [setId, key])).rows[0];
  return r?.id ?? null;
}

/**
 * Проверяет workflowId при создании/обновлении кнопки: null/undefined → null,
 * иначе положительное целое, принадлежащее workflows текущего аккаунта.
 */
export async function resolveButtonWorkflowId(raw: unknown): Promise<number | null> {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) {
    throw Object.assign(new Error('Некорректный workflowId'), { status: 400 });
  }
  const acc = await accountId();
  const found = (await pool.query(
    'SELECT id FROM workflows WHERE id = $1 AND account_id = $2',
    [raw, acc]
  )).rows[0] as { id: number } | undefined;
  if (!found) {
    throw Object.assign(new Error('Сценарий не найден'), { status: 400 });
  }
  return raw;
}

const BUTTON_SELECT = `
  SELECT b.id, b.label, b.color, s.key AS "targetStatusKey",
         b.scenario_id AS "scenarioId", b.workflow_id AS "workflowId",
         b.in_menu AS "inMenu", b.silent, b.show_conditions AS "showConditions", b.position
  FROM buttons b LEFT JOIN statuses s ON s.id = b.target_status_id`;

adminRouter.get('/object-types/:key/buttons', wrap(async (req, res) => {
  const ot = await objectTypeId(String(req.params.key));
  if (!ot) return res.status(404).json({ error: t('Тип объекта не найден') });
  res.json((await pool.query(`${BUTTON_SELECT} WHERE b.object_type_id=$1 ORDER BY b.position, b.id`, [ot.id])).rows);
}));

adminRouter.post('/object-types/:key/buttons', wrap(async (req, res) => {
  const ot = await objectTypeId(String(req.params.key));
  if (!ot) return res.status(404).json({ error: t('Тип объекта не найден') });
  const { label, color, targetStatusKey, scenarioId, workflowId, inMenu, silent, showConditions } = req.body ?? {};
  if (!label) return res.status(400).json({ error: t('Нужен label') });
  const resolvedWorkflowId = await resolveButtonWorkflowId(workflowId);
  const targetId = await statusIdByKey(ot.statusSetId, targetStatusKey);
  const pos = (await pool.query('SELECT COALESCE(MAX(position),0)+1 AS p FROM buttons WHERE object_type_id=$1', [ot.id])).rows[0].p;
  const id = (await pool.query(
    `INSERT INTO buttons (object_type_id, label, color, target_status_id, scenario_id, workflow_id, in_menu, silent, show_conditions, position)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [ot.id, label, color ?? '#1f86c7', targetId, scenarioId ?? null, resolvedWorkflowId, !!inMenu, !!silent, JSON.stringify(showConditions ?? {}), pos]
  )).rows[0].id;
  res.status(201).json((await pool.query(`${BUTTON_SELECT} WHERE b.id=$1`, [id])).rows[0]);
}));

adminRouter.patch('/buttons/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const sets: string[] = []; const vals: unknown[] = [];
  if (req.body.label !== undefined) sets.push(`label=$${vals.push(req.body.label)}`);
  if (req.body.color !== undefined) sets.push(`color=$${vals.push(req.body.color)}`);
  if (req.body.scenarioId !== undefined) sets.push(`scenario_id=$${vals.push(req.body.scenarioId ?? null)}`);
  if (req.body.workflowId !== undefined) {
    const resolvedWorkflowId = await resolveButtonWorkflowId(req.body.workflowId);
    sets.push(`workflow_id=$${vals.push(resolvedWorkflowId)}`);
  }
  if (req.body.inMenu !== undefined) sets.push(`in_menu=$${vals.push(!!req.body.inMenu)}`);
  if (req.body.silent !== undefined) sets.push(`silent=$${vals.push(!!req.body.silent)}`);
  if (req.body.showConditions !== undefined) sets.push(`show_conditions=$${vals.push(JSON.stringify(req.body.showConditions))}`);
  if (req.body.targetStatusKey !== undefined) {
    const b = (await pool.query(
      'SELECT ot.status_set_id FROM buttons bt JOIN object_types ot ON ot.id=bt.object_type_id WHERE bt.id=$1', [id]
    )).rows[0];
    const tid = await statusIdByKey(b?.status_set_id ?? null, req.body.targetStatusKey);
    sets.push(`target_status_id=$${vals.push(tid)}`);
  }
  if (!sets.length) return res.json({ ok: true });
  const acc = await accountId();
  vals.push(id);
  const idIdx = vals.length;
  vals.push(acc);
  // buttons не под RLS → скоупим через RLS-родителя object_types.
  await pool.query(
    `UPDATE buttons SET ${sets.join(', ')}
       WHERE id=$${idIdx} AND object_type_id IN (SELECT id FROM object_types WHERE account_id=$${vals.length})`,
    vals
  );
  res.json({ ok: true });
}));

adminRouter.delete('/buttons/:id', wrap(async (req, res) => {
  const acc = await accountId();
  await pool.query(
    `DELETE FROM buttons WHERE id=$1 AND object_type_id IN (SELECT id FROM object_types WHERE account_id=$2)`,
    [Number(req.params.id), acc]
  );
  res.json({ ok: true });
}));

// ---------- Статистика заполнения полей (аналитика конструктора) ----------
adminRouter.get('/object-types/:key/field-stats', wrap(async (req, res) => {
  const ot = await objectTypeId(String(req.params.key));
  if (!ot) return res.status(404).json({ error: t('Тип объекта не найден') });
  const acc = await accountId();
  const total = Number((await pool.query(
    'SELECT count(*)::int AS n FROM records WHERE account_id=$1 AND object_type_id=$2', [acc, ot.id]
  )).rows[0].n);
  const fields = (await pool.query(
    'SELECT key, name FROM fields WHERE object_type_id=$1 ORDER BY position, id', [ot.id]
  )).rows as { key: string; name: string }[];
  const stats: { key: string; name: string; filled: number; total: number; percent: number }[] = [];
  for (const f of fields) {
    // Заполнено = data->>key есть и непустое.
    const filled = Number((await pool.query(
      `SELECT count(*)::int AS n FROM records
        WHERE account_id=$1 AND object_type_id=$2 AND NULLIF(data->>$3, '') IS NOT NULL`,
      [acc, ot.id, f.key]
    )).rows[0].n);
    stats.push({ key: f.key, name: f.name, filled, total, percent: total ? Math.round((filled / total) * 100) : 0 });
  }
  res.json({ total, fields: stats });
}));

// ---------- Администрирование пользователей ----------
// adminRouter смонтирован под requireRole('owner','admin') — доступ только им.
// Создание пользователя СРАЗУ заводит почтовый ящик (createMailbox по умолчанию true).
const roleEnum = z.enum(['owner', 'admin', 'member']);
// Тип учётной записи: сотрудник или внешний пользователь (клиент с личным
// кабинетом). Клиенту доступна только роль member — см. users.assertKindRole и
// CHECK users_client_role_chk.
const kindEnum = z.enum(['staff', 'client', 'agent']);

// Настройки программного исполнителя. Принимаются и при создании, и при правке;
// у человека сервер их обнуляет сам (users.agentColumns).
const agentSchema = z.object({
  ownerId: z.number().int().positive().nullable().optional(),
  host: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
});
const descriptionSchema = z.string().max(2000);

const createUserSchema = z.object({
  login: z.string().min(1).max(120),
  password: z.string().min(10).max(256),
  name: z.string().min(1).max(120),
  surname: z.string().max(120).optional(),
  email: z.string().max(254).optional(),
  role: roleEnum.optional(),
  kind: kindEnum.optional(),
  createMailbox: z.boolean().optional(),
  mailboxAddress: z.string().max(254).optional(),
  teamId: z.number().int().positive().optional(),
  // null — все разделы; массив ключей — только эти (как и в правке).
  sections: adminUserSectionsSchema,
  description: descriptionSchema.optional(),
  phone: z.string().trim().max(50).optional(),
  jobTitle: z.string().trim().max(200).optional(),
  department: z.string().trim().max(200).optional(),
  agent: agentSchema.optional(),
});

const updateUserSchema = z.object({
  name: z.string().max(120).optional(),
  surname: z.string().max(120).optional(),
  email: z.string().max(254).nullable().optional(),  // фронт шлёт null для пустого email
  role: roleEnum.optional(),
  kind: kindEnum.optional(),
  status: z.string().max(40).optional(),
  password: z.string().min(10).max(256).optional(),
  // null — все разделы; массив ключей — только эти. Закрытый раздел отдаёт 403
  // на своих маршрутах (sectionGate), а не просто прячется в меню.
  sections: adminUserSectionsSchema,
  description: descriptionSchema.optional(),
  phone: z.string().trim().max(50).optional(),
  jobTitle: z.string().trim().max(200).optional(),
  department: z.string().trim().max(200).optional(),
  agent: agentSchema.optional(),
});

const passwordSchema = z.object({ password: z.string().min(10).max(256) });
const mailboxSchema = z.object({ address: z.string().max(254).optional() });

// Префикс /admin: adminRouter смонтирован под '/api' в server.ts, поэтому полные
// пути — /api/admin/users и т.д. (/api/users уже занят публичным списком в server.ts).
adminRouter.get('/admin/users', wrap(async (_req, res) => {
  res.json(await listUsers());
}));

// Сводка активности агента: какие у него ключи и когда ими пользовались.
// Сами токены не хранятся (только хеш), показывать нечего и незачем.
adminRouter.get('/admin/users/:id/keys', wrap(async (req, res) => {
  const { listKeysOfUser } = await import('./mcp/keys.js');
  res.json(await listKeysOfUser(await accountId(), Number(req.params.id)));
}));

// Продлить ключ пользователя (агента) — №60679. Сам агент в интерфейс не
// входит, и предупреждение о конце срока приходит администраторам: продлить
// его ключ должен уметь тот, кто вправе управлять этой учёткой. Ключ владельца
// продлевает только владелец — та же граница, что у правки учётки.
adminRouter.post('/admin/users/:id/keys/:keyId/extend', wrap(async (req, res) => {
  const { extendApiKey, keyIdOf } = await import('./mcp/keys.js');
  const { keyTtlSchema, ttlOf } = await import('./mcp/key-expiry.js');
  const body = keyTtlSchema.parse(req.body ?? {});
  const userId = Number(req.params.id);
  await assertMayManageUser(req.auth!.role, userId);
  res.json(await extendApiKey(await accountId(), userId, keyIdOf(req.params.keyId), ttlOf(body)));
}));

adminRouter.post('/admin/users', wrap(async (req, res) => {
  const input = createUserSchema.parse(req.body ?? {});
  assertMayCreateWithRole(req.auth!.role, input.role);
  res.status(201).json(await createUser(input));
}));

adminRouter.patch('/admin/users/:id', wrap(async (req, res) => {
  const patch = updateUserSchema.parse(req.body ?? {});
  await assertMayManageUser(req.auth!.role, Number(req.params.id));
  // Кто правит — нужно журналу безопасности: смена роли записывается вместе с
  // тем, кто её выдал, иначе через месяц на вопрос «кто дал права» ответа нет.
  const actor = {
    login: req.auth!.login ?? String(req.auth!.userId),
    ip: clientIp(req),
    userAgent: req.get('user-agent') ?? null,
  };
  res.json(await updateUser(Number(req.params.id), patch, req.auth!.role, actor));
}));

adminRouter.post('/admin/users/:id/password', wrap(async (req, res) => {
  const { password } = passwordSchema.parse(req.body ?? {});
  await assertMayManageUser(req.auth!.role, Number(req.params.id));
  res.json(await resetPassword(Number(req.params.id), password));
}));

/*
 * Ящик владельца — часть его учётной записи.
 *
 * Проверка стояла на смене роли, пароля и удалении, а ящик остался открытым:
 * администратор заводил владельцу ящик и менял ему адрес. Это тот же путь
 * наверх — на новый адрес уходит восстановление пароля.
 */
adminRouter.post('/admin/users/:id/mailbox', wrap(async (req, res) => {
  const { address } = mailboxSchema.parse(req.body ?? {});
  await assertMayManageUser(req.auth!.role, Number(req.params.id));
  res.json(await ensureMailbox(Number(req.params.id), address));
}));

/*
 * Завершить все сессии сотрудника (жучок №233): «Активность» показывала
 * «Незавершённые сессии: N», а закрыть их было нельзя. Сессии владельца
 * завершает только владелец; своя текущая сессия администратора остаётся.
 * Проверка прав и запись в журнал входов — в session-admin.ts.
 */
adminRouter.post('/admin/users/:id/sessions/revoke', wrap(async (req, res) => {
  const userId = z.coerce.number().int().positive().safe().parse(req.params.id);
  res.json(await revokeUserSessions(req.auth!, userId, {
    ip: clientIp(req), userAgent: req.headers['user-agent'] ?? null,
  }));
}));

// Сменить адрес уже заведённого ящика (репорт №14, #683).
adminRouter.patch('/admin/users/:id/mailbox', wrap(async (req, res) => {
  const { address } = z.object({
    address: z.string().trim().min(1, t('Адрес почтового ящика не может быть пустым')).max(254),
  }).parse(req.body ?? {});
  await assertMayManageUser(req.auth!.role, Number(req.params.id));
  res.json(await renameMailbox(Number(req.params.id), address));
}));

adminRouter.delete('/admin/users/:id', wrap(async (req, res) => {
  await assertMayManageUser(req.auth!.role, Number(req.params.id));
  res.json(await deleteUser(Number(req.params.id)));
}));

adminRouter.get('/admin/mailboxes', wrap(async (_req, res) => {
  res.json(await listMailboxes());
}));

// ---------- Заявки на регистрацию ----------
// Открытый signup закрыт: гость подаёт заявку (POST /api/auth/signup-request),
// администратор здесь одобряет её с назначением роли или отклоняет.
const signupStatusSchema = z.enum(['pending', 'approved', 'rejected', 'all']);
const approveSignupSchema = z.object({
  role: roleEnum.optional(),
  kind: kindEnum.optional(),
});
const rejectSignupSchema = z.object({ reason: z.string().max(500).optional() });

adminRouter.get('/admin/signup-requests', wrap(async (req, res) => {
  const status = signupStatusSchema.parse(req.query.status ?? 'pending');
  res.json(await listSignupRequests(status));
}));

adminRouter.post('/admin/signup-requests/:id/approve', wrap(async (req, res) => {
  const input = approveSignupSchema.parse(req.body ?? {});
  assertMayCreateWithRole(req.auth!.role, input.role);
  res.status(201).json(await approveSignupRequest(Number(req.params.id), input, req.auth!.userId, req.auth!.role));
}));

adminRouter.post('/admin/signup-requests/:id/reject', wrap(async (req, res) => {
  const { reason } = rejectSignupSchema.parse(req.body ?? {});
  res.json(await rejectSignupRequest(Number(req.params.id), reason, req.auth!.userId));
}));
