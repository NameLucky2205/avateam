// #622: подготовка карточки подтверждения create_record.
// Общая схема REST строгая, а инструмент дополнительно принимает шаблон и поля разработки.
import {
  normalizeTaskComponent, normalizeTaskDiscipline, normalizeTaskEnvironment,
  normalizeTaskSeverity, recordCreateSchema,
} from '@avateam/shared';
import { InvalidToolArgs } from '../mcp/args.js';
import { validateBugCreation } from '../mcp/agent-rules.js';
import { taskTemplateIdSchema } from '../task-template-presets.js';

const META = {
  severity: normalizeTaskSeverity,
  component: normalizeTaskComponent,
  environment: normalizeTaskEnvironment,
  discipline: normalizeTaskDiscipline,
} as const;

export function parseCreateRecordProposal(args: Record<string, unknown>): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...args };
  const templateId = rest.templateId;
  delete rest.templateId;

  const meta = Object.keys(META) as Array<keyof typeof META>;
  const hasMeta = meta.some((key) => rest[key] !== undefined);
  if (hasMeta) {
    const given = rest.data;
    if (given !== undefined && (given === null || typeof given !== 'object' || Array.isArray(given))) {
      throw new InvalidToolArgs('Поле "data" должно быть объектом');
    }
    const data: Record<string, unknown> = { ...((given ?? {}) as Record<string, unknown>) };
    for (const key of meta) {
      const value = rest[key];
      delete rest[key];
      if (value === undefined) continue;
      if (typeof value !== 'string') throw new InvalidToolArgs('Поле "' + key + '" должно быть строкой');
      if (value.trim() === '') {
        delete data[key];
        continue;
      }
      const normalized = META[key](value);
      if (!normalized) throw new InvalidToolArgs('Недопустимое значение поля "' + key + '": ' + value);
      data[key] = normalized;
    }
    rest.data = data;
  }

  const parsed = recordCreateSchema.parse(rest) as Record<string, unknown>;
  if (templateId !== undefined) {
    const template = taskTemplateIdSchema.safeParse(templateId);
    if (!template.success || parsed.objectTypeKey !== 'task') {
      throw new InvalidToolArgs('Укажите номер шаблона задачи или bug, spec, retro');
    }
    const data = parsed.data as Record<string, unknown>;
    if (template.data === 'bug') {
      const bug = validateBugCreation({ objectTypeKey: 'task', data: { ...data, isBug: true } });
      if (!bug.ok) throw new InvalidToolArgs(bug.message);
    }
    return { ...parsed, templateId: template.data };
  }
  return parsed;
}
