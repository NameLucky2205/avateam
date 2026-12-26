import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { requireAuth, viewerOf } from './auth/middleware.js';
import { recordVisibleTo } from './records.js';
import { leaveRecordVisit, listRecordViewers, listRecordVisits, touchRecordVisit } from './record-presence.js';
import { t } from '@avateam/shared';

export const recordPresenceRouter: express.Router = express.Router();
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
export const recordVisitSchema = z.object({ visitId: z.string().uuid() }).strict();
export const recordVisitsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
});
const recordIdSchema = z.coerce.number().int().positive().safe();
const heartbeatLimit = rateLimit({ windowMs: 60_000, limit: 120,
  keyGenerator: req => String(req.auth!.sessionId), message: { error: 'Слишком частые сигналы присутствия. Подождите минуту' } });

async function readableRecord(req: Request, res: Response): Promise<number | null> {
  const id = recordIdSchema.parse(req.params.id);
  res.set('Cache-Control', 'no-store');
  if (!viewerOf(req).isStaff) {
    res.status(403).json({ error: t('Присутствие и история посещений доступны сотрудникам') });
    return null;
  }
  if (!(await recordVisibleTo(id, viewerOf(req)))) {
    res.status(404).json({ error: t('Запись не найдена') });
    return null;
  }
  return id;
}

// Только маршруты этого роутера: чтение карточки допускает сигнал присутствия
// даже для наблюдателя, которому запрещены изменения самой записи.
recordPresenceRouter.get('/records/:id/presence', requireAuth, wrap(async (req, res) => {
  const id = await readableRecord(req, res);
  if (id != null) res.json(await listRecordViewers(id));
}));
recordPresenceRouter.post('/records/:id/presence', requireAuth, heartbeatLimit, wrap(async (req, res) => {
  const { visitId } = recordVisitSchema.parse(req.body);
  const id = await readableRecord(req, res);
  if (id != null) res.json(await touchRecordVisit(id, visitId, req.auth!));
}));
recordPresenceRouter.post('/records/:id/presence/leave', requireAuth, heartbeatLimit, wrap(async (req, res) => {
  const { visitId } = recordVisitSchema.parse(req.body);
  const id = recordIdSchema.parse(req.params.id);
  res.set('Cache-Control', 'no-store');
  if (!viewerOf(req).isStaff) {
    res.status(403).json({ error: t('Присутствие и история посещений доступны сотрудникам') });
    return;
  }
  // Уход с удалённой или уже недоступной карточки идемпотентен: не возвращаем 404
  // при закрытии только что удалённой записи и не раскрываем существование скрытой.
  if (await recordVisibleTo(id, viewerOf(req))) {
    await leaveRecordVisit(id, visitId, req.auth!);
  }
  res.json({ ok: true });
}));
recordPresenceRouter.get('/records/:id/visits', requireAuth, wrap(async (req, res) => {
  const query = recordVisitsQuerySchema.parse(req.query);
  const id = await readableRecord(req, res);
  if (id != null) res.json(await listRecordVisits(id, query));
}));
