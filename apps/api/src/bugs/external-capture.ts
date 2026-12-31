// Внешний захват багов (#349, #465): служебные токены стендов и персональные токены расширений,
// валидация origin, приём скриншота/видео (WebM) + консоли/сети и создание задачи в «Разборе».
import { createHash, randomBytes } from 'node:crypto';
import { isIP, SocketAddress } from 'node:net';
import { z } from 'zod';
import { sanitizeBugDiagnostics, t } from '@avateam/shared';
import { pool, runWithAccount, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { notify } from '../notifications.js';
import type { Viewer } from '../records.js';
import { bugAssigneeId } from '../bug-reports.js';
import { createIntakeBug } from './intake-task.js';
import {
  BUG_FILE_MAX_BYTES,
  mirrorBugScreenshotToTask,
  sniffVideoMime,
  storeBugFile,
} from './files.js';
import { log } from '../logger.js';

const lg = log('bug-external-capture');

const TOKEN_PREFIX = 'bugcap_';
const STAND_TOKEN_PREFIX = 'bugstand_';
const SCREENSHOT_MAX_CHARS = 4_000_000;
const VIDEO_MAX_BYTES = Math.min(BUG_FILE_MAX_BYTES, 20 * 1024 * 1024);
const VIDEO_MAX_BASE64_CHARS = Math.ceil(VIDEO_MAX_BYTES / 3) * 4;
const RATE_WINDOW_MINUTES = 10;
const RATE_MAX_PER_TOKEN = 20;
const RATE_MAX_PER_IP = 60;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export function hashCaptureToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/** Адрес источника без путей, шаблонов и параметров. */
function captureOrigin(value: string): string | null {
  const raw = value.trim();
  // В Node у всех chrome-extension URL.origin равен строке «null».
  if (/^chrome-extension:\/\/[a-p]{32}\/?$/.test(raw)) return raw.replace(/\/$/, '');
  // URL сам сокращает /path/.. и допускает обратные слеши. Проверяем форму до разбора.
  if (!/^https?:\/\/[^\s/\\@?#*%,]+\/?$/i.test(raw)) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.hostname.includes('*')) return null;
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
  return url.origin;
}

export function normalizeAllowedOrigins(raw: readonly string[]): string[] {
  if (!raw.length) throw httpError(400, t('Укажите хотя бы один разрешённый origin'));
  const out = new Set<string>();
  for (const item of raw) {
    const origin = captureOrigin(item);
    if (!origin) throw httpError(400, t('Укажите HTTPS origin, localhost или точный адрес расширения Chrome без пути'));
    out.add(origin);
  }
  return [...out];
}

function configuredStandUser(userId: number): boolean {
  return String(userId) === process.env.BUG_CAPTURE_STAND_USER_ID?.trim();
}

export function isCaptureStandUser(viewer: Viewer): boolean {
  return viewer.isStaff && viewer.role === 'member' && configuredStandUser(viewer.userId);
}

function tokenMatchesOwner(viewer: Viewer, prefix: string, origins: readonly string[]): boolean {
  if (!viewer.isStaff) return false;
  if (prefix.startsWith(STAND_TOKEN_PREFIX)) {
    return isCaptureStandUser(viewer) && origins.length > 0
      && origins.every((value) => captureOrigin(value)?.startsWith('https://'));
  }
  return prefix.startsWith(TOKEN_PREFIX) && !configuredStandUser(viewer.userId);
}

export interface BugCaptureTokenItem {
  id: number;
  name: string;
  tokenPrefix: string;
  allowedOrigins: string[];
  defaultProjectId: number | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  expiresAt: string;
}

export const createCaptureTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  allowedOrigins: z.array(z.string().trim().min(1).max(256)).min(1, 'Укажите разрешённый origin').max(20),
  defaultProjectId: z.number().int().positive().nullable().optional(),
});

export const externalCaptureSchema = z.object({
  description: z.string().trim().min(1).max(4000),
  steps: z.string().trim().max(10000).optional(),
  expected: z.string().trim().max(10000).optional(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  createIntakeTask: z.boolean().default(true),
  diagnostics: z.record(z.string(), z.unknown()).default({}),
  screenshot: z.string().max(SCREENSHOT_MAX_CHARS).startsWith('data:image/').optional(),
  videoBase64: z.string().optional(), // Проверка размера и ответ 413 в decodeCaptureVideo.
  videoFilename: z.string().max(160).optional(),
});

function captureTokenItem(row: Record<string, unknown>): BugCaptureTokenItem {
  const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
  return {
    id: Number(row.id),
    name: String(row.name),
    tokenPrefix: String(row.tokenPrefix),
    allowedOrigins: Array.isArray(row.allowedOrigins) ? row.allowedOrigins.map(String) : [],
    defaultProjectId: row.defaultProjectId == null ? null : Number(row.defaultProjectId),
    lastUsedAt: row.lastUsedAt ? iso(row.lastUsedAt) : null,
    revokedAt: row.revokedAt ? iso(row.revokedAt) : null,
    createdAt: iso(row.createdAt),
    expiresAt: iso(row.expiresAt),
  };
}

export async function listCaptureTokens(viewer: Viewer): Promise<BugCaptureTokenItem[]> {
  if (!viewer.isStaff) throw httpError(403, t('Токены захвата багов доступны только сотрудникам'));
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, name, token_prefix AS "tokenPrefix", allowed_origins AS "allowedOrigins",
            default_project_id AS "defaultProjectId", last_used_at AS "lastUsedAt",
            revoked_at AS "revokedAt", created_at AS "createdAt", expires_at AS "expiresAt"
       FROM bug_capture_tokens
      WHERE account_id = $1 AND user_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
    [acc, viewer.userId],
  )).rows as Array<Record<string, unknown>>;
  return rows.map(captureTokenItem);
}

