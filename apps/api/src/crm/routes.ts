import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { listPossibleDuplicates } from './duplicates.js';
import { companyOverview } from './company-overview.js';
import { collectionCase, advanceCollection, receivablesReport } from './collections.js';
import { isLinkTarget, linkCandidates, linkDetails, recordCommunications, setCommunicationLink } from './communication-links.js';
import { recordVisibleTo } from '../records.js';
import { clientSummary } from './client-summary.js';
import { makeLimiter } from '../security/rate-limit.js';
import { t } from '@avateam/shared';

export const crmRouter: Router = Router();
const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => { fn(req, res).catch(next); };
const id = z.coerce.number().int().positive().safe();
crmRouter.get('/crm/duplicates', wrap(async (req, res) => { res.json(await listPossibleDuplicates(viewerOf(req))); }));
crmRouter.get('/crm/companies/:id/overview', wrap(async (req, res) => { res.json(await companyOverview(id.parse(req.params.id), viewerOf(req))); }));

crmRouter.get('/crm/receivables', wrap(async (req, res) => { res.json(await receivablesReport(viewerOf(req))); }));
crmRouter.get('/crm/cases/:id/collections', wrap(async (req, res) => { res.json(await collectionCase(id.parse(req.params.id), viewerOf(req))); }));
crmRouter.post('/crm/cases/:id/collections/:invoiceId', wrap(async (req, res) => {
  const input = z.object({ action: z.enum(['reminder', 'claim', 'court', 'writeoff', 'restore']), revision: z.number().int().nonnegative(), assigneeId: z.number().int().positive().optional(), dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), reason: z.string().trim().max(4000).optional() }).strict().parse(req.body);
  res.json(await advanceCollection(id.parse(req.params.id), id.parse(req.params.invoiceId), viewerOf(req), input));
}));

// ── Привязка общения к договору или сделке (GitLab #292) ──
const linkSource = z.object({ kind: z.enum(['email', 'action']), sourceId: id });
/** Карточка контакта, из которой работают с привязкой: невидимая — как несуществующая. */
async function visibleContact(req: Request): Promise<number> {
  const contactId = id.parse(req.params.id);
  if (!(await recordVisibleTo(contactId, viewerOf(req)))) throw Object.assign(new Error('Контакт не найден'), { status: 404 });
  return contactId;
}
// Сводка по клиенту перед звонком или встречей (GitLab #294). Ничего не сохраняет.
// Каждый вызов — платный запрос к ИИ: не чаще 30 в минуту с одного адреса.
const summaryLimiter = makeLimiter(60_000, 30);
crmRouter.post('/crm/contacts/:id/summary', summaryLimiter, wrap(async (req, res) => {
  res.json(await clientSummary(await visibleContact(req), viewerOf(req)));
}));
crmRouter.get('/crm/contacts/:id/link-candidates', wrap(async (req, res) => {
  res.json(await linkCandidates(await visibleContact(req), viewerOf(req)));
}));
crmRouter.get('/crm/contacts/:id/communication-link', wrap(async (req, res) => {
  const source = linkSource.parse(req.query);
  res.json(await linkDetails(await visibleContact(req), viewerOf(req), { kind: source.kind, id: source.sourceId }));
}));
crmRouter.put('/crm/contacts/:id/communication-link', wrap(async (req, res) => {
  // Тело — строго числа: приведение типов превратило бы true в запись №1.
  const input = z.object({ kind: z.enum(['email', 'action']), sourceId: z.number().int().positive().safe(), recordId: z.number().int().positive().safe().nullable() }).parse(req.body);
  res.json(await setCommunicationLink(await visibleContact(req), viewerOf(req), { kind: input.kind, id: input.sourceId }, input.recordId));
}));
crmRouter.get('/crm/records/:id/communications', wrap(async (req, res) => {
  const recordId = id.parse(req.params.id);
  const viewer = viewerOf(req);
  if (!(await recordVisibleTo(recordId, viewer)) || !(await isLinkTarget(recordId))) {
    return res.status(404).json({ error: t('Договор или сделка не найдены') });
  }
  res.json({ items: await recordCommunications(recordId, viewer) });
}));
