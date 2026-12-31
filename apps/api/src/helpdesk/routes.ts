/**
 * HTTP-поверхность очереди обращений: «Взять в работу» и настройка
 * распределения. Монтируется под /api после requireAuth и после защиты
 * наблюдателя записи (app.use('/api/records/:id') в server.ts).
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { recordTypeKey } from '../channels/bots/reply.js';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { recordVisibleTo } from '../records.js';
import { linesOverview } from './lines.js';
import { helpdeskStats } from './stats.js';
import { getSlaSettings, getTicketSlaStatuses, saveSlaSettings } from './sla.js';
import { listSupportMailboxes, setSupportMailbox } from './mailboxes.js';
import { takeTicket } from './queue.js';
import { markTicketSpam } from './spam.js';
import {
  escalateTicketToDev,
  escalateToDevSchema,
  supportLineSchema,
  transferSupportLine,
} from './escalate-dev.js';
import { getRecordDevStatus } from './dev-feedback.js';
import { assertMayHandleTicket } from './rights.js';
import { getDistribution, getReplyTemplates, saveDistribution, saveReplyTemplates } from './settings.js';
import { getRoutingSettings, saveRoutingSettings } from './routing.js';
import { helpdeskReplyTemplatesSchema } from '../security/bounded-array.js';
import { t } from '@avateam/shared';

export const helpdeskRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };
const admin = requireRole('owner', 'admin');

const idOf = (req: Request): number => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error('Некорректный номер'), { status: 400 });
  return id;
};

/**
 * Взять обращение может сотрудник, который его видит и вправе править этот тип
 * записей. Отдельно от правила «править вправе автор и исполнитель»: обращение
 * в очереди ничьё, и взять его должен суметь любой оператор линии.
 */
helpdeskRouter.post('/records/:id/take', wrap(async (req, res) => {
  const id = idOf(req);
  const viewer = viewerOf(req);
  if (!viewer.isStaff) return res.status(403).json({ error: t('Брать обращения в работу могут только сотрудники') });
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Обращение не найдено') });
  const typeKey = await recordTypeKey(id);
  if (!typeKey || !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: взять обращение может тот, кто вправе его править') });
  }
  return res.json(await takeTicket(id, { userId: viewer.userId, role: req.auth!.role }));
}));

/**
 * «Спам»: закрыть обращение и больше не заводить обращений от отправителя
 * (spam.ts). Право — как у смены статуса: сотрудник, видит запись, правит тип,
 * и обращение не ведёт другой (rights.ts).
 */
