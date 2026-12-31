import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  bypassQuery: vi.fn(),
  runWithAccount: vi.fn((_acc: number, fn: () => Promise<unknown>) => fn()),
  getRecord: vi.fn(),
  setStatus: vi.fn(),
  updateRecord: vi.fn(),
  addComment: vi.fn(),
  createRecord: vi.fn(),
  aiDraftForRecord: vi.fn(),
  runAiAgent: vi.fn(),
  replyTargetOf: vi.fn(),
  deliverToClient: vi.fn(),
  deliveryPayload: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
  bypassQuery: mocks.bypassQuery,
  runWithAccount: mocks.runWithAccount,
  currentAccountId: () => 1,
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: async () => 'Europe/Moscow',
}));
vi.mock('../records.js', () => ({
  getRecord: mocks.getRecord,
  setStatus: mocks.setStatus,
  updateRecord: mocks.updateRecord,
  addComment: mocks.addComment,
  createRecord: mocks.createRecord,
  aiDraftForRecord: mocks.aiDraftForRecord,
}));
vi.mock('../ai/agents.js', () => ({ runAiAgent: mocks.runAiAgent }));
vi.mock('../channels/bots/reply.js', () => ({
  replyTargetOf: mocks.replyTargetOf,
  deliverToClient: mocks.deliverToClient,
  deliveryPayload: mocks.deliveryPayload,
}));

import { evaluateConditions as automationEvaluate } from '../automation/conditions.js';
import { visibleButtons } from '../record-buttons.js';
import {
  normalizeSteps,
  normalizeTrigger,
  type Workflow,
  type WorkflowStep,
} from './model.js';
import { executeWorkflow } from './engine.js';
import {
  EVENT_MAP,
  MAX_WORKFLOW_CASCADE_DEPTH,
  onDomainEvent,
  runWorkflowForButton,
  tickSchedules,
} from './triggers.js';
import { emit } from '../events.js';
import { runInWorkflowCascade } from './cascade.js';

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: 101,
    name: 'Test Workflow',
    trigger: { type: 'record_event', event: 'updated', objectTypeKey: 'ticket' },
    steps: [],
    active: true,
    createdAt: '2026-12-10T00:00:00.000Z',
    createdBy: 7,
    ...overrides,
  };
}

function makeWorkflowRow(wf: Workflow) {
  return {
    id: wf.id,
    name: wf.name,
    trigger: wf.trigger,
    steps: wf.steps,
    active: wf.active,
    createdAt: new Date(wf.createdAt),
    createdBy: wf.createdBy,
  };
}

