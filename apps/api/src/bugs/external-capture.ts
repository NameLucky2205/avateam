// Внешний захват багов (#349): персональные токены для внешних веб-стендов и расширения браузера,
// валидация origin, приём скриншота/видео (WebM) + консоли/сети и создание задачи в «Разборе».
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { sanitizeBugDiagnostics, t } from '@avateam/shared';
import { pool, runWithAccount, type Db } from '../db.js';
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
const SCREENSHOT_MAX_CHARS = 4_000_000;
const VIDEO_MAX_BASE64_CHARS = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 256;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_PER_WINDOW = 20;

const rateBuckets = new Map<number, number[]>();

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

export function hashCaptureToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/** Валидирует список origin для CORS внешнего захвата (без wildcard `*`, путей и query). */
export function normalizeAllowedOrigins(raw: readonly string[]): string[] {
  const out = new Set<string>();
  for (const item of raw) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    let parsed: URL;
    try { parsed = new URL(trimmed); } catch {
      throw httpError(400, t('Некорректный origin: {v0}', { v0: trimmed.slice(0, 80) }));
    }
    if (!['http:', 'https:', 'chrome-extension:'].includes(parsed.protocol)) {
      throw httpError(400, t('Недопустимый протокол origin: {v0}', { v0: parsed.protocol }));
    }
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
      throw httpError(400, t('Origin не должен содержать путь: {v0}', { v0: trimmed.slice(0, 80) }));
    }
    if (parsed.search || parsed.hash || parsed.username || parsed.password) {
      throw httpError(400, `Origin не должен содержать параметры или учётные данные`);
    }
    out.add(parsed.origin);
  }
  return [...out];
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
}

export const createCaptureTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  allowedOrigins: z.array(z.string().max(256)).max(20).default([]),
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
  videoBase64: z.string().max(VIDEO_MAX_BASE64_CHARS).optional(),
  videoFilename: z.string().max(160).optional(),
});

export async function listCaptureTokens(viewer: Viewer): Promise<BugCaptureTokenItem[]> {
  if (!viewer.isStaff) throw httpError(403, 'Токены захвата багов доступны только сотрудникам');
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, name, token_prefix AS "tokenPrefix", allowed_origins AS "allowedOrigins",
            default_project_id AS "defaultProjectId", last_used_at AS "lastUsedAt",
            revoked_at AS "revokedAt", created_at AS "createdAt"
       FROM bug_capture_tokens
      WHERE account_id = $1 AND user_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
    [acc, viewer.userId],
  )).rows as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    tokenPrefix: String(r.tokenPrefix),
    allowedOrigins: Array.isArray(r.allowedOrigins) ? r.allowedOrigins.map(String) : [],
    defaultProjectId: r.defaultProjectId == null ? null : Number(r.defaultProjectId),
    lastUsedAt: r.lastUsedAt ? new Date(String(r.lastUsedAt)).toISOString() : null,
    revokedAt: r.revokedAt ? new Date(String(r.revokedAt)).toISOString() : null,
    createdAt: new Date(String(r.createdAt)).toISOString(),
  }));
}

export async function createCaptureToken(
  viewer: Viewer,
  input: z.infer<typeof createCaptureTokenSchema>,
): Promise<{ token: string; item: BugCaptureTokenItem }> {
  if (!viewer.isStaff) throw httpError(403, 'Токены захвата багов доступны только сотрудникам');
  const acc = await accountId();
  const origins = normalizeAllowedOrigins(input.allowedOrigins);
  const rawToken = `${TOKEN_PREFIX}${acc}_${randomBytes(24).toString('hex')}`;
  const tokenHash = hashCaptureToken(rawToken);
  const tokenPrefix = rawToken.slice(0, 14);

  const row = (await pool.query(
    `INSERT INTO bug_capture_tokens
       (account_id, user_id, name, token_hash, token_prefix, allowed_origins, default_project_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, name, token_prefix AS "tokenPrefix", allowed_origins AS "allowedOrigins",
               default_project_id AS "defaultProjectId", last_used_at AS "lastUsedAt",
               revoked_at AS "revokedAt", created_at AS "createdAt"`,
    [acc, viewer.userId, input.name.trim(), tokenHash, tokenPrefix, origins, input.defaultProjectId ?? null],
  )).rows[0] as Record<string, unknown>;

  return {
    token: rawToken,
    item: {
      id: Number(row.id),
      name: String(row.name),
      tokenPrefix: String(row.tokenPrefix),
      allowedOrigins: Array.isArray(row.allowedOrigins) ? row.allowedOrigins.map(String) : [],
      defaultProjectId: row.defaultProjectId == null ? null : Number(row.defaultProjectId),
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(String(row.createdAt)).toISOString(),
    },
  };
}

