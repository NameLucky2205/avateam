// Багрепорты кнопки-жучка. Любой сотрудник отправляет репорт (скриншот +
// описание + автодиагностика браузера); он падает задачей ответственному за
// баги (по умолчанию — владелец, назначается в консоли). Консоль ведёт учёт
// решённых/нерешённых; при «Устранён» репортёру уходит уведомление
// type='bug_fixed' — фронт показывает его тостом «проверьте ещё раз».

import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sanitizeBugDiagnostics, t } from '@avateam/shared';
import { pool } from './db.js';
import { saveAccountSetting } from './account-settings-audit.js';
import { accountId } from './metamodel.js';
import { notify } from './notifications.js';
import { requireAuth, viewerOf } from './auth/middleware.js';
import { createIntakeBug, intakeBugSchema } from './bugs/intake-task.js';
import type { Viewer } from './records.js';
import type { Db } from './db.js';
import { log } from './logger.js';
import {
  listBugFiles, storeBugFile, resolveBugFile, deleteBugFile, mirrorBugScreenshotToTask, BUG_FILE_MAX_BYTES,
} from './bugs/files.js';
import { listBugComments, addBugComment } from './bugs/comments.js';
import { sendStoredFile } from './files/send-stored.js';

const lg = log('bugs');

// JSON-лимит сервера 5МБ: скриншот-JPEG в base64 должен оставлять запас на
// остальные поля. Клиент жмёт качество/масштаб, сервер отсекает превышение.
const SCREENSHOT_MAX_CHARS = 4_000_000;
const LIST_LIMIT = 300;

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

// ─── Контракт ─────────────────────────────────────────────────────────────────

export interface BugReportRow {
  id: number;
  status: 'open' | 'resolved';
  description: string;
  diagnostics: Record<string, unknown>;
  hasScreenshot: boolean;
  /** Приложено руками (сверх автоснимка) и сколько реплик в переписке. */
  fileCount: number;
  commentCount: number;
  reporterId: number;
  reporterName: string;
  assigneeId: number | null;
  assigneeName: string | null;
  resolutionComment: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

const createSchema = z.object({
  description: z.string().max(4000),
  diagnostics: z.record(z.string(), z.unknown()).default({}),
  intake: intakeBugSchema.optional(),
  screenshot: z.string().max(SCREENSHOT_MAX_CHARS).startsWith('data:image/').optional(),
});

const patchSchema = z.object({
  status: z.enum(['open', 'resolved']).optional(),
  assigneeId: z.number().int().positive().optional(),
  resolutionComment: z.string().max(2000).optional(),
});

// ─── Ответственный за баги ────────────────────────────────────────────────────

/** Кому падают новые репорты: настройка bug_assignee, иначе первый владелец. */
export async function bugAssigneeId(): Promise<number | null> {
  const acc = await accountId();
  const set = (await pool.query(
    `SELECT value->>'userId' AS uid FROM account_settings
      WHERE account_id = $1 AND key = 'bug_assignee'`,
    [acc]
  )).rows[0] as { uid: string } | undefined;
  if (set?.uid) {
    // Настройка могла пережить пользователя — проверяем, что он жив и активен.
    const alive = (await pool.query(
      `SELECT id FROM users WHERE id = $1 AND account_id = $2 AND status = 'active'`,
      [Number(set.uid), acc]
    )).rows[0] as { id: number } | undefined;
    if (alive) return Number(alive.id);
  }
  const owner = (await pool.query(
    `SELECT id FROM users
      WHERE account_id = $1 AND role = 'owner' AND status = 'active' AND type = 'user'
      ORDER BY id LIMIT 1`,
    [acc]
  )).rows[0] as { id: number } | undefined;
  return owner ? Number(owner.id) : null;
}

async function setBugAssignee(userId: number): Promise<void> {
  const acc = await accountId();
  const user = (await pool.query(
    `SELECT id FROM users WHERE id = $1 AND account_id = $2 AND status = 'active'`,
    [userId, acc]
  )).rows[0];
  if (!user) throw httpError(400, 'Пользователь не найден или деактивирован');
  await saveAccountSetting(acc, 'bug_assignee', { userId });
}

// ─── Операции ─────────────────────────────────────────────────────────────────

export interface Actor {
  userId: number;
  role: string;
}

/** Управлять консолью может owner/admin или текущий ответственный за баги. */
export async function isBugManager(actor: Actor): Promise<boolean> {
  if (actor.role === 'owner' || actor.role === 'admin') return true;
  return (await bugAssigneeId()) === actor.userId;
}

export async function assertCanManage(actor: Actor): Promise<void> {
  if (await isBugManager(actor)) return;
  throw httpError(403, 'Недостаточно прав');
}

/**
 * Видеть репорт, его вложения и переписку: разбирающие — любой, автор — свой.
 *
 * Без второй половины правила переписка была бы разговором в одну сторону:
 * разбирающий спрашивает, а спрошенный не видит ни вопроса, ни места для
 * ответа.
 */
export async function assertCanSee(actor: Actor, reportId: number): Promise<void> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT reporter_id AS "reporterId" FROM bug_reports WHERE id = $1 AND account_id = $2',
    [reportId, acc]
  )).rows[0] as { reporterId: number } | undefined;
  if (!row) throw httpError(404, 'Репорт не найден');
  if (Number(row.reporterId) === actor.userId) return;
  await assertCanManage(actor);
}

