import express, { type NextFunction, type Request, type Response } from 'express';
import { isIP } from 'node:net';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { t } from '@avateam/shared';

/** Валиден ли IP или CIDR (IPv4/IPv6 + опциональный /prefix в допустимом диапазоне). */
function isValidCidr(value: string): boolean {
  const slash = value.indexOf('/');
  if (slash === -1) return isIP(value) !== 0;
  const addr = value.slice(0, slash);
  const prefix = value.slice(slash + 1);
  const fam = isIP(addr);
  if (fam === 0) return false;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  const p = Number(prefix);
  return p >= 0 && p <= (fam === 4 ? 32 : 128);
}

// Роутер управления безопасностью входа: журнал аудита и IP-allowlist.
// Оркестратор монтирует его под requireAuth + requireRole('owner','admin'),
// поэтому здесь повторно роли не проверяем (доступ уже ограничен на монтаже).
// Все выборки скоупятся account_id (изоляция аккаунтов).

export const securityRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

// Потолок выборки журнала, чтобы запрос не вытащил всю таблицу.
const MAX_AUDIT_LIMIT = 200;
const DEFAULT_AUDIT_LIMIT = 50;

interface AuditRow {
  id: number;
  login: string | null;
  ip: string | null;
  event: string;
  userAgent: string | null;
  createdAt: string;
}

interface AllowlistRow {
  id: number;
  cidr: string;
  label: string | null;
  isActive: boolean;
  createdAt: string;
}

/** Прочитать строковое непустое поле из тела запроса. */
function readString(body: unknown, field: string): string {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    if (typeof raw === 'string') return raw.trim();
  }
  return '';
}

/** Ограничить limit диапазоном [1, MAX_AUDIT_LIMIT]; нечисловое → дефолт. */
function clampLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_AUDIT_LIMIT;
  return Math.min(Math.floor(n), MAX_AUDIT_LIMIT);
}

// ─────────────────────────────────────────────────────────────────────────
// Журнал аудита входа
// ─────────────────────────────────────────────────────────────────────────

// GET /security/audit?login=&limit= — последние события аккаунта (DESC по времени).
securityRouter.get('/security/audit', wrap(async (req, res) => {
  const acc = await accountId();
  const login = typeof req.query.login === 'string' ? req.query.login.trim() : '';
  const limit = clampLimit(req.query.limit);

  // Фильтр по аккаунту ИЛИ по логину: неуспешные попытки часто без account_id,
  // поэтому при заданном login отдаём и их (видимость атак по логину аккаунта).
  const rows = (await pool.query(
    `SELECT id, login, ip, event, user_agent AS "userAgent", details, created_at AS "createdAt"
       FROM auth_audit
      WHERE (account_id = $1 OR ($2 <> '' AND login = $2))
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    [acc, login, limit]
  )).rows as AuditRow[];
  res.json(rows);
}));

// ─────────────────────────────────────────────────────────────────────────
// IP-allowlist (owner/admin — гейт на монтаже)
// ─────────────────────────────────────────────────────────────────────────

// GET /security/ip-allowlist — записи аккаунта (включая отключённые).
securityRouter.get('/security/ip-allowlist', wrap(async (_req, res) => {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, cidr, label, is_active AS "isActive", created_at AS "createdAt"
       FROM ip_allowlist WHERE account_id = $1 ORDER BY created_at DESC, id DESC`,
    [acc]
  )).rows as AllowlistRow[];
  res.json(rows);
}));

// POST /security/ip-allowlist {cidr,label} — добавить разрешённый IP/подсеть.
securityRouter.post('/security/ip-allowlist', wrap(async (req, res) => {
  const cidr = readString(req.body, 'cidr');
  if (!cidr) return res.status(400).json({ error: t('Нужен IP или подсеть (cidr)') });
  // Валидируем формат IPv4/IPv6 (+опц. /prefix): некорректная запись активна, но НЕ
  // совпадёт ни с одним IP → молча заблокирует вход всему аккаунту. Лучше отвергнуть.
  if (!isValidCidr(cidr)) return res.status(400).json({ error: t('Некорректный IP или подсеть (CIDR)') });
  const label = readString(req.body, 'label') || null;
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO ip_allowlist (account_id, cidr, label)
     VALUES ($1, $2, $3)
     RETURNING id, cidr, label, is_active AS "isActive", created_at AS "createdAt"`,
    [acc, cidr, label]
  )).rows[0] as AllowlistRow | undefined;
  if (!row) throw new Error('Не удалось добавить запись allowlist');
  res.status(201).json(row);
}));

// DELETE /security/ip-allowlist/:id — удалить запись аккаунта.
securityRouter.delete('/security/ip-allowlist/:id', wrap(async (req, res) => {
  const acc = await accountId();
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: t('Некорректный id') });
  const r = await pool.query(
    'DELETE FROM ip_allowlist WHERE id = $1 AND account_id = $2', [id, acc]
  );
  if (!r.rowCount) return res.status(404).json({ error: t('Запись не найдена') });
  res.json({ ok: true });
}));
