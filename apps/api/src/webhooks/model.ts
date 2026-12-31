import { randomBytes } from 'node:crypto';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { parsePublicHttpUrl } from '../security/outbound-http.js';

// CRUD исходящих вебхуков. В отличие от MCP-ключей, secret хранится в открытом
// виде (он нужен для вычисления HMAC при доставке — см. delivery.ts). Управление —
// только owner/admin (гейт в routes.ts). Все выборки скоупятся account_id.

const SECRET_BYTES = 32; // 32 байта → 64 hex-символа
const SECRET_PREFIX = 'whsec_';
const MAX_NAME_LEN = 200;
const MAX_URL_LEN = 2048;
const MAX_EVENTS = 50;
const MAX_PATTERN_LEN = 100;

/** Публичное представление вебхука (БЕЗ секрета — его не отдаём в списках). */
export interface WebhookInfo {
  id: number;
  name: string;
  url: string;
  events: string[];
  active: boolean;
  failureCount: number;
  disabledAt: string | null;
  lastError: string | null;
  createdAt: string;
}

/** Представление при создании: один раз отдаём secret, чтобы получатель его сохранил. */
export interface CreatedWebhook extends WebhookInfo {
  secret: string;
}

export interface WebhookCreateInput {
  name: string;
  url: string;
  events: string[];
  secret?: string;
}

export interface WebhookUpdateInput {
  name?: string;
  url?: string;
  events?: string[];
  active?: boolean;
}

/** Вебхук с секретом — для доставки (delivery.ts). Не выходит за пределы бэкенда. */
export interface WebhookWithSecret {
  id: number;
  url: string;
  secret: string;
  events: string[];
}

interface WebhookRow {
  id: number;
  name: string;
  url: string;
  secret: string;
  events: unknown;
  active: boolean;
  failureCount?: number | null;
  disabledAt?: Date | string | null;
  lastError?: string | null;
  createdAt: Date;
}

const WEBHOOK_INFO_COLUMNS = `id, name, url, secret, events, active,
       failure_count AS "failureCount", disabled_at AS "disabledAt", last_error AS "lastError",
       created_at AS "createdAt"`;

/** Сгенерировать случайный секрет вебхука ('whsec_' + hex). */
function generateSecret(): string {
  return SECRET_PREFIX + randomBytes(SECRET_BYTES).toString('hex');
}

/** Привести JSONB events к строковому массиву (защита от мусора в БД). */
function toEventPatterns(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p): p is string => typeof p === 'string');
}

function toInfo(row: WebhookRow): WebhookInfo {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events: toEventPatterns(row.events),
    active: row.active,
    failureCount: Number(row.failureCount ?? 0),
    disabledAt: row.disabledAt ? new Date(row.disabledAt).toISOString() : null,
    lastError: row.lastError ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** Валидация и нормализация http(s)-URL получателя. Бросает 400 при ошибке. */
function normalizeUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw Object.assign(new Error('Нужен URL вебхука'), { status: 400 });
  if (value.length > MAX_URL_LEN) throw Object.assign(new Error('URL слишком длинный'), { status: 400 });
  try { return parsePublicHttpUrl(value).toString(); }
  catch (err) {
    throw Object.assign(new Error(err instanceof Error ? err.message : 'Некорректный URL'), { status: 400 });
  }
}

/** Нормализовать список паттернов событий: тримминг, дедуп, лимиты. */
function normalizeEvents(raw: string[]): string[] {
  const cleaned = raw
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.length <= MAX_PATTERN_LEN);
  const unique = [...new Set(cleaned)];
  if (unique.length > MAX_EVENTS) {
    throw Object.assign(new Error('Слишком много паттернов событий'), { status: 400 });
  }
  return unique;
}

function normalizeName(raw: string): string {
  const value = raw.trim().slice(0, MAX_NAME_LEN);
  if (!value) throw Object.assign(new Error('Нужно имя вебхука'), { status: 400 });
  return value;
}

/**
 * Список вебхуков аккаунта (БЕЗ секретов). viewer передаётся для единообразия с
 * другими CRUD-моделями; скоуп — по account_id (вебхуки общие для аккаунта).
 */
export async function listWebhooks(_viewer: Viewer): Promise<WebhookInfo[]> {
  const acc = await accountId();
  const rows = (
    await pool.query(
      `SELECT ${WEBHOOK_INFO_COLUMNS}
         FROM webhooks
        WHERE account_id = $1
        ORDER BY id DESC`,
      [acc]
    )
  ).rows as WebhookRow[];
  return rows.map(toInfo);
}

/**
 * Создать вебхук. Секрет генерится автоматически, если не задан явно. Возвращает
 * secret ОДИН раз (в списках он не отдаётся). created_by = текущий пользователь.
 */
