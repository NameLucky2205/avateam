import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { taskViewScopeFields } from '@avateam/shared';
import { pool } from '../db.js';
import { registerIdParams } from '../http/id-params.js';

export const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };

export const recordIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const taskViewQuerySchema = z.object({
  ...taskViewScopeFields,
  taskUserId: z.coerce.number().int().positive().optional(),
});

/** Ключ типа объекта записи (для проверки детальных прав на edit). null — нет записи. */
export async function recordObjectTypeKey(recordId: number): Promise<string | null> {
  const row = (await pool.query(
    'SELECT ot.key FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE r.id=$1',
    [recordId]
  )).rows[0] as { key: string } | undefined;
  return row ? row.key : null;
}

/** Express-роутер с единой проверкой числовых параметров пути (как на app). */
export function createApiRouter(): Router {
  const router = express.Router();
  registerIdParams(router);
  return router;
}