async function createBugReport(
  actor: Viewer,
  input: z.infer<typeof createSchema>
): Promise<{ id: number; taskId?: number }> {
  const acc = await accountId();
  const assignee = await bugAssigneeId();
  const diagnostics = sanitizeBugDiagnostics(input.diagnostics);
  const insertReport = async (db: Db, taskId?: number): Promise<number> => {
    const row = (await db.query<{ id: number }>(
      `INSERT INTO bug_reports (account_id, reporter_id, assignee_id, description, diagnostics, screenshot)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [acc, actor.userId, assignee, input.description.trim(), JSON.stringify({ ...diagnostics, taskId }), input.screenshot ?? null]
    )).rows[0]!;
    return Number(row.id);
  };
  // Создание задачи уже уведомляет исполнителя. Второго уведомления не требуется.
  if (input.intake) {
    const created = await createIntakeBug(actor, acc, assignee, input.description, input.intake, insertReport);
    if (input.screenshot) {
      await mirrorBugScreenshotToTask(acc, created.taskId, created.id, actor.userId, input.screenshot)
        .catch((e) => lg.warn({ err: e, reportId: created.id }, 'mirror screenshot to intake task failed'));
    }
    return created;
  }
  const row = { id: await insertReport(pool) };

  // Ответственный должен узнать сразу; сбой уведомления репорт не роняет.
  if (assignee != null && assignee !== actor.userId) {
    try {
      await notify(acc, assignee, 'bug_report', `Новый багрепорт #${row.id}: ${input.description.trim().slice(0, 120) || 'без описания'}`);
    } catch (e) {
      lg.warn({ err: e, reportId: row.id }, 'bug report notify failed (non-fatal)');
    }
  }
  lg.info({ reportId: row.id, reporterId: actor.userId }, 'bug report created');
  return { id: Number(row.id) };
}

const LIST_SELECT = `
  SELECT b.id, b.status, b.description, b.diagnostics,
         (b.screenshot IS NOT NULL) AS "hasScreenshot",
         (SELECT COUNT(*)::int FROM bug_report_files f WHERE f.report_id = b.id) AS "fileCount",
         (SELECT COUNT(*)::int FROM bug_report_comments c WHERE c.report_id = b.id) AS "commentCount",
         b.reporter_id AS "reporterId",
         trim(r.name || ' ' || r.surname) AS "reporterName",
         b.assignee_id AS "assigneeId",
         trim(coalesce(a.name || ' ' || a.surname, '')) AS "assigneeName",
         b.resolution_comment AS "resolutionComment",
         b.created_at AS "createdAt", b.resolved_at AS "resolvedAt"
    FROM bug_reports b
    JOIN users r ON r.id = b.reporter_id
    LEFT JOIN users a ON a.id = b.assignee_id`;

type RawBugRow = Omit<BugReportRow, 'createdAt' | 'resolvedAt' | 'assigneeName'> & {
  createdAt: Date; resolvedAt: Date | null; assigneeName: string;
};

function toBugRow(r: RawBugRow): BugReportRow {
  return {
    ...r,
    assigneeName: r.assigneeName || null,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
  };
}

export async function listBugReports(status: 'open' | 'resolved' | 'all'): Promise<BugReportRow[]> {
  const acc = await accountId();
  const byStatus = status === 'all' ? '' : ' AND b.status = $2';
  const params: unknown[] = status === 'all' ? [acc] : [acc, status];
  const rows = (await pool.query(
    `${LIST_SELECT} WHERE b.account_id = $1${byStatus}
      ORDER BY b.created_at DESC LIMIT ${LIST_LIMIT}`,
    params
  )).rows as RawBugRow[];
  return rows.map(toBugRow);
}

/**
 * Свои репорты — для того, кто их отправлял.
 *
 * Консоль видят только разбирающие, и человек, отправивший репорт, о его судьбе
 * узнавал одним уведомлением «устранено». Ответить на вопрос разбирающего было
 * негде: своего репорта он больше не видел вовсе.
 */
async function myBugReports(userId: number): Promise<BugReportRow[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `${LIST_SELECT} WHERE b.account_id = $1 AND b.reporter_id = $2
      ORDER BY b.created_at DESC LIMIT ${LIST_LIMIT}`,
    [acc, userId]
  )).rows as RawBugRow[];
  return rows.map(toBugRow);
}

