import { z } from 'zod';
import type { RecordCreate } from '@avateam/shared';
import type { PoolClient } from 'pg';
import { taskPresetSchema, type TaskPreset } from './task-template-presets.js';
import { assertExternalArrayLength, boundedArray } from './security/bounded-array.js';
import { parseRecurrence, type Recurrence } from './record-recurrence.js';

// Служебная функция доступна только серверу. В JSON передать Symbol невозможно.
export const finishTaskTemplate = Symbol('finishTaskTemplate');
export type TemplateRecord = RecordCreate & {
  [finishTaskTemplate]?: (db: PoolClient, rootId: number, projectId: number | null, teamId: number | null) => Promise<void>;
};

export interface TaskTemplateNode {
  preset?: TaskPreset;
  title: string;
  checklist: string[];
  children: TaskTemplateNode[];
  recurrence?: Recurrence;
}

const nodeSchema: z.ZodType<TaskTemplateNode, z.ZodTypeDef, unknown> = z.lazy(() => z.object({
  title: z.string().trim().min(1, 'Назовите задачу').max(300),
  preset: taskPresetSchema.optional(),
  checklist: boundedArray(z.string().trim().min(1).max(1000), 100).default([]),
  children: boundedArray(nodeSchema, 30).default([]),
  recurrence: z.unknown().optional().transform((raw, ctx) => {
    if (raw == null) return undefined;
    const parsed = parseRecurrence({ recurrence: raw });
    if (!parsed) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Проверьте правило повтора' });
    return parsed ?? undefined;
  }),
}));

/** Ограничиваем дерево до обхода: огромная/глубокая структура не попадёт в recursive schema. */
export function parseTaskTemplate(raw: unknown): TaskTemplateNode {
  const queue: Array<{ node: unknown; depth: number }> = [{ node: raw, depth: 0 }];
  let count = 0;
  while (queue.length) {
    const next = queue.shift()!;
    count += 1;
    if (count > 100 || next.depth > 10) {
      throw Object.assign(new Error('В шаблоне допустимо до 100 задач и 10 уровней подзадач'), { status: 400 });
    }
    if (next.node && typeof next.node === 'object' && Array.isArray((next.node as Record<string, unknown>).children)) {
      assertExternalArrayLength((next.node as { children: unknown[] }).children, 30, 'children');
      for (const child of (next.node as { children: unknown[] }).children) queue.push({ node: child, depth: next.depth + 1 });
    }
  }
  const root = nodeSchema.parse(raw);
  if (flattenTemplate(root).slice(1).some(node => node.preset)) {
    throw Object.assign(new Error('Готовый шаблон можно выбрать только для основной задачи'), { status: 400 });
  }
  return root;
}

export function templateNodeData(node: TaskTemplateNode): Record<string, unknown> {
  return {
    checklist: node.checklist.map((text) => ({ text, done: false })),
    ...(node.recurrence ? { recurrence: { ...node.recurrence, occurrence: 1 } } : {}),
  };
}

export function flattenTemplate(node: TaskTemplateNode): TaskTemplateNode[] {
  return [node, ...node.children.flatMap(flattenTemplate)];
}
