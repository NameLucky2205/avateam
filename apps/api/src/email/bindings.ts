import express, { type NextFunction, type Request, type Response } from 'express';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { recordReadScopeSql, recordVisibleTo, type Viewer } from '../records.js';
import { withRecordActor } from '../records/scope.js';
import { t } from '@avateam/shared';

/**
 * Email-привязки (§8.6/§6.23): произвольный входящий адрес → объект системы.
 *
 * Кроме встроенного виртуального адреса записи `{typeKey}-{id}@INBOX_DOMAIN`
 * (см. record-inbox.ts), аккаунт заводит любой собственный адрес и привязывает
 * его к конкретной записи. Письмо на такой адрес уходит в ленту привязанной
 * записи. Резолвинг адреса в recordId — `resolveBinding`.
 *
 * Всё скоупится account_id (изоляция аккаунтов). Адрес нормализуется
 * (trim + lower) и при вставке, и при поиске — так UNIQUE(account_id, address)
 * фактически даёт регистронезависимую уникальность.
 *
 * Чтение привязок доступно всем авторизованным; изменения — только owner/admin
 * (requireRole на конкретных роутах).
 */

// ─── Константы ────────────────────────────────────────────────────────────────

/** Спец-значение target_type: привязка к произвольной записи без проверки типа. */
const TARGET_RECORD = 'record';

// ─── Контракт (camelCase в JSON; совпадает с фронтом) ─────────────────────────

/** Авто-ответ отправителю: текст пишет администратор, шаблона «от системы» нет. */
export interface AutoReplyConfig {
  /** Тема ответа; пусто — «Re: <тема входящего>». */
  subject?: string;
  /** Текст ответа. Пустой текст = авто-ответ выключен. */
  text: string;
}

/** Поведение приёма для привязки. Все поля опциональны (дефолты на стороне приёма). */
export interface BindingConfig {
  /** Класть тело письма комментарием, а не письмом в ленте записи. */
  createCommentsFromBody?: boolean;
  /**
   * Белый список отправителей (нижний регистр); пусто — принимать от всех.
   * Проверяется в resolveBinding: письмо от постороннего просто не попадает
   * на эту привязку.
   */
  allowedSenders?: string[];
  /**
   * Авто-ответ отправителю. Уходит с адреса самой привязки, поэтому включить
   * его можно только там, где такой почтовый ящик заведён (проверяется при
   * сохранении). Отвечаем однократно — см. окно тишины в record-inbox.
   */
  autoReply?: AutoReplyConfig;
}

/** Привязка адреса к объекту (в ответах API). */
export interface EmailBinding {
  id: number;
  targetType: string;
  targetId: number;
  /** Название целевой записи — чтобы список не показывал голые номера. */
  targetTitle?: string | null;
  address: string;
  config: BindingConfig;
  isActive: boolean;
}

/** Что можно поменять у существующей привязки. */
export interface UpdateBindingInput {
  address?: string;
  targetType?: string;
  targetId?: number;
  config?: BindingConfig;
  isActive?: boolean;
}

/** Параметры создания привязки. */
export interface CreateBindingInput {
  targetType: string;
  targetId: number;
  address: string;
  config?: BindingConfig;
}

// ─── Нормализация и валидация ─────────────────────────────────────────────────

/**
 * Нормализовать адрес: извлечь чистый адрес из RFC 5322 вида `Name <user@host>`
 * или `<user@host>`, затем trim + нижний регистр (единый ключ хранения и поиска).
 */
export function normalizeAddress(address: string): string {
  const trimmed = address.trim();
  const open = trimmed.lastIndexOf('<');
  const close = open >= 0 ? trimmed.indexOf('>', open + 1) : -1;
  const bare = open >= 0 && close > open ? trimmed.slice(open + 1, close) : trimmed;
  return bare.trim().toLowerCase();
}

/** config привязки из JSONB БД: только известные поля, безопасное сужение unknown. */
function readConfig(raw: unknown): BindingConfig {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const config: BindingConfig = {};
  if (typeof obj.createCommentsFromBody === 'boolean') config.createCommentsFromBody = obj.createCommentsFromBody;
  const autoReply = readAutoReply(obj.autoReply);
  if (autoReply) config.autoReply = autoReply;
  if (Array.isArray(obj.allowedSenders)) {
    config.allowedSenders = obj.allowedSenders
      .filter((s): s is string => typeof s === 'string')
      .map((s) => normalizeAddress(s))
      .filter((s) => s.length > 0);
  }
  return config;
}

