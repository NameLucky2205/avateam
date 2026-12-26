import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { requireRole, viewerOf } from './auth/middleware.js';
import { getUserActivity, listUserPresence, recordPresence } from './user-activity.js';

export const userActivityRouter: express.Router = express.Router();
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
export const presenceSchema = z.object({
  idleSeconds: z.number().min(0).max(120),
  view: z.string().regex(/^[a-zA-Z0-9_:-]{1,80}$/),
  recordId: z.number().int().positive().safe().nullable().optional(),
}).strict();
export const activityQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  kind: z.enum(['all','auth','navigation','action']).default('all'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});
const heartbeatLimit = rateLimit({ windowMs: 60_000, limit: 120, keyGenerator: req => String(req.auth!.sessionId), message: { error: 'Слишком частые сигналы активности' } });
userActivityRouter.post('/activity/heartbeat', heartbeatLimit, wrap(async (req, res) => {
  await recordPresence(req.auth!, presenceSchema.parse(req.body));
  res.json({ ok: true });
}));
userActivityRouter.get('/admin/users/presence', requireRole('owner','admin'), wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await listUserPresence(viewerOf(req)));
}));
userActivityRouter.get('/admin/users/:userId/activity', requireRole('owner','admin'), wrap(async (req, res) => {
  const userId = z.coerce.number().int().positive().safe().parse(req.params.userId);
  res.set('Cache-Control', 'no-store');
  res.json(await getUserActivity(viewerOf(req), userId, activityQuerySchema.parse(req.query)));
}));
