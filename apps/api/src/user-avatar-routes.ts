import express, { type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth, viewerOf } from './auth/middleware.js';
import { assertAvatarAccess, AVATAR_UPLOAD_MAX_BYTES, getUserAvatar, normalizeAvatar, removeUserAvatar, saveUserAvatar } from './user-avatar.js';

export const userAvatarRouter: express.Router = express.Router();
const idSchema = z.coerce.number().int().positive().safe();
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/).optional();
const cropNumber = (minimum: number, maximum: number) => z.preprocess(value => typeof value === 'string' && value.trim() !== ''
  ? Number(value) : value, z.number().finite().min(minimum).max(maximum));
export const avatarCropQuerySchema = z.object({
  centerX: cropNumber(0, 1).optional(), centerY: cropNumber(0, 1).optional(), zoom: cropNumber(1, 4).optional(),
}).strict().superRefine((value, context) => {
  const count = [value.centerX, value.centerY, value.zoom].filter(part => part !== undefined).length;
  if (count !== 0 && count !== 3) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Укажите положение и масштаб фото вместе' });
}).transform(value => value.centerX === undefined ? undefined : {
  centerX: value.centerX, centerY: value.centerY!, zoom: value.zoom!,
});
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const avatarLimit = rateLimit({ windowMs: 15 * 60_000, limit: 30,
  keyGenerator: req => `${req.auth!.accountId}:${req.auth!.userId}`, message: { error: 'Слишком много изменений фото. Повторите через 15 минут' } });
const upload = express.raw({ type: () => true, limit: AVATAR_UPLOAD_MAX_BYTES });
const readUpload = (req: Request, res: Response, next: NextFunction) => upload(req, res, (err?: unknown) => {
  if ((err as { status?: number } | undefined)?.status === 413) {
    next(Object.assign(new Error('Фото должно быть не больше 5 МБ'), { status: 413 }));
  } else next(err);
});

userAvatarRouter.get('/users/:id/avatar', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const data = await getUserAvatar(viewerOf(req), idSchema.parse(req.params.id), undefined, hashSchema.parse(req.query.v));
  res.set({ 'Content-Type': 'image/jpeg', 'Content-Length': String(data.length),
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  res.send(data);
}));
userAvatarRouter.put('/users/:id/avatar', requireAuth, avatarLimit,
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    avatarCropQuerySchema.parse(req.query);
    void assertAvatarAccess(viewerOf(req), idSchema.parse(req.params.id), 'write').then(() => next()).catch(next);
  }, readUpload, wrap(async (req, res) => {
    const data = await normalizeAvatar(req.body as Buffer, avatarCropQuerySchema.parse(req.query));
    res.json(await saveUserAvatar(viewerOf(req), idSchema.parse(req.params.id), data));
  }));
userAvatarRouter.delete('/users/:id/avatar', requireAuth, avatarLimit, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await removeUserAvatar(viewerOf(req), idSchema.parse(req.params.id)));
}));