/** Максимум текста авто-ответа: письмо, а не рассылка. */
const AUTO_REPLY_MAX = 4000;
const AUTO_REPLY_SUBJECT_MAX = 300;

/**
 * Авто-ответ из config. Пустой текст — это выключенный авто-ответ, а не
 * «ответить пустым письмом»: возвращаем undefined.
 */
function readAutoReply(raw: unknown): AutoReplyConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, AUTO_REPLY_MAX) : '';
  if (!text) return undefined;
  const subject = typeof obj.subject === 'string'
    ? obj.subject.trim().slice(0, AUTO_REPLY_SUBJECT_MAX)
    : '';
  return subject ? { subject, text } : { text };
}

/** Строка БД → DTO привязки. */
interface BindingDbRow {
  id: number;
  targetType: string;
  targetId: number;
  targetTitle?: string | null;
  address: string;
  config: unknown;
  isActive: boolean;
}

function toBinding(row: BindingDbRow): EmailBinding {
  return {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    targetTitle: row.targetTitle ?? null,
    address: row.address,
    config: readConfig(row.config),
    isActive: row.isActive,
  };
}

const SELECT_COLS = `id, target_type AS "targetType", target_id AS "targetId",
                     address, config, is_active AS "isActive"`;

// ─── Принадлежность записи аккаунту ───────────────────────────────────────────

/**
 * Проверить, что target указывает на существующую запись текущего аккаунта.
 * targetType='record' — сверяем только records.account_id; иначе ещё и тип
 * (object_types.key = targetType). Возвращает recordId или null.
 */
async function resolveTargetRecordId(
  acc: number,
  targetType: string,
  targetId: number
): Promise<number | null> {
  if (targetType === TARGET_RECORD) {
    const row = (await pool.query(
      'SELECT id FROM records WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL',
      [targetId, acc]
    )).rows[0] as { id: number } | undefined;
    return row ? row.id : null;
  }
  const row = (await pool.query(
    `SELECT r.id FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND ot.key=$3`,
    [targetId, acc, targetType]
  )).rows[0] as { id: number } | undefined;
  return row ? row.id : null;
}

// ─── Модель (account-scoped) ──────────────────────────────────────────────────

/**
 * Привязки текущего аккаунта (свежие сверху).
 *
 * При переданном viewer отдаются только привязки к неудалённым записям, на чтение
 * которых у зрителя есть права (`recordReadScopeSql` + `r.deleted_at IS NULL`),
 * чтобы GET /api/email-bindings не раскрывал названия и настройки привязок
 * недоступных или удалённых записей (#637).
 */
export async function listBindings(viewer?: Viewer): Promise<EmailBinding[]> {
  if (viewer && viewer.isStaff === false) {
    throw Object.assign(new Error(t('Доступно сотрудникам')), { status: 403 });
  }
  const run = async (): Promise<EmailBinding[]> => {
    const acc = await accountId();
    const params: unknown[] = [acc];
    const scope = viewer ? recordReadScopeSql(viewer, params) : '';
    // Название целевой записи джойним здесь, чтобы список привязок не показывал
    // голые номера и не ходил за каждой записью отдельным запросом.
    const rows = (await pool.query(
      `SELECT b.id, b.target_type AS "targetType", b.target_id AS "targetId",
              b.address, b.config, b.is_active AS "isActive",
              r.title AS "targetTitle"
         FROM email_bindings b
         JOIN records r ON r.id = b.target_id AND r.account_id = b.account_id
                       AND r.deleted_at IS NULL
        WHERE b.account_id=$1 ${scope}
        ORDER BY b.id DESC`,
      params
    )).rows as BindingDbRow[];
    return rows.map(toBinding);
  };
  return viewer ? withRecordActor(viewer.userId, run) : run();
}

/**
 * Создать привязку. Адрес нормализуется (trim+lower). Проверяется, что target
 * указывает на запись текущего аккаунта (иначе 404). Дубль адреса — 409.
 */
