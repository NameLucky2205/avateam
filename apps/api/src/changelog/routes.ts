// «Что нового»: невиденное, все версии, отметка «посмотрел».

import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, viewerOf } from '../auth/middleware.js';
import { changelogHistory, markChangelogSeen, whatsNew } from './model.js';

export const changelogRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const seenSchema = z.object({
  asOf: z.string().datetime({ offset: true }),
  shown: z.boolean().optional(),
}).strict();

changelogRouter.get('/changelog/unseen', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await whatsNew(viewerOf(req)));
}));

changelogRouter.get('/changelog', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await changelogHistory(viewerOf(req)));
}));

changelogRouter.post('/changelog/seen', requireAuth, wrap(async (req, res) => {
  const body = seenSchema.parse(req.body);
  await markChangelogSeen(viewerOf(req), body.asOf, body.shown ?? false);
  res.json({ ok: true });
}));
