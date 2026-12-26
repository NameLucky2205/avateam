import { pool } from './db.js';
import { accountId, getObjectTypeByKey, initialStatus } from './metamodel.js';
import { can } from './permissions.js';
import { checkRecordCreate, createRecord, getRecord, type Viewer } from './records.js';
import { recordCreateSchema, type RecordCreate } from '@avateam/shared';
import { datesTimeZone } from './user-timezone.js';
import { normalizeRecordDate } from './record-dates.js';
import { computeCalcForRecord } from './calc.js';
import { emit } from './events.js';
import { notifyMany } from './notifications.js';
import { bugTemplateData, taskPresetSchema, taskPresets, type TaskTemplateId } from './task-template-presets.js';
import { finishTaskTemplate, type TemplateRecord, flattenTemplate, parseTaskTemplate, templateNodeData, type TaskTemplateNode } from './task-template-rules.js';

export interface TaskTemplate {
  id: TaskTemplateId;
  name: string;
  body: TaskTemplateNode;
  projectId: number | null;
  createdBy: number | null;
}

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

async function assertTaskCreation(viewer: Viewer): Promise<void> {
  if (viewer.isStaff === false || !(await can('task', viewer.role, 'create'))) fail('Создание задач недоступно', 403);
}

async function projectForTemplate(viewer: Viewer, projectId: number | null) {
  if (projectId == null) return null;
  const project = await getRecord(projectId, viewer);
  if (!project || project.objectTypeKey !== 'project' || project.deletedAt) fail('Проект не найден', 404);
  return project;
}

function presetBody(key: keyof typeof taskPresets): TaskTemplateNode {
  const { title, checklist } = taskPresets[key];
  return { preset: key, title, checklist: [...checklist], children: [] };
}

async function assertTemplateParent(viewer: Viewer, parentId: number, projectId: number | null) {
  await assertTaskCreation(viewer);
  const parent = await getRecord(parentId, viewer);
  if (!parent || parent.deletedAt || !['deal', 'contract'].includes(parent.objectTypeKey)) fail('Запись не найдена', 404);
  if (!parent.rights?.edit || !parent.rights?.addChild) fail('Создание подзадач недоступно', 403);
  // При отсутствии projectId createRecord наследует проект родителя. Проверить его нужно до выбора шаблона.
  if ((parent.projectId ?? null) !== projectId) fail('Проект записи изменился. Обновите карточку', 409);
}

export async function listTaskTemplates(viewer: Viewer, projectId: number | null = null, parentId?: number): Promise<TaskTemplate[]> {
  if (parentId != null) await assertTemplateParent(viewer, parentId, projectId);
  if (viewer.isStaff === false) fail('Шаблоны доступны сотрудникам', 403);
  await projectForTemplate(viewer, projectId);
  const saved = await pool.query<TaskTemplate>(`SELECT id,name,body,project_id AS "projectId",
      created_by AS "createdBy",updated_at AS "updatedAt"
    FROM task_templates WHERE account_id=$1 AND (project_id IS NULL OR project_id=$2)
    ORDER BY project_id NULLS LAST,lower(name),id`, [await accountId(), projectId]);
  return [
    ...taskPresetSchema.options.map(id => ({
      id, name: taskPresets[id].name, body: presetBody(id), createdBy: null, projectId: null,
    })),
    ...saved.rows,
  ];
}

export async function saveTaskTemplate(
  viewer: Viewer, name: string, raw: unknown, id?: number, projectId: number | null = null,
): Promise<TaskTemplate[]> {
  await assertTaskCreation(viewer);
  await projectForTemplate(viewer, projectId);
  const body = parseTaskTemplate(raw);
  const acc = await accountId();
  if (id == null) {
    await pool.query('INSERT INTO task_templates(account_id,name,body,created_by,project_id) VALUES($1,$2,$3::jsonb,$4,$5)',
      [acc, name, JSON.stringify(body), viewer.userId, projectId]);
  } else {
    // Область существующего шаблона неизменна. Иначе правка могла раскрыть закрытый проект всему аккаунту.
    const result = await pool.query(`UPDATE task_templates SET name=$3,body=$4::jsonb,updated_at=now()
      WHERE id=$1 AND account_id=$2 AND (created_by=$5 OR $6::boolean)
        AND project_id IS NOT DISTINCT FROM $7::bigint`,
    [id, acc, name, JSON.stringify(body), viewer.userId, viewer.role === 'owner' || viewer.role === 'admin', projectId]);
    if (!result.rowCount) fail('Шаблон недоступен для изменения', 404);
  }
  return listTaskTemplates(viewer, projectId);
}

export async function deleteTaskTemplate(viewer: Viewer, id: number, projectId: number | null = null): Promise<void> {
  await assertTaskCreation(viewer);
  await projectForTemplate(viewer, projectId);
  const result = await pool.query(`DELETE FROM task_templates WHERE id=$1 AND account_id=$2
      AND (created_by=$3 OR $4::boolean) AND project_id IS NOT DISTINCT FROM $5::bigint`,
    [id, await accountId(), viewer.userId, viewer.role === 'owner' || viewer.role === 'admin', projectId]);
  if (!result.rowCount) fail('Шаблон недоступен для удаления', 404);
}

/** Подготовить шаблон для обычного createRecord. Он проверит поля, ссылки и права на родителя
 * и вернёт карточку с учётом видимости полей. Подзадачи вставляем в его же транзакции. */
