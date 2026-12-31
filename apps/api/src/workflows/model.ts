import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import { hasPermissionRole, runWithActorPermissions } from '../permission-context.js';
import { parseSchedule, SCHEDULE_HELP } from './schedule.js';
import { projectTrigger, validateProjectRule, visibleProject } from './project-rules.js';
import { t } from '@avateam/shared';

// CRUD конструктора WORKFLOW + журнал запусков. Всё скоупится account_id (изоляция
// аккаунтов). Чтение и изменение — только владелец и администратор без
// дополнительного ограничения (см. assertAdmin). Создание/чтение
// run-ов вызывается движком (engine.ts) и роутером (manual-запуск, история).

// ─────────────────────────────────────────────────────────────────────────
// Контракт (фронт пишется ровно под него)
// ─────────────────────────────────────────────────────────────────────────

/** Тип триггера workflow. */
export type WorkflowTriggerType = 'record_event' | 'manual' | 'schedule';

/** Доменное событие записи, на которое реагирует record_event-триггер. */
export type WorkflowRecordEvent =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'field_changed'
  | 'message_received'
  | 'sla_breached';

/** Триггер workflow. Поля заполняются по type (record_event/manual/schedule). */
export interface WorkflowTrigger {
  type: WorkflowTriggerType;
  projectId?: number;
  fieldKey?: string;
  targetTaskId?: number;
  objectTypeKey?: string;
  event?: WorkflowRecordEvent;
  cron?: string;
  /** ISO-метка последнего включения или изменения расписания (#561). */
  scheduleAnchoredAt?: string;
}

/** Тип шага автоматизации. 'if' — ветвление с then[]. */
export type WorkflowStepType =
  | 'set_status'
  | 'set_field'
  | 'notify'
  | 'add_comment'
  | 'create_record'
  | 'http_request'
  | 'ai_agent'
  | 'ai_draft_comment'
  | 'channel_reply'
  | 'if';

/** Типизированные конфигурации новых/расширенных шагов автоматизации. */
export interface SetFieldStepConfig {
  fieldKey: string;
  value: unknown;
}

export interface ChannelReplyStepConfig {
  text?: string;
  useLastAiDraft?: boolean;
}

export interface AiDraftCommentStepConfig {
  prompt?: string;
}

export interface CreateRecordStepConfig {
  objectTypeKey: string;
  title?: string;
  data?: Record<string, unknown>;
  assigneeIds?: number[] | string;
  dueAt?: string;
  parentFromTrigger?: boolean;
  parentId?: number;
}

/** Один шаг workflow. config зависит от type; then[] исполняется для 'if' при истине. */
export interface WorkflowStep {
  id: string;
  type: WorkflowStepType;
  config: Record<string, unknown>;
  then?: WorkflowStep[];
}

/** Полное определение workflow (как отдаётся фронту). */
export interface Workflow {
  id: number;
  name: string;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
  active: boolean;
  createdAt: string;
  createdBy: number | null;
}

/** Статус одного шага в журнале запуска. */
export type WorkflowStepStatus = 'success' | 'failed' | 'skipped';

/** Запись пошагового лога запуска. */
export interface WorkflowStepLog {
  stepId: string;
  type: string;
  status: WorkflowStepStatus;
  detail: string;
}

/** Статус запуска workflow. */
export type WorkflowRunStatus = 'success' | 'failed' | 'running';