helpdeskRouter.post('/records/:id/spam', wrap(async (req, res) => {
  const id = idOf(req);
  const viewer = viewerOf(req);
  if (!viewer.isStaff) return res.status(403).json({ error: t('Отмечать спам могут только сотрудники') });
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Обращение не найдено') });
  const typeKey = await recordTypeKey(id);
  if (!typeKey || !(await can(typeKey, req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав: отметить спамом может тот, кто вправе править обращение') });
  }
  const actor = { userId: viewer.userId, role: req.auth!.role };
  await assertMayHandleTicket(id, actor);
  return res.json(await markTicketSpam(id, actor));
}));

/**
 * Статус связанных задач разработки и версия исправления для обращения (или счётчик
 * ожидающих обращений для задачи разработки, GitLab #417).
 */
helpdeskRouter.get('/records/:id/dev-status', wrap(async (req, res) => {
  const id = idOf(req);
  return res.json(await getRecordDevStatus(id, viewerOf(req)));
}));

/**
 * «В разработку»: создать отдельную задачу разработки в dev_intake_state,
 * связать её с обращением и при необходимости поставить SLA обращения на паузу.
 */
helpdeskRouter.post('/records/:id/escalate-dev', wrap(async (req, res) => {
  const id = idOf(req);
  const viewer = viewerOf(req);
  if (!viewer.isStaff) return res.status(403).json({ error: t('Передать обращение в разработку могут только сотрудники') });
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Обращение не найдено') });
  const typeKey = await recordTypeKey(id);
  if (!typeKey) return res.status(404).json({ error: t('Обращение не найдено') });
  if (typeKey !== 'ticket') return res.status(400).json({ error: t('Передать в разработку можно только обращение') });
  if (!(await can('ticket', req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав для редактирования обращения') });
  }
  if (!(await can('task', req.auth!.role, 'create'))) {
    return res.status(403).json({ error: t('Недостаточно прав для создания задачи разработки') });
  }
  const actor = { userId: viewer.userId, role: req.auth!.role };
  await assertMayHandleTicket(id, actor);
  const input = escalateToDevSchema.parse(req.body ?? {});
  try {
    return res.status(201).json(await escalateTicketToDev(id, actor, input, viewer));
  } catch (err) {
    const conflict = err as { status?: number; code?: string; taskId?: number; message?: string };
    if (conflict?.status === 409 && conflict?.code === 'already_escalated') {
      return res.status(409).json({
        error: conflict.message ? t(conflict.message) : t('Обращение уже передано в разработку'),
        code: 'already_escalated',
        taskId: conflict.taskId,
      });
    }
    throw err;
  }
}));

/**
 * Перевод обращения между 1-й и 2-й линиями поддержки (data.support_line).
 */
helpdeskRouter.post('/records/:id/support-line', wrap(async (req, res) => {
  const id = idOf(req);
  const viewer = viewerOf(req);
  if (!viewer.isStaff) return res.status(403).json({ error: t('Переводить обращение между линиями могут только сотрудники') });
  if (!(await recordVisibleTo(id, viewer))) return res.status(404).json({ error: t('Обращение не найдено') });
  const typeKey = await recordTypeKey(id);
  if (!typeKey) return res.status(404).json({ error: t('Обращение не найдено') });
  if (typeKey !== 'ticket') return res.status(400).json({ error: t('Переводить между линиями поддержки можно только обращение') });
  if (!(await can('ticket', req.auth!.role, 'edit'))) {
    return res.status(403).json({ error: t('Недостаточно прав для редактирования обращения') });
  }
  const actor = { userId: viewer.userId, role: req.auth!.role };
  await assertMayHandleTicket(id, actor);
  const input = supportLineSchema.parse(req.body ?? {});
  return res.json(await transferSupportLine(id, actor, input));
}));

async function settingsView(): Promise<unknown> {
  const acc = await accountId();
  return {
    distribution: await getDistribution(pool, acc),
    lines: await linesOverview(acc),
    mailboxes: await listSupportMailboxes(acc),
    sla: await getSlaSettings(pool, acc),
    slaStatuses: await getTicketSlaStatuses(pool, acc),
  };
}

helpdeskRouter.get('/helpdesk/settings', admin, wrap(async (_req, res) => res.json(await settingsView())));
helpdeskRouter.get('/helpdesk/routing', admin, wrap(async (_req, res) => res.json(await getRoutingSettings(pool, await accountId()))));
helpdeskRouter.put('/helpdesk/routing', admin, wrap(async (req, res) => res.json(await saveRoutingSettings(await accountId(), req.body))));

const settingsSchema = z.object({ mode: z.enum(['queue', 'auto'], { message: 'Режим — очередь или автоматически' }) });

helpdeskRouter.put('/helpdesk/settings', admin, wrap(async (req, res) => {
  const { mode } = settingsSchema.parse(req.body);
  await saveDistribution(await accountId(), mode, req.auth!.userId);
  return res.json(await settingsView());
}));

const mailboxSchema = z.object({
  supportLine: z.boolean(),
  teamId: z.number().int().positive().nullable(),
});

/** Ящик поддержки: письма клиентов в него — обращения команды (email/support-inbox.ts). */
helpdeskRouter.put('/helpdesk/mailboxes/:id', admin, wrap(async (req, res) => {
  const input = mailboxSchema.parse(req.body);
  await setSupportMailbox(await accountId(), idOf(req), input);
  return res.json(await settingsView());
}));

/** Шаблоны ответов: читают все сотрудники (поле ответа клиенту), правят owner/admin. */
helpdeskRouter.get('/helpdesk/reply-templates', wrap(async (req, res) => {
  if (!viewerOf(req).isStaff) return res.status(403).json({ error: t('Только для сотрудников') });
  return res.json(await getReplyTemplates(pool, await accountId()));
}));

helpdeskRouter.put('/helpdesk/reply-templates', admin, wrap(async (req, res) => {
  const templates = helpdeskReplyTemplatesSchema.parse(req.body);
  return res.json(await saveReplyTemplates(await accountId(), templates));
}));

/** Время реакции операторов и очередь сейчас — для руководителя (owner/admin). */
helpdeskRouter.get('/helpdesk/stats', admin, wrap(async (req, res) => {
  return res.json(await helpdeskStats(await accountId(), Number(req.query.days ?? 7)));
}));

/** SLA обращений: рабочие часы и лимиты по уровню клиента (shared/sla.ts). Новые сроки — для новых смен статуса. */
helpdeskRouter.put('/helpdesk/sla', admin, wrap(async (req, res) => {
  await saveSlaSettings(await accountId(), req.body);
  return res.json(await settingsView());
}));
