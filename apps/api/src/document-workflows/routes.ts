import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { currentAccountId } from '../db.js';
import { datesTimeZone } from '../user-timezone.js';
import { getOnecConnectionStatus, importOnecDocuments } from '../integrations/onec-documents.js';
import { ONEC_SYNC_INTERVAL_MINUTES, onecAttempts, onecSyncSummary, trackOnecAttempt } from './onec-status.js';
import { workflowHome } from './home.js';
import { archiveUnpaidInvoices } from './invoice-archive.js';
import { exportWorkflowHome, queryWorkflowHome, workflowHomeCaseNeighbors, workflowHomeLinkTargets } from './home-query.js';
import { withWorkflowReadCancellation } from './read-request.js';
import { caseDetail, patchCase } from './model.js';
import { generateWord } from './word.js';
import { createContractFromOnec, linkOnecContract, unlinkOnecContract } from './onec-links.js';
import { applyOnecParties, previewOnecParties } from '../integrations/onec-parties.js';
import { listInnDuplicates, mergeInnDuplicates } from './inn-duplicates.js';
import { onecReconciliation } from '../integrations/onec-balances.js';
import {
  reconcileBalances, workflowHomeQuerySchema, workflowHomeExportSchema,
  workflowHomeNeighborsSchema, workflowHomeLinkTargetsSchema,
} from '@avateam/shared';
import { innDuplicateGroupsSchema, onecPartyInnsSchema } from '../security/bounded-array.js';
import { makeLimiter } from '../security/rate-limit.js';

export const documentWorkflowsRouter: Router = Router();
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const readWrap = (fn: (req: Request, res: Response, signal: AbortSignal) => Promise<unknown>) => wrap(async (req, res) => {
  return withWorkflowReadCancellation(req, res, signal => fn(req, res, signal));
});
const idSchema = z.coerce.number().int().positive().safe();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(value+'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10)===value;
}, 'Укажите существующую дату');
export const workflowPatchSchema = z.object({
  revision:z.number().int().nonnegative(),stage:z.string().trim().min(1).max(100).optional(),
  stageComment:z.string().trim().max(4000).optional(),
  amount:z.number().finite().nonnegative().max(999_999_999_999).multipleOf(0.01).nullable().optional(),
  currency:z.string().regex(/^[A-Z]{3}$/).optional(),contactId:idSchema.nullable().optional(),
  notes:z.string().max(20_000).optional(),paymentTerms:z.string().max(20_000).optional(),
  plannedDueAt:dateSchema.nullable().optional(),actualCompletedAt:dateSchema.nullable().optional(),
}).strict().refine(value=>Object.keys(value).some(key=>key!=='revision'),'Нет изменений для сохранения');
export const generateDocumentSchema = z.object({
  templateId: idSchema,
  contactId: idSchema.nullable().optional(),
}).strict();
const withTimeZone = async <T extends { timeZone?: string }>(req: Request, query: T): Promise<T> =>
  query.timeZone ? query : { ...query, timeZone: await datesTimeZone(viewerOf(req).userId) };
// Входной экран: всё, что он фильтрует и сортирует у себя, одним ответом.
documentWorkflowsRouter.get('/document-workflows/home',wrap(async(req,res)=>{
  const { scope }=z.object({ scope:z.enum(['mine','all']).default('mine') }).parse(req.query);
  res.json(await workflowHome(viewerOf(req),scope));
}));
documentWorkflowsRouter.post('/document-workflows/home/query',readWrap(async(req,res,signal)=>{
  res.json(await queryWorkflowHome(viewerOf(req),await withTimeZone(req,workflowHomeQuerySchema.parse(req.body)),signal));
}));
documentWorkflowsRouter.post('/document-workflows/home/export',readWrap(async(req,res,signal)=>{
  res.json(await exportWorkflowHome(viewerOf(req),await withTimeZone(req,workflowHomeExportSchema.parse(req.body)),signal));
}));
documentWorkflowsRouter.post('/document-workflows/home/neighbors',readWrap(async(req,res,signal)=>{
  res.json(await workflowHomeCaseNeighbors(viewerOf(req),await withTimeZone(req,workflowHomeNeighborsSchema.parse(req.body)),signal));
}));
documentWorkflowsRouter.post('/document-workflows/home/link-targets',readWrap(async(req,res,signal)=>{
  res.json(await workflowHomeLinkTargets(viewerOf(req),workflowHomeLinkTargetsSchema.parse(req.body),signal));
}));
documentWorkflowsRouter.get('/document-workflows/cases/:id',wrap(async(req,res)=>{
  res.json(await caseDetail(idSchema.parse(req.params.id),viewerOf(req)));
}));
documentWorkflowsRouter.patch('/document-workflows/cases/:id',wrap(async(req,res)=>{
  res.json(await patchCase(idSchema.parse(req.params.id),viewerOf(req),workflowPatchSchema.parse(req.body)));
}));
documentWorkflowsRouter.post('/document-workflows/cases/:id/documents',wrap(async(req,res)=>{
  const input=generateDocumentSchema.parse(req.body);
  res.status(201).json(await generateWord(idSchema.parse(req.params.id),input.templateId,viewerOf(req),input.contactId));
}));
documentWorkflowsRouter.get('/document-workflows/onec',wrap(async(_req,res)=>{
  const accountId=currentAccountId();
  if(accountId==null) throw Object.assign(new Error('Нет контекста аккаунта'),{status:403});
  const { configured,status }=getOnecConnectionStatus(accountId);
  if(!configured){ res.json({ configured,status,lastSync:null,intervalMinutes:ONEC_SYNC_INTERVAL_MINUTES }); return; }
  const [lastSync,attempts]=await Promise.all([onecSyncSummary(accountId),onecAttempts(accountId)]);
  res.json({ configured,status,lastSync,...attempts,intervalMinutes:ONEC_SYNC_INTERVAL_MINUTES });
}));
documentWorkflowsRouter.post('/document-workflows/onec/import',requireRole('owner','admin'),wrap(async(_req,res)=>{
  const accountId=currentAccountId();
  if(accountId==null) throw Object.assign(new Error('Нет контекста аккаунта'),{status:403});
  await trackOnecAttempt(accountId,()=>importOnecDocuments(accountId));
  const [lastSync,attempts]=await Promise.all([onecSyncSummary(accountId),onecAttempts(accountId)]);
  res.json({ configured:true,status:'configured',lastSync,...attempts,intervalMinutes:ONEC_SYNC_INTERVAL_MINUTES });
}));

