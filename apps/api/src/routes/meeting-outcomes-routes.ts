// HTTP-маршруты повестки, решений и поручений совещаний (GitLab #436).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  createMeetingAgendaItem,
  createMeetingOutcome,
  deleteMeetingAgendaItem,
  deleteMeetingOutcome,
  listMeetingOutcomes,
  listProjectMeetingItems,
  MAX_MEETING_NOTES_LEN,
  MAX_MEETING_TITLE_LEN,
  MEETING_AGENDA_DOMAINS,
  MEETING_OUTCOME_KINDS,
  promoteOutcomeToDecision,
  promoteOutcomeToTask,
  updateMeetingAgendaItem,
  updateMeetingOutcome,
} from '../dev/meeting-outcomes.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const meetingOutcomesRouter = createApiRouter();

const createAgendaSchema = z.object({
  domain: z.enum(MEETING_AGENDA_DOMAINS).optional(),
  projectId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1, 'Укажите тему пункта повестки').max(MAX_MEETING_TITLE_LEN),
  notes: z.string().trim().max(MAX_MEETING_NOTES_LEN).optional(),
  position: z.number().int().min(0).max(10000).optional(),
}).strict();

const updateAgendaSchema = z.object({
  domain: z.enum(MEETING_AGENDA_DOMAINS).optional(),
  projectId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1).max(MAX_MEETING_TITLE_LEN).optional(),
  notes: z.string().trim().max(MAX_MEETING_NOTES_LEN).optional(),
  position: z.number().int().min(0).max(10000).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const isoDateOrDatetime = z.string().trim().min(1).max(64);

const createOutcomeSchema = z.object({
  agendaItemId: recordIdSchema.nullable().optional(),
  kind: z.enum(MEETING_OUTCOME_KINDS),
  projectId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1, 'Укажите формулировку').max(MAX_MEETING_TITLE_LEN),
  assigneeId: recordIdSchema.nullable().optional(),
  dueAt: isoDateOrDatetime.nullable().optional(),
}).strict();

const updateOutcomeSchema = z.object({
  agendaItemId: recordIdSchema.nullable().optional(),
  kind: z.enum(MEETING_OUTCOME_KINDS).optional(),
  projectId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1).max(MAX_MEETING_TITLE_LEN).optional(),
  assigneeId: recordIdSchema.nullable().optional(),
  dueAt: isoDateOrDatetime.nullable().optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

meetingOutcomesRouter.get('/meetings/:meetingId/outcomes', wrap(async (req, res) => {
  const meetingId = recordIdSchema.parse(req.params.meetingId);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listMeetingOutcomes(meetingId, viewerOf(req)));
}));

meetingOutcomesRouter.post('/meetings/:meetingId/agenda', wrap(async (req, res) => {
  const meetingId = recordIdSchema.parse(req.params.meetingId);
  const body = createAgendaSchema.parse(req.body ?? {});
  res.status(201).json(await createMeetingAgendaItem(meetingId, body, viewerOf(req)));
}));

meetingOutcomesRouter.patch('/meetings/agenda/:itemId', wrap(async (req, res) => {
  const itemId = recordIdSchema.parse(req.params.itemId);
  const body = updateAgendaSchema.parse(req.body ?? {});
  res.json(await updateMeetingAgendaItem(itemId, body, viewerOf(req)));
}));

meetingOutcomesRouter.delete('/meetings/agenda/:itemId', wrap(async (req, res) => {
  const itemId = recordIdSchema.parse(req.params.itemId);
  res.json(await deleteMeetingAgendaItem(itemId, viewerOf(req)));
}));

meetingOutcomesRouter.post('/meetings/:meetingId/outcomes', wrap(async (req, res) => {
  const meetingId = recordIdSchema.parse(req.params.meetingId);
  const body = createOutcomeSchema.parse(req.body ?? {});
  res.status(201).json(await createMeetingOutcome(meetingId, body, viewerOf(req)));
}));

meetingOutcomesRouter.patch('/meetings/outcomes/:outcomeId', wrap(async (req, res) => {
  const outcomeId = recordIdSchema.parse(req.params.outcomeId);
  const body = updateOutcomeSchema.parse(req.body ?? {});
  res.json(await updateMeetingOutcome(outcomeId, body, viewerOf(req)));
}));

meetingOutcomesRouter.delete('/meetings/outcomes/:outcomeId', wrap(async (req, res) => {
  const outcomeId = recordIdSchema.parse(req.params.outcomeId);
  res.json(await deleteMeetingOutcome(outcomeId, viewerOf(req)));
}));

meetingOutcomesRouter.post('/meetings/outcomes/:outcomeId/promote-task', wrap(async (req, res) => {
  const outcomeId = recordIdSchema.parse(req.params.outcomeId);
  res.status(201).json(await promoteOutcomeToTask(outcomeId, viewerOf(req)));
}));

meetingOutcomesRouter.post('/meetings/outcomes/:outcomeId/promote-decision', wrap(async (req, res) => {
  const outcomeId = recordIdSchema.parse(req.params.outcomeId);
  res.status(201).json(await promoteOutcomeToDecision(outcomeId, viewerOf(req)));
}));

meetingOutcomesRouter.get('/dev/projects/:projectId/meeting-items', wrap(async (req, res) => {
  const projectId = recordIdSchema.parse(req.params.projectId);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listProjectMeetingItems(projectId, viewerOf(req)));
}));