async function getScreenshot(id: number): Promise<string> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT screenshot FROM bug_reports WHERE id = $1 AND account_id = $2',
    [id, acc]
  )).rows[0] as { screenshot: string | null } | undefined;
  if (!row) throw httpError(404, 'Репорт не найден');
  if (!row.screenshot) throw httpError(404, 'У репорта нет скриншота');
  return row.screenshot;
}

export async function patchBugReport(
  actor: Actor,
  id: number,
  patch: z.infer<typeof patchSchema>
): Promise<void> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT id, status, reporter_id AS "reporterId", description
       FROM bug_reports WHERE id = $1 AND account_id = $2`,
    [id, acc]
  )).rows[0] as { id: number; status: string; reporterId: number; description: string } | undefined;
  if (!row) throw httpError(404, 'Репорт не найден');

  if (patch.assigneeId != null) {
    const user = (await pool.query(
      `SELECT id FROM users WHERE id = $1 AND account_id = $2 AND status = 'active'`,
      [patch.assigneeId, acc]
    )).rows[0];
    if (!user) throw httpError(400, 'Назначаемый пользователь не найден');
    await pool.query('UPDATE bug_reports SET assignee_id = $2 WHERE id = $1', [id, patch.assigneeId]);
  }

  if (patch.status === 'resolved' && row.status !== 'resolved') {
    await pool.query(
      `UPDATE bug_reports
          SET status = 'resolved', resolved_by = $2, resolved_at = now(), resolution_comment = $3
        WHERE id = $1`,
      [id, actor.userId, patch.resolutionComment?.trim() || null]
    );
    // Обещание продукта: репортёр видит тост «баг устранён, проверьте ещё раз».
    const comment = patch.resolutionComment?.trim();
    const gist = row.description.trim().slice(0, 80) || `#${id}`;
    try {
      await notify(
        acc, row.reporterId, 'bug_fixed',
        `Баг устранён: «${gist}». Проверьте ещё раз.${comment ? ` Комментарий: ${comment}` : ''}`
      );
    } catch (e) {
      lg.warn({ err: e, reportId: id }, 'bug fixed notify failed (non-fatal)');
    }
  } else if (patch.status === 'open' && row.status !== 'open') {
    // Переоткрытие: «решённое» оказалось нерешённым — статус возвращается.
    await pool.query(
      `UPDATE bug_reports
          SET status = 'open', resolved_by = NULL, resolved_at = NULL, resolution_comment = NULL
        WHERE id = $1`,
      [id]
    );
  }
}