export async function prepareTaskTemplate(
  viewer: Viewer, templateId: TaskTemplateId, input: Omit<RecordCreate, 'title'> & { title?: string },
): Promise<{ record: TemplateRecord; created: number }> {
  await assertTaskCreation(viewer);
  if (input.objectTypeKey !== 'task') fail('Шаблон применим только к задаче');
  if (!input.assigneeIds.length) fail('У задачи должен быть исполнитель');
  if (!input.dueAt) fail('Укажите срок задачи');
  const projectId = input.projectId ?? null;
  const project = await projectForTemplate(viewer, projectId);
  const acc = await accountId();
  let root: TaskTemplateNode;
  if (typeof templateId === 'string') {
    root = presetBody(templateId);
  } else {
    const stored = (await pool.query(`SELECT body FROM task_templates
      WHERE id=$1 AND account_id=$2 AND (project_id IS NULL OR project_id=$3)`, [templateId, acc, projectId])).rows[0];
    if (!stored) fail('Шаблон не найден', 404);
    root = parseTaskTemplate(stored.body);
  }

  if (input.assigneeIds.some(id => !Number.isSafeInteger(id) || id < 1)) fail('Некорректный исполнитель');
  const assigneeIds = [...new Set(input.assigneeIds)];
  const dueAt = normalizeRecordDate(input.dueAt, 'due', await datesTimeZone(viewer.userId));
  if (!dueAt || !Number.isFinite(Date.parse(dueAt))) fail('Укажите срок задачи');
  const record: TemplateRecord = recordCreateSchema.parse({
    ...input, title: input.title ?? root.title, dueAt, assigneeIds,
    ...(project?.teamId != null ? { teamId: project.teamId } : {}),
    data: {
      ...input.data, ...templateNodeData(root),
      ...(root.preset === 'bug' ? bugTemplateData(input.data) : {}),
    },
  });
  const children = flattenTemplate(root).slice(1);
  const ot = children.length ? await getObjectTypeByKey('task') : null;
  if (children.length && !ot) fail('Тип задачи не найден');
  const prepared = new Map<TaskTemplateNode, Record<string, unknown>>();
  for (const node of children) {
    const data = templateNodeData(node);
    await checkRecordCreate({ objectTypeKey: 'task', title: node.title, data, assigneeIds, dueAt, projectId }, viewer.userId);
    prepared.set(node, { ...data, ...await computeCalcForRecord(ot!, data, null) });
  }

  record[finishTaskTemplate] = async (db, rootId, savedProjectId, teamId) => {
    const logTemplate = (id: number) => db.query(
      `INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4::jsonb)`,
      [id, viewer.userId, 'создал задачу из шаблона', JSON.stringify({ kind: 'template', templateId })],
    );
    await logTemplate(rootId);
    if (!ot) return;
    const status = initialStatus(ot);
    const create = async (node: TaskTemplateNode, parentId: number): Promise<void> => {
      const row = (await db.query(`INSERT INTO records(account_id,object_type_id,title,status_id,project_id,parent_id,
        author_id,team_id,data,due_at,sla_deadline_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,
          CASE WHEN $11::int IS NULL THEN NULL ELSE now()+make_interval(mins=>$11::int) END) RETURNING id`,
      [acc, ot.id, node.title, status?.id ?? null, savedProjectId, parentId, viewer.userId, teamId,
        JSON.stringify(prepared.get(node)), dueAt, status?.time_limit_minutes ?? null])).rows[0];
      const recordId = Number(row.id);
      for (const userId of assigneeIds) {
        await db.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'assignee')", [recordId, userId]);
      }
      await logTemplate(recordId);
      await db.query(`INSERT INTO record_actions(record_id,author_id,type,text,payload) VALUES($1,$2,'system',$3,$4::jsonb)`,
        [parentId, viewer.userId, `добавил подзадачу #${recordId} «${node.title}»`,
          JSON.stringify({ kind: 'child', action: 'added', childId: recordId })]);
      await notifyMany(acc, assigneeIds.filter((uid) => uid !== viewer.userId), 'assigned', `Вам поставили задачу: «${node.title}»`, recordId, db);
      await emit(db, { accountId: acc, aggregateType: 'record', aggregateId: recordId, type: 'record.created',
        payload: { objectTypeKey: 'task', templateId }, actorId: viewer.userId });
      for (const child of node.children) await create(child, recordId);
    };
    for (const child of root.children) await create(child, rootId);
  };
  return { record, created: children.length + 1 };
}

export interface ApplyTaskTemplate {
  parentId?: number;
  title?: string;
  dueAt: string;
  assigneeIds?: number[];
  projectId?: number | null;
  bug?: Record<string, unknown>;
}

export async function applyTaskTemplate(viewer: Viewer, templateId: TaskTemplateId, input: ApplyTaskTemplate) {
  const { bug, ...task } = input;
  const projectId = task.projectId ?? null;
  if (task.parentId != null) await assertTemplateParent(viewer, task.parentId, projectId);
  const { record, created } = await prepareTaskTemplate(viewer, templateId, {
    ...task, objectTypeKey: 'task', data: bug ?? {}, assigneeIds: task.assigneeIds ?? [viewer.userId],
  });
  if (task.parentId != null) {
    const finish = record[finishTaskTemplate]!;
    const acc = await accountId();
    // Не создавать дерево в другом проекте, если карточку перенесли между проверкой и INSERT.
    record[finishTaskTemplate] = async (db, rootId, savedProjectId, teamId) => {
      const current = await db.query(
        `SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id
          WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL
            AND ot.key IN ('deal','contract') AND r.project_id IS NOT DISTINCT FROM $3::bigint
          FOR SHARE OF r`, [task.parentId, acc, projectId]);
      if (!current.rowCount || savedProjectId !== projectId) fail('Запись изменилась. Обновите карточку', 409);
      await finish(db, rootId, savedProjectId, teamId);
    };
  }
  const result = await createRecord(record, viewer.userId);
  return { id: Number(result.id), created };
}