export async function createCaptureToken(
  viewer: Viewer,
  input: z.infer<typeof createCaptureTokenSchema>,
): Promise<{ token: string; item: BugCaptureTokenItem }> {
  if (!viewer.isStaff) throw httpError(403, t('Токены захвата багов доступны только сотрудникам'));
  const acc = await accountId();
  const origins = normalizeAllowedOrigins(input.allowedOrigins);
  const stand = isCaptureStandUser(viewer);
  if (!stand && configuredStandUser(viewer.userId)) {
    throw httpError(403, t('Служебной учётной записи стенда нужна роль обычного сотрудника'));
  }
  if (stand && origins.some((origin) => !origin.startsWith('https://'))) {
    throw httpError(400, t('Для стенда разрешены только HTTPS origin'));
  }
  const rawToken = `${stand ? STAND_TOKEN_PREFIX : TOKEN_PREFIX}${acc}_${randomBytes(24).toString('hex')}`;
  const tokenHash = hashCaptureToken(rawToken);
  const tokenPrefix = rawToken.slice(0, 14);

  const row = (await pool.query(
    `INSERT INTO bug_capture_tokens
       (account_id, user_id, name, token_hash, token_prefix, allowed_origins, default_project_id)
     SELECT $1, $2, $3, $4, $5, $6, $7 FROM users
      WHERE account_id = $1 AND id = $2 AND status = 'active' AND is_staff
        AND (NOT $8::boolean OR role = 'member')
     RETURNING id, name, token_prefix AS "tokenPrefix", allowed_origins AS "allowedOrigins",
               default_project_id AS "defaultProjectId", last_used_at AS "lastUsedAt",
               revoked_at AS "revokedAt", created_at AS "createdAt", expires_at AS "expiresAt"`,
    [acc, viewer.userId, input.name.trim(), tokenHash, tokenPrefix, origins, input.defaultProjectId ?? null, stand],
  )).rows[0] as Record<string, unknown> | undefined;

  if (!row) throw httpError(403, t('Нет права на выпуск токена захвата багов'));
  return { token: rawToken, item: captureTokenItem(row) };
}

