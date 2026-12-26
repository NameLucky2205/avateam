import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { readRoadmap } from '../dev/roadmap.js';
import { GOAL_STATES, saveRoadmapGoal } from '../dev/roadmap-goals.js';
import { boundedArray } from '../security/bounded-array.js';
import { createApiRouter, wrap } from './shared.js';

export const devRoadmapRouter = createApiRouter();

export const goalSchema = z.object({
  title: z.string().trim().min(1).max(200),
  quarter: z.string().regex(/^[1-9]\d{3}-Q[1-4]$/, 'Укажите квартал в формате 2027-Q1'),
  state: z.enum(GOAL_STATES),
  health: z.enum(['on_track','at_risk','off_track']).nullable(),
  projectIds: boundedArray(z.number().int().positive().safe(), 500),
}).strict();

devRoadmapRouter.get('/dev/roadmap', wrap(async (req, res) => {
  res.json(await readRoadmap(viewerOf(req)));
}));
devRoadmapRouter.post('/dev/roadmap/goals', wrap(async (req, res) => {
  res.status(201).json(await saveRoadmapGoal(viewerOf(req), goalSchema.parse(req.body)));
}));
devRoadmapRouter.put('/dev/roadmap/goals/:id', wrap(async (req, res) => {
  const id = z.coerce.number().int().positive().safe().parse(req.params.id);
  const { revision, ...input } = goalSchema.extend({ revision: z.number().int().positive() }).parse(req.body);
  res.json(await saveRoadmapGoal(viewerOf(req), input, { id, revision }));
}));
