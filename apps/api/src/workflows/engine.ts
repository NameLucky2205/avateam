import { pool, tx, type Db } from '../db.js';
import {
  projectAction, projectEventMatches, projectRuleAuthor, projectTrigger, visibleProject, visibleProjectTask,
} from './project-rules.js';
import {
  setStatus,
  updateRecord,
  addComment,
  createRecord,
  getRecord,
  aiDraftForRecord,
  type Viewer,
} from '../records.js';
import { runWithActorPermissions } from '../permission-context.js';
import { actingRole } from '../auth/acting-role.js';
import { runAiAgent } from '../ai/agents.js';
import { evaluateConditions, type Conditions, type RecordContext } from '../automation/conditions.js';
import { deliverToClient, deliveryPayload, replyTargetOf, type Delivered } from '../channels/bots/reply.js';
import {
  createRun,
  finishRun,
  type Workflow,
  type WorkflowStep,
  type WorkflowStepLog,
  type WorkflowRunStatus,
} from './model.js';
import {
  getWorkflowCascadeDepth,
  runInWorkflowCascade,
} from './cascade.js';
import { log } from '../logger.js';
import { safeOutboundFetch, parsePublicHttpUrl } from '../security/outbound-http.js';

/** Дочерний логгер движка WORKFLOW. */
const lg = log('workflow');

// Движок WORKFLOW: последовательно исполняет шаги автоматизации, пишет пошаговый
// журнал и НИКОГДА не валит воркер. Каждый шаг обёрнут в try/catch — сбой шага
// фиксируется как failed в логе, оставшиеся шаги пропускаются.
//
// Действия переиспользуют готовые функции домена (records.ts) — set_status,
// set_field (updateRecord), add_comment, create_record, ai_draft_comment —
// оценку условий (automation/conditions.ts) и доставку ответов (channels/bots/reply.ts).
// http_request — best-effort внешний вызов с таймаутом и ограничением протокола.

// ─────────────────────────────────────────────────────────────────────────
// Константы безопасности/защиты
// ─────────────────────────────────────────────────────────────────────────

const MAX_STEPS = 30;               // защита от циклов/гигантских определений
const HTTP_TIMEOUT_MS = 5_000;      // таймаут внешнего вызова (SSRF-смягчение)
const HTTP_MAX_BODY_CHARS = 32_000; // потолок тела http_request

/** Контекст исполнения одного запуска workflow. */
export interface WorkflowExecContext {
  accountId: number;
  recordId?: number;
  triggerEvent: Record<string, unknown>;
  actorId?: number | null;
  systemActorId?: number | null;
  /** Контекст нажавшего/инициирующего пользователя (кнопка, ручной запуск). */
  viewer?: Viewer | null;
  /** Глубина каскада workflow (1 = первый запуск, 2 = вторичный каскад). */
  cascadeDepth?: number;
}

/** Итог запуска: статус, лог шагов и (опц.) текст ошибки. */
export interface WorkflowExecResult {
  runId: number;
  status: WorkflowRunStatus;
  steps: WorkflowStepLog[];
  error: string | null;
}

/** Снимок записи-триггера для шаблонизации и условий. */
interface TriggerRecord {
  id: number;
  title: string;
  status: string | null;
  data: Record<string, unknown>;
}

/** Состояние одного прогона (разделяется между последовательными шагами). */
interface ExecutionState {
  trigger: TriggerRecord | null;
  viewer: Viewer | null;
  lastAiDraft: string | null;
}

// ─────────────────────────────────────────────────────────────────────────
// Публичный вход
// ─────────────────────────────────────────────────────────────────────────

/**
 * Исполнить workflow. Создаёт run (running), прогоняет шаги, завершает run
 * итоговым статусом. Любая ошибка движка ловится и фиксируется в run как failed
 * — наружу (в воркер) ничего не пробрасывается.
 */
