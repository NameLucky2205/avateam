import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const mocks = vi.hoisted(() => ({
  query: vi.fn(), get: vi.fn(), update: vi.fn(), create: vi.fn(), notify: vi.fn(), send: vi.fn(),
}));
vi.mock('../db.js', () => ({
  pool: { query: mocks.query }, currentAccountId: () => 1,
  tx: (run: (client: { query: typeof mocks.query }) => Promise<unknown>) => run({ query: mocks.query }),
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({
  getRecord: mocks.get, updateRecord: mocks.update, createRecord: mocks.create,
}));
vi.mock('../notifications.js', () => ({ notify: mocks.notify }));
vi.mock('../security/outbound-http.js', async (original) => ({
  ...await original<typeof import('../security/outbound-http.js')>(), safeOutboundFetch: mocks.send,
}));
vi.mock('../ai/agents.js', () => ({ runAiAgent: vi.fn() }));
vi.mock('../channels/bots/reply.js', () => ({}));

import {
  createWorkflow, deleteWorkflow, getActiveWorkflowById, getWorkflow, listRuns, listWorkflows,
  normalizeTrigger, updateWorkflow, type Workflow, type WorkflowStep, type WorkflowTrigger,
} from './model.js';
import { executeWorkflow, type WorkflowExecContext } from './engine.js';
import { onDomainEvent } from './triggers.js';
import { projectAction } from './project-rules.js';
import { getWorkflowCascadeDepth } from './cascade.js';
import { emit } from '../events.js';
import { workflowsRouter } from './routes.js';

const admin = { userId: 7, role: 'admin' as const, isStaff: true };
const trigger: WorkflowTrigger = { type: 'record_event', projectId: 5, event: 'field_changed', objectTypeKey: 'task', fieldKey: 'priority' };
const scheduled: WorkflowTrigger = { type: 'schedule', cron: '0 9 * * *', projectId: 5 };
const event: WorkflowExecContext = {
  accountId: 1, recordId: 33, triggerEvent: { source: 'record_event', eventType: 'record.field_changed', payload: { changed: ['priority'] } },
};
const tick: WorkflowExecContext = { accountId: 1, triggerEvent: { source: 'schedule' } };
const notification: WorkflowStep = { id: 'one', type: 'notify', config: { text: 'Изменился приоритет' } };
function rule(step = notification, when = trigger): Workflow {
  return { id: 8, name: 'Проверка', active: true, createdAt: '2026-01-03T11:00:00Z', createdBy: 7, trigger: when, steps: [step] };
}

let activeRule: Workflow;
let roleId: number | null;
let enabled: boolean;
let taskProject: number;
beforeEach(() => {
  vi.resetAllMocks();
  activeRule = rule();
  roleId = null; enabled = true; taskProject = 5;
  mocks.get.mockImplementation(async (id: number) => id === 5
    ? { id, objectTypeKey: 'project', teamId: 12 }
    : { id, objectTypeKey: 'task', projectId: taskProject, title: 'Задача' });
  mocks.send.mockResolvedValue({ status: 201 });
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('INSERT INTO workflows')) return { rows: [{
      ...rule(), trigger: JSON.parse(String(params[2])), steps: JSON.parse(String(params[3])),
    }] };
    if (sql.includes('u.permission_role_id AS')) return { rows: [{ roleId, active: true, status: 'active' }] };
    if (sql.includes('SELECT u.role')) return { rows: enabled ? [admin] : [] };
    if (sql.includes('SELECT r.project_id')) return { rows: [{ projectId: taskProject }] };
    if (sql.includes('AND active = TRUE ORDER BY id')) return { rows: [activeRule] };
    if (sql.includes('INSERT INTO workflow_runs')) return { rows: [{ id: 79 }] };
    if (sql.includes('UPDATE workflow_runs')) return { rows: [], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
});

describe('изолированные проектные правила #353', () => {
  it('сохраняет событие и действие через административный маршрут проекта', async () => {
    const result = await new Promise<{ status: number; data: Workflow }>((resolve, reject) => {
      const url = '/workflows?projectId=5';
      const req = {
        method: 'POST', url, originalUrl: '/api' + url, headers: {}, query: { projectId: '5' },
        auth: admin, body: { name: 'Проверка', trigger, steps: [notification] },
      } as unknown as Request;
      let status = 200;
      const res = {
        status(code: number) { status = code; return res; },
        json(data: Workflow) { resolve({ status, data }); },
      } as unknown as Response;
      workflowsRouter(req, res, err => reject(err ?? new Error('Маршрут не найден')));
    });
    expect(result).toMatchObject({ status: 201, data: { trigger, steps: [notification], createdBy: 7 } });
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO workflows'),
      [1, 'Проверка', expect.any(String), expect.any(String), true, 7]);
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it('общий список, карточка, ручной запуск и кнопки не должны получать проектные правила', async () => {
    await listWorkflows(admin);
    await getWorkflow(admin, 8);
    await getActiveWorkflowById(1, 8);
    await expect(deleteWorkflow(admin, 8)).rejects.toMatchObject({ status: 404 });
    const sql = mocks.query.mock.calls.map(([s]) => String(s)).filter(s => s.includes('FROM workflows'));
    expect(sql).toHaveLength(4);
    for (const q of sql) expect(q).toContain("NOT (trigger ? 'projectId')");
  });
  it('фильтрует область аккаунта, проекта и автора, проверяет журнал до чтения запусков', async () => {
    await listWorkflows(admin, 5);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("trigger->'projectId'"), [1, 7, 5]);
    await expect(listRuns(admin, 8, {}, 5)).rejects.toMatchObject({ status: 404 });
    await expect(updateWorkflow(admin, 8, { active: true }, 5)).rejects.toMatchObject({ status: 404 });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('FROM workflow_runs'))).toBe(false);
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('UPDATE workflows'))).toBe(false);
  });
  it('отклоняет notify вне проекта при создании и изменении только шагов, в том числе внутри if', async () => {
    const branch: WorkflowStep = { id: 'if', type: 'if', config: {}, then: [notification] };
    for (const step of [notification, branch]) {
      await expect(createWorkflow(admin, rule(step, { type: 'manual' }))).rejects.toMatchObject({ status: 400 });
      await expect(updateWorkflow(admin, 8, { steps: [step] })).rejects.toMatchObject({ status: 400 });
    }
    expect(mocks.query.mock.calls.some(([sql]) => /INSERT INTO workflows|UPDATE workflows/.test(sql))).toBe(false);
  });
  it('отказывает участнику, ограниченному администратору и пользователю без доступа к проекту', async () => {
    await expect(listWorkflows({ ...admin, role: 'member' }, 5)).rejects.toMatchObject({ status: 403 });
    roleId = 3;
    await expect(listWorkflows(admin, 5)).rejects.toMatchObject({ status: 403 });
    roleId = null;
    mocks.get.mockResolvedValue(null);
    await expect(listWorkflows(admin, 5)).rejects.toMatchObject({ status: 404 });
    await expect(createWorkflow(admin, rule(), 5)).rejects.toMatchObject({ status: 404 });
    await expect(deleteWorkflow(admin, 8, 5)).rejects.toMatchObject({ status: 404 });
  });
  it('не сбрасывает проект и не переносит правило в иной проект', async () => {
    await expect(createWorkflow(admin, rule())).rejects.toMatchObject({ status: 400 });
    await expect(createWorkflow(admin, rule(), 6)).rejects.toMatchObject({ status: 400 });
    await expect(createWorkflow(admin, rule(notification, { type: 'manual' }), 5)).rejects.toMatchObject({ status: 400 });
    expect(() => normalizeTrigger({ ...trigger, projectId: 0 })).toThrow();
    expect(() => normalizeTrigger({ ...trigger, fieldKey: undefined })).toThrow();
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO workflows'))).toBe(false);
  });
  it('отклоняет чужие связи, произвольных получателей, вложенные шаги и незащищённые вебхуки', () => {
    expect(() => projectAction(trigger, [{ ...notification, config: { text: 'Текст', userId: 9 } }])).toThrow();
    expect(() => projectAction(trigger, [{ id: 'c', type: 'create_record', config: { title: 'Задача', dueInDays: 2, parentId: 5 } }])).toThrow();
    expect(() => projectAction(trigger, [{ id: 'w', type: 'http_request', config: { url: 'http://example.org/hook' } }])).toThrow();
    expect(() => projectAction(trigger, [{ ...notification, then: [notification] }])).toThrow();
    expect(() => projectAction(trigger, [{ id: 'p', type: 'set_field', config: { fieldKey: 'priority', value: '1' } }])).toThrow();
  });
  it('не записывает срабатывания по чужому проекту, другому полю и повторному событию каскада', async () => {
    const payload = { objectTypeKey: 'task', recordId: 33, changed: ['priority'] };
    taskProject = 6;
    await onDomainEvent(1, 'record.field_changed', { ...payload, projectId: 5 });
    taskProject = 5;
    await onDomainEvent(1, 'record.field_changed', { ...payload, changed: ['component'] });
    await onDomainEvent(1, 'record.field_changed', { ...payload, _workflowDepth: 1 });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO workflow_runs'))).toBe(false);
    await onDomainEvent(1, 'record.field_changed', payload);
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(mocks.notify).toHaveBeenCalledWith(1, 7, 'workflow', 'Изменился приоритет', 33);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE workflow_runs'),
      ['success', expect.stringContaining('notify'), null, 79]);
  });
  it('не реагирует на повторную передачу того же значения даже при изменении другого поля', async () => {
    const payload = { objectTypeKey: 'task', recordId: 33, changed: ['priority', 'component'] };
    await onDomainEvent(1, 'record.field_changed', { ...payload, actualChanged: [] });
    await onDomainEvent(1, 'record.field_changed', { ...payload, actualChanged: ['component'] });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('INSERT INTO workflow_runs'))).toBe(false);
    await onDomainEvent(1, 'record.field_changed', { ...payload, actualChanged: ['priority'] });
    expect(mocks.notify).toHaveBeenCalledOnce();
  });
  it('не повторяет создание задачи при доставке сохранённого события в новом воркере', async () => {
    activeRule = rule({ id: 'c', type: 'create_record', config: { title: 'Тест', dueInDays: 3 } },
      { type: 'record_event', objectTypeKey: 'task', event: 'created', projectId: 5 });
    const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [{ id: 19 }] }));
    mocks.create.mockImplementationOnce(async () => {
      await emit({ query } as unknown as Parameters<typeof emit>[0], {
        accountId: 1, aggregateType: 'record', aggregateId: 34, type: 'record.created',
        payload: { recordId: 34, objectTypeKey: 'task' },
      });
      return { id: 34 };
    });
    await onDomainEvent(1, 'record.created', { objectTypeKey: 'task', recordId: 33 });
    expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining('INSERT INTO outbox'), [19]);
    const payload = JSON.parse(String(query.mock.calls[0]![1][4]));
    expect(payload).toEqual({ recordId: 34, objectTypeKey: 'task', _workflowDepth: 1 });
    expect(getWorkflowCascadeDepth()).toBe(0);
    // В другом процессе состояние памяти отправителя недоступно.
    vi.resetModules();
    const { onDomainEvent: receive } = await import('./triggers.js');
    await receive(1, 'record.created', payload);
    expect(mocks.create).toHaveBeenCalledOnce();
    await receive(1, 'record.created', { recordId: 34, objectTypeKey: 'task' });
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it('по расписанию меняет поле только у указанной задачи проекта', async () => {
    const step: WorkflowStep = { id: 'p', type: 'set_field', config: { fieldKey: 'priority', value: '1' } };
    expect(() => projectAction(scheduled, [step])).toThrow('нужна задача');
    const wf = rule(step, { ...scheduled, targetTaskId: 33 });
    taskProject = 6;
    await expect(createWorkflow(admin, wf, 5)).rejects.toMatchObject({ status: 404 });
    expect((await executeWorkflow(wf, tick, 21)).status).toBe('failed');
    expect(mocks.update).not.toHaveBeenCalled();
    taskProject = 5;
    expect((await executeWorkflow(wf, tick, 22)).status).toBe('success');
    expect(mocks.update).toHaveBeenCalledWith(33, { data: { priority: 1 } }, 7);
  });
  it('создание задачи наследует проект, команду и автора с действующими правами', async () => {
    const wf = rule({ id: 'c', type: 'create_record', config: { title: 'Тест', dueInDays: 3 } }, scheduled);
    expect((await executeWorkflow(wf, tick, 31)).status).toBe('success');
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 5, teamId: 12, objectTypeKey: 'task', assigneeIds: [7], dueAt: expect.any(String),
    }), 7);
  });
  it('прекращает запуск при отключении правила, смене прав и попытке запуска вручную', async () => {
    enabled = false;
    expect((await executeWorkflow(rule(), event, 32)).status).toBe('failed');
    enabled = true; roleId = 2;
    expect((await executeWorkflow(rule(), event, 33)).status).toBe('failed');
    roleId = null;
    expect((await executeWorkflow(rule(), { ...event, actorId: 2 }, 34)).status).toBe('failed');
    expect(mocks.notify).not.toHaveBeenCalled();
  });
  it('для новой задачи вызывает проверяемый POST только с номерами и событием', async () => {
    const wf = rule({ id: 'h', type: 'http_request', config: { url: 'https://example.org/hook' } },
      { type: 'record_event', objectTypeKey: 'task', event: 'created', projectId: 5 });
    const ctx = { ...event, triggerEvent: { source: 'record_event', eventType: 'record.created', payload: { title: 'Содержимое' } } };
    expect((await executeWorkflow(wf, ctx, 35)).status).toBe('success');
    expect(mocks.send).toHaveBeenCalledWith('https://example.org/hook', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ projectId: 5, taskId: 33, event: 'record.created' }),
    }));
  });
});
