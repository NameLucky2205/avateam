import express, { type NextFunction, type Request, type Response } from 'express';
import { requireRole } from '../auth/middleware.js';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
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

/** Нормализовать адрес: trim + нижний регистр (единый ключ хранения и поиска). */
export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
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
      .map((s) => s.trim().toLowerCase())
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
      'SELECT id FROM records WHERE id=$1 AND account_id=$2',
      [targetId, acc]
    )).rows[0] as { id: number } | undefined;
    return row ? row.id : null;
  }
  const row = (await pool.query(
    `SELECT r.id FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2 AND ot.key=$3`,
    [targetId, acc, targetType]
  )).rows[0] as { id: number } | undefined;
  return row ? row.id : null;
}

// ─── Модель (account-scoped) ──────────────────────────────────────────────────

/** Все привязки текущего аккаунта (свежие сверху). */
export async function listBindings(): Promise<EmailBinding[]> {
  const acc = await accountId();
  // Название целевой записи джойним здесь, чтобы список привязок не показывал
  // голые номера и не ходил за каждой записью отдельным запросом.
  const rows = (await pool.query(
    `SELECT b.id, b.target_type AS "targetType", b.target_id AS "targetId",
            b.address, b.config, b.is_active AS "isActive",
            r.title AS "targetTitle"
       FROM email_bindings b
       LEFT JOIN records r ON r.id = b.target_id AND r.account_id = b.account_id
      WHERE b.account_id=$1
      ORDER BY b.id DESC`,
    [acc]
  )).rows as BindingDbRow[];
  return rows.map(toBinding);
}

/**
 * Создать привязку. Адрес нормализуется (trim+lower). Проверяется, что target
 * указывает на запись текущего аккаунта (иначе 404). Дубль адреса — 409.
 */
export async function createBinding(input: CreateBindingInput): Promise<EmailBinding> {
  const acc = await accountId();
  const address = normalizeAddress(input.address);
  if (!address) throw Object.assign(new Error('Нужен адрес привязки'), { status: 400 });

  const recordId = await resolveTargetRecordId(acc, input.targetType, input.targetId);
  if (recordId == null) throw Object.assign(new Error('Целевая запись не найдена'), { status: 404 });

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
export async function updateBinding(id: number, patch: UpdateBindingInput): Promise<EmailBinding> {
  const acc = await accountId();
  const current = (await pool.query(
    `SELECT ${SELECT_COLS} FROM email_bindings WHERE id=$1 AND account_id=$2`,
    [id, acc]
  )).rows[0] as BindingDbRow | undefined;
  if (!current) throw Object.assign(new Error('Привязка не найдена'), { status: 404 });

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
  const acc = await accountId();
  const normalized = normalizeAddress(address);
  if (!normalized) return null;

  const row = (await pool.query(
    `SELECT id, target_type AS "targetType", target_id AS "targetId", config
       FROM email_bindings
      WHERE account_id=$1 AND address=$2 AND is_active = TRUE
      LIMIT 1`,
    [acc, normalized]
  )).rows[0] as { id: number; targetType: string; targetId: number; config: unknown } | undefined;
  if (!row) return null;

  const config = readConfig(row.config);
  if (!senderAllowed(config, sender)) return null;

  const recordId = await resolveTargetRecordId(acc, row.targetType, row.targetId);
  if (recordId == null) return null;
  return {
    bindingId: Number(row.id),
    address: normalized,
    recordId,
    asComment: config.createCommentsFromBody === true,
    ...(config.autoReply ? { autoReply: config.autoReply } : {}),
  };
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

// Список привязок аккаунта (все авторизованные роли).
bindingsRouter.get('/email-bindings', wrap(async (_req, res) => {
  res.json(await listBindings());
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

  const binding = await createBinding({ targetType, targetId, address, config });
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

  res.json(await updateBinding(id, patch));
}));

// Удалить привязку (owner/admin).
bindingsRouter.delete('/email-bindings/:id', onlyAdmins, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: t('Неверный id') });
  const removed = await deleteBinding(id);
  if (!removed) return res.status(404).json({ error: t('Привязка не найдена') });
  res.json({ ok: true });
}));