export async function createWebhook(viewer: Viewer, input: WebhookCreateInput): Promise<CreatedWebhook> {
  const name = normalizeName(input.name);
  const url = normalizeUrl(input.url);
  const events = normalizeEvents(input.events ?? []);
  const secret = input.secret?.trim() || generateSecret();

  const acc = await accountId();
  const row = (
    await pool.query(
      `INSERT INTO webhooks (account_id, name, url, secret, events, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING ${WEBHOOK_INFO_COLUMNS}`,
      [acc, name, url, secret, JSON.stringify(events), viewer.userId]
    )
  ).rows[0] as WebhookRow;

  return { ...toInfo(row), secret: row.secret };
}

/**
 * Обновить вебхук (частично). Скоупится account_id — чужой не тронуть. Меняем
 * только переданные поля. Повторное включение (active: true) или смена url
 * сбрасывают авто-отключение и счётчик сбоев (#490). Возвращает обновлённое
 * представление (без секрета). Бросает 404, если вебхук не найден в аккаунте.
 */
export async function updateWebhook(_viewer: Viewer, id: number, patch: WebhookUpdateInput): Promise<WebhookInfo> {
  const acc = await accountId();

  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (patch.name !== undefined) {
    sets.push(`name = $${i++}`);
    params.push(normalizeName(patch.name));
  }
  if (patch.url !== undefined) {
    sets.push(`url = $${i++}`);
    params.push(normalizeUrl(patch.url));
  }
  if (patch.events !== undefined) {
    sets.push(`events = $${i++}::jsonb`);
    params.push(JSON.stringify(normalizeEvents(patch.events)));
  }
  if (patch.active !== undefined) {
    sets.push(`active = $${i++}`);
    params.push(patch.active);
  }
  if (patch.active === true || patch.url !== undefined) {
    sets.push('disabled_at = NULL', 'failure_count = 0', 'last_error = NULL');
  }

  if (!sets.length) {
    // Нечего менять — просто вернуть текущее состояние (или 404).
    const current = (
      await pool.query(
        `SELECT ${WEBHOOK_INFO_COLUMNS}
           FROM webhooks WHERE id = $1 AND account_id = $2`,
        [id, acc]
      )
    ).rows[0] as WebhookRow | undefined;
    if (!current) throw Object.assign(new Error('Вебхук не найден'), { status: 404 });
    return toInfo(current);
  }

  params.push(id, acc);
  const row = (
    await pool.query(
      `UPDATE webhooks SET ${sets.join(', ')}
        WHERE id = $${i++} AND account_id = $${i}
        RETURNING ${WEBHOOK_INFO_COLUMNS}`,
      params
    )
  ).rows[0] as WebhookRow | undefined;

  if (!row) throw Object.assign(new Error('Вебхук не найден'), { status: 404 });
  return toInfo(row);
}

/**
 * Удалить вебхук. Скоупится account_id — чужой удалить нельзя. Бросает 404,
 * если вебхук не найден.
 */
export async function deleteWebhook(_viewer: Viewer, id: number): Promise<void> {
  const acc = await accountId();
  const result = await pool.query(
    'DELETE FROM webhooks WHERE id = $1 AND account_id = $2',
    [id, acc]
  );
  if (!result.rowCount) throw Object.assign(new Error('Вебхук не найден'), { status: 404 });
}

/**
 * Достать вебхук с секретом по id (для тестовой доставки). Скоупится account_id.
 * Возвращает null, если не найден.
 */
export async function getWebhookSecret(_viewer: Viewer, id: number): Promise<WebhookWithSecret | null> {
  const acc = await accountId();
  const row = (
    await pool.query(
      'SELECT id, url, secret, events FROM webhooks WHERE id = $1 AND account_id = $2',
      [id, acc]
    )
  ).rows[0] as { id: number; url: string; secret: string; events: unknown } | undefined;
  if (!row) return null;
  return { id: row.id, url: row.url, secret: row.secret, events: toEventPatterns(row.events) };
}

/**
 * Совпадает ли паттерн с типом события. Поддержка:
 *   • '*'              — любое событие;
 *   • 'prefix.*'       — событие начинается с 'prefix.' (например 'record.*');
 *   • точное равенство — 'record.created' === 'record.created'.
 */
export function eventMatches(pattern: string, eventType: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1); // 'record.*' → 'record.'
    return eventType.startsWith(prefix);
  }
  return pattern === eventType;
}

/**
 * Активные вебхуки аккаунта, чьи паттерны матчат тип события. Возвращает их с
 * секретами (для доставки). Сопоставление — в SQL по account_id+active, плюс
 * исключаем авто-отключённые (disabled_at IS NULL — порог неуспехов из 0028).
 * Матчинг паттернов — в JS (гибкая логика '*', 'prefix.*', точное).
 */
export async function matchWebhooks(accId: number, eventType: string): Promise<WebhookWithSecret[]> {
  const rows = (
    await pool.query(
      `SELECT id, url, secret, events FROM webhooks
        WHERE account_id = $1 AND active = TRUE AND disabled_at IS NULL`,
      [accId]
    )
  ).rows as { id: number; url: string; secret: string; events: unknown }[];

  return rows
    .map((r): WebhookWithSecret => ({ id: r.id, url: r.url, secret: r.secret, events: toEventPatterns(r.events) }))
    .filter((w) => w.events.some((p) => eventMatches(p, eventType)));
}