/** Журнальная запись запуска (как отдаётся фронту). */
export interface WorkflowRun {
  id: number;
  workflowId: number;
  status: WorkflowRunStatus;
  stepLog: WorkflowStepLog[];
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

/**
 * Входные данные создания workflow. trigger/steps приходят с границы системы
 * (HTTP) и валидируются нормализаторами (normalizeTrigger/normalizeSteps),
 * поэтому здесь приняты как unknown — не доверяем форме до нормализации.
 */
export interface WorkflowCreateInput {
  name: string;
  trigger: unknown;
  steps?: unknown;
  active?: boolean;
}

/** Частичное обновление workflow (поля проходят те же нормализаторы). */
export interface WorkflowUpdateInput {
  name?: string;
  trigger?: unknown;
  steps?: unknown;
  active?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// Внутренние строки БД
// ─────────────────────────────────────────────────────────────────────────

interface WorkflowRow {
  id: number;
  name: string;
  trigger: unknown;
  steps: unknown;
  active: boolean;
  createdAt: Date;
  createdBy: number | null;
}

interface WorkflowRunRow {
  id: number;
  workflowId: number;
  status: string;
  stepLog: unknown;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
}

// ─────────────────────────────────────────────────────────────────────────
// Нормализация/валидация (граница системы — не доверяем входу и БД)
// ─────────────────────────────────────────────────────────────────────────

const MAX_NAME_LEN = 200;
const MAX_STEPS_JSON = 64_000; // защита от гигантских определений в JSONB

/** owner/admin требуется для изменения автоматизаций (административное действие). */
export async function assertAdmin(viewer: Viewer): Promise<void> {
  await runWithActorPermissions(viewer.userId, () => {
    if (viewer.role !== 'owner' && (viewer.role !== 'admin' || hasPermissionRole())) {
      throw Object.assign(new Error('Автоматизации доступны владельцу и администратору без дополнительного ограничения'), { status: 403 });
    }
  });
}

function normalizeName(raw: string): string {
  const value = raw.trim().slice(0, MAX_NAME_LEN);
  if (!value) throw Object.assign(new Error('Нужно имя автоматизации'), { status: 400 });
  return value;
}

/** Привести произвольное значение к строке-литералу из набора (или undefined). */
function asEnum<T extends string>(raw: unknown, allowed: readonly T[]): T | undefined {
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : undefined;
}

const TRIGGER_TYPES: readonly WorkflowTriggerType[] = ['record_event', 'manual', 'schedule'];
const RECORD_EVENTS: readonly WorkflowRecordEvent[] = [
  'created',
  'updated',
  'status_changed',
  'field_changed',
  'message_received',
  'sla_breached',
];

/**
 * Разбор триггера с границы системы.
 *
 * Расписание проверяем ЗДЕСЬ: раньше строку принимали любую, а планировщик
 * непонятную молча пропускал — воркфлоу сохранялся «активным» и не запускался
 * ни разу. Лучше отказать при сохранении и назвать поддерживаемые формы.
 */
export function normalizeTrigger(raw: unknown): WorkflowTrigger {
  if (!raw || typeof raw !== 'object') {
    throw Object.assign(new Error('Некорректный триггер'), { status: 400 });
  }
  const r = raw as Record<string, unknown>;
  if ('projectId' in r) return projectTrigger(r);
  const type = asEnum(r.type, TRIGGER_TYPES);
  if (!type) throw Object.assign(new Error('Неизвестный тип триггера'), { status: 400 });

  const trigger: WorkflowTrigger = { type };
  if (type === 'record_event') {
    if (typeof r.objectTypeKey === 'string' && r.objectTypeKey.trim()) {
      trigger.objectTypeKey = r.objectTypeKey.trim();
    }
    const event = asEnum(r.event, RECORD_EVENTS);
    if (event) trigger.event = event;
  }
  if (type === 'schedule') {
    const cron = typeof r.cron === 'string' ? r.cron.trim() : '';
    if (!cron) {
      throw Object.assign(
        new Error(t('Не задано расписание. {v0}', { v0: SCHEDULE_HELP })), { status: 400 }
      );
    }
    if (!parseSchedule(cron)) {
      throw Object.assign(
        new Error(t('Расписание «{v0}» не распознано. {v1}', { v0: cron, v1: SCHEDULE_HELP })), { status: 400 }
      );
    }
    trigger.cron = cron;
  }
  return trigger;
}

const STEP_TYPES: readonly WorkflowStepType[] = [
  'set_status',
  'set_field',
  'notify',
  'add_comment',
  'create_record',
  'http_request',
  'ai_agent',
  'ai_draft_comment',
  'channel_reply',
  'if',
];

/**
 * Валидирует и нормализует список шагов (рекурсивно для 'if'.then). Сохраняем
 * только известные поля: id/type/config/then. config — произвольный объект
 * (его поля проверяет движок при исполнении). depth ограничивает вложенность.
 */
export function normalizeSteps(raw: unknown, depth = 0, projectId?: number): WorkflowStep[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw Object.assign(new Error('steps должен быть массивом'), { status: 400 });
  if (depth > 5) throw Object.assign(new Error('Слишком глубокая вложенность шагов'), { status: 400 });

  return raw.map((item, i): WorkflowStep => {
    if (!item || typeof item !== 'object') {
      throw Object.assign(new Error(t('Шаг #{v0} некорректен', { v0: i + 1 })), { status: 400 });
    }
    const s = item as Record<string, unknown>;
    const type = asEnum(s.type, STEP_TYPES);
    if (type === 'notify' && (projectId == null || depth !== 0)) {
      throw Object.assign(new Error('Уведомление доступно только отдельным действием правила проекта'), { status: 400 });
    }
    if (!type) throw Object.assign(new Error(t('Шаг #{v0}: неизвестный тип', { v0: i + 1 })), { status: 400 });
    const id = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `step-${i + 1}`;
    const config = s.config && typeof s.config === 'object' && !Array.isArray(s.config)
      ? (s.config as Record<string, unknown>)
      : {};
    const step: WorkflowStep = { id, type, config };
    if (type === 'if' && s.then !== undefined) {
      step.then = normalizeSteps(s.then, depth + 1);
    }
    return step;
  });
}

function ensureStepsSize(steps: WorkflowStep[]): void {
  if (JSON.stringify(steps).length > MAX_STEPS_JSON) {
    throw Object.assign(new Error('Определение автоматизации слишком велико'), { status: 400 });
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Преобразование строк БД → публичные типы (защита от мусора в JSONB)
// ─────────────────────────────────────────────────────────────────────────

function readAnchoredAt(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = (raw as Record<string, unknown>).scheduleAnchoredAt;
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function normalizedCron(cron: string | undefined): string {
  return (cron ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Рассчитать обновлённый триггер расписания при изменении workflow (#561).
 *
 * При включении выключенного сценария, переключении на schedule или изменении
 * cron якорь `scheduleAnchoredAt` сдвигается на `now`, чтобы планировщик не
 * запускал автоматизацию задним числом по уже прошедшим слотам. При правке
 * имени или шагов без смены активности/расписания прежний якорь сохраняется.
 * Проектные правила (projectId != null) не трогаются из-за строгой схемы.
 */
export function resolveUpdatedScheduleTrigger(
  current: Pick<Workflow, 'active' | 'trigger'>,
  triggerPatch: WorkflowTrigger | undefined,
  activePatch: boolean | undefined,
  now: Date = new Date(),
): WorkflowTrigger | undefined {
  const nextTrigger = triggerPatch ?? current.trigger;
  if (nextTrigger.projectId != null) return triggerPatch;
  if (nextTrigger.type !== 'schedule') return triggerPatch;

  const nextActive = activePatch ?? current.active;
  const enabledNow = !current.active && nextActive;
  const switchedToSchedule = current.trigger.type !== 'schedule';
  const cronChanged =
    current.trigger.type === 'schedule'
    && normalizedCron(current.trigger.cron) !== normalizedCron(nextTrigger.cron);

  if (enabledNow || switchedToSchedule || cronChanged) {
    return { ...nextTrigger, scheduleAnchoredAt: now.toISOString() };
  }
  if (triggerPatch && current.trigger.scheduleAnchoredAt) {
    return { ...triggerPatch, scheduleAnchoredAt: current.trigger.scheduleAnchoredAt };
  }
  return triggerPatch;
}

function toTrigger(raw: unknown): WorkflowTrigger {
  try {
    const trigger = normalizeTrigger(raw);
    if (trigger.type === 'schedule' && trigger.projectId == null) {
      const anchoredAt = readAnchoredAt(raw);
      if (anchoredAt) trigger.scheduleAnchoredAt = anchoredAt;
    }
    return trigger;
  } catch {
    return { type: 'manual' }; // безопасный дефолт для битого триггера
  }
}

function toSteps(raw: unknown, projectId?: number): WorkflowStep[] {
  try {
    return normalizeSteps(raw, 0, projectId);
  } catch {
    return [];
  }
}

function toWorkflow(row: WorkflowRow): Workflow {
  const trigger = toTrigger(row.trigger);
  return {
    id: row.id,
    name: row.name,
    trigger,
    steps: toSteps(row.steps, trigger.projectId),
    active: row.active,
    createdAt: new Date(row.createdAt).toISOString(),
    createdBy: row.createdBy,
  };
}

function toStepLog(raw: unknown): WorkflowStepLog[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({
      stepId: typeof x.stepId === 'string' ? x.stepId : '',
      type: typeof x.type === 'string' ? x.type : '',
      status:
        x.status === 'success' || x.status === 'failed' || x.status === 'skipped'
          ? x.status
          : 'failed',
      detail: typeof x.detail === 'string' ? x.detail : '',
    }));
}

function toRunStatus(raw: string): WorkflowRunStatus {
  return raw === 'success' || raw === 'failed' || raw === 'running' ? raw : 'failed';
}

function toRun(row: WorkflowRunRow): WorkflowRun {
  return {
    id: row.id,
    workflowId: row.workflowId,
    status: toRunStatus(row.status),
    stepLog: toStepLog(row.stepLog),
    startedAt: new Date(row.startedAt).toISOString(),
    finishedAt: row.finishedAt ? new Date(row.finishedAt).toISOString() : null,
    error: row.error,
  };
}

const WORKFLOW_SELECT = `
  SELECT id, name, trigger, steps, active, created_at AS "createdAt", created_by AS "createdBy"
    FROM workflows
`;

// ─────────────────────────────────────────────────────────────────────────
// CRUD workflows
// ─────────────────────────────────────────────────────────────────────────

/** Список автоматизаций аккаунта (новые сверху), административный доступ. */
export async function listWorkflows(viewer: Viewer, projectId?: number): Promise<Workflow[]> {
  await assertAdmin(viewer);
  const params = [await accountId()];
  const scope = await ruleScope(viewer, projectId, params);
  const rows = (await pool.query(
    `${WORKFLOW_SELECT} WHERE account_id = $1 AND ${scope} ORDER BY id DESC`,
    params
  )).rows as WorkflowRow[];
  return rows.map(toWorkflow);
}

// Глобальные сценарии и личные правила проекта не пересекаются даже при прямом обращении по id.
const globalScope = "NOT (trigger ? 'projectId')";
async function ruleScope(viewer: Viewer, projectId: number | undefined, params: unknown[]): Promise<string> {
  if (projectId == null) return globalScope;
  await visibleProject(viewer, projectId);
  return `created_by = $${params.push(viewer.userId)} AND trigger->'projectId' = to_jsonb($${params.push(projectId)}::bigint)`;
}

/** Одна автоматизация по id (в рамках аккаунта); null если не найдена. */
export async function getWorkflow(viewer: Viewer, id: number, projectId?: number): Promise<Workflow | null> {
  await assertAdmin(viewer);
  const params = [id, await accountId()];
  const scope = await ruleScope(viewer, projectId, params);
  const row = (await pool.query(
    `${WORKFLOW_SELECT} WHERE id = $1 AND account_id = $2 AND ${scope}`,
    params
  )).rows[0] as WorkflowRow | undefined;
  return row ? toWorkflow(row) : null;
}

/** Создать автоматизацию (owner/admin). created_by = текущий пользователь. */
export async function createWorkflow(viewer: Viewer, input: WorkflowCreateInput, projectId?: number): Promise<Workflow> {
  await assertAdmin(viewer);
  const name = normalizeName(input.name);
  const trigger = normalizeTrigger(input.trigger);
  const steps = normalizeSteps(input.steps, 0, projectId);
  ensureStepsSize(steps);
  await validateProjectRule(viewer, projectId, trigger, steps);
  const active = input.active !== false;
  const storedTrigger: WorkflowTrigger =
    projectId == null && trigger.type === 'schedule' && active
      ? { ...trigger, scheduleAnchoredAt: new Date().toISOString() }
      : trigger;

  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO workflows (account_id, name, trigger, steps, active, created_by)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)
     RETURNING id, name, trigger, steps, active, created_at AS "createdAt", created_by AS "createdBy"`,
    [acc, name, JSON.stringify(storedTrigger), JSON.stringify(steps), active, viewer.userId]
  )).rows[0] as WorkflowRow;
  return toWorkflow(row);
}

/** Частично обновить автоматизацию (owner/admin). Бросает 404, если не найдена. */
export async function updateWorkflow(
  viewer: Viewer,
  id: number,
  patch: WorkflowUpdateInput,
  projectId?: number,
): Promise<Workflow> {
  await assertAdmin(viewer);
  const acc = await accountId();

  const namePatch = patch.name !== undefined ? normalizeName(patch.name) : undefined;
  const triggerPatch = patch.trigger !== undefined ? normalizeTrigger(patch.trigger) : undefined;
  const stepsPatch = patch.steps !== undefined ? normalizeSteps(patch.steps, 0, projectId) : undefined;
  if (stepsPatch) ensureStepsSize(stepsPatch);

  const current = await getWorkflow(viewer, id, projectId);
  if (!current) {
    throw Object.assign(
      new Error(projectId != null ? 'Правило не найдено' : 'Автоматизация не найдена'),
      { status: 404 }
    );
  }
  if (projectId != null || triggerPatch) {
    await validateProjectRule(viewer, projectId, triggerPatch ?? current.trigger, stepsPatch ?? current.steps);
  }

  const resolvedTrigger = resolveUpdatedScheduleTrigger(current, triggerPatch, patch.active);

  const sets: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (namePatch !== undefined) {
    sets.push(`name = $${i++}`);
    params.push(namePatch);
  }
  if (resolvedTrigger) {
    sets.push(`trigger = $${i++}::jsonb`);
    params.push(JSON.stringify(resolvedTrigger));
  }
  if (stepsPatch) {
    sets.push(`steps = $${i++}::jsonb`);
    params.push(JSON.stringify(stepsPatch));
  }
  if (patch.active !== undefined) {
    sets.push(`active = $${i++}`);
    params.push(patch.active);
  }

  if (!sets.length) {
    return current;
  }

  params.push(id, acc);
  const scope = await ruleScope(viewer, projectId, params);
  const row = (await pool.query(
    `UPDATE workflows SET ${sets.join(', ')}
      WHERE id = $${i++} AND account_id = $${i} AND ${scope}
      RETURNING id, name, trigger, steps, active, created_at AS "createdAt", created_by AS "createdBy"`,
    params
  )).rows[0] as WorkflowRow | undefined;
  if (!row) throw Object.assign(new Error('Автоматизация не найдена'), { status: 404 });
  return toWorkflow(row);
}

/** Удалить автоматизацию (owner/admin). Бросает 404, если не найдена. */
export async function deleteWorkflow(viewer: Viewer, id: number, projectId?: number): Promise<void> {
  await assertAdmin(viewer);
  const params = [id, await accountId()];
  const scope = await ruleScope(viewer, projectId, params);
  await tx(async (client) => {
    // FOR UPDATE также исключает новую привязку кнопки по FK до конца удаления.
    const rule = await client.query(
      `SELECT id FROM workflows WHERE id = $1 AND account_id = $2 AND ${scope} FOR UPDATE`, params,
    );
    if (!rule.rowCount) throw Object.assign(new Error('Автоматизация не найдена'), { status: 404 });
    const buttons = (await client.query<{ label: string }>(
      `SELECT b.label FROM buttons b JOIN object_types t ON t.id=b.object_type_id
        WHERE b.workflow_id=$1 AND t.account_id=$2 ORDER BY b.id LIMIT 6`, params.slice(0, 2),
    )).rows;
    if (buttons.length) {
      const names = buttons.slice(0, 5).map(b => `«${b.label}»`).join(', ') + (buttons.length > 5 ? '…' : '');
      throw Object.assign(new Error(t('Автоматизацию используют кнопки {v0}. Отключите правило или перенастройте кнопки перед удалением.', { v0: names })), { status: 409 });
    }
    await client.query(`DELETE FROM workflows WHERE id = $1 AND account_id = $2 AND ${scope}`, params);
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Журнал запусков
// ─────────────────────────────────────────────────────────────────────────

const RUNS_LIMIT = 50;
// Потолок страницы: запрос ?limit=100000 не должен выкачивать весь журнал.
const MAX_RUNS_LIMIT = 200;

/** Активные workflows аккаунта (для движка триггеров; скоуп account_id). */
export async function listActiveWorkflows(accId: number): Promise<Workflow[]> {
  const rows = (await pool.query(
    `${WORKFLOW_SELECT} WHERE account_id = $1 AND active = TRUE ORDER BY id`,
    [accId]
  )).rows as WorkflowRow[];
  return rows.map(toWorkflow);
}

/**
 * Загрузить активную автоматизацию аккаунта для исполнения из кнопки (без assertAdmin:
 * права правки записи/задачи/обращения уже проверены обработчиком кнопки).
 */
export async function getActiveWorkflowById(accId: number, id: number): Promise<Workflow | null> {
  const row = (await pool.query(
    `${WORKFLOW_SELECT} WHERE id = $1 AND account_id = $2 AND active = TRUE AND ${globalScope}`,
    [id, accId]
  )).rows[0] as WorkflowRow | undefined;
  return row ? toWorkflow(row) : null;
}

/**
 * История запусков автоматизации (новые сверху). Скоуп account_id.
 *
 * Отдаёт страницу и общее число: без него счётчик в редакторе показывал размер
 * страницы («Всего запусков: 50») при сотнях реальных запусков, а до старых
 * нельзя было добраться вовсе.
 */
export async function listRuns(
  viewer: Viewer,
  workflowId: number,
  page: { limit?: number; offset?: number } = {},
  projectId?: number,
): Promise<{ data: WorkflowRun[]; total: number }> {
  if (!await getWorkflow(viewer, workflowId, projectId)) {
    throw Object.assign(new Error('Автоматизация не найдена'), { status: 404 });
  }
  const acc = await accountId();
  const limit = Math.min(Math.max(Math.trunc(page.limit ?? RUNS_LIMIT), 1), MAX_RUNS_LIMIT);
  const offset = Math.max(Math.trunc(page.offset ?? 0), 0);

  const rows = (await pool.query(
    `SELECT id, workflow_id AS "workflowId", status, step_log AS "stepLog",
            started_at AS "startedAt", finished_at AS "finishedAt", error
       FROM workflow_runs
      WHERE workflow_id = $1 AND account_id = $2
      ORDER BY started_at DESC, id DESC
      LIMIT $3 OFFSET $4`,
    [workflowId, acc, limit, offset]
  )).rows as WorkflowRunRow[];

  const total = Number((await pool.query(
    'SELECT COUNT(*)::int AS n FROM workflow_runs WHERE workflow_id = $1 AND account_id = $2',
    [workflowId, acc]
  )).rows[0].n);

  return { data: rows.map(toRun), total };
}

/** Создать запись запуска в статусе 'running'. Возвращает её id. */
export async function createRun(
  accId: number,
  workflowId: number,
  triggerEvent: Record<string, unknown> | null
): Promise<number> {
  const row = (await pool.query(
    `INSERT INTO workflow_runs (account_id, workflow_id, status, trigger_event)
     VALUES ($1, $2, 'running', $3::jsonb)
     RETURNING id`,
    [accId, workflowId, triggerEvent ? JSON.stringify(triggerEvent) : null]
  )).rows[0] as { id: number };
  return row.id;
}

/** Завершить запуск: проставить итоговый статус, лог и время окончания. */
export async function finishRun(
  runId: number,
  status: WorkflowRunStatus,
  stepLog: WorkflowStepLog[],
  error: string | null
): Promise<void> {
  const result = await pool.query(
    `UPDATE workflow_runs
        SET status = $1, step_log = $2::jsonb, error = $3, finished_at = now()
      WHERE id = $4`,
    [status, JSON.stringify(stepLog), error, runId]
  );
  if (!result.rowCount) throw new Error('Запуск автоматизации не найден');
}
