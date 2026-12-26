import { z } from 'zod';
import type { PoolClient } from 'pg';
import { sectionAllowed, sectionsOfUser } from '../sections.js';
import { createRecord, type Viewer } from '../records.js';
import { prepareTaskTemplate } from '../task-templates.js';
import { finishTaskTemplate } from '../task-template-rules.js';
import { bugTemplateFieldsSchema } from '../task-template-presets.js';

export const intakeBugSchema = bugTemplateFieldsSchema.pick({ steps: true, expected: true }).extend({
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict();

/** К репорту привязывается только номер задачи. Скриншот и журнал доступны по правам консоли. */
export async function createIntakeBug(
  viewer: Viewer,
  acc: number,
  assignee: number | null,
  description: string,
  input: z.infer<typeof intakeBugSchema>,
  insertReport: (client: PoolClient, recordId: number) => Promise<number>,
): Promise<{ id: number; taskId: number }> {
  if (!viewer.isStaff) throw Object.assign(new Error('Создание задач доступно сотрудникам'), { status: 403 });
  if (!sectionAllowed(await sectionsOfUser(viewer.userId), 'dev')) {
    throw Object.assign(new Error('Нет доступа к разделу «Разработка»'), { status: 403 });
  }
  if (!assignee) throw Object.assign(new Error('Не назначен ответственный за репорты'), { status: 409 });
  if (!description.trim()) throw Object.assign(new Error('Укажите фактический результат'), { status: 400 });
  const { record } = await prepareTaskTemplate(viewer, 'bug', {
    objectTypeKey: 'task', title: description.trim().replace(/\s+/g, ' ').slice(0, 170),
    dueAt: input.dueAt, assigneeIds: [assignee],
    data: { _dev: true, steps: input.steps, expected: input.expected, actual: description.trim() },
  });
  const finish = record[finishTaskTemplate];
  let reportId = 0;
  record[finishTaskTemplate] = async (client, id, projectId, teamId) => {
    await finish?.(client, id, projectId, teamId);
    reportId = await insertReport(client, id);
    await client.query(
      `INSERT INTO dev_intake_state (record_id, account_id, state) VALUES ($1, $2, 'open')`,
      [id, acc],
    );
    await client.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1, $2, 'system', $3, $4::jsonb)`,
      [id, viewer.userId, `Диагностика в консоли багов, репорт №${reportId}`,
        JSON.stringify({ kind: 'bug_report', reportId })],
    );
  };
  const task = await createRecord(record, viewer.userId);
  return { id: reportId, taskId: Number(task.id) };
}
