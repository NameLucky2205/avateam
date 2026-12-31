import { pool, bypassQuery, runWithAccount, tx } from '../db.js';
import { accountId, accountTimezone } from '../metamodel.js';
import type { Viewer } from '../records.js';
import {
  getWorkflow,
  getActiveWorkflowById,
  listActiveWorkflows,
  type Workflow,
  type WorkflowRecordEvent,
  assertAdmin,
} from './model.js';
import { executeWorkflow, type WorkflowExecResult } from './engine.js';
import {
  MAX_WORKFLOW_CASCADE_DEPTH,
  resolveIncomingCascadeDepth,
} from './cascade.js';
import { log } from '../logger.js';
import { parseSchedule, isDue, type ScheduleSpec } from './schedule.js';
import { projectEventMatches } from './project-rules.js';

export { MAX_WORKFLOW_CASCADE_DEPTH };

/** Дочерний логгер триггеров WORKFLOW. */
const lg = log('workflow');

// Связь WORKFLOW с источниками запуска:
//  • record-триггеры — из outbox-воркера (onDomainEvent) при доменных событиях записи;
//  • manual — ручной запуск из роутера (runManual);
//  • schedule — периодический тик воркера (tickSchedules) по простому cron.
//
// Ошибки чтения правил возвращаются очереди. Исполненные правила имеют отдельный журнал.

// ─────────────────────────────────────────────────────────────────────────
// record-триггеры (из outbox-воркера)
// ─────────────────────────────────────────────────────────────────────────

/** Соответствие типа доменного события → WorkflowRecordEvent. */
export const EVENT_MAP: Readonly<Record<string, WorkflowRecordEvent>> = {
  'record.created': 'created',
  'record.updated': 'updated',
  'record.status_changed': 'status_changed',
  'record.field_changed': 'field_changed',
  'message.received': 'message_received',
  'record.sla_breached': 'sla_breached',
};

/**
 * Реакция на доменное событие записи. Находит активные record_event-workflows,
 * чей триггер совпадает по event и (если задан) objectTypeKey записи, и исполняет
 * каждый. false требует сверки, исключение до исполнения допускает повтор из очереди.
 *
 * @param accId       аккаунт события
 * @param eventType   тип доменного события ('record.created', 'message.received' и т. п.)
 * @param payload     payload события (может содержать objectTypeKey/recordId)
 * @param domainEventId id из domain_events (не из пользовательского payload)
 */
export async function onDomainEvent(
  accId: number,
  eventType: string,
  payload: Record<string, unknown>,
  domainEventId?: string,
): Promise<boolean> {
  const run = await prepareDomainEvent(accId, eventType, payload, domainEventId);
  return run();
}

/** Успешная подготовка позволяет воркеру выполнить старые сценарии до шагов workflow. */
export async function prepareDomainEvent(
  accId: number, eventType: string, payload: Record<string, unknown>, domainEventId?: string,
): Promise<(scenarioExecuted?: boolean) => Promise<boolean>> {
  try {
    const event = EVENT_MAP[eventType];
    if (!event) return async () => true;

    const recordId = extractRecordId(payload);
    const cascade = resolveIncomingCascadeDepth(payload);
    if (cascade.blocked) {
      lg.warn(
        { accId, eventType, recordId, depth: cascade.depth, reason: cascade.reason },
        'onDomainEvent skipped by workflow recursion loop-guard'
      );
      return async () => true;
    }

    const objectTypeKey = await resolveObjectTypeKey(payload, recordId);

    const workflows = await listActiveWorkflows(accId);
    const matching = workflows.filter((w) => triggerMatches(w, event, objectTypeKey));
    if (!matching.length) return async () => true;

    // События одного проекта не попадают даже в журнал другого. Привязка берётся из
    // записи, а не из payload события. Автоматические изменения не порождают новые проектные правила.
    const projectId = recordId != null && !cascade.depth && matching.some(w => w.trigger.projectId != null)
      ? (await pool.query<{ projectId: number | null }>(
        `SELECT r.project_id AS "projectId" FROM records r JOIN object_types ot ON ot.id=r.object_type_id
          WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND ot.key='task'`, [recordId, accId],
      )).rows[0]?.projectId
      : null;
    return async (scenarioExecuted = false) => {
      const nextDepth = cascade.depth + 1;
      let complete = true;
      for (const wf of matching) {
        if (wf.trigger.projectId != null && (projectId !== wf.trigger.projectId
          || !projectEventMatches(wf.trigger, eventType, payload))) continue;
        const ctx = {
          accountId: accId,
          recordId,
          triggerEvent: {
            source: 'record_event',
            eventType,
            payload,
            ...(cascade.depth > 0 ? { cascadeDepth: nextDepth } : {}),
          },
          actorId: null,
          cascadeDepth: nextDepth,
        };
        try {
          const reservation = domainEventId == null ? undefined
            : await reserveEventRun(wf, ctx, domainEventId);
          if (reservation === 'success') continue;
          if (reservation === 'incomplete' || !(await runOne(wf, ctx, reservation))) {
            complete = false;
            lg.error({ accId, domainEventId, workflowId: wf.id }, 'workflow requires reconciliation');
          }
        } catch (err) {
          // Обращение сценария к внешнему сервису не откатывается вместе с outbox.
          if (!scenarioExecuted) throw err;
          complete = false;
          lg.error({ err, accId, domainEventId, workflowId: wf.id }, 'workflow failed after scenario, reconcile manually');
        }
      }
      return complete;
    };
  } catch (err) {
    lg.error({ err, eventType, domainEventId }, 'onDomainEvent failed');
    throw err;
  }
}

