import { z } from 'zod';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { getRecord, type Viewer } from '../records.js';
import { hasPermissionRole } from '../permission-context.js';
import { parsePublicHttpUrl } from '../security/outbound-http.js';
import type { Workflow, WorkflowStep, WorkflowTrigger } from './model.js';
import { parseSchedule, SCHEDULE_HELP } from './schedule.js';

const id = z.number().int().positive().safe();
const field = z.enum(['priority', 'severity', 'component', 'environment']);
const triggerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('record_event'), projectId: id, objectTypeKey: z.literal('task'),
    event: z.enum(['created', 'field_changed']), fieldKey: field.optional(),
  }).strict(),
  z.object({
    type: z.literal('schedule'), projectId: id, cron: z.string().trim().min(1).max(200), targetTaskId: id.optional(),
  }).strict(),
]);

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export function projectTrigger(raw: unknown) {
  const trigger = triggerSchema.parse(raw);
  if (trigger.type === 'schedule') {
    if (!parseSchedule(trigger.cron)) fail(`Проверьте расписание. ${SCHEDULE_HELP}`);
  } else if ((trigger.event === 'field_changed') !== !!trigger.fieldKey) {
    fail('Для события изменения поля выберите одно поле задачи');
  }
  return trigger;
}

// В проектном правиле одно действие. Привязка, адресат и исполнитель вычисляются
// сервером. Нельзя подмешать сторонний parentId, projectId, заголовки или ветвление.
const literal = z.string().trim().min(1).max(500).refine(s => !s.includes('{{'), 'Введите обычный текст');
const stepSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_field'), config: z.object({ fieldKey: field, value: literal }).strict() }),
  z.object({ type: z.literal('create_record'), config: z.object({ title: literal, dueInDays: z.number().int().min(1).max(365) }).strict() }),
  z.object({ type: z.literal('notify'), config: z.object({ text: literal }).strict() }),
  z.object({ type: z.literal('http_request'), config: z.object({ url: z.string().trim().min(1).max(2000) }).strict() }),
]);

export function projectAction(trigger: WorkflowTrigger, steps: WorkflowStep[]) {
  if (steps.length !== 1 || steps[0]?.then) fail('Выберите одно действие для правила проекта');
  const step = stepSchema.parse(steps[0]);
  if (step.type === 'set_field') {
    const { fieldKey, value } = step.config;
    if (trigger.fieldKey === fieldKey) fail('Выберите другое поле для изменения, чтобы правило не запускало само себя');
    if (fieldKey === 'priority' && !/^[123]$/.test(value)) fail('Приоритет должен быть от 1 до 3');
    if (fieldKey === 'severity' && !/^P[0-3]$/.test(value)) fail('Критичность должна быть от P0 до P3');
    if (trigger.type === 'schedule' && !trigger.targetTaskId) fail('Для изменения поля по расписанию нужна задача проекта');
  } else if (trigger.targetTaskId != null) {
    fail('Номер задачи нужен только для изменения поля');
  }
  if (step.type === 'http_request') {
    try {
      if (parsePublicHttpUrl(step.config.url).protocol !== 'https:') fail('Для вебхука требуется HTTPS');
    } catch { fail('Укажите публичный HTTPS-адрес вебхука без логина и пароля'); }
  }
  return step;
}

export async function visibleProject(viewer: Viewer, projectId: number) {
  if (!viewer.isStaff || (viewer.role !== 'owner' && viewer.role !== 'admin') || hasPermissionRole()) {
    fail('Нет доступа к правилам проекта', 403);
  }
  const project = await getRecord(projectId, viewer);
  if (!project || project.objectTypeKey !== 'project' || project.deletedAt) fail('Проект не найден', 404);
  return project;
}

export async function visibleProjectTask(viewer: Viewer, projectId: number, taskId: number) {
  const task = await getRecord(taskId, viewer);
  if (!task || task.objectTypeKey !== 'task' || task.projectId !== projectId || task.deletedAt) {
    fail('Задача проекта не найдена', 404);
  }
  return task;
}

export async function validateProjectRule(
  viewer: Viewer, projectId: number | undefined, trigger: WorkflowTrigger, steps: WorkflowStep[],
): Promise<void> {
  if (projectId !== trigger.projectId) fail('Область правила должна совпадать с проектом');
  if (projectId == null) return;
  await visibleProject(viewer, projectId);
  projectAction(trigger, steps);
  if (trigger.targetTaskId != null) await visibleProjectTask(viewer, projectId, trigger.targetTaskId);
}

export function projectEventMatches(trigger: WorkflowTrigger, eventType: unknown, payload: Record<string, unknown>): boolean {
  if (trigger.type !== 'record_event' || eventType !== 'record.' + trigger.event) return false;
  const changed = payload.actualChanged ?? payload.changed;
  return trigger.event === 'created' || (trigger.event === 'field_changed' && !!trigger.fieldKey
    && Array.isArray(changed) && changed.includes(trigger.fieldKey));
}

/** Фоновый запуск не наследует прав системного пользователя. Перед каждым действием
 * сверяем автора, активность и содержимое правила после извлечения события из очереди. */
export async function projectRuleAuthor(workflow: Workflow, acc: number): Promise<Viewer> {
  if (!workflow.createdBy || acc !== await accountId()) fail('Автор правила недоступен', 403);
  const author = (await pool.query<{ role: Viewer['role']; isStaff: boolean }>(
    `SELECT u.role, u.is_staff AS "isStaff" FROM workflows w
       JOIN users u ON u.account_id=w.account_id AND u.id=w.created_by
      WHERE w.account_id=$1 AND w.id=$2 AND w.active AND w.created_by=$3
        AND w.trigger=$4::jsonb AND w.steps=$5::jsonb
        AND u.status='active' AND u.is_staff AND u.permission_role_id IS NULL AND u.role IN ('owner','admin')`,
    [acc, workflow.id, workflow.createdBy, JSON.stringify(workflow.trigger), JSON.stringify(workflow.steps)],
  )).rows[0];
  if (!author) fail('Правило отключено, изменено или автору закрыт доступ', 403);
  return { ...author, userId: workflow.createdBy };
}
