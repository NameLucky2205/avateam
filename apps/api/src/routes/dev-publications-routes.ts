// HTTP-маршруты публикаций релизов «Что нового» и затронутых статей базы знаний (GitLab #419).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { CHANGE_SECTIONS } from '../changelog/entries.js';
import {
  addTaskKbImpact,
  generateReleasePublication,
  getReleasePublication,
  listTaskKbImpacts,
  MAX_DRAFT_BODY_LEN,
  MAX_DRAFT_TITLE_LEN,
  publishReleasePublication,
  removeTaskKbImpact,
  saveReleasePublicationDraft,
} from '../dev/release-publications.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devPublicationsRouter = createApiRouter();

const addKbImpactSchema = z.object({
  wikiPageId: recordIdSchema,
}).strict();

const saveDraftSchema = z.object({
  draftTitle: z.string().trim().max(MAX_DRAFT_TITLE_LEN).optional(),
  draftBody: z.string().trim().max(MAX_DRAFT_BODY_LEN).optional(),
}).strict().refine((v) => v.draftTitle !== undefined || v.draftBody !== undefined, { message: 'Нечего менять' });

const publishSchema = z.object({
  draftTitle: z.string().trim().min(1).max(MAX_DRAFT_TITLE_LEN).optional(),
  draftBody: z.string().trim().min(1).max(MAX_DRAFT_BODY_LEN).optional(),
  section: z.enum(CHANGE_SECTIONS).optional(),
  kind: z.enum(['new', 'fix']).optional(),
}).strict();

// Статьи БЗ/вики, затронутые задачей разработки (#419).
devPublicationsRouter.get('/dev/tasks/:id/kb-impacts', wrap(async (req, res) => {
  const recordId = recordIdSchema.parse(req.params.id);
  res.json(await listTaskKbImpacts(recordId, viewerOf(req)));
}));

devPublicationsRouter.post('/dev/tasks/:id/kb-impacts', wrap(async (req, res) => {
  const recordId = recordIdSchema.parse(req.params.id);
  const { wikiPageId } = addKbImpactSchema.parse(req.body ?? {});
  res.status(201).json(await addTaskKbImpact(recordId, wikiPageId, viewerOf(req)));
}));

devPublicationsRouter.delete('/dev/tasks/:id/kb-impacts/:wikiPageId', wrap(async (req, res) => {
  const recordId = recordIdSchema.parse(req.params.id);
  const wikiPageId = recordIdSchema.parse(req.params.wikiPageId);
  res.json(await removeTaskKbImpact(recordId, wikiPageId, viewerOf(req)));
}));

// Публикация релиза в «Что нового» и контроль актуализации статей БЗ (#419).
devPublicationsRouter.get('/dev/releases/:boardId/publication', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  res.json(await getReleasePublication(boardId, viewerOf(req)));
}));

devPublicationsRouter.patch('/dev/releases/:boardId/publication', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  const body = saveDraftSchema.parse(req.body ?? {});
  res.json(await saveReleasePublicationDraft(boardId, body, viewerOf(req)));
}));

devPublicationsRouter.post('/dev/releases/:boardId/publication/generate', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  res.json(await generateReleasePublication(boardId, viewerOf(req)));
}));

devPublicationsRouter.post('/dev/releases/:boardId/publication/publish', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  const body = publishSchema.parse(req.body ?? {});
  res.json(await publishReleasePublication(boardId, body, viewerOf(req)));
}));