/**
 * Фиксируем получение до первого шага независимо от транзакции outbox.
 * Если процесс прерван между эффектом шага и записью результата, повторять
 * такой запуск вслепую нельзя. Состояния running/failed требуют сверки.
 */
async function reserveEventRun(
  wf: Workflow,
  ctx: Parameters<typeof executeWorkflow>[1],
  domainEventId: string,
): Promise<number | 'success' | 'incomplete'> {
  const event = wf.trigger.projectId != null
    ? { source: ctx.triggerEvent.source, projectId: wf.trigger.projectId }
    : ctx.triggerEvent;
  const key = [ctx.accountId, wf.id, domainEventId];
  const inserted = await pool.query<{ id: number }>(
    `INSERT INTO workflow_runs (account_id, workflow_id, domain_event_id, status, trigger_event)
     VALUES ($1, $2, $3, 'running', $4::jsonb)
     ON CONFLICT (account_id, workflow_id, domain_event_id) WHERE domain_event_id IS NOT NULL
     DO NOTHING RETURNING id`, [...key, JSON.stringify(event)],
  );
  if (inserted.rows[0]) return inserted.rows[0].id;
  const existing = await pool.query<{ status: string }>(
    `SELECT status FROM workflow_runs
      WHERE account_id=$1 AND workflow_id=$2 AND domain_event_id=$3`, key,
  );
  return existing.rows[0]?.status === 'success' ? 'success' : 'incomplete';
}

/** Совпадает ли record_event-триггер workflow с событием/типом записи. */
function triggerMatches(wf: Workflow, event: WorkflowRecordEvent, objectTypeKey: string | null): boolean {
  if (wf.trigger.type !== 'record_event') return false;
  if (wf.trigger.event && wf.trigger.event !== event) return false;
  // objectTypeKey в триггере опционален: пустой — реагирует на любой тип.
  if (wf.trigger.objectTypeKey && wf.trigger.objectTypeKey !== objectTypeKey) return false;
  return true;
}

/** Достать recordId из payload (payload.recordId или агрегат-id, если он там есть). */
function extractRecordId(payload: Record<string, unknown>): number | undefined {
  const raw = payload.recordId;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return undefined;
}

/**
 * Определить objectTypeKey записи. Сначала из payload (record.created кладёт его),
 * иначе — по recordId из БД. null, если запись/тип не найдены.
 */
async function resolveObjectTypeKey(
  payload: Record<string, unknown>,
  recordId: number | undefined
): Promise<string | null> {
  if (typeof payload.objectTypeKey === 'string' && payload.objectTypeKey.trim()) {
    return payload.objectTypeKey.trim();
  }
  if (recordId == null) return null;
  const row = (await pool.query(
    `SELECT ot.key AS "objectTypeKey"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1`,
    [recordId]
  )).rows[0] as { objectTypeKey: string } | undefined;
  return row?.objectTypeKey ?? null;
}