export async function revokeCaptureToken(viewer: Viewer, id: number): Promise<boolean> {
  if (!viewer.isStaff) throw httpError(403, 'Токены захвата багов доступны только сотрудникам');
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
  const m = /^bugcap_(\d+)_[a-f0-9]{48}$/.exec(rawToken);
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
        LIMIT 1`,
      [hash, acc],
    );
    return res.rows[0] as Record<string, unknown> | undefined;
  });
  if (!row || row.status !== 'active' || row.isStaff !== true) return null;
  return {
    tokenId: Number(row.tokenId),
    accountId: Number(row.accountId),
    viewer: {
      userId: Number(row.userId),
      role: row.role as Viewer['role'],
      isStaff: true,
    },
    allowedOrigins: Array.isArray(row.allowedOrigins) ? row.allowedOrigins.map(String) : [],
    defaultProjectId: row.defaultProjectId == null ? null : Number(row.defaultProjectId),
  };
}

export function envAllowedCaptureOrigins(): string[] {
  const raw = (process.env.BUG_CAPTURE_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const origins: string[] = [];
  for (const item of raw) {
    try { origins.push(new URL(item).origin); } catch { /* ignore invalid env entry */ }
  }
  return origins;
}

/** Разрешает origin только из списка токена или BUG_CAPTURE_ALLOWED_ORIGINS (или chrome-extension:// если добавлен или нет ограничений на web-origins). */
export function isOriginAllowedForCapture(origin: string | undefined, tokenOrigins: readonly string[]): boolean {
  if (!origin) return true;
  let parsed: URL;
  try { parsed = new URL(origin); } catch { return false; }
  const allowed = new Set([...tokenOrigins, ...envAllowedCaptureOrigins()]);
  if (allowed.has(parsed.origin)) return true;
  if (parsed.protocol === 'chrome-extension:' && tokenOrigins.length === 0) return true;
  return false;
}

function checkRateLimit(tokenId: number): void {
  const now = Date.now();
  const prev = (rateBuckets.get(tokenId) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (prev.length >= RATE_MAX_PER_WINDOW) {
    throw httpError(429, 'Слишком много багрепортов за 10 минут — попробуйте чуть позже');
  }
  prev.push(now);
  rateBuckets.set(tokenId, prev);
}

export function resetExternalCaptureRateLimits(): void {
  rateBuckets.clear();
}

function defaultDueDateIso(): string {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export async function ingestExternalBugCapture(
  auth: AuthenticatedCaptureToken,
  input: z.infer<typeof externalCaptureSchema>,
): Promise<{ id: number; taskId?: number; taskUrl?: string }> {
  checkRateLimit(auth.tokenId);

  let videoBuf: Buffer | null = null;
  if (input.videoBase64) {
    const rawB64 = input.videoBase64.replace(/^data:video\/webm(?:;codecs=[^;]+)?;base64,/i, '');
    videoBuf = Buffer.from(rawB64, 'base64');
    if (videoBuf.length === 0 || videoBuf.length > BUG_FILE_MAX_BYTES) {
      throw httpError(413, 'Запись экрана превышает предел 25 МБ или пуста');
    }
    if (!sniffVideoMime(videoBuf)) {
      throw httpError(400, 'Неподдерживаемый формат видео: принимается только WebM');
    }
  }

  return runWithAccount(auth.accountId, async () => {
    const acc = auth.accountId;
    const assignee = await bugAssigneeId();
    const diagnostics = sanitizeBugDiagnostics({ ...input.diagnostics, source: 'external' });
    const insertReport = async (db: Db, taskId?: number): Promise<number> => {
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
      const id = await insertReport(pool);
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

    await pool.query(
      `UPDATE bug_capture_tokens SET last_used_at = now() WHERE id = $1 AND account_id = $2`,
      [auth.tokenId, acc],
    );

    return {
      ...result,
      ...(result.taskId ? { taskUrl: `#view=dev&record=${result.taskId}` } : {}),
    };
  });
}
