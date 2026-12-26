// HTTP-маршруты напоминаний об обновлении документации в задаче и релизе (GitLab #434).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  getTaskDocsReminder,
  MAX_DOC_REMINDER_TITLE_LEN,
  MAX_DOCS_REMINDERS_PER_TASK,
  readReleaseDocsReminders,
  saveTaskDocsReminder,
} from '../dev/docs-reminder.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devDocsReminderRouter = createApiRouter();

const docItemSchema = z.object({
  wikiPageId: recordIdSchema.nullable().optional(),
  title: z.string().trim().max(MAX_DOC_REMINDER_TITLE_LEN).optional(),
  updated: z.boolean().optional(),
}).strict();

const saveDocsReminderSchema = z.object({
  docsToUpdate: z.array(docItemSchema).max(MAX_DOCS_REMINDERS_PER_TASK),
}).strict();

devDocsReminderRouter.get('/dev/tasks/:id/docs-reminder', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await getTaskDocsReminder(id, viewerOf(req)));
}));

devDocsReminderRouter.post('/dev/tasks/:id/docs-reminder', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { docsToUpdate } = saveDocsReminderSchema.parse(req.body ?? {});
  res.json(await saveTaskDocsReminder(id, docsToUpdate, viewerOf(req)));
}));

devDocsReminderRouter.patch('/dev/tasks/:id/docs-reminder', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const { docsToUpdate } = saveDocsReminderSchema.parse(req.body ?? {});
  res.json(await saveTaskDocsReminder(id, docsToUpdate, viewerOf(req)));
}));

devDocsReminderRouter.get('/dev/releases/:boardId/docs-reminders', wrap(async (req, res) => {
  const boardId = recordIdSchema.parse(req.params.boardId);
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) {
    res.status(403).json({ error: t('Доступно сотрудникам') });
    return;
  }
  const data = await readReleaseDocsReminders(viewer, boardId);
  if (!data) {
    res.status(404).json({ error: t('Релиз не найден') });
    return;
  }
  res.json(data);
}));
