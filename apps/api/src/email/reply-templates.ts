import express, { type RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../db.js';
import { viewerOf } from '../auth/middleware.js';
import { accountId } from '../metamodel.js';
import { t } from '@avateam/shared';

const schema = z.object({ name: z.string().trim().min(1).max(100), body: z.string().trim().min(1).max(20000) }).strict();
const idSchema = z.coerce.number().int().positive();
const wrap = (handler: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(handler(req, res, next)).catch(next); };
export const replyTemplatesRouter: express.Router = express.Router();
replyTemplatesRouter.use('/mail/reply-templates', (req, res, next) => {
  if (!req.auth || !viewerOf(req).isStaff) { res.status(403).json({ error: t('Шаблоны ответов доступны сотрудникам') }); return; }
  next();
});
replyTemplatesRouter.get('/mail/reply-templates', wrap(async (req, res) => {
  res.json((await pool.query('SELECT id,name,body FROM email_reply_templates WHERE account_id=$1 AND user_id=$2 ORDER BY name,id', [await accountId(), req.auth!.userId])).rows);
}));
replyTemplatesRouter.post('/mail/reply-templates', wrap(async (req, res) => {
  const input = schema.parse(req.body);
  const account = await accountId();
  const count = Number((await pool.query('SELECT count(*)::int AS count FROM email_reply_templates WHERE account_id=$1 AND user_id=$2', [account, req.auth!.userId])).rows[0]?.count ?? 0);
  if (count >= 100) throw Object.assign(new Error('Можно сохранить до 100 шаблонов. Удалите ненужные.'), { status: 400 });
  try {
    res.status(201).json((await pool.query('INSERT INTO email_reply_templates(account_id,user_id,name,body) VALUES($1,$2,$3,$4) RETURNING id,name,body', [account, req.auth!.userId, input.name, input.body])).rows[0]);
  } catch (cause) {
    if ((cause as { code?: string }).code === '23505') throw Object.assign(new Error('Шаблон с таким названием уже есть'), { status: 409 });
    throw cause;
  }
}));
replyTemplatesRouter.put('/mail/reply-templates/:id', wrap(async (req, res) => {
  const input = schema.parse(req.body);
  const id = idSchema.parse(req.params.id);
  try {
    const result = await pool.query('UPDATE email_reply_templates SET name=$4,body=$5,updated_at=now() WHERE account_id=$1 AND user_id=$2 AND id=$3 RETURNING id,name,body', [await accountId(), req.auth!.userId, id, input.name, input.body]);
    if (!result.rows.length) throw Object.assign(new Error('Шаблон не найден'), { status: 404 });
    res.json(result.rows[0]);
  } catch (cause) {
    if ((cause as { code?: string }).code === '23505') throw Object.assign(new Error('Шаблон с таким названием уже есть'), { status: 409 });
    throw cause;
  }
}));
replyTemplatesRouter.delete('/mail/reply-templates/:id', wrap(async (req, res) => {
  const result = await pool.query('DELETE FROM email_reply_templates WHERE account_id=$1 AND user_id=$2 AND id=$3 RETURNING id', [await accountId(), req.auth!.userId, idSchema.parse(req.params.id)]);
  if (!result.rows.length) throw Object.assign(new Error('Шаблон не найден'), { status: 404 });
  res.json({ ok: true });
}));