// Договор 1С → карточка ERP. Права — в onec-links.ts, как у правки карточки.
documentWorkflowsRouter.post('/document-workflows/onec/contracts/:id/link',wrap(async(req,res)=>{
  const { recordId }=z.object({ recordId:idSchema }).strict().parse(req.body);
  res.json(await linkOnecContract(idSchema.parse(req.params.id),recordId,viewerOf(req)));
}));
documentWorkflowsRouter.delete('/document-workflows/onec/contracts/:id/link',wrap(async(req,res)=>{
  await unlinkOnecContract(idSchema.parse(req.params.id),viewerOf(req));
  res.json({ ok:true });
}));
documentWorkflowsRouter.post('/document-workflows/onec/contracts/:id/contract',wrap(async(req,res)=>{
  res.status(201).json(await createContractFromOnec(idSchema.parse(req.params.id),viewerOf(req)));
}));
// «Завести клиентов из 1С»: предпросмотр и применение подтверждённого списка ИНН — только администратор.
const monthsSchema=z.coerce.number().int().min(1).max(36);
documentWorkflowsRouter.get('/document-workflows/onec/parties',requireRole('owner','admin'),wrap(async(req,res)=>{
  const { months }=z.object({ months:monthsSchema.default(12) }).parse(req.query);
  res.json(await previewOnecParties(viewerOf(req),months));
}));
documentWorkflowsRouter.post('/document-workflows/onec/parties',requireRole('owner','admin'),wrap(async(req,res)=>{
  const input=z.object({ months:monthsSchema, inns:onecPartyInnsSchema }).strict().parse(req.body);
  res.json(await applyOnecParties(viewerOf(req),input.months,input.inns));
}));

// Дубли клиентов по ИНН (inn-duplicates.ts): список и объединение — администратору.
documentWorkflowsRouter.get('/document-workflows/inn-duplicates',requireRole('owner','admin'),wrap(async(req,res)=>{
  res.json({ groups: await listInnDuplicates(viewerOf(req)) });
}));
documentWorkflowsRouter.post('/document-workflows/inn-duplicates/merge',requireRole('owner','admin'),wrap(async(req,res)=>{
  const { groups }=z.object({ groups:innDuplicateGroupsSchema }).parse(req.body);
  res.json(await mergeInnDuplicates(viewerOf(req),groups));
}));

// Архив неоплаченных счетов до даты (invoice-archive.ts): apply=false — предпросмотр.
const archiveLimiter=makeLimiter(60_000,10);
const archiveSchema=z.object({
  before:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v)),'Неверная дата'),
  apply:z.boolean().default(false),
  reason:z.string().trim().min(1).max(500).default('Не оплачен до даты отсечения'),
}).strict();
documentWorkflowsRouter.post('/document-workflows/invoices/archive',requireRole('owner','admin'),archiveLimiter,readWrap(async(req,res,signal)=>{
  const input=archiveSchema.parse(req.body);
  res.json(await archiveUnpaidInvoices(viewerOf(req),input.before,input.apply,input.reason,signal));
}));

// Сверка долга с 1С (onec-balances.ts): только чтение, администратору.
documentWorkflowsRouter.get('/document-workflows/onec/reconciliation',requireRole('owner','admin'),wrap(async(_req,res)=>{
  const accountId=currentAccountId();
  if(accountId==null) throw Object.assign(new Error('Нет контекста аккаунта'),{status:403});
  const { sourceKey }=getOnecConnectionStatus(accountId);
  res.json(sourceKey ? await onecReconciliation(accountId,sourceKey) : reconcileBalances([],null));
}));