export async function createBinding(input: CreateBindingInput, viewer?: Viewer): Promise<EmailBinding> {
  const acc = await accountId();
  const address = normalizeAddress(input.address);
  if (!address) throw Object.assign(new Error('Нужен адрес привязки'), { status: 400 });

  const recordId = await resolveTargetRecordId(acc, input.targetType, input.targetId);
  if (recordId == null) throw Object.assign(new Error('Целевая запись не найдена'), { status: 404 });
  if (viewer && !(await withRecordActor(viewer.userId, () => recordVisibleTo(recordId, viewer)))) {
    throw Object.assign(new Error('Целевая запись не найдена'), { status: 404 });
  }

  const exists = (await pool.query(
    'SELECT 1 FROM email_bindings WHERE account_id=$1 AND address=$2',
    [acc, address]
  )).rowCount;
  if (exists) throw Object.assign(new Error('Адрес уже привязан'), { status: 409 });

  const config = input.config ?? {};
  const row = (await pool.query(
    `INSERT INTO email_bindings (account_id, target_type, target_id, address, config)
     VALUES ($1,$2,$3,$4,$5::jsonb)
     RETURNING ${SELECT_COLS}`,
    [acc, input.targetType, input.targetId, address, JSON.stringify(config)]
  )).rows[0] as BindingDbRow | undefined;
  if (!row) throw Object.assign(new Error('Не удалось создать привязку'), { status: 500 });
  return toBinding(row);
}

/**
 * Изменить привязку. Меняются только переданные поля; config заменяется
 * целиком — частичное слияние настроек приёма запутало бы: непонятно, снял
 * человек галочку или просто не прислал её.
 */
export async function updateBinding(id: number, patch: UpdateBindingInput, viewer?: Viewer): Promise<EmailBinding> {
  const acc = await accountId();
  const current = (await pool.query(
    `SELECT ${SELECT_COLS} FROM email_bindings WHERE id=$1 AND account_id=$2`,
    [id, acc]
  )).rows[0] as BindingDbRow | undefined;
  if (!current) throw Object.assign(new Error('Привязка не найдена'), { status: 404 });
  if (viewer && !(await withRecordActor(viewer.userId, () => recordVisibleTo(Number(current.targetId), viewer)))) {
    throw Object.assign(new Error('Привязка не найдена'), { status: 404 });
  }

  const sets: string[] = [];
  const vals: unknown[] = [];
  const push = (col: string, value: unknown): void => {
    vals.push(value);
    sets.push(`${col}=$${vals.length}`);
  };

  if (patch.address !== undefined) {
    const address = normalizeAddress(patch.address);
    if (!address) throw Object.assign(new Error('Нужен адрес привязки'), { status: 400 });
    if (address !== current.address) {
      const busy = (await pool.query(
        'SELECT 1 FROM email_bindings WHERE account_id=$1 AND address=$2 AND id<>$3',
        [acc, address, id]
      )).rowCount;
      if (busy) throw Object.assign(new Error('Адрес уже привязан'), { status: 409 });
    }
    push('address', address);
  }

  if (patch.targetId !== undefined || patch.targetType !== undefined) {
    const targetType = patch.targetType ?? current.targetType;
    const targetId = patch.targetId ?? current.targetId;
    const recordId = await resolveTargetRecordId(acc, targetType, targetId);
    if (recordId == null) throw Object.assign(new Error('Целевая запись не найдена'), { status: 404 });
    if (viewer && !(await withRecordActor(viewer.userId, () => recordVisibleTo(recordId, viewer)))) {
      throw Object.assign(new Error('Целевая запись не найдена'), { status: 404 });
    }
    push('target_type', targetType);
    push('target_id', targetId);
  }

  if (patch.config !== undefined) push('config', JSON.stringify(patch.config));
  if (patch.isActive !== undefined) push('is_active', patch.isActive);
  if (sets.length === 0) return toBinding(current);

  vals.push(id, acc);
  const row = (await pool.query(
    `UPDATE email_bindings SET ${sets.join(', ')}
      WHERE id=$${vals.length - 1} AND account_id=$${vals.length}
      RETURNING ${SELECT_COLS}`,
    vals
  )).rows[0] as BindingDbRow | undefined;
  if (!row) throw Object.assign(new Error('Привязка не найдена'), { status: 404 });
  return toBinding(row);
}

/** Адрес существующей привязки — для проверок, которым не нужна вся строка. */
async function bindingAddress(id: number): Promise<string | null> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT address FROM email_bindings WHERE id=$1 AND account_id=$2',
    [id, acc]
  )).rows[0] as { address: string } | undefined;
  return row ? row.address : null;
}

