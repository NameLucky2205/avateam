// HTTP-маршруты базы знаний · этап 4 (GitLab #308):
// подсказки статей в обращениях, события использования, журнал нулевых поисков,
// запросы отсутствующих статей и сводная аналитика.
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  articleRequestInputSchema,
  createKbArticleRequest,
  getKbUsageStats,
  getTicketKbSuggestions,
  KB_ARTICLE_REQUEST_STATUSES,
  listKbArticleRequests,
  recordKbSearchMiss,
  recordTicketArticleEvent,
  searchMissInputSchema,
  ticketArticleEventSchema,
} from '../knowledge/ticket-suggestions.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const kbTicketRouter = createApiRouter();

const suggestionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(10).optional(),
});

const requestsQuerySchema = z.object({
  status: z.enum([...KB_ARTICLE_REQUEST_STATUSES, 'all']).default('all'),
  space: z.enum(['wiki', 'helpdesk', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const usageStatsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).optional(),
  space: z.enum(['wiki', 'helpdesk', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

kbTicketRouter.get('/helpdesk/tickets/:id/kb-suggestions', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { limit } = suggestionsQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getTicketKbSuggestions(id, viewerOf(req), limit));
}));

kbTicketRouter.post('/kb/ticket-events', wrap(async (req, res) => {
  const body = ticketArticleEventSchema.parse(req.body ?? {});
  res.status(201).json(await recordTicketArticleEvent(body, viewerOf(req)));
}));

kbTicketRouter.post('/kb/search-misses', wrap(async (req, res) => {
  const body = searchMissInputSchema.parse(req.body ?? {});
  res.status(201).json(await recordKbSearchMiss(body, viewerOf(req)));
}));

kbTicketRouter.get('/kb/article-requests', wrap(async (req, res) => {
  const q = requestsQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listKbArticleRequests(viewerOf(req), q));
}));

kbTicketRouter.post('/kb/article-requests', wrap(async (req, res) => {
  const body = articleRequestInputSchema.parse(req.body ?? {});
  res.status(201).json(await createKbArticleRequest(body, viewerOf(req)));
}));

kbTicketRouter.get('/kb/usage-stats', wrap(async (req, res) => {
  const q = usageStatsQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getKbUsageStats(viewerOf(req), q));
}));
