import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { readStored } from '../files/storage.js';
import { clientIp } from '../security/login-guard.js';
import type { MailboxAuditContext } from './mailbox-audit.js';
import {
  MIRROR_FOLDERS, listMirrorSources, listMailboxMirrors, addMailboxMirror,
  removeMailboxMirror, mirrorMessages, mirrorMessage, setMirrorRead, mirrorAttachment,
} from './mailbox-mirrors.js';
import { connectMailboxForViewing, imapServerHint } from './mailbox-mirror-connect.js';
import { t } from '@avateam/shared';

export const mailboxMirrorRouter: express.Router = express.Router();
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };
const idSchema = z.coerce.number().int().positive().safe();
const listSchema = z.object({
  folder: z.enum(MIRROR_FOLDERS).default('inbox'), q: z.string().trim().max(200).optional(),
  beforeDate: z.string().datetime({ offset: true }).optional(), beforeId: idSchema.optional(),
}).refine(x => Boolean(x.beforeDate) === Boolean(x.beforeId), { message: 'Нужны обе части курсора' });

function auditOf(req: Request): MailboxAuditContext {
  const agent = req.headers?.['user-agent'];
  return { login:req.auth?.login,ip:clientIp(req),userAgent:typeof agent === 'string' ? agent : null };
}

mailboxMirrorRouter.get('/mail/mirror-sources', wrap(async (req,res) => {
  res.json(await listMirrorSources(viewerOf(req),auditOf(req)));
}));
mailboxMirrorRouter.get('/mail/mirrors', wrap(async (req,res) => {
  res.json(await listMailboxMirrors(viewerOf(req),auditOf(req)));
}));
mailboxMirrorRouter.post('/mail/mirrors', wrap(async (req,res) => {
  const input = z.object({ sourceId: idSchema }).strict().parse(req.body);
  res.status(201).json(await addMailboxMirror(viewerOf(req), input.sourceId,auditOf(req)));
}));
// Подключить ящик сотрудника, которого в ERP ещё нет, и сразу добавить просмотр.
const connectSchema = z.object({
  ownerId: idSchema,
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(1000),
  imapHost: z.string().trim().min(1).max(255).optional(),
  imapPort: z.number().int().min(1).max(65535).optional(),
  useSsl: z.boolean().optional(),
}).strict();
mailboxMirrorRouter.get('/mail/mirror-connect/hint', wrap(async (req,res) => {
  const email = z.string().trim().email().max(320).parse(req.query.email);
  res.json(await imapServerHint(viewerOf(req), email));
}));
mailboxMirrorRouter.post('/mail/mirror-connect', wrap(async (req,res) => {
  res.status(201).json(await connectMailboxForViewing(viewerOf(req), connectSchema.parse(req.body), auditOf(req)));
}));
mailboxMirrorRouter.delete('/mail/mirrors/:id', wrap(async (req,res) => {
  await removeMailboxMirror(viewerOf(req), idSchema.parse(req.params.id),auditOf(req)); res.json({ ok: true });
}));
mailboxMirrorRouter.get('/mail/mirrors/:id/messages', wrap(async (req,res) => {
  const q = listSchema.parse(req.query);
  res.json(await mirrorMessages(viewerOf(req), idSchema.parse(req.params.id), {
    folder: q.folder, q: q.q,
    before: q.beforeDate && q.beforeId ? { date: q.beforeDate, id: q.beforeId } : undefined,
  },auditOf(req)));
}));
mailboxMirrorRouter.get('/mail/mirrors/:id/messages/:messageId', wrap(async (req,res) => {
  res.json(await mirrorMessage(viewerOf(req), idSchema.parse(req.params.id), idSchema.parse(req.params.messageId),auditOf(req)));
}));
mailboxMirrorRouter.put('/mail/mirrors/:id/messages/:messageId/read', wrap(async (req,res) => {
  const input = z.object({ read: z.boolean() }).strict().parse(req.body);
  await setMirrorRead(viewerOf(req), idSchema.parse(req.params.id), idSchema.parse(req.params.messageId), input.read,auditOf(req));
  res.json({ ok: true });
}));
mailboxMirrorRouter.get('/mail/mirrors/:id/messages/:messageId/attachments/:attachmentId/download', wrap(async (req,res) => {
  const a = await mirrorAttachment(viewerOf(req), idSchema.parse(req.params.id),
    idSchema.parse(req.params.messageId), idSchema.parse(req.params.attachmentId),auditOf(req));
  if (!a.storageKey) { res.status(410).json({ error: t('Содержимое вложения недоступно') }); return; }
  let body: Buffer;
  try { body = await readStored(a.storageKey); }
  catch { res.status(410).json({ error: t('Содержимое вложения недоступно') }); return; }
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.send(body);
}));
