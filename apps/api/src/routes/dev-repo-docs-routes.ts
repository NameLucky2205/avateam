// HTTP-маршруты зеркала документации из Git-репозитория в вики проекта (GitLab #435).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  assertRepoDocNotEditable,
  createRepoDocMount,
  deleteRepoDocMount,
  getRepoDocFile,
  listProjectRepoDocs,
  MAX_BRANCH_LEN,
  MAX_DOCS_PATH_LEN,
  MAX_REPO_URL_LEN,
  syncRepoDocMount,
} from '../dev/repo-docs.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devRepoDocsRouter = createApiRouter();

const createMountSchema = z.object({
  projectId: recordIdSchema,
  repoUrl: z.string().trim().min(1, 'Укажите URL репозитория').max(MAX_REPO_URL_LEN),
  branch: z.string().trim().max(MAX_BRANCH_LEN).optional(),
  docsPath: z.string().trim().max(MAX_DOCS_PATH_LEN).optional(),
  syncNow: z.boolean().optional(),
}).strict();

devRepoDocsRouter.get('/dev/repo-docs/projects/:projectId', wrap(async (req, res) => {
  const projectId = recordIdSchema.parse(req.params.projectId);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listProjectRepoDocs(projectId, viewerOf(req)));
}));

devRepoDocsRouter.post('/dev/repo-docs/mounts', wrap(async (req, res) => {
  const body = createMountSchema.parse(req.body ?? {});
  res.status(201).json(await createRepoDocMount(body, viewerOf(req)));
}));

devRepoDocsRouter.post('/dev/repo-docs/mounts/:mountId/sync', wrap(async (req, res) => {
  const mountId = recordIdSchema.parse(req.params.mountId);
  res.json(await syncRepoDocMount(mountId, viewerOf(req)));
}));

devRepoDocsRouter.delete('/dev/repo-docs/mounts/:mountId', wrap(async (req, res) => {
  const mountId = recordIdSchema.parse(req.params.mountId);
  res.json(await deleteRepoDocMount(mountId, viewerOf(req)));
}));

devRepoDocsRouter.get('/dev/repo-docs/files/:fileId', wrap(async (req, res) => {
  const fileId = recordIdSchema.parse(req.params.fileId);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getRepoDocFile(fileId, viewerOf(req)));
}));

// Источник истины — Git-репозиторий: любые правки и удаление зеркальных документов отклоняются.
devRepoDocsRouter.put('/dev/repo-docs/files/:fileId', wrap(async () => {
  assertRepoDocNotEditable();
}));

devRepoDocsRouter.patch('/dev/repo-docs/files/:fileId', wrap(async () => {
  assertRepoDocNotEditable();
}));

devRepoDocsRouter.delete('/dev/repo-docs/files/:fileId', wrap(async () => {
  assertRepoDocNotEditable();
}));