/** Удалить привязку текущего аккаунта. Возвращает true, если удалено. */
export async function deleteBinding(id: number): Promise<boolean> {
  const acc = await accountId();
  const result = await pool.query(
    'DELETE FROM email_bindings WHERE id=$1 AND account_id=$2',
    [id, acc]
  );
  return (result.rowCount ?? 0) > 0;
}

/** Что делать с письмом, попавшим на привязку. */
export interface ResolvedBinding {
  /** Сама привязка — нужна для окна тишины авто-ответа. */
  bindingId: number;
  /** Адрес привязки: с него уходит авто-ответ. */
  address: string;
  recordId: number;
  /** Класть тело комментарием, а не письмом в ленте (config привязки). */
  asComment: boolean;
  /** Авто-ответ отправителю, если настроен. */
  autoReply?: AutoReplyConfig;
}

/** Результат проверки email-привязки: найдена, отклонена белым списком или не привязана (#638). */
export type BindingResolution =
  | { status: 'matched'; binding: ResolvedBinding }
  | { status: 'rejected'; bindingId: number; address: string }
  | { status: 'none' };

/**
 * Проверить email-привязку с различением отсутствия привязки и отказа по белому
 * списку (allowedSenders). Это позволяет вызывающему не откатываться к fallback
 * по тегу [#N] в теме, если адрес защищён активной привязкой (#638).
 */
export async function resolveBindingDecision(
  address: string, sender?: string
): Promise<BindingResolution> {
  const acc = await accountId();
  const normalized = normalizeAddress(address);
  if (!normalized) return { status: 'none' };

  const row = (await pool.query(
    `SELECT id, target_type AS "targetType", target_id AS "targetId", config
       FROM email_bindings
      WHERE account_id=$1 AND address=$2 AND is_active = TRUE
      LIMIT 1`,
    [acc, normalized]
  )).rows[0] as { id: number; targetType: string; targetId: number; config: unknown } | undefined;
  if (!row) return { status: 'none' };

  const config = readConfig(row.config);
  const recordId = await resolveTargetRecordId(acc, row.targetType, row.targetId);
  if (recordId == null) return { status: 'none' };

  if (!senderAllowed(config, sender)) {
    return { status: 'rejected', bindingId: Number(row.id), address: normalized };
  }

  return {
    status: 'matched',
    binding: {
      bindingId: Number(row.id),
      address: normalized,
      recordId,
      asComment: config.createCommentsFromBody === true,
      ...(config.autoReply ? { autoReply: config.autoReply } : {}),
    },
  };
}

/**
 * Резолвинг входящего адреса в recordId через активную привязку.
 * Адрес нормализуется (trim+lower). Сверяется принадлежность целевой записи
 * текущему аккаунту (через resolveTargetRecordId). Иначе null.
 *
 * `sender` — адрес отправителя письма. Он обязателен для белого списка
 * (allowedSenders): без него список молча не работал бы, а именно ради него
 * его и заводят — пускать на адрес записи только своих.
 */
export async function resolveBinding(
  address: string, sender?: string
): Promise<ResolvedBinding | null> {
  const decision = await resolveBindingDecision(address, sender);
  return decision.status === 'matched' ? decision.binding : null;
}

/**
 * Ящик, с которого уходит авто-ответ привязки: тот, чей адрес совпадает с
 * адресом привязки. Другого адреса у ответа быть не может — письмо пришло
 * именно на этот, и отвечать с чужого значит сбивать переписку.
 */
export async function mailboxIdForAddress(address: string): Promise<number | null> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT id FROM email_mailboxes WHERE account_id=$1 AND lower(email_address)=$2 LIMIT 1',
    [acc, normalizeAddress(address)]
  )).rows[0] as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/**
 * Проверить, разрешён ли отправитель активными привязками записи с непустым
 * белым списком `allowedSenders` (#638). Если у записи нет активных привязок с
 * белым списком — возвращает true; если есть — true только если отправитель
 * допущен хотя бы одной из них.
 */