export async function executeWorkflow(
  workflow: Workflow,
  ctx: WorkflowExecContext,
  reservedRunId?: number
): Promise<WorkflowExecResult> {
  const cascadeDepth = ctx.cascadeDepth ?? Math.max(1, getWorkflowCascadeDepth() + 1);
  const enrichedCtx: WorkflowExecContext = { ...ctx, cascadeDepth };
  const execute = () => runInWorkflowCascade(
    { depth: cascadeDepth, workflowId: workflow.id },
    () => executeWorkflowInPermissionContext(workflow, enrichedCtx, reservedRunId)
  );
  return enrichedCtx.actorId == null ? execute() : runWithActorPermissions(enrichedCtx.actorId, execute);
}

async function executeWorkflowInPermissionContext(
  workflow: Workflow,
  ctx: WorkflowExecContext,
  reservedRunId?: number
): Promise<WorkflowExecResult> {
  const event = workflow.trigger.projectId != null
    ? { source: ctx.triggerEvent.source, projectId: workflow.trigger.projectId }
    : ctx.triggerEvent;
  const runId = reservedRunId ?? await createRun(ctx.accountId, workflow.id, event);
  const log: WorkflowStepLog[] = [];
  let status: WorkflowRunStatus = 'success';
  let error: string | null = null;

  try {
    if (workflow.trigger.projectId != null) {
      await executeProjectRule(workflow, ctx, log);
    } else {
      const loaded = ctx.recordId != null
        ? await loadTriggerRecord(ctx.recordId, ctx.actorId, ctx.viewer)
        : null;
      const state: ExecutionState = {
        trigger: loaded?.trigger ?? null,
        viewer: loaded?.viewer ?? ctx.viewer ?? null,
        lastAiDraft: null,
      };
      const budget = { remaining: MAX_STEPS };
      await runSteps(workflow.steps, { ...ctx, systemActorId: workflow.createdBy }, state, log, budget);
    }
    if (log.some((s) => s.status === 'failed')) status = 'failed';
  } catch (err) {
    status = 'failed';
    error = err instanceof Error ? err.message : 'Неизвестная ошибка движка';
    lg.error({ err, workflowId: workflow.id }, 'execution failed');
  }

  try {
    await finishRun(runId, status, log, error);
  } catch (err) {
    lg.error({ err, runId }, 'finishRun failed');
    status = 'failed';
    error = 'Не удалось сохранить результат запуска. Требуется сверка выполненных действий.';
  }

  return { runId, status, steps: log, error };
}

// ─────────────────────────────────────────────────────────────────────────
// Исполнение шагов
// ─────────────────────────────────────────────────────────────────────────

/**
 * Последовательно исполняет шаги. budget.remaining ограничивает общее число
 * исполненных шагов (включая вложенные then[]) — защита от циклов. Каждый шаг
 * обязателен. После сбоя в любой ветке не выполняем зависимые операции.
 */
async function runSteps(
  steps: WorkflowStep[],
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[],
  budget: { remaining: number }
): Promise<void> {
  for (const step of steps) {
    if (log.some(s => s.status === 'failed')) {
      log.push({ stepId: step.id, type: step.type, status: 'skipped', detail: 'Предыдущий обязательный шаг не выполнен' });
      continue;
    }
    if (budget.remaining <= 0) {
      log.push({ stepId: step.id, type: step.type, status: 'failed', detail: 'Превышен лимит шагов' });
      continue;
    }
    budget.remaining -= 1;
    try {
      await runStep(step, ctx, state, log, budget);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Неизвестная ошибка шага';
      log.push({ stepId: step.id, type: step.type, status: 'failed', detail });
      lg.error({ err }, `step ${step.type} (${step.id}) failed`);
    }
  }
}