// ─────────────────────────────────────────────────────────────────────────
// Ручной запуск
// ─────────────────────────────────────────────────────────────────────────

/**
 * Ручной запуск workflow из UI. Только owner/admin: прогон исполняет шаги
 * автоматизации — меняет статусы, пишет комментарии, дёргает http_request и
 * отвечает в каналы. Раньше запуск был открыт любой роли, и рядовой сотрудник
 * мог исполнить чужой сценарий (проверено на боевом, прогон runId 345).
 * Гейт стоит здесь, а не только в маршруте: так он покрывает любого вызывающего.
 *
 * Проверяет принадлежность аккаунту (getWorkflow скоупит account_id), исполняет
 * под актором-инициатором. Бросает 403 без прав и 404, если workflow не найден.
 */
export async function runManual(
  viewer: Viewer,
  workflowId: number,
  recordId?: number
): Promise<WorkflowExecResult> {
  await assertAdmin(viewer);
  const wf = await getWorkflow(viewer, workflowId);
  if (!wf) throw Object.assign(new Error('Автоматизация не найдена'), { status: 404 });
  const acc = await accountId();
  return executeWorkflow(wf, {
    accountId: acc,
    recordId,
    triggerEvent: { source: 'manual', userId: viewer.userId },
    actorId: viewer.userId,
    viewer,
    cascadeDepth: 1,
  });
}

/**
 * Синхронный запуск workflow по нажатию кнопки карточки записи.
 *
 * Выполняется от имени и под правами нажавшего пользователя (viewer) БЕЗ
 * требования assertAdmin: маршрут кнопки уже проверил видимость записи,
 * `can(typeKey, role, 'edit')`, `assertMayChangeTask` и `assertMayHandleTicket`.
 * Возвращает null, если workflow не найден в текущем аккаунте или выключен.
 */
export async function runWorkflowForButton(
  workflowId: number,
  recordId: number,
  viewer: Viewer
): Promise<WorkflowExecResult | null> {
  const acc = await accountId();
  const wf = await getActiveWorkflowById(acc, workflowId);
  if (!wf) return null;
  return executeWorkflow(wf, {
    accountId: acc,
    recordId,
    triggerEvent: { source: 'button', userId: viewer.userId },
    actorId: viewer.userId,
    viewer,
    cascadeDepth: 1,
  });
}

// ─────────────────────────────────────────────────────────────────────────
// schedule-триггеры (периодический тик воркера)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Один проход планировщика по всем аккаунтам: находит активные schedule-workflows,
 * у которых наступил интервал с последнего запуска, и исполняет их. Best-effort:
 * ошибки логируются, воркер не падает. Вызывается из периодического тика воркера.
 */
export async function tickSchedules(): Promise<void> {
  try {
    // Cross-account (bypass): аккаунты под RLS; прогон каждого — в его контексте.
    const accounts = (await bypassQuery('SELECT id FROM accounts ORDER BY id')).rows as { id: number }[];
    for (const acc of accounts) {
      try {
        await runWithAccount(acc.id, () => tickAccountSchedules(acc.id));
      } catch (err) {
        lg.error({ err, accountId: acc.id }, 'cannot load schedules, retry next tick');
      }
    }
  } catch (err) {
    lg.error({ err }, 'tickSchedules failed');
  }
}

/** Прогон schedule-workflows одного аккаунта. */
async function tickAccountSchedules(accId: number): Promise<void> {
  const workflows = await listActiveWorkflows(accId);
  const scheduled = workflows.filter((w) => w.trigger.type === 'schedule');
  for (const wf of scheduled) {
    try {
      const spec = parseSchedule(wf.trigger.cron);
      if (!spec) {
        lg.warn({ accountId: accId, workflowId: wf.id, cron: wf.trigger.cron }, 'расписание не распознано');
        continue;
      }
      const runId = await reserveScheduleRun(wf, spec, accId);
      if (runId == null) continue;
      const ok = await runOne(wf, {
        accountId: accId,
        triggerEvent: { source: 'schedule', cron: wf.trigger.cron ?? null },
        actorId: null,
      }, runId);
      if (!ok) lg.error({ accountId: accId, workflowId: wf.id, runId }, 'scheduled run failed');
    } catch (err) {
      lg.error({ err, accountId: accId, workflowId: wf.id }, 'cannot reserve schedule, retry next tick');
    }
  }
}