export async function isRecordBindingSenderAllowed(
  recordId: number,
  sender?: string,
): Promise<boolean> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT config
       FROM email_bindings
      WHERE account_id=$1 AND target_id=$2 AND is_active = TRUE`,
    [acc, recordId],
  )).rows as Array<{ config: unknown }>;
  const restricted = rows
    .map((r) => readConfig(r.config))
    .filter((cfg) => (cfg.allowedSenders?.length ?? 0) > 0);
  if (restricted.length === 0) return true;
  return restricted.some((cfg) => senderAllowed(cfg, sender));
}

/**
 * Пропускает ли привязка это письмо. Пустой список — принимаем от всех.
 * Письмо без отправителя при непустом списке отвергаем: «неизвестно кто» —
 * это не «свой».
 */
function senderAllowed(config: BindingConfig, sender?: string): boolean {
  const allowed = config.allowedSenders ?? [];
  if (allowed.length === 0) return true;
  const from = normalizeAddress(sender ?? '');
  return from.length > 0 && allowed.includes(from);
}

// ─── Чтение тела запроса ──────────────────────────────────────────────────────

/** Прочитать непустую строку из поля тела запроса. */
function readString(body: unknown, field: string): string {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    if (typeof raw === 'string') return raw.trim();
  }
  return '';
}

/** Прочитать положительное целое из поля тела запроса (или null). */
function readPositiveInt(body: unknown, field: string): number | null {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isInteger(num) && num > 0) return num;
  }
  return null;
}

/** Прочитать опциональный config из тела запроса (через тот же сужающий парсер). */
function readBodyConfig(body: unknown): BindingConfig {
  if (body && typeof body === 'object') {
    return readConfig((body as Record<string, unknown>).config);
  }
  return {};
}

// ─── Роутер ───────────────────────────────────────────────────────────────────

export const bindingsRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const onlyAdmins = requireRole('owner', 'admin');

// Список привязок аккаунта: только привязки к видимым viewer записям (#637).
bindingsRouter.get('/email-bindings', wrap(async (req, res) => {
  res.json(await listBindings(viewerOf(req)));
}));

// Создать привязку (owner/admin).
bindingsRouter.post('/email-bindings', onlyAdmins, wrap(async (req, res) => {
  const targetType = readString(req.body, 'targetType');
  const targetId = readPositiveInt(req.body, 'targetId');
  const address = readString(req.body, 'address');
  if (!targetType) return res.status(400).json({ error: t('Нужен тип цели') });
  if (targetId == null) return res.status(400).json({ error: t('Нужен id цели') });
  if (!address) return res.status(400).json({ error: t('Нужен адрес') });

  const config = readBodyConfig(req.body);
  // Авто-ответ уходит с адреса самой привязки. Если такого ящика нет, отвечать
  // не с чего — принять настройку значило бы пообещать письмо, которого не будет.
  if (config.autoReply && (await mailboxIdForAddress(address)) == null) {
    return res.status(400).json({
      error: t('Авто-ответ уходит с адреса привязки, а ящика «{v0}» нет — заведите его или отключите авто-ответ', { v0: address }),
    });
  }

  const binding = await createBinding({ targetType, targetId, address, config }, viewerOf(req));
  res.status(201).json(binding);
}));

// Изменить привязку (owner/admin): адрес, цель, настройки приёма, активность.
bindingsRouter.patch('/email-bindings/:id', onlyAdmins, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: t('Неверный id') });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: UpdateBindingInput = {};
  const address = readString(body, 'address');
  if (address) patch.address = address;
  const targetType = readString(body, 'targetType');
  if (targetType) patch.targetType = targetType;
  const targetId = readPositiveInt(body, 'targetId');
  if (targetId != null) patch.targetId = targetId;
  if (body.config !== undefined) patch.config = readConfig(body.config);
  if (typeof body.isActive === 'boolean') patch.isActive = body.isActive;

  // Та же проверка, что и при создании: авто-ответ уходит с адреса привязки,
  // и включать его для адреса без ящика — обещать письмо, которого не будет.
  if (patch.config?.autoReply) {
    const target = patch.address ?? (await bindingAddress(id));
    if (target == null) return res.status(404).json({ error: t('Привязка не найдена') });
    if ((await mailboxIdForAddress(target)) == null) {
      return res.status(400).json({
        error: t('Авто-ответ уходит с адреса привязки, а ящика «{v0}» нет — заведите его или отключите авто-ответ', { v0: target }),
      });
    }
  }

  res.json(await updateBinding(id, patch, viewerOf(req)));
}));

// Удалить привязку (owner/admin).
bindingsRouter.delete('/email-bindings/:id', onlyAdmins, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: t('Неверный id') });
  const removed = await deleteBinding(id);
  if (!removed) return res.status(404).json({ error: t('Привязка не найдена') });
  res.json({ ok: true });
}));
