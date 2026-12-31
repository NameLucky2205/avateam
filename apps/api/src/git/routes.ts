// Маршруты связки с Git (GitLab #162–#166).
//
//   gitWebhookRouter — публичный приём вебхука GitLab (монтируется до requireAuth);
//   gitAdminRouter   — настройка репозиториев и журнал событий: владелец и администратор.
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireRole } from '../auth/middleware.js';
import { handleGitEvent } from './dispatch.js';
import { gitlabWebhookHandler } from './webhook.js';
import { listRepos, updateRepo } from './repos.js';
import { listEvents, processEvent, resetEvent, retryFailedEvents } from './events.js';
import { t } from '@avateam/shared';

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

export const gitWebhookRouter: express.Router = express.Router();

// Вебхук GitLab: push, merge request, pipeline, deployment. Подлинность —
// signing token (HMAC) или X-Gitlab-Token; ни одного секрета — 503. Секрет в
// адресе не принимается: он попал бы в журналы. Rate-limit /api/inbound действует.
gitWebhookRouter.post('/inbound/gitlab/webhook', wrap(gitlabWebhookHandler(handleGitEvent)));

export const gitAdminRouter: express.Router = express.Router();
const admin = requireRole('owner', 'admin');

const idParam = (req: Request): number => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Неверный номер'), { status: 400 });
  return id;
};

gitAdminRouter.get('/git/repos', admin, wrap(async (_req, res) => {
  res.json(await listRepos());
}));

const repoPatchSchema = z.object({
  baseUrl: z.string().max(200).optional(),
  projectPath: z.string().max(300).optional(),
  defaultBranch: z.string().max(250).nullable().optional(),
  title: z.string().max(200).optional(),
  isPrimary: z.boolean().optional(),
  signingSecret: z.string().max(500).nullable().optional(),
  token: z.string().max(500).nullable().optional(),
}).strict();

gitAdminRouter.patch('/git/repos/:id', admin, wrap(async (req, res) => {
  const id = idParam(req);
  res.json(await updateRepo(id, repoPatchSchema.parse(req.body)));
}));

gitAdminRouter.get('/git/events', admin, wrap(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit ?? undefined);
  res.json(await listEvents(limit, req.query.failed === '1'));
}));

// Повторить все сломанные события по порядку прихода, порциями (GitLab #403).
gitAdminRouter.post('/git/events/retry-failed', admin, wrap(async (_req, res) => {
  res.json(await retryFailedEvents(handleGitEvent));
}));

// Повторить событие: ошибка снята, попытки вернулись, обработка — сейчас.
gitAdminRouter.post('/git/events/:id/retry', admin, wrap(async (req, res) => {
  const id = idParam(req);
  if (!(await resetEvent(id))) {
    return res.status(409).json({ error: t('Событие уже обработано, сейчас обрабатывается или не найдено') });
  }
  const result = await processEvent(id, handleGitEvent);
  if (result === 'skipped') {
    return res.status(409).json({ error: t('Событие уже обработано, сейчас обрабатывается или не найдено') });
  }
  res.json({ result });
}));