export async function revokeCaptureToken(viewer: Viewer, id: number): Promise<boolean> {
  if (!viewer.isStaff) throw httpError(403, t('Токены захвата багов доступны только сотрудникам'));
  const acc = await accountId();
  const res = await pool.query(
    `UPDATE bug_capture_tokens
        SET revoked_at = now()
      WHERE id = $1 AND account_id = $2 AND user_id = $3 AND revoked_at IS NULL
      RETURNING id`,
    [id, acc, viewer.userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export interface AuthenticatedCaptureToken {
  tokenId: number;
  accountId: number;
  viewer: Viewer;
  allowedOrigins: string[];
  defaultProjectId: number | null;
}

export async function authenticateCaptureToken(rawToken: string): Promise<AuthenticatedCaptureToken | null> {
  const m = /^(?:bugcap|bugstand)_(\d+)_[a-f0-9]{48}$/.exec(rawToken);
  if (!m) return null;
  const acc = Number(m[1]);
  if (!Number.isSafeInteger(acc) || acc <= 0) return null;
  const hash = hashCaptureToken(rawToken);
  const row = await runWithAccount(acc, async () => {
    const res = await pool.query(
      `SELECT t.id AS "tokenId", t.account_id AS "accountId", t.allowed_origins AS "allowedOrigins",
              t.default_project_id AS "defaultProjectId",
              u.id AS "userId", u.role, u.is_staff AS "isStaff", u.status
         FROM bug_capture_tokens t
         JOIN users u ON u.id = t.user_id AND u.account_id = t.account_id
        WHERE t.token_hash = $1 AND t.account_id = $2 AND t.revoked_at IS NULL
          AND t.expires_at > statement_timestamp()
        LIMIT 1`,
      [hash, acc],
    );
    return res.rows[0] as Record<string, unknown> | undefined;
  });
  if (!row || row.status !== 'active' || row.isStaff !== true) return null;
  const viewer = { userId: Number(row.userId), role: row.role as Viewer['role'], isStaff: true };
  const allowedOrigins = Array.isArray(row.allowedOrigins) ? row.allowedOrigins.map(String) : [];
  if (!tokenMatchesOwner(viewer, rawToken, allowedOrigins)) return null;
  return {
    tokenId: Number(row.tokenId),
    accountId: Number(row.accountId),
    viewer,
    allowedOrigins,
    defaultProjectId: row.defaultProjectId == null ? null : Number(row.defaultProjectId),
  };
}

export function envAllowedCaptureOrigins(): string[] {
  return (process.env.BUG_CAPTURE_ALLOWED_ORIGINS ?? '')
    .split(',').map(captureOrigin).filter((value): value is string => value !== null);
}

/** Ключ со своим списком никогда не наследует дополнительные разрешения из окружения. */
export function isOriginAllowedForCapture(origin: string | undefined, tokenOrigins: readonly string[]): boolean {
  const requestOrigin = origin && captureOrigin(origin);
  if (!requestOrigin) return false;
  return tokenOrigins.length
    ? tokenOrigins.some((value) => captureOrigin(value) === requestOrigin)
    : envAllowedCaptureOrigins().includes(requestOrigin);
}

/** Только после проверки ключа и Origin, до чтения потенциально большого тела запроса. */
export async function enforceCaptureRateLimit(auth: AuthenticatedCaptureToken, ip: string | undefined): Promise<void> {
  const family = ip && isIP(ip);
  if (!ip || !family) throw httpError(503, t('Не удалось определить адрес отправителя'));
  // Один ключ для IPv4 и его IPv4-mapped IPv6 формы, включая шестнадцатеричную запись.
  const address = new SocketAddress({ family: 'ipv6', address: family === 4 ? `::ffff:${ip}` : ip }).address;
  const { accountId: acc, tokenId } = auth;
  const ipHash = createHash('sha256').update(`bug-capture:${acc}:${address}`).digest('hex');

  const admitted = await runWithAccount(acc, () => tx(async (db) => {
    // Короткая блокировка на аккаунт: обе квоты проверяются и расходуются вместе
    // на всех репликах API. Чтение тела и создание задачи выполняются вне блокировки.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`bug-capture:${acc}`]);
    await db.query(
      `DELETE FROM bug_capture_admissions
        WHERE account_id = $1 AND admitted_at <= statement_timestamp() - make_interval(mins => $2)`,
      [acc, RATE_WINDOW_MINUTES],
    );
    const res = await db.query(
      `INSERT INTO bug_capture_admissions (account_id, token_id, ip_hash)
       SELECT $1, $2, $3
         FROM bug_capture_admissions
        WHERE account_id = $1 AND (token_id = $2 OR ip_hash = $3)
       HAVING count(*) FILTER (WHERE token_id = $2) < $4
          AND count(*) FILTER (WHERE ip_hash = $3) < $5`,
      [acc, tokenId, ipHash, RATE_MAX_PER_TOKEN, RATE_MAX_PER_IP],
    );
    return res.rowCount === 1;
  }));
  if (!admitted) {
    throw httpError(429, t('Слишком много багрепортов за {v0} минут — попробуйте чуть позже', { v0: RATE_WINDOW_MINUTES }));
  }
}

export function decodeCaptureVideo(value: string): Buffer {
  const tooLarge = () => httpError(413, t('Запись экрана превышает предел {v0} МБ или пуста', { v0: VIDEO_MAX_BYTES / 1024 / 1024 }));
  if (!value || value.length > VIDEO_MAX_BASE64_CHARS + 256) throw tooLarge();
  const raw = value.replace(/^data:video\/webm(?:;codecs=[^;]{1,200})?;base64,/i, '');
  if (!raw || raw.length > VIDEO_MAX_BASE64_CHARS) throw tooLarge();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw httpError(400, t('Некорректная запись экрана в base64'));
  const video = Buffer.from(raw, 'base64');
  if (video.length === 0 || video.length > VIDEO_MAX_BYTES) throw tooLarge();
  if (!sniffVideoMime(video)) throw httpError(400, t('Неподдерживаемый формат видео: принимается только WebM'));
  return video;
}

function defaultDueDateIso(): string {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export async function ingestExternalBugCapture(
  auth: AuthenticatedCaptureToken,
  input: z.infer<typeof externalCaptureSchema>,
  origin: string | undefined,
): Promise<{ id: number; taskId?: number; taskUrl?: string }> {
  const videoBuf = input.videoBase64 === undefined ? null : decodeCaptureVideo(input.videoBase64);

  return runWithAccount(auth.accountId, async () => {
    const acc = auth.accountId;
    const assignee = await bugAssigneeId();
    const diagnostics = sanitizeBugDiagnostics({ ...input.diagnostics, source: 'external' });
    const insertReport = async (db: Db, taskId?: number): Promise<number> => {
      // Токен могли отозвать во время загрузки. Обновление в той же транзакции,
      // что и отчёт с задачей, сериализует запись с отзывом и откатывается при отказе.
      const current = (await db.query<{ allowed_origins: string[]; token_prefix: string; role: Viewer['role'] }>(
        `UPDATE bug_capture_tokens t SET last_used_at = clock_timestamp()
           FROM users u
          WHERE t.id = $1 AND t.account_id = $2 AND t.user_id = $3
            AND t.revoked_at IS NULL AND t.expires_at > clock_timestamp()
            AND u.id = t.user_id AND u.account_id = t.account_id AND u.is_staff AND u.status = 'active'
          RETURNING t.allowed_origins, t.token_prefix, u.role`,
        [auth.tokenId, acc, auth.viewer.userId],
      )).rows[0];
      if (!current || !tokenMatchesOwner({ ...auth.viewer, role: current.role }, current.token_prefix, current.allowed_origins)) {
        throw httpError(401, t('Токен захвата багов недействителен, истёк или отозван'));
      }
      if (!isOriginAllowedForCapture(origin, current.allowed_origins)) {
        throw httpError(403, t('Origin не разрешён для этого токена захвата багов'));
      }
      const row = (await db.query<{ id: number }>(
        `INSERT INTO bug_reports (account_id, reporter_id, assignee_id, description, diagnostics, screenshot)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          acc,
          auth.viewer.userId,
          assignee,
          input.description.trim(),
          JSON.stringify({ ...diagnostics, ...(taskId ? { taskId } : {}) }),
          input.screenshot ?? null,
        ],
      )).rows[0]!;
      return Number(row.id);
    };

    let result: { id: number; taskId?: number };
    if (input.createIntakeTask && assignee) {
      const steps = input.steps?.trim() || 'Снято со стенда через «Снять баг» (см. диагностику, скриншот и запись экрана).';
      const expected = input.expected?.trim() || 'Корректная работа без ошибки.';
      result = await createIntakeBug(
        auth.viewer,
        acc,
        assignee,
        input.description,
        { steps, expected, dueAt: input.dueAt ?? defaultDueDateIso() },
        insertReport,
      );
    } else {
      const id = await tx((db) => insertReport(db));
      result = { id };
      if (assignee != null && assignee !== auth.viewer.userId) {
        try {
          await notify(acc, assignee, 'bug_report', `Внешний багрепорт #${id}: ${input.description.trim().slice(0, 120)}`);
        } catch (e) {
          lg.warn({ err: e, reportId: id }, 'external bug notify failed (non-fatal)');
        }
      }
    }

    if (result.taskId && input.screenshot) {
      await mirrorBugScreenshotToTask(acc, result.taskId, result.id, auth.viewer.userId, input.screenshot)
        .catch((e) => lg.warn({ err: e, reportId: result.id }, 'mirror external screenshot failed'));
    }

    if (videoBuf) {
      const name = input.videoFilename?.trim() || `bug-${result.id}-recording.webm`;
      await storeBugFile(auth.viewer.userId, result.id, videoBuf, name.endsWith('.webm') ? name : `${name}.webm`);
    }

    return {
      ...result,
      ...(result.taskId ? { taskUrl: `#view=dev&record=${result.taskId}` } : {}),
    };
  });
}