// ─── Роуты ────────────────────────────────────────────────────────────────────

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const actorOf = (req: Request): Actor => ({ userId: req.auth!.userId, role: req.auth!.role });

function positiveIntParam(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Номер репорта из адреса. Не число — это не «нет прав», а «нет такого». */
function reportIdOf(req: Request): number {
  const id = positiveIntParam(req.params.id);
  if (id === null) throw httpError(404, 'Репорт не найден');
  return id;
}

export const bugReportsRouter: express.Router = express.Router();
bugReportsRouter.use(requireAuth);

/** POST /api/bug-reports — отправить репорт (любой авторизованный). */
bugReportsRouter.post('/bug-reports', wrap(async (req, res) => {
  const input = createSchema.parse(req.body ?? {});
  res.status(201).json(await createBugReport(viewerOf(req), input));
}));

/** GET /api/bug-reports?status=open|resolved|all — консоль (owner/admin/ответственный). */
bugReportsRouter.get('/bug-reports', wrap(async (req, res) => {
  await assertCanManage(actorOf(req));
  const status = z.enum(['open', 'resolved', 'all']).parse(req.query.status ?? 'open');
  res.json(await listBugReports(status));
}));

/** GET /api/bug-reports/mine — свои репорты: их видит и тот, кто не в консоли. */
bugReportsRouter.get('/bug-reports/mine', wrap(async (req, res) => {
  res.json(await myBugReports(req.auth!.userId));
}));

/** GET /api/bug-reports/assignee — текущий ответственный за баги. */
bugReportsRouter.get('/bug-reports/assignee', wrap(async (req, res) => {
  await assertCanManage(actorOf(req));
  res.json({ userId: await bugAssigneeId() });
}));

/** PUT /api/bug-reports/assignee — передать роль ответственного. */
bugReportsRouter.put('/bug-reports/assignee', wrap(async (req, res) => {
  await assertCanManage(actorOf(req));
  const { userId } = z.object({ userId: z.number().int().positive() }).parse(req.body ?? {});
  await setBugAssignee(userId);
  res.json({ userId });
}));

/** GET /api/bug-reports/:id/screenshot — скриншот репорта картинкой. */
bugReportsRouter.get('/bug-reports/:id/screenshot', wrap(async (req, res) => {
  const id = reportIdOf(req);
  await assertCanSee(actorOf(req), id);
  const dataUrl = await getScreenshot(id);
  const m = /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(dataUrl);
  if (!m) throw httpError(500, 'Скриншот повреждён');
  res.setHeader('Content-Type', m[1]!);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.end(Buffer.from(m[2]!, 'base64'));
}));

/** PATCH /api/bug-reports/:id — статус (решён/переоткрыт) и/или назначенный. */
bugReportsRouter.patch('/bug-reports/:id', wrap(async (req, res) => {
  await assertCanManage(actorOf(req));
  const patch = patchSchema.parse(req.body ?? {});
  await patchBugReport(actorOf(req), reportIdOf(req), patch);
  res.json({ ok: true });
}));

// ─── Вложения ─────────────────────────────────────────────────────────────────

/** GET /api/bug-reports/:id/files — что приложено к репорту. */
bugReportsRouter.get('/bug-reports/:id/files', wrap(async (req, res) => {
  const id = reportIdOf(req);
  await assertCanSee(actorOf(req), id);
  res.json(await listBugFiles(id));
}));

/**
 * POST /api/bug-reports/:id/files — приложить файл (сырые байты, имя в ?name).
 *
 * По одному запросу на файл, как и у вложений записи: браузер грузит их
 * параллельно, а упавший на полпути не утаскивает за собой остальные.
 */
bugReportsRouter.post(
  '/bug-reports/:id/files',
  express.raw({ type: '*/*', limit: BUG_FILE_MAX_BYTES }),
  /*
   * Парсер обрывает слишком большое тело сам, и до кода дело не доходит: общий
   * обработчик отвечал «Тело запроса слишком велико» — человеку, который
   * приложил видео, это не говорит ни про лимит, ни что делать. Отвечаем здесь,
   * пока известен потолок именно этого маршрута.
   */
  (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if ((err as { type?: string })?.type === 'entity.too.large') {
      res.status(413).json({
        error: t(
          'Файл больше {mb} МБ — такой не примем. Сожмите снимок или приложите ссылку на файл.',
          { mb: Math.round(BUG_FILE_MAX_BYTES / 1024 / 1024) },
        ),
      });
      return;
    }
    next(err);
  },
  wrap(async (req, res) => {
    const id = reportIdOf(req);
    await assertCanSee(actorOf(req), id);
    const file = await storeBugFile(
      req.auth!.userId, id, req.body as Buffer,
      typeof req.query.name === 'string' ? req.query.name : undefined,
    );
    res.status(201).json(file);
  })
);

/**
 * GET /api/bug-reports/:id/files/:fileId — отдать вложение.
 *
 * Картинку отдаём как картинку (её показывают прямо в консоли), всё прочее —
 * потоком байтов на скачивание: показывать чужой файл нашим доменом нельзя,
 * даже если он назван «.txt».
 */
bugReportsRouter.get('/bug-reports/:id/files/:fileId', wrap(async (req, res) => {
  const id = reportIdOf(req);
  await assertCanSee(actorOf(req), id);
  const fileId = positiveIntParam(req.params.fileId);
  if (fileId === null) throw httpError(404, 'Файл не найден');
  const file = await resolveBugFile(id, fileId);
  if (!file) throw httpError(404, 'Файл не найден');
  const inlineable = file.isImage || file.isVideo;
  res.setHeader('Content-Type', inlineable ? file.mimeType : 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader(
    'Content-Disposition',
    `${inlineable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`
  );
  res.setHeader('Cache-Control', 'private, max-age=3600');
  sendStoredFile(res, file.storageKey);
}));

/**
 * DELETE /api/bug-reports/:id/files/:fileId — убрать вложение.
 *
 * Права те же, что на сам репорт: разбирающие и автор. Лишний снимок чаще
 * всего убирает тот же, кто его и приложил, а запрещать это разбирающему
 * значило бы оставлять мусор в репорте, который он ведёт.
 */
bugReportsRouter.delete('/bug-reports/:id/files/:fileId', wrap(async (req, res) => {
  const id = reportIdOf(req);
  const actor = actorOf(req);
  await assertCanSee(actor, id);
  const fileId = positiveIntParam(req.params.fileId);
  if (fileId === null) throw httpError(404, 'Файл не найден');
  const manager = await isBugManager(actor);
  if (!(await deleteBugFile(id, fileId, { actor, isBugManager: manager }))) {
    throw httpError(404, 'Файл не найден');
  }
  res.json({ ok: true });
}));

// ─── Переписка ────────────────────────────────────────────────────────────────

/** GET /api/bug-reports/:id/comments — лента разбора. */
bugReportsRouter.get('/bug-reports/:id/comments', wrap(async (req, res) => {
  const id = reportIdOf(req);
  await assertCanSee(actorOf(req), id);
  res.json(await listBugComments(id));
}));

/** POST /api/bug-reports/:id/comments — ответить в репорте. */
bugReportsRouter.post('/bug-reports/:id/comments', wrap(async (req, res) => {
  const id = reportIdOf(req);
  await assertCanSee(actorOf(req), id);
  const { text } = z.object({ text: z.string().trim().min(1).max(4000) }).parse(req.body ?? {});
  res.status(201).json(await addBugComment(req.auth!.userId, id, text));
}));
