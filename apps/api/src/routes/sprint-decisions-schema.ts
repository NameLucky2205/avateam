// Решения по незаконченным задачам при закрытии спринта — одни на спринт доски и доску-спринт.
import { z } from 'zod';
import { SPRINT_DROP_REASONS, type SprintDropReasonKey } from '@avateam/shared';
import { boundedArray } from '../security/bounded-array.js';

export const sprintDecisionsSchema = boundedArray(z.object({
  recordId: z.number().int().positive(),
  to: z.enum(['sprint', 'backlog', 'drop']),
  reason: z.enum(SPRINT_DROP_REASONS.map((r) => r.key) as [SprintDropReasonKey, ...SprintDropReasonKey[]]).optional(),
  note: z.string().trim().max(500, 'Пояснение — не длиннее 500 знаков').optional(),
  closeChildren: z.boolean().optional(),
}).strict(), 500);