/** Диспетчеризация одного шага по типу. Пишет результат в log. */
async function runStep(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[],
  budget: { remaining: number }
): Promise<void> {
  switch (step.type) {
    case 'set_status':
      return stepSetStatus(step, ctx, state, log);
    case 'set_field':
      return stepSetField(step, ctx, state, log);
    case 'add_comment':
      return stepAddComment(step, ctx, state.trigger, log);
    case 'create_record':
      return stepCreateRecord(step, ctx, state.trigger, log);
    case 'http_request':
      return stepHttpRequest(step, state.trigger, log);
    case 'ai_agent':
      return stepAiAgent(step, ctx, state, log);
    case 'ai_draft_comment':
      return stepAiDraftComment(step, ctx, state, log);
    case 'channel_reply':
      return stepChannelReply(step, ctx, state, log);
    case 'if':
      return stepIf(step, ctx, state, log, budget);
    default: {
      const unknown = step as { type?: string };
      log.push({
        stepId: step.id,
        type: String(unknown.type ?? 'unknown'),
        status: 'failed',
        detail: 'Неизвестный тип шага',
      });
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Реализации шагов
// ─────────────────────────────────────────────────────────────────────────

/** set_status: перевести запись-триггер в статус config.statusKey. */
async function stepSetStatus(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[]
): Promise<void> {
  const statusKey = asString(step.config.statusKey);
  if (!statusKey) throw new Error('set_status: не задан statusKey');
  const trigger = state.trigger;
  if (!trigger) throw new Error('set_status: нет записи-триггера');
  if (ctx.viewer) {
    await setStatus(trigger.id, statusKey, ctx.actorId ?? null, { role: ctx.viewer.role });
  } else {
    await setStatus(trigger.id, statusKey, ctx.actorId ?? null);
  }
  state.trigger = { ...trigger, status: statusKey };
  log.push({ stepId: step.id, type: step.type, status: 'success', detail: `Статус → ${statusKey}` });
}

/** Только из outbox или планировщика. Автор, адресат и проект не берутся из конфига шага. */
async function executeProjectRule(
  workflow: Workflow, ctx: WorkflowExecContext, log: WorkflowStepLog[],
): Promise<void> {
  const trigger = projectTrigger(workflow.trigger);
  const event = ctx.triggerEvent;
  if (ctx.actorId != null || ctx.viewer || event.source !== trigger.type || !workflow.active) {
    throw new Error('Для проектного правила недоступен ручной запуск');
  }
  if (trigger.type === 'record_event' && (ctx.recordId == null || !event.payload
    || !projectEventMatches(trigger, event.eventType, event.payload as Record<string, unknown>))) {
    throw new Error('Событие задачи не соответствует правилу');
  }

  const step = projectAction(trigger, workflow.steps);
  const stepId = workflow.steps[0]!.id;
  const viewer = await projectRuleAuthor(workflow, ctx.accountId);
  await runWithActorPermissions(viewer.userId, async () => {
    const project = await visibleProject(viewer, trigger.projectId);
    const taskId = trigger.type === 'schedule' ? trigger.targetTaskId : ctx.recordId;
    const task = taskId == null ? null : await visibleProjectTask(viewer, trigger.projectId, taskId);
    const actor = { ...ctx, actorId: viewer.userId, viewer };
    switch (step.type) {
      case 'set_field': {
        if (!task) throw new Error('Нужна задача проекта');
        const { fieldKey, value } = step.config;
        const config = { fieldKey, value: fieldKey === 'priority' ? Number(value) : value };
        return stepSetField({ id: stepId, type: step.type, config }, actor, {
          trigger: { id: task.id, title: task.title, status: task.statusKey, data: task.data ?? {} },
          viewer, lastAiDraft: null,
        }, log);
      }
      case 'create_record': {
        const dueAt = new Date(Date.now() + step.config.dueInDays * 86_400_000).toISOString();
        return stepCreateRecord({ id: stepId, type: step.type, config: {
          objectTypeKey: 'task', title: step.config.title, assigneeIds: [viewer.userId], dueAt, data: { _dev: true },
        } }, actor, null, log, { projectId: trigger.projectId, teamId: project.teamId ?? null });
      }
      case 'notify': {
        const { notify } = await import('../notifications.js');
        await notify(ctx.accountId, viewer.userId, 'workflow', step.config.text, taskId ?? trigger.projectId);
        log.push({ stepId, type: step.type, status: 'success', detail: 'Уведомление автору правила' });
        return;
      }
      case 'http_request':
        return stepHttpRequest({ id: stepId, type: step.type, config: {
          url: step.config.url, method: 'POST',
          bodyTemplate: JSON.stringify({ projectId: trigger.projectId, taskId: taskId ?? null, event: event.eventType ?? 'schedule' }),
        } }, null, log);
    }
  });
}

/** set_field: обновить поле в records.data через доменный updateRecord (валидация и права). */
async function stepSetField(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[]
): Promise<void> {
  const fieldKey = (asString(step.config.fieldKey) ?? asString(step.config.field))?.trim();
  if (!fieldKey) throw new Error('set_field: не задан fieldKey');
  const trigger = state.trigger;
  if (!trigger) throw new Error('set_field: нет записи-триггера');
  const rawValue = step.config.value;
  const value = typeof rawValue === 'string'
    ? renderTemplate(rawValue, trigger)
    : (rawValue === undefined ? null : rawValue);
  await updateRecord(trigger.id, { data: { [fieldKey]: value } }, ctx.actorId ?? null);
  state.trigger = { ...trigger, data: { ...trigger.data, [fieldKey]: value } };
  log.push({
    stepId: step.id,
    type: step.type,
    status: 'success',
    detail: clip(`${fieldKey} = ${formatStepValue(value)}`),
  });
}

/** add_comment: добавить комментарий с шаблонизацией {{title}}/{{id}}/{{status}}. */
async function stepAddComment(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  trigger: TriggerRecord | null,
  log: WorkflowStepLog[]
): Promise<void> {
  const rawText = asString(step.config.text);
  if (!rawText) throw new Error('add_comment: пустой текст');
  if (!trigger) throw new Error('add_comment: нет записи-триггера');
  const text = renderTemplate(rawText, trigger);
  // addComment требует числовой actorId (автора комментария). Системный запуск
  // (actorId=null) использует автора записи как fallback, иначе сам recordId-автора нет —
  // комментарий пишется от инициатора (actorId) или, при его отсутствии, от 0 невозможно:
  // addComment работает с числом, поэтому fallback на автора записи.
  const author = ctx.actorId ?? (await recordAuthor(trigger.id));
  if (author == null) throw new Error('add_comment: не удалось определить автора комментария');
  await addComment(trigger.id, text, author);
  log.push({ stepId: step.id, type: step.type, status: 'success', detail: clip(text) });
}

/** create_record: создать новую запись заданного типа (с шаблонизацией title и опц. parentFromTrigger). */
async function stepCreateRecord(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  trigger: TriggerRecord | null,
  log: WorkflowStepLog[],
  project?: { projectId: number; teamId: number | null },
): Promise<void> {
  const objectTypeKey = asString(step.config.objectTypeKey);
  if (!objectTypeKey) throw new Error('create_record: не задан objectTypeKey');
  const rawTitle = asString(step.config.title) ?? '';
  const title = trigger ? renderTemplate(rawTitle, trigger) : rawTitle;
  const data = step.config.data && typeof step.config.data === 'object' && !Array.isArray(step.config.data)
    ? (step.config.data as Record<string, unknown>)
    : {};
  const parentFromTrigger = step.config.parentFromTrigger === true;
  let parentId: number | undefined;
  if (parentFromTrigger) {
    if (!trigger) throw new Error('create_record: parentFromTrigger требует запись-триггер');
    parentId = trigger.id;
  } else {
    parentId = asNumber(step.config.parentId);
  }
  const rawAssignees = step.config.assigneeIds;
  const ids = Array.isArray(rawAssignees) ? rawAssignees
    : typeof rawAssignees === 'string' ? rawAssignees.split(',').map((x) => x.trim()).filter(Boolean) : [];
  const assigneeIds = ids.map(Number);
  if (assigneeIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('create_record: исполнители должны быть положительными ID пользователей');
  }
  const rawDue = asString(step.config.dueAt);
  const dueValue = rawDue && /^\d{4}-\d{2}-\d{2}$/.test(rawDue) ? `${rawDue}T23:59:59.999Z` : rawDue;
  const dueAt = dueValue && !Number.isNaN(Date.parse(dueValue)) ? new Date(dueValue).toISOString() : null;
  if (objectTypeKey === 'task' && (!assigneeIds.length || !dueAt)) {
    throw new Error('create_record: для задачи нужны исполнитель и срок');
  }
  const authorId = ctx.actorId ?? ctx.systemActorId ?? null;
  if (objectTypeKey === 'task' && !authorId) {
    throw new Error('create_record: у автоматизации нет действующего постановщика');
  }
  const created = await createRecord(
    {
      objectTypeKey,
      title,
      data,
      assigneeIds: [...new Set(assigneeIds)],
      ...project,
      dueAt,
      ...(parentId !== undefined ? { parentId } : {}),
    },
    authorId
  );
  log.push({
    stepId: step.id,
    type: step.type,
    status: 'success',
    detail: `Создана запись #${created?.id ?? '?'} (${objectTypeKey})`,
  });
}

/**
 * http_request: best-effort внешний POST/GET с таймаутом. Разрешены только
 * http/https (SSRF-смягчение). bodyTemplate шаблонизируется {{...}} из записи.
 * Сетевые ошибки и таймаут фиксируются как failed в логе.
 */
async function stepHttpRequest(
  step: WorkflowStep,
  trigger: TriggerRecord | null,
  log: WorkflowStepLog[]
): Promise<void> {
  const url = asString(step.config.url);
  if (!url) throw new Error('http_request: не задан url');
  const parsed = parseHttpUrl(url);
  const method = (asString(step.config.method) ?? 'POST').toUpperCase();
  const headers = toHeaders(step.config.headers);

  let body: string | undefined;
  const bodyTemplate = asString(step.config.bodyTemplate);
  if (bodyTemplate && method !== 'GET' && method !== 'HEAD') {
    body = trigger ? renderTemplate(bodyTemplate, trigger) : bodyTemplate;
    if (body.length > HTTP_MAX_BODY_CHARS) throw new Error('http_request: тело слишком велико');
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  try {
    const res = await safeOutboundFetch(parsed.toString(), {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const ok = res.status >= 200 && res.status < 300;
    log.push({
      stepId: step.id,
      type: step.type,
      status: ok ? 'success' : 'failed',
      detail: `${method} ${parsed.host} → HTTP ${res.status}`,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** ai_agent: вызвать ИИ-агента с промптом (опц. с подмешиванием записи-триггера). */
async function stepAiAgent(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[]
): Promise<void> {
  const promptRaw = asString(step.config.prompt);
  if (!promptRaw) throw new Error('ai_agent: пустой prompt');
  const agentId = asNumber(step.config.agentId);
  const trigger = state.trigger;
  const prompt = trigger ? renderTemplate(promptRaw, trigger) : promptRaw;
  // ИИ-агент выполняется под RBAC инициатора; системный запуск — owner (полный доступ).
  // isStaff=true: сценарий выполняется внутри компании. Внешний пользователь
  // сценарии не запускает — у него нет доступа к конструктору.
  const viewer: Viewer = state.viewer ?? {
    userId: ctx.actorId ?? 0,
    role: ctx.actorId ? 'member' : 'owner',
    isStaff: true,
  };
  // Шаг сценария — не разговор: памяти прошлых реплик у него нет и быть не должно.
  const result = await runAiAgent(prompt, viewer, agentId !== undefined ? { agentId } : {});
  log.push({ stepId: step.id, type: step.type, status: 'success', detail: clip(result.text) });
}

/**
 * ai_draft_comment: сгенерировать ИИ-черновик ответа через aiDraftForRecord,
 * сохранить его комментарием в ленте и положить текст в state.lastAiDraft
 * для последующего шага channel_reply (useLastAiDraft: true).
 */
async function stepAiDraftComment(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[]
): Promise<void> {
  const trigger = state.trigger;
  if (!trigger) throw new Error('ai_draft_comment: нет записи-триггера');
  const rawPrompt = asString(step.config.prompt);
  const prompt = rawPrompt ? renderTemplate(rawPrompt, trigger) : undefined;
  const viewer: Viewer = state.viewer ?? {
    userId: ctx.actorId ?? 0,
    role: ctx.actorId ? 'member' : 'owner',
    isStaff: true,
  };
  const { text: draft } = await aiDraftForRecord(trigger.id, viewer, prompt);
  const trimmed = draft.trim();
  if (!trimmed) throw new Error('ai_draft_comment: ИИ вернул пустой черновик');

  state.lastAiDraft = trimmed;

  // Запись черновика комментарием (как scenarios/operations.ts: допускает author_id = NULL
  // для входящих обращений из мессенджеров, помечается by='ai', draft=true).
  await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'comment', $3, $4)`,
    [trigger.id, ctx.actorId ?? null, trimmed, JSON.stringify({ by: 'ai', draft: true })]
  );

  log.push({ stepId: step.id, type: step.type, status: 'success', detail: clip(trimmed) });
}

/**
 * channel_reply: отправить ответ клиенту в исходный канал обращения через
 * channels/bots/reply.ts (совместимо с семантикой scenarios/operations.ts).
 * При useLastAiDraft: true берёт черновик из предшествующего ai_draft_comment.
 */
async function stepChannelReply(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[]
): Promise<void> {
  const trigger = state.trigger;
  if (!trigger) throw new Error('channel_reply: нет записи-триггера');

  const useLastAiDraft = step.config.useLastAiDraft === true;
  const rawText = asString(step.config.text);
  let text: string | undefined;

  if (useLastAiDraft) {
    text = state.lastAiDraft?.trim() || (rawText ? renderTemplate(rawText, trigger).trim() : undefined);
    if (!text) throw new Error('channel_reply: нет ИИ-черновика для отправки');
  } else {
    text = (rawText ? renderTemplate(rawText, trigger).trim() : undefined) || state.lastAiDraft?.trim();
    if (!text) {
      // is_hidden = false обязателен: внутренний комментарий не должен уходить клиенту.
      const last = (
        await pool.query(
          `SELECT text FROM record_actions
            WHERE record_id = $1 AND type = 'comment' AND text IS NOT NULL
              AND is_hidden = false
            ORDER BY id DESC LIMIT 1`,
          [trigger.id]
        )
      ).rows[0] as { text: string } | undefined;
      text = last?.text?.trim();
    }
    if (!text) throw new Error('channel_reply: нет текста для отправки');
  }

  const target = await replyTargetOf(pool, trigger.id);

  const message = text;
  let sent = false;
  let deliveryError: string | null = null;
  const sendAndLog = async (client?: Db): Promise<void> => {
    let delivered: Delivered | null = null;
    try {
      delivered = client
        ? await deliverToClient(target, message, trigger.id, client)
        : await deliverToClient(target, message, trigger.id);
      sent = true;
    } catch (error: unknown) {
      deliveryError = error instanceof Error ? error.message : 'Ответ не доставлен';
      lg.warn({ err: error, recordId: trigger.id }, 'channel_reply: ответ не доставлен');
    }

    const db: Db = client ?? pool;
    await db.query(
      `INSERT INTO record_actions (record_id, author_id, type, direction, channel, external_id, text, payload)
       VALUES ($1, $2, 'message', 'out', $3, $4, $5, $6)`,
      [
        trigger.id,
        ctx.actorId ?? null,
        target?.channel ?? null,
        target?.to ?? null,
        message,
        JSON.stringify({ by: 'scenario', source: 'workflow', sent, ...deliveryPayload(target, delivered) }),
      ]
    );
  };

  // Письмо попадает в очередь только вместе с действием. Вызов мессенджера
  // не держит транзакцию базы во время сетевого запроса.
  if (target?.channel === 'email') await tx(sendAndLog);
  else await sendAndLog();

  log.push({
    stepId: step.id,
    type: step.type,
    status: sent ? 'success' : 'failed',
    detail: sent
      ? `${target?.channel ?? 'channel'}: ${clip(text, 160)}`
      : `Не доставлено: ${clip(deliveryError ?? 'нет канала', 160)}`,
  });
}

/**
 * if: оценить условия (automation/conditions.ts) против записи-триггера; при
 * истине исполнить then[]. Без записи-триггера/условий — поведение evaluateConditions
 * (пустые условия истинны).
 */
async function stepIf(
  step: WorkflowStep,
  ctx: WorkflowExecContext,
  state: ExecutionState,
  log: WorkflowStepLog[],
  budget: { remaining: number }
): Promise<void> {
  const trigger = state.trigger;
  const conditions = toConditions(step.config.conditions);
  const recordCtx: RecordContext = trigger
    ? { status: trigger.status, title: trigger.title, data: trigger.data }
    : { status: null, title: '', data: {} };
  const passed = evaluateConditions(conditions, recordCtx);
  log.push({
    stepId: step.id,
    type: step.type,
    status: 'success',
    detail: passed ? 'Условие истинно' : 'Условие ложно',
  });
  if (passed && step.then && step.then.length) {
    await runSteps(step.then, ctx, state, log, budget);
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Вспомогательные функции
// ─────────────────────────────────────────────────────────────────────────

/** Загружает снимок записи-триггера (id/title/статус/data) и viewer инициатора. */
async function loadTriggerRecord(
  recordId: number,
  actorId?: number | null,
  explicitViewer?: Viewer | null
): Promise<{ trigger: TriggerRecord; viewer: Viewer } | null> {
  if (explicitViewer) {
    const record = await getRecord(recordId, explicitViewer);
    if (!record) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    return {
      trigger: { id: record.id, title: record.title ?? '', status: record.statusKey ?? null, data: record.data ?? {} },
      viewer: explicitViewer,
    };
  }
  if (actorId != null) {
    const user = (await pool.query<Pick<Viewer, 'role' | 'isStaff'>>(
      'SELECT role,is_staff AS "isStaff" FROM users WHERE id=$1 AND status=\'active\'', [actorId],
    )).rows[0];
    const resolvedViewer: Viewer | undefined = user
      ? { userId: actorId, role: actingRole(actorId, user.role), isStaff: user.isStaff }
      : undefined;
    const record = resolvedViewer && await getRecord(recordId, resolvedViewer);
    if (!record || !resolvedViewer) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    return {
      trigger: { id: record.id, title: record.title ?? '', status: record.statusKey ?? null, data: record.data ?? {} },
      viewer: resolvedViewer,
    };
  }
  const row = (await pool.query(
    `SELECT r.id, r.title, r.data, s.key AS "statusKey"
       FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1`,
    [recordId]
  )).rows[0] as { id: number; title: string | null; data: Record<string, unknown> | null; statusKey: string | null } | undefined;
  if (!row) return null;
  return {
    trigger: {
      id: row.id,
      title: row.title ?? '',
      status: row.statusKey,
      data: row.data ?? {},
    },
    viewer: { userId: 0, role: 'owner', isStaff: true },
  };
}

/** Автор записи (для add_comment при системном запуске без actorId). */
async function recordAuthor(recordId: number): Promise<number | null> {
  const row = (await pool.query('SELECT author_id AS "authorId" FROM records WHERE id = $1', [recordId]))
    .rows[0] as { authorId: number | null } | undefined;
  return row?.authorId ?? null;
}

/**
 * Простая шаблонизация {{title}}, {{id}}, {{status}} из записи-триггера. Иные
 * плейсхолдеры {{...}} оставляются как есть (не утечка внутренних данных).
 */
function renderTemplate(template: string, rec: TriggerRecord): string {
  return template.replace(/\{\{\s*(title|id|status)\s*\}\}/g, (_m, key: string) => {
    if (key === 'title') return rec.title;
    if (key === 'id') return String(rec.id);
    return rec.status ?? '';
  });
}

/** Разобрать и проверить URL http_request: только http/https. Бросает при нарушении. */
function parseHttpUrl(raw: string): URL {
  return parsePublicHttpUrl(raw);
}

/** Нормализовать config.headers в строковую карту (ключи в нижнем регистре). */
function toHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string') out[k.toLowerCase()] = v;
    }
  }
  return out;
}

/** Привести config.conditions к типу Conditions (с безопасными дефолтами). */
function toConditions(raw: unknown): Conditions {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    const logic = r.logic === 'OR' ? 'OR' : 'AND';
    const items = Array.isArray(r.items) ? (r.items as Conditions['items']) : [];
    return { logic, items };
  }
  return { logic: 'AND', items: [] };
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return undefined;
}

/** Обрезка длинного текста для журнала шага. */
function clip(text: string, max = 200): string {
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;
}

/** Краткое строковое представление значения поля для журнала шага set_field. */
function formatStepValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