beforeEach(() => {
  vi.clearAllMocks();

  mocks.getRecord.mockResolvedValue({
    id: 42,
    title: 'Обращение #42',
    statusKey: 'new',
    data: { priority: 'normal', amount: 500 },
  });
  mocks.setStatus.mockResolvedValue({ id: 42 });
  mocks.updateRecord.mockResolvedValue({ id: 42 });
  mocks.addComment.mockResolvedValue({ id: 42 });
  mocks.createRecord.mockResolvedValue({ id: 99 });
  mocks.aiDraftForRecord.mockResolvedValue({ text: 'Добрый день! Мы уже разбираем ваш вопрос.' });
  mocks.replyTargetOf.mockResolvedValue({ channel: 'telegram', to: 'chat-777', botId: 3 });
  mocks.deliverToClient.mockResolvedValue({ channel: 'telegram' });
  mocks.deliveryPayload.mockImplementation((target: { botId?: number } | null) =>
    target?.botId ? { botId: target.botId } : {}
  );

  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('u.permission_role_id')) {
      return { rows: [{ roleId: null, active: true, status: 'active' }] };
    }
    if (sql.includes('INSERT INTO workflow_runs')) {
      return { rows: [{ id: 500 }] };
    }
    if (sql.includes('UPDATE workflow_runs')) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('SELECT r.id, r.title, r.data')) {
      return {
        rows: [{
          id: 42,
          title: 'Обращение #42',
          data: { priority: 'normal', amount: 500 },
          statusKey: 'new',
        }],
      };
    }
    if (sql.includes('SELECT ot.key AS "objectTypeKey"')) {
      return { rows: [{ objectTypeKey: 'ticket' }] };
    }
    if (sql.includes('INSERT INTO record_actions')) {
      return { rows: [{ id: 800 }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
});

describe('Phase 1: shared conditions module & button visibility', () => {
  it('evaluates conditions via shared automation/conditions module', () => {
    expect(
      automationEvaluate(
        { logic: 'AND', items: [{ field: 'status', op: 'eq', value: 'new' }] },
        { status: 'new', title: 'Test', data: {} }
      )
    ).toBe(true);
  });

  it('keeps same-status button visible when workflowId is set', () => {
    const ctx = { status: 'in_progress', title: 'Task', data: {} };
    const buttons = [
      { id: 1, label: 'Noop', targetStatusKey: 'in_progress', scenarioId: null, workflowId: null, showConditions: null },
      { id: 2, label: 'Run WF', targetStatusKey: 'in_progress', scenarioId: null, workflowId: 12, showConditions: null },
    ];
    const shown = visibleButtons(buttons, ctx, null);
    expect(shown.map((b) => b.id)).toEqual([2]);
  });
});

describe('Phase 1: workflow trigger & step schema normalization', () => {
  it('normalizes all new record_event trigger types', () => {
    for (const event of ['created', 'updated', 'status_changed', 'field_changed', 'message_received', 'sla_breached'] as const) {
      expect(normalizeTrigger({ type: 'record_event', event, objectTypeKey: 'ticket' })).toEqual({
        type: 'record_event',
        event,
        objectTypeKey: 'ticket',
      });
    }
  });

  it('normalizes set_field, channel_reply, ai_draft_comment, and create_record(parentFromTrigger)', () => {
    const steps = normalizeSteps([
      { id: 's1', type: 'set_field', config: { fieldKey: 'priority', value: 'high' } },
      { id: 's2', type: 'ai_draft_comment', config: { prompt: 'Ответь вежливо' } },
      { id: 's3', type: 'channel_reply', config: { useLastAiDraft: true } },
      {
        id: 's4',
        type: 'if',
        config: { conditions: { logic: 'AND', items: [] } },
        then: [
          {
            id: 's5',
            type: 'create_record',
            config: { objectTypeKey: 'task', title: 'Подзадача', parentFromTrigger: true },
          },
        ],
      },
    ]);
    expect(steps.map((s) => s.type)).toEqual(['set_field', 'ai_draft_comment', 'channel_reply', 'if']);
    expect(steps[3]?.then?.[0]?.type).toBe('create_record');
    expect(steps[3]?.then?.[0]?.config.parentFromTrigger).toBe(true);
  });

  it('rejects unknown step types with HTTP 400', () => {
    expect(() => normalizeSteps([{ type: 'unsupported_op', config: {} }])).toThrowError(
      expect.objectContaining({ status: 400 })
    );
  });
});

describe('Phase 1: set_field step execution', () => {
  it('updates field via domain updateRecord with templating and feeds updated data to subsequent if step', async () => {
    const wf = makeWorkflow({
      steps: [
        { id: 'f1', type: 'set_field', config: { fieldKey: 'priority', value: 'urgent' } },
        { id: 'f2', type: 'set_field', config: { fieldKey: 'summary', value: 'Ref #{{id}}: {{title}}' } },
        {
          id: 'check',
          type: 'if',
          config: {
            conditions: {
              logic: 'AND',
              items: [{ field: 'data.priority', op: 'eq', value: 'urgent' }],
            },
          },
          then: [
            { id: 'st', type: 'set_status', config: { statusKey: 'in_progress' } },
          ],
        },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: { source: 'record_event' },
      actorId: null,
    }, 500);

    expect(result.status).toBe('success');
    expect(mocks.updateRecord).toHaveBeenNthCalledWith(1, 42, { data: { priority: 'urgent' } }, null);
    expect(mocks.updateRecord).toHaveBeenNthCalledWith(2, 42, { data: { summary: 'Ref #42: Обращение #42' } }, null);
    expect(mocks.setStatus).toHaveBeenCalledWith(42, 'in_progress', null);
  });

  it('records failure in stepLog when updateRecord throws validation or permission error', async () => {
    mocks.updateRecord.mockRejectedValueOnce(Object.assign(new Error('Нет прав на изменение поля'), { status: 403 }));
    const wf = makeWorkflow({
      steps: [
        { id: 'f1', type: 'set_field', config: { fieldKey: 'secret', value: 123 } },
        { id: 's1', type: 'set_status', config: { statusKey: 'closed' } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([
      { stepId: 'f1', type: 'set_field', status: 'failed', detail: 'Нет прав на изменение поля' },
      expect.objectContaining({ stepId: 's1', type: 'set_status', status: 'skipped' }),
    ]);
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('fails cleanly when fieldKey is missing', async () => {
    const wf = makeWorkflow({
      steps: [{ id: 'f1', type: 'set_field', config: { value: 'x' } }],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.detail).toContain('fieldKey');
    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });
});

describe('Phase 1: ai_draft_comment + channel_reply parity (prod scenario #16)', () => {
  it('generates AI draft via aiDraftForRecord, stores comment, and sends draft in channel_reply(useLastAiDraft: true)', async () => {
    const wf = makeWorkflow({
      trigger: { type: 'record_event', event: 'message_received', objectTypeKey: 'ticket' },
      steps: [
        { id: 'draft', type: 'ai_draft_comment', config: { prompt: 'Ответь по {{title}}' } },
        { id: 'reply', type: 'channel_reply', config: { useLastAiDraft: true } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: { source: 'record_event', eventType: 'message.received' },
      actorId: null,
    }, 500);

    expect(result.status).toBe('success');
    expect(mocks.aiDraftForRecord).toHaveBeenCalledWith(
      42,
      { userId: 0, role: 'owner', isStaff: true },
      'Ответь по Обращение #42'
    );
    expect(mocks.replyTargetOf).toHaveBeenCalledWith(expect.anything(), 42);
    expect(mocks.deliverToClient).toHaveBeenCalledWith(
      { channel: 'telegram', to: 'chat-777', botId: 3 },
      'Добрый день! Мы уже разбираем ваш вопрос.',
      42
    );

    const actionInserts = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(actionInserts).toHaveLength(2);
    // 1st insert: AI draft comment
    expect(actionInserts[0]?.[1]).toEqual([
      42,
      null,
      'Добрый день! Мы уже разбираем ваш вопрос.',
      JSON.stringify({ by: 'ai', draft: true }),
    ]);
    // 2nd insert: outbound channel message
    expect(actionInserts[1]?.[1]).toEqual([
      42,
      null,
      'telegram',
      'chat-777',
      'Добрый день! Мы уже разбираем ваш вопрос.',
      JSON.stringify({ by: 'scenario', source: 'workflow', sent: true, botId: 3 }),
    ]);
  });

  it('does NOT send an unrelated old comment when useLastAiDraft is true and ai_draft_comment failed', async () => {
    mocks.aiDraftForRecord.mockRejectedValueOnce(new Error('LLM timeout'));
    const wf = makeWorkflow({
      steps: [
        { id: 'draft', type: 'ai_draft_comment', config: {} },
        { id: 'reply', type: 'channel_reply', config: { useLastAiDraft: true } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([
      { stepId: 'draft', type: 'ai_draft_comment', status: 'failed', detail: 'LLM timeout' },
      expect.objectContaining({ stepId: 'reply', type: 'channel_reply', status: 'skipped' }),
    ]);
    expect(mocks.deliverToClient).not.toHaveBeenCalled();
  });

  it('#632 rejects placeholder "(ИИ недоступен)" in ai_draft_comment and never delivers it to client', async () => {
    mocks.aiDraftForRecord.mockResolvedValueOnce({ text: '(ИИ недоступен)' });
    const wf = makeWorkflow({
      steps: [
        { id: 'draft', type: 'ai_draft_comment', config: {} },
        { id: 'reply', type: 'channel_reply', config: { useLastAiDraft: true, text: 'Запасной ответ' } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([
      { stepId: 'draft', type: 'ai_draft_comment', status: 'failed', detail: 'ai_draft_comment: ИИ вернул пустой черновик' },
      expect.objectContaining({ stepId: 'reply', type: 'channel_reply', status: 'skipped' }),
    ]);
    const actionInserts = mocks.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(actionInserts).toHaveLength(0);
    expect(mocks.deliverToClient).not.toHaveBeenCalled();
  });

  it('#632 channel_reply(useLastAiDraft: true) falls back to configured fallback text when no draft was produced', async () => {
    const wf = makeWorkflow({
      steps: [
        { id: 'reply', type: 'channel_reply', config: { useLastAiDraft: true, text: 'Спасибо за {{title}}!' } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('success');
    expect(mocks.deliverToClient).toHaveBeenCalledWith(
      { channel: 'telegram', to: 'chat-777', botId: 3 },
      'Спасибо за Обращение #42!',
      42,
    );
  });

  it('#631 fails stepAiAgent and skips subsequent steps when agent only returned unexecuted actions for confirmation', async () => {
    mocks.runAiAgent.mockResolvedValueOnce({
      text: 'Проверьте и подтвердите:',
      actions: [
        {
          tool: 'add_comment',
          title: 'Добавить комментарий к #42',
          args: { recordId: 42, text: 'QA-TEST' },
        },
      ],
    });
    const wf = makeWorkflow({
      steps: [
        { id: 'agent', type: 'ai_agent', config: { prompt: 'Добавь комментарий QA-TEST к записи #{{id}}' } },
        { id: 'next', type: 'set_status', config: { statusKey: 'closed' } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([
      {
        stepId: 'agent',
        type: 'ai_agent',
        status: 'failed',
        detail: expect.stringContaining('Добавить комментарий к #42'),
      },
      expect.objectContaining({ stepId: 'next', type: 'set_status', status: 'skipped' }),
    ]);
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('#631 succeeds in stepAiAgent when agent completes without pending confirmation actions', async () => {
    mocks.runAiAgent.mockResolvedValueOnce({ text: 'Сводка готова.' });
    const wf = makeWorkflow({
      steps: [
        { id: 'agent', type: 'ai_agent', config: { prompt: 'Сделай сводку по #{{id}}' } },
        { id: 'next', type: 'set_status', config: { statusKey: 'in_progress' } },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('success');
    expect(result.steps[0]).toEqual({ stepId: 'agent', type: 'ai_agent', status: 'success', detail: 'Сводка готова.' });
    expect(mocks.setStatus).toHaveBeenCalledWith(42, 'in_progress', null);
  });

  it('falls back to last public (is_hidden = false) comment when channel_reply has no text', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT r.id, r.title, r.data')) {
        return { rows: [{ id: 42, title: 'Обращение #42', data: {}, statusKey: 'new' }] };
      }
      if (sql.includes('FROM record_actions') && sql.includes('is_hidden = false')) {
        return { rows: [{ text: 'Публичный ответ оператора' }] };
      }
      if (sql.includes('INSERT INTO record_actions')) {
        return { rows: [{ id: 801 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const wf = makeWorkflow({
      steps: [{ id: 'reply', type: 'channel_reply', config: {} }],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('success');
    expect(mocks.deliverToClient).toHaveBeenCalledWith(
      { channel: 'telegram', to: 'chat-777', botId: 3 },
      'Публичный ответ оператора',
      42
    );
  });

  it('is offline-safe when deliverToClient fails: records sent=false in record_actions and marks step failed', async () => {
    mocks.deliverToClient.mockRejectedValueOnce(new Error('Канал не настроен'));
    const wf = makeWorkflow({
      steps: [{ id: 'reply', type: 'channel_reply', config: { text: 'Спасибо за {{title}}' } }],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps[0]).toMatchObject({ stepId: 'reply', type: 'channel_reply', status: 'failed' });
    const insertCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_actions'));
    expect(insertCall?.[1]).toEqual([
      42,
      null,
      'telegram',
      'chat-777',
      'Спасибо за Обращение #42',
      JSON.stringify({ by: 'scenario', source: 'workflow', sent: false, botId: 3 }),
    ]);
  });
});

describe('Phase 1: create_record with parentFromTrigger (create_subtask parity)', () => {
  it('sets parentId to trigger record id and renders title template when parentFromTrigger is true', async () => {
    const wf = makeWorkflow({
      steps: [
        {
          id: 'sub',
          type: 'create_record',
          config: {
            objectTypeKey: 'task',
            title: 'Проверить {{title}}',
            assigneeIds: [11],
            dueAt: '2026-12-20',
            parentFromTrigger: true,
          },
        },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      recordId: 42,
      triggerEvent: {},
      actorId: null,
    }, 500);

    expect(result.status).toBe('success');
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        objectTypeKey: 'task',
        title: 'Проверить Обращение #42',
        assigneeIds: [11],
        parentId: 42,
      }),
      7
    );
  });

  it('fails cleanly when parentFromTrigger is true without a trigger record', async () => {
    const wf = makeWorkflow({
      steps: [
        {
          id: 'sub',
          type: 'create_record',
          config: {
            objectTypeKey: 'deal',
            title: 'Дочерняя',
            parentFromTrigger: true,
          },
        },
      ],
    });

    const result = await executeWorkflow(wf, {
      accountId: 1,
      triggerEvent: { source: 'schedule' },
      actorId: null,
    }, 500);

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.detail).toContain('parentFromTrigger');
    expect(mocks.createRecord).not.toHaveBeenCalled();
  });
});

describe('Phase 1: new trigger event mappings (field_changed, message_received, sla_breached)', () => {
  it('maps all 6 domain events in EVENT_MAP', () => {
    expect(EVENT_MAP).toEqual({
      'record.created': 'created',
      'record.updated': 'updated',
      'record.status_changed': 'status_changed',
      'record.field_changed': 'field_changed',
      'message.received': 'message_received',
      'record.sla_breached': 'sla_breached',
    });
  });

  it('dispatches workflows for field_changed, message_received, and sla_breached', async () => {
    const wfField = makeWorkflow({
      id: 11,
      trigger: { type: 'record_event', event: 'field_changed', objectTypeKey: 'ticket' },
      steps: [{ id: 's1', type: 'set_status', config: { statusKey: 'triaged' } }],
    });
    const wfMsg = makeWorkflow({
      id: 12,
      trigger: { type: 'record_event', event: 'message_received', objectTypeKey: 'ticket' },
      steps: [{ id: 's1', type: 'ai_draft_comment', config: {} }],
    });
    const wfSla = makeWorkflow({
      id: 13,
      trigger: { type: 'record_event', event: 'sla_breached', objectTypeKey: 'ticket' },
      steps: [{ id: 's1', type: 'set_field', config: { fieldKey: 'escalated', value: true } }],
    });

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM workflows')) {
        return { rows: [wfField, wfMsg, wfSla].map(makeWorkflowRow) };
      }
      if (sql.includes('SELECT ot.key AS "objectTypeKey"')) {
        return { rows: [{ objectTypeKey: 'ticket' }] };
      }
      if (sql.includes('SELECT r.id, r.title, r.data')) {
        return { rows: [{ id: 42, title: 'Обращение #42', data: {}, statusKey: 'new' }] };
      }
      if (sql.includes('INSERT INTO workflow_runs')) {
        return { rows: [{ id: 501 }] };
      }
      return { rows: [], rowCount: 1 };
    });

    await onDomainEvent(1, 'record.field_changed', { recordId: 42, changed: ['priority'] });
    expect(mocks.setStatus).toHaveBeenCalledTimes(1);
    expect(mocks.setStatus).toHaveBeenCalledWith(42, 'triaged', null);

    await onDomainEvent(1, 'message.received', { recordId: 42, channel: 'telegram' });
    expect(mocks.aiDraftForRecord).toHaveBeenCalledTimes(1);

    await onDomainEvent(1, 'record.sla_breached', { recordId: 42, limitMinutes: 60 });
    expect(mocks.updateRecord).toHaveBeenCalledTimes(1);
    expect(mocks.updateRecord).toHaveBeenCalledWith(42, { data: { escalated: true } }, null);
  });
});

describe('Phase 1: recursion loop-guard', () => {
  function setupActiveLoopWorkflow(steps: WorkflowStep[]) {
    const wf = makeWorkflow({
      id: 77,
      trigger: { type: 'record_event', event: 'updated', objectTypeKey: 'ticket' },
      steps,
    });
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM workflows')) {
        return { rows: [makeWorkflowRow(wf)] };
      }
      if (sql.includes('SELECT ot.key AS "objectTypeKey"')) {
        return { rows: [{ objectTypeKey: 'ticket' }] };
      }
      if (sql.includes('SELECT r.id, r.title, r.data')) {
        return { rows: [{ id: 42, title: 'Обращение #42', data: {}, statusKey: 'new' }] };
      }
      if (sql.includes('INSERT INTO workflow_runs')) {
        return { rows: [{ id: 600 }] };
      }
      return { rows: [], rowCount: 1 };
    });
  }

  it('skips events explicitly marked with causedByWorkflow: true', async () => {
    setupActiveLoopWorkflow([{ id: 's1', type: 'set_field', config: { fieldKey: 'x', value: 1 } }]);

    await onDomainEvent(1, 'record.updated', { recordId: 42, causedByWorkflow: true });

    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });

  it('blocks events when payload _workflowDepth reaches MAX_WORKFLOW_CASCADE_DEPTH', async () => {
    setupActiveLoopWorkflow([{ id: 's1', type: 'set_field', config: { fieldKey: 'x', value: 1 } }]);

    await onDomainEvent(1, 'record.updated', { recordId: 42, _workflowDepth: MAX_WORKFLOW_CASCADE_DEPTH });
    expect(mocks.updateRecord).not.toHaveBeenCalled();

    // Depth below cap (1 < 2) is allowed
    await onDomainEvent(1, 'record.updated', { recordId: 42, _workflowDepth: MAX_WORKFLOW_CASCADE_DEPTH - 1 });
    expect(mocks.updateRecord).toHaveBeenCalledTimes(1);
  });

  it('blocks re-entrant calls via AsyncLocalStorage at MAX_WORKFLOW_CASCADE_DEPTH', async () => {
    setupActiveLoopWorkflow([{ id: 's1', type: 'set_field', config: { fieldKey: 'x', value: 1 } }]);

    await runInWorkflowCascade({ depth: MAX_WORKFLOW_CASCADE_DEPTH, workflowId: 77 }, async () => {
      await onDomainEvent(1, 'record.updated', { recordId: 42 });
    });

    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });

  it('breaks async outbox self-loop (record.updated -> set_field -> record.updated) after MAX_WORKFLOW_CASCADE_DEPTH and allows later human edits', async () => {
    setupActiveLoopWorkflow([{ id: 's1', type: 'set_field', config: { fieldKey: 'touch', value: 'yes' } }]);

    const outbox: string[] = [];
    const query = vi.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('INSERT INTO domain_events')) outbox.push(String(params[4]));
      return { rows: [{ id: 1 }] };
    });
    mocks.updateRecord.mockImplementation(async () => {
      await emit({ query } as unknown as Parameters<typeof emit>[0], {
        accountId: 1, type: 'record.updated', aggregateType: 'record', aggregateId: 42, payload: { changed: ['touch'] },
      });
    });
    await onDomainEvent(1, 'record.updated', { recordId: 42 });
    for (let depth = 1; depth <= MAX_WORKFLOW_CASCADE_DEPTH; depth++) {
      const payload = JSON.parse(outbox[depth - 1]!);
      expect(payload).toEqual({ changed: ['touch'], _workflowDepth: depth });
      await onDomainEvent(1, 'record.updated', { recordId: 42, ...payload });
    }
    expect(mocks.updateRecord).toHaveBeenCalledTimes(MAX_WORKFLOW_CASCADE_DEPTH);

    await onDomainEvent(1, 'record.updated', { recordId: 42 });
    expect(mocks.updateRecord).toHaveBeenCalledTimes(MAX_WORKFLOW_CASCADE_DEPTH + 1);
  });
});

describe('Отказы при автоматическом запуске', () => {
  it('передаёт ошибку чтения правил в outbox для повтора', async () => {
    mocks.query.mockRejectedValueOnce(new Error('offline'));
    await expect(onDomainEvent(1, 'record.updated', { objectTypeKey: 'ticket' }, '12')).rejects.toThrow('offline');
  });

  it('не подтверждает запуск при сбое фиксации журнала', async () => {
    mocks.query.mockRejectedValueOnce(new Error('offline'));
    const result = await executeWorkflow(makeWorkflow(), { accountId: 1, triggerEvent: {} }, 501);
    expect(result.status).toBe('failed');
  });

  it('после ошибки первого аккаунта и первого правила второго доходит до следующего', async () => {
    mocks.bypassQuery.mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }] });
    const rows = [11, 12].map(id => makeWorkflowRow(makeWorkflow({
      id, trigger: { type: 'schedule', cron: '* * * * *' },
    })));
    mocks.query.mockRejectedValueOnce(new Error('account offline')).mockResolvedValueOnce({ rows });
    mocks.tx.mockRejectedValueOnce(new Error('rule offline')).mockResolvedValueOnce(500);
    await tickSchedules();
    expect(mocks.tx).toHaveBeenCalledTimes(2);
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE workflow_runs'), ['success', '[]', null, 500]);
  });
});

describe('Phase 1: runWorkflowForButton', () => {
  const memberViewer = { userId: 25, role: 'member' as const, isStaff: true };

  it('runs active workflow under clicking member viewer permissions without requiring assertAdmin', async () => {
    const wf = makeWorkflow({
      id: 33,
      trigger: { type: 'manual' },
      steps: [
        { id: 'f1', type: 'set_field', config: { fieldKey: 'handled', value: true } },
        { id: 'st', type: 'set_status', config: { statusKey: 'in_progress' } },
      ],
    });

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('u.permission_role_id')) {
        return { rows: [{ roleId: null, active: true, status: 'active' }] };
      }
      if (sql.includes('FROM workflows') && sql.includes('active = TRUE')) {
        return { rows: [makeWorkflowRow(wf)] };
      }
      if (sql.includes('INSERT INTO workflow_runs')) {
        return { rows: [{ id: 700 }] };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await runWorkflowForButton(33, 42, memberViewer);

    expect(result).not.toBeNull();
    expect(result?.status).toBe('success');
    expect(mocks.getRecord).toHaveBeenCalledWith(42, memberViewer);
    expect(mocks.updateRecord).toHaveBeenCalledWith(42, { data: { handled: true } }, 25);
    expect(mocks.setStatus).toHaveBeenCalledWith(42, 'in_progress', 25, { role: 'member' });
  });

  it('returns null when workflow is missing or inactive', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM workflows')) return { rows: [] };
      return { rows: [], rowCount: 0 };
    });

    const result = await runWorkflowForButton(999, 42, memberViewer);
    expect(result).toBeNull();
    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });

  it('fails without running steps if clicking user cannot view the record', async () => {
    const wf = makeWorkflow({
      id: 34,
      trigger: { type: 'manual' },
      steps: [{ id: 'f1', type: 'set_field', config: { fieldKey: 'handled', value: true } }],
    });
    mocks.getRecord.mockResolvedValueOnce(null);
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('u.permission_role_id')) {
        return { rows: [{ roleId: null, active: true, status: 'active' }] };
      }
      if (sql.includes('FROM workflows')) {
        return { rows: [makeWorkflowRow(wf)] };
      }
      if (sql.includes('INSERT INTO workflow_runs')) {
        return { rows: [{ id: 701 }] };
      }
      return { rows: [], rowCount: 1 };
    });

    const result = await runWorkflowForButton(34, 42, memberViewer);
    expect(result).toMatchObject({ status: 'failed', error: 'Запись не найдена', steps: [] });
    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });
});