/**
 * Наступил ли срок очередного запуска.
 *
 * Точка отсчёта — последний ПЛАНОВЫЙ запуск (source = 'schedule', #562: ручные
 * и кнопочные запуски не отменяют и не сдвигают расписание), якорь последнего
 * включения/изменения расписания (#561) и время создания воркфлоу.
 */
async function reserveScheduleRun(wf: Workflow, spec: ScheduleSpec, accId: number): Promise<number | null> {
  const timezone = await accountTimezone();
  return tx(async (client) => {
    // Один workflow — одна блокировка. Второй воркер дождётся коммита и увидит
    // уже созданный run до того, как сможет принять решение о сроке запуска.
    const active = await client.query(
      `SELECT id, trigger, created_at AS "createdAt" FROM workflows
        WHERE id=$1 AND account_id=$2 AND active AND trigger->>'type'='schedule'
        FOR UPDATE`,
      [wf.id, accId]
    );
    if (!active.rowCount) return null;
    const freshRow = active.rows[0] as
      | { id: number; trigger?: Record<string, unknown> | null; createdAt?: Date | string | null }
      | undefined;
    const freshTrigger = freshRow?.trigger && typeof freshRow.trigger === 'object'
      ? freshRow.trigger
      : undefined;
    const freshCron = typeof freshTrigger?.cron === 'string' ? freshTrigger.cron : wf.trigger.cron;
    const freshSpec = freshCron === wf.trigger.cron ? spec : parseSchedule(freshCron);
    if (!freshSpec) return null;

    const rawAnchor = typeof freshTrigger?.scheduleAnchoredAt === 'string'
      ? freshTrigger.scheduleAnchoredAt
      : wf.trigger.scheduleAnchoredAt;
    const anchoredAt = rawAnchor && !Number.isNaN(Date.parse(rawAnchor))
      ? new Date(rawAnchor)
      : null;
    const createdAt = freshRow?.createdAt ? new Date(freshRow.createdAt) : new Date(wf.createdAt);

    // Учитываем только плановые запуски: кнопка (source='button') и ручной запуск
    // (source='manual') не должны откладывать или отменять расписание (#562).
    const row = (await client.query(
      `SELECT max(started_at) AS "lastAt"
         FROM workflow_runs
        WHERE workflow_id = $1 AND account_id = $2
          AND trigger_event->>'source' = 'schedule'`,
      [wf.id, accId]
    )).rows[0] as { lastAt: Date | null } | undefined;
    const due = isDue(
      freshSpec,
      {
        lastRunAt: row?.lastAt ? new Date(row.lastAt) : null,
        createdAt,
        anchoredAt,
      },
      new Date(),
      timezone
    );
    if (!due) return null;
    const event = { source: 'schedule', cron: freshCron ?? null };
    const inserted = (await client.query(
      `INSERT INTO workflow_runs (account_id, workflow_id, status, trigger_event)
       VALUES ($1, $2, 'running', $3::jsonb) RETURNING id`,
      [accId, wf.id, JSON.stringify(event)]
    )).rows[0] as { id: number };
    return inserted.id;
  });
}

// ─────────────────────────────────────────────────────────────────────────
// Общий запуск (изоляция ошибок одного workflow)
// ─────────────────────────────────────────────────────────────────────────

/** Запустить один workflow с изоляцией ошибок (один сбой не валит остальные). */
async function runOne(
  wf: Workflow,
  ctx: Parameters<typeof executeWorkflow>[1],
  reservedRunId?: number
): Promise<boolean> {
  try {
    const result = await executeWorkflow(wf, ctx, reservedRunId);
    return result.status === 'success';
  } catch (err) {
    lg.error({ err, workflowId: wf.id }, 'runOne failed');
    return false;
  }
}
