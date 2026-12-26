// HTTP-маршруты учёта сбоев на проде (GitLab #448).
import { z } from 'zod';
import {
  createDevIncidentSchema,
  DEV_INCIDENT_STATUSES,
  spawnDevIncidentTaskSchema,
  updateDevIncidentSchema,
} from '@avateam/shared';
import { viewerOf } from '../auth/middleware.js';
import {
  createDevIncident,
  deleteDevIncident,
  listDevIncidents,
  listIncidentProjects,
  listProjectDeploymentsForIncident,
  spawnDevIncidentTask,
  updateDevIncident,
} from '../dev/incidents.js';
import { createApiRouter, wrap } from './shared.js';

export const devIncidentsRouter = createApiRouter();

const positiveId = z.coerce.number().int().positive().safe();

const listQuerySchema = z.object({
  projectId: positiveId.optional(),
  status: z.enum(DEV_INCIDENT_STATUSES).optional(),
  days: z.coerce.number().int().min(1).max(3650).optional(),
  limit: z.coerce.number().int().min(1).max(300).optional(),
});

const deploymentsQuerySchema = z.object({
  projectId: positiveId,
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

// Статические маршруты регистрируем до параметрического /dev/incidents/:id.
devIncidentsRouter.get('/dev/incidents/projects', wrap(async (req, res) => {
  res.json(await listIncidentProjects(viewerOf(req)));
}));

devIncidentsRouter.get('/dev/incidents/deployments', wrap(async (req, res) => {
  const q = deploymentsQuerySchema.parse(req.query);
  res.json(await listProjectDeploymentsForIncident(q.projectId, viewerOf(req), q.limit));
}));

devIncidentsRouter.get('/dev/incidents', wrap(async (req, res) => {
  const q = listQuerySchema.parse(req.query);
  res.json(await listDevIncidents(viewerOf(req), q));
}));

devIncidentsRouter.post('/dev/incidents', wrap(async (req, res) => {
  const body = createDevIncidentSchema.parse(req.body ?? {});
  res.status(201).json(await createDevIncident(body, viewerOf(req)));
}));

devIncidentsRouter.patch('/dev/incidents/:id', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  const body = updateDevIncidentSchema.parse(req.body ?? {});
  res.json(await updateDevIncident(id, body, viewerOf(req)));
}));

devIncidentsRouter.post('/dev/incidents/:id/spawn-task', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  const body = spawnDevIncidentTaskSchema.parse(req.body ?? {});
  res.status(201).json(await spawnDevIncidentTask(id, body.kind, body.title, viewerOf(req)));
}));

devIncidentsRouter.delete('/dev/incidents/:id', wrap(async (req, res) => {
  const id = positiveId.parse(req.params.id);
  res.json(await deleteDevIncident(id, viewerOf(req)));
}));
