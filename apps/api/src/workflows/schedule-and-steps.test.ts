import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  safeOutboundFetch: vi.fn(),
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
vi.mock('../security/outbound-http.js', async (original) => ({
  ...await original<typeof import('../security/outbound-http.js')>(),
  safeOutboundFetch: mocks.safeOutboundFetch,
}));

import { validateFieldData } from '../field-validate.js';
import { isDue, parseSchedule } from './schedule.js';
import {
  createWorkflow,
  resolveUpdatedScheduleTrigger,
  updateWorkflow,
  type Workflow,
} from './model.js';
import {
  coerceSetFieldValue,
  executeWorkflow,
  renderHttpBodyTemplate,
  type TriggerRecord,
} from './engine.js';
import { tickSchedules } from './triggers.js';

const adminViewer = { userId: 7, role: 'owner' as const, isStaff: true };

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: 10,
    name: 'QA-TEST',
    trigger: { type: 'schedule', cron: '0 9 * * *' },
    steps: [],
    active: true,
    createdAt: '2026-12-30T05:00:00.000Z', // 08:00 Europe/Moscow
    createdBy: 7,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateRecord.mockResolvedValue({ id: 42 });
  mocks.setStatus.mockResolvedValue({ id: 42 });
  mocks.createRecord.mockResolvedValue({ id: 99 });
  mocks.safeOutboundFetch.mockResolvedValue({ status: 200 });
  mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.query }) => Promise<unknown>) =>
    fn({ query: mocks.query })
  );
});

afterEach(() => {
  vi.useRealTimers();
});

// ─────────────────────────────────────────────────────────────────────────
// #562 — manual/button runs must not postpone/cancel scheduled runs
// ─────────────────────────────────────────────────────────────────────────

describe('#562 schedule tracking ignores manual and button runs', () => {
  function setupScheduleDb(
    wf: Workflow,
    existingRuns: Array<{ startedAt: Date; source: string }>,
  ) {
    const runs = [...existingRuns];
    let nextRunId = 100;

    mocks.bypassQuery.mockResolvedValue({ rows: [{ id: 1 }] });
    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM workflows') && sql.includes('active = TRUE ORDER BY id')) {
        return {
          rows: [{
            id: wf.id,
            name: wf.name,
            trigger: wf.trigger,
            steps: wf.steps,
            active: wf.active,
            createdAt: new Date(wf.createdAt),
            createdBy: wf.createdBy,
          }],
        };
      }
      if (sql.includes('FROM workflows') && sql.includes('FOR UPDATE')) {
        return {
          rowCount: 1,
          rows: [{
            id: wf.id,
            trigger: wf.trigger,
            createdAt: new Date(wf.createdAt),
          }],
        };
      }
      if (sql.includes('SELECT max(started_at)')) {
        // Verify SQL actually filters by trigger_event->>'source' = 'schedule'
        const filtersSchedule = /trigger_event->>'source'\s*=\s*'schedule'/.test(sql);
        const eligible = filtersSchedule ? runs.filter((r) => r.source === 'schedule') : runs;
        const lastAt = eligible.length
          ? new Date(Math.max(...eligible.map((r) => r.startedAt.getTime())))
          : null;
        return { rows: [{ lastAt }] };
      }
      if (sql.includes('INSERT INTO workflow_runs')) {
        const event = JSON.parse(String(params[2] ?? '{}')) as { source?: string };
        const id = nextRunId++;
        runs.push({ startedAt: new Date(), source: event.source ?? 'unknown' });
        return { rows: [{ id }] };
      }
      if (sql.includes('UPDATE workflow_runs')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    return { runs };
  }

  it('fires 1d interval schedule on time even after a button run 1 minute earlier', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-30T09:00:00.000Z');
    vi.setSystemTime(now);

    const wf = makeWorkflow({
      trigger: { type: 'schedule', cron: '1d' },
      steps: [{ id: 's1', type: 'create_record', config: { objectTypeKey: 'deal', title: 'Scheduled' } }],
    });
    const { runs } = setupScheduleDb(wf, [
      { startedAt: new Date('2026-12-29T09:00:00.000Z'), source: 'schedule' },
      { startedAt: new Date('2026-12-30T08:59:00.000Z'), source: 'button' },
      { startedAt: new Date('2026-12-30T08:59:30.000Z'), source: 'manual' },
    ]);

    await tickSchedules();

    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    expect(runs.filter((r) => r.source === 'schedule')).toHaveLength(2);
  });

  it('fires daily 09:00 schedule even when a button ran at 09:00:10 before the 09:00:30 tick, and does not double-fire at 09:01:30', async () => {
    vi.useFakeTimers();
    // 2026-12-30 09:00:30 Europe/Moscow = 06:00:30 UTC
    vi.setSystemTime(new Date('2026-12-30T06:00:30.000Z'));

    const wf = makeWorkflow({
      trigger: { type: 'schedule', cron: '0 9 * * *' },
      createdAt: '2026-12-29T05:00:00.000Z',
      steps: [{ id: 's1', type: 'create_record', config: { objectTypeKey: 'deal', title: 'Daily' } }],
    });
    setupScheduleDb(wf, [
      { startedAt: new Date('2026-12-29T06:00:05.000Z'), source: 'schedule' },
      { startedAt: new Date('2026-12-30T06:00:10.000Z'), source: 'button' },
    ]);

    await tickSchedules();
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);

    // Next minute tick must NOT double-fire
    vi.setSystemTime(new Date('2026-12-30T06:01:30.000Z'));
    await tickSchedules();
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// #561 — enabling or changing schedule anchors to now (no retroactive fire)
// ─────────────────────────────────────────────────────────────────────────

describe('#561 schedule anchor prevents retroactive execution', () => {
  const TZ = 'Europe/Moscow'; // UTC+3

  it('does not fire daily 09:00 retroactively when enabled at 15:00, and fires next day at 09:00', () => {
    const spec = parseSchedule('0 9 * * *')!;
    const createdAt = new Date('2026-12-30T05:00:00.000Z'); // 08:00 MSK
    const anchoredAt = new Date('2026-12-30T12:00:00.000Z'); // 15:00 MSK

    // 15:01 MSK same day — must NOT fire retroactively for 09:00 slot
    expect(isDue(spec, { lastRunAt: null, createdAt, anchoredAt }, new Date('2026-12-30T12:01:00.000Z'), TZ)).toBe(false);
    // 08:59 MSK next day — still before next slot
    expect(isDue(spec, { lastRunAt: null, createdAt, anchoredAt }, new Date('2026-12-31T05:59:00.000Z'), TZ)).toBe(false);
    // 09:00 MSK next day — fires!
    expect(isDue(spec, { lastRunAt: null, createdAt, anchoredAt }, new Date('2026-12-31T06:00:05.000Z'), TZ)).toBe(true);
  });

  it('does not fire retroactively when schedule changes at 15:00 from 09:00 to 14:00 after today 09:00 run', () => {
    const newSpec = parseSchedule('0 14 * * *')!;
    const createdAt = new Date('2026-12-29T05:00:00.000Z');
    const lastRunAt = new Date('2026-12-30T06:00:05.000Z'); // today 09:00 MSK
    const anchoredAt = new Date('2026-12-30T12:00:00.000Z'); // today 15:00 MSK

    expect(isDue(newSpec, { lastRunAt, createdAt, anchoredAt }, new Date('2026-12-30T12:01:00.000Z'), TZ)).toBe(false);
    expect(isDue(newSpec, { lastRunAt, createdAt, anchoredAt }, new Date('2026-12-31T11:00:05.000Z'), TZ)).toBe(true);
  });

  it('fires later the same day when schedule is moved forward (09:00 -> 16:00 at 15:00)', () => {
    const newSpec = parseSchedule('0 16 * * *')!;
    const createdAt = new Date('2026-12-29T05:00:00.000Z');
    const lastRunAt = new Date('2026-12-30T06:00:05.000Z'); // 09:00 MSK
    const anchoredAt = new Date('2026-12-30T12:00:00.000Z'); // 15:00 MSK

    expect(isDue(newSpec, { lastRunAt, createdAt, anchoredAt }, new Date('2026-12-30T12:59:00.000Z'), TZ)).toBe(false);
    expect(isDue(newSpec, { lastRunAt, createdAt, anchoredAt }, new Date('2026-12-30T13:00:05.000Z'), TZ)).toBe(true);
  });

  it('anchors interval schedules on enable/change so overdue intervals do not fire immediately', () => {
    const spec2h = parseSchedule('2h')!;
    const createdAt = new Date('2026-12-28T05:00:00.000Z');
    const lastRunAt = new Date('2026-12-30T07:00:00.000Z'); // 5h before anchor
    const anchoredAt = new Date('2026-12-30T12:00:00.000Z');

    expect(isDue(spec2h, { lastRunAt, createdAt, anchoredAt }, new Date('2026-12-30T12:05:00.000Z'), TZ)).toBe(false);
    expect(isDue(spec2h, { lastRunAt, createdAt, anchoredAt }, new Date('2026-12-30T14:00:00.000Z'), TZ)).toBe(true);

    // Backwards compat for legacy interval workflows without anchor or previous runs
    expect(isDue(spec2h, { lastRunAt: null, createdAt, anchoredAt: null }, new Date('2026-12-30T12:05:00.000Z'), TZ)).toBe(true);
  });

  it('resolveUpdatedScheduleTrigger anchors on enable, switch to schedule, or cron change, and preserves anchor on unrelated edits', () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    const oldAnchor = '2026-12-29T08:00:00.000Z';

    // 1. Enabling inactive schedule with active-only patch
    expect(resolveUpdatedScheduleTrigger(
      { active: false, trigger: { type: 'schedule', cron: '0 9 * * *' } },
      undefined,
      true,
      now,
    )).toEqual({ type: 'schedule', cron: '0 9 * * *', scheduleAnchoredAt: now.toISOString() });

    // 2. Changing cron on active schedule
    expect(resolveUpdatedScheduleTrigger(
      { active: true, trigger: { type: 'schedule', cron: '0 9 * * *', scheduleAnchoredAt: oldAnchor } },
      { type: 'schedule', cron: '0 14 * * *' },
      undefined,
      now,
    )).toEqual({ type: 'schedule', cron: '0 14 * * *', scheduleAnchoredAt: now.toISOString() });

    // 3. Switching trigger type from manual to schedule
    expect(resolveUpdatedScheduleTrigger(
      { active: true, trigger: { type: 'manual' } },
      { type: 'schedule', cron: '0 9 * * *' },
      undefined,
      now,
    )).toEqual({ type: 'schedule', cron: '0 9 * * *', scheduleAnchoredAt: now.toISOString() });

    // 4. Editing name/steps while resending same trigger preserves existing anchor
    expect(resolveUpdatedScheduleTrigger(
      { active: true, trigger: { type: 'schedule', cron: '0 9 * * *', scheduleAnchoredAt: oldAnchor } },
      { type: 'schedule', cron: '0 9 * * *' },
      true,
      now,
    )).toEqual({ type: 'schedule', cron: '0 9 * * *', scheduleAnchoredAt: oldAnchor });

    // 5. Project rule trigger stays untouched (strict schema compatibility)
    expect(resolveUpdatedScheduleTrigger(
      { active: false, trigger: { type: 'schedule', cron: '0 9 * * *', projectId: 5 } },
      undefined,
      true,
      now,
    )).toBeUndefined();
  });

  it('updateWorkflow writes scheduleAnchoredAt when enabling an inactive scheduled workflow via { active: true }', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));

    let storedTrigger: Record<string, unknown> = { type: 'schedule', cron: '0 9 * * *' };
    let storedActive = false;

    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('u.permission_role_id')) {
        return { rows: [{ roleId: null, active: true, status: 'active' }] };
      }
      if (sql.includes('SELECT id, name, trigger, steps, active')) {
        return {
          rows: [{
            id: 10,
            name: 'QA-TEST',
            trigger: storedTrigger,
            steps: [],
            active: storedActive,
            createdAt: new Date('2026-12-30T05:00:00.000Z'),
            createdBy: 7,
          }],
        };
      }
      if (sql.includes('UPDATE workflows SET')) {
        storedTrigger = JSON.parse(String(params[0]));
        storedActive = Boolean(params[1]);
        return {
          rows: [{
            id: 10,
            name: 'QA-TEST',
            trigger: storedTrigger,
            steps: [],
            active: storedActive,
            createdAt: new Date('2026-12-30T05:00:00.000Z'),
            createdBy: 7,
          }],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const updated = await updateWorkflow(adminViewer, 10, { active: true });
    expect(updated.active).toBe(true);
    expect(updated.trigger).toEqual({
      type: 'schedule',
      cron: '0 9 * * *',
      scheduleAnchoredAt: '2026-12-30T12:00:00.000Z',
    });
  });

  it('createWorkflow anchors active schedule workflow on creation and skips anchor when created inactive', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T05:00:00.000Z'));

    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('u.permission_role_id')) {
        return { rows: [{ roleId: null, active: true, status: 'active' }] };
      }
      if (sql.includes('INSERT INTO workflows')) {
        return {
          rows: [{
            id: 11,
            name: String(params[1]),
            trigger: JSON.parse(String(params[2])),
            steps: JSON.parse(String(params[3])),
            active: Boolean(params[4]),
            createdAt: new Date('2026-12-30T05:00:00.000Z'),
            createdBy: 7,
          }],
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const activeWf = await createWorkflow(adminViewer, {
      name: 'Active',
      trigger: { type: 'schedule', cron: '0 9 * * *' },
      active: true,
    });
    expect(activeWf.trigger.scheduleAnchoredAt).toBe('2026-12-30T05:00:00.000Z');

    const inactiveWf = await createWorkflow(adminViewer, {
      name: 'Inactive',
      trigger: { type: 'schedule', cron: '0 9 * * *' },
      active: false,
    });
    expect(inactiveWf.trigger.scheduleAnchoredAt).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// #560 — set_field coerces checkbox, reference links, multilist, numbers
// ─────────────────────────────────────────────────────────────────────────

describe('#560 set_field coercion matches field-validate.ts', () => {
  const trigger: TriggerRecord = { id: 42, title: 'Заявка', status: 'in_progress', data: {} };

  it('coerces checkbox strings and booleans to boolean and passes validateFieldData', () => {
    const field = { key: 'approved', name: 'Согласовано', type: 'checkbox', options: null };

    for (const raw of [true, 'true', ' TRUE ', '1', 'yes', 'да', 'Да']) {
      const coerced = coerceSetFieldValue(field, raw, trigger);
      expect(coerced).toBe(true);
      expect(() => validateFieldData([field], { approved: coerced })).not.toThrow();
    }
    for (const raw of [false, 'false', ' FALSE ', '0', 'no', 'нет', 'Нет']) {
      const coerced = coerceSetFieldValue(field, raw, trigger);
      expect(coerced).toBe(false);
      expect(() => validateFieldData([field], { approved: coerced })).not.toThrow();
    }
    expect(coerceSetFieldValue(field, '   ', trigger)).toBeNull();
    // Invalid string stays rejected by validateFieldData
    const bad = coerceSetFieldValue(field, 'maybe', trigger);
    expect(() => validateFieldData([field], { approved: bad })).toThrow(/да\/нет/);
  });

  it('coerces reference fields (directory/contact/employee/task/project) from strings, #id, and {{id}}', () => {
    for (const type of ['directory', 'contact', 'employee', 'task', 'project'] as const) {
      const field = { key: 'ref', name: 'Ссылка', type, options: null };
      expect(coerceSetFieldValue(field, '42', trigger)).toBe(42);
      expect(coerceSetFieldValue(field, ' #42 ', trigger)).toBe(42);
      expect(coerceSetFieldValue(field, '{{id}}', trigger)).toBe(42);
      expect(coerceSetFieldValue(field, 42, trigger)).toBe(42);
      expect(coerceSetFieldValue(field, '', trigger)).toBeNull();

      const valid = coerceSetFieldValue(field, '{{id}}', trigger);
      expect(() => validateFieldData([field], { ref: valid })).not.toThrow();

      const invalid = coerceSetFieldValue(field, 'not-an-id', trigger);
      expect(() => validateFieldData([field], { ref: invalid })).toThrow(/ссылкой/);
    }
  });

  it('coerces multilist from arrays, comma/newline strings, JSON arrays, and values containing commas', () => {
    const field = {
      key: 'tags',
      name: 'Метки',
      type: 'multilist',
      options: { values: ['vip', 'urgent', 'Да, срочно', 'in_progress'] },
    };

    expect(coerceSetFieldValue(field, ['vip', 'urgent'], trigger)).toEqual(['vip', 'urgent']);
    expect(coerceSetFieldValue(field, 'vip, urgent', trigger)).toEqual(['vip', 'urgent']);
    expect(coerceSetFieldValue(field, '["vip", "urgent"]', trigger)).toEqual(['vip', 'urgent']);
    expect(coerceSetFieldValue(field, 'vip\nurgent', trigger)).toEqual(['vip', 'urgent']);
    expect(coerceSetFieldValue(field, 'Да, срочно', trigger)).toEqual(['Да, срочно']);
    expect(coerceSetFieldValue(field, ['{{status}}'], trigger)).toEqual(['in_progress']);
    expect(coerceSetFieldValue(field, '', trigger)).toEqual([]);

    for (const raw of [['vip', 'urgent'], 'vip, urgent', 'Да, срочно', '']) {
      const coerced = coerceSetFieldValue(field, raw, trigger);
      expect(() => validateFieldData([field], { tags: coerced })).not.toThrow();
    }
  });

  it('coerces number/money strings without breaking existing string/URL fields', () => {
    const amountField = { key: 'amount', name: 'Сумма', type: 'money', options: null };
    const urlField = { key: 'url', name: 'Ссылка URL', type: 'string', options: { asLink: true } };

    expect(coerceSetFieldValue(amountField, '1 250,50', trigger)).toBe(1250.5);
    expect(coerceSetFieldValue(amountField, '', trigger)).toBeNull();
    expect(() => validateFieldData([amountField], { amount: coerceSetFieldValue(amountField, '1 250,50', trigger) })).not.toThrow();

    expect(coerceSetFieldValue(urlField, 'https://example.com/item/{{id}}', trigger)).toBe('https://example.com/item/42');
    expect(() => validateFieldData([urlField], { url: coerceSetFieldValue(urlField, 'https://example.com/item/{{id}}', trigger) })).not.toThrow();
  });

  it('stepSetField loads field metadata and writes typed values via updateRecord', async () => {
    const fieldsByKey: Record<string, { type: string; options: unknown }> = {
      is_vip: { type: 'checkbox', options: null },
      client_id: { type: 'contact', options: null },
      labels: { type: 'multilist', options: { values: ['A', 'B'] } },
    };

    mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('SELECT r.id, r.title, r.data')) {
        return { rows: [{ id: 42, title: 'Договор', data: {}, statusKey: 'new' }] };
      }
      if (sql.includes('FROM records r') && sql.includes('JOIN fields f')) {
        const key = String(params[2]);
        const meta = fieldsByKey[key];
        return { rows: meta ? [meta] : [] };
      }
      if (sql.includes('UPDATE workflow_runs')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    const wf = makeWorkflow({
      trigger: { type: 'manual' },
      steps: [
        { id: 's1', type: 'set_field', config: { fieldKey: 'is_vip', value: 'true' } },
        { id: 's2', type: 'set_field', config: { fieldKey: 'client_id', value: '105' } },
        { id: 's3', type: 'set_field', config: { fieldKey: 'labels', value: 'A, B' } },
      ],
    });

    const res = await executeWorkflow(wf, { accountId: 1, recordId: 42, triggerEvent: { source: 'manual' } }, 500);
    expect(res.status).toBe('success');
    expect(mocks.updateRecord).toHaveBeenNthCalledWith(1, 42, { data: { is_vip: true } }, null);
    expect(mocks.updateRecord).toHaveBeenNthCalledWith(2, 42, { data: { client_id: 105 } }, null);
    expect(mocks.updateRecord).toHaveBeenNthCalledWith(3, 42, { data: { labels: ['A', 'B'] } }, null);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// #559 — HTTP request step safely JSON-escapes interpolated values
// ─────────────────────────────────────────────────────────────────────────

describe('#559 http_request JSON template escaping', () => {
  const trickyRecord: TriggerRecord = {
    id: 42,
    title: 'Договор "Альфа" \\ путь\nвторая строка\tтаб',
    status: 'in_"progress"',
    data: {},
  };

  it('produces valid JSON when record title contains quotes, backslashes, newlines, and tabs', () => {
    const body = renderHttpBodyTemplate(
      '{"id": "{{id}}", "title": "{{title}}", "status": "{{status}}"}',
      trickyRecord,
      'application/json',
    );
    expect(JSON.parse(body)).toEqual({
      id: '42',
      title: trickyRecord.title,
      status: trickyRecord.status,
    });
  });

  it('handles pre-escaped quotes inside JSON strings before a placeholder', () => {
    const body = renderHttpBodyTemplate(
      '{"msg": "Запись \\"#{{id}}\\": {{title}}"}',
      trickyRecord,
      'application/json; charset=utf-8',
    );
    expect(JSON.parse(body)).toEqual({
      msg: `Запись "#42": ${trickyRecord.title}`,
    });
  });

  it('handles unquoted placeholders in JSON value positions (number id, string title, nullable status)', () => {
    const rec: TriggerRecord = { id: 77, title: 'ООО "Бета"', status: null, data: {} };
    const body = renderHttpBodyTemplate(
      '{"id": {{id}}, "title": {{title}}, "status": {{status}}}',
      rec,
      'application/problem+json',
    );
    expect(JSON.parse(body)).toEqual({
      id: 77,
      title: 'ООО "Бета"',
      status: null,
    });
  });

  it('does not double-interpolate placeholders inside record title and preserves unknown placeholders', () => {
    const rec: TriggerRecord = { id: 5, title: 'Title with {{status}}', status: 'done', data: {} };
    const body = renderHttpBodyTemplate(
      '{"title": "{{title}}", "keep": "{{unknown}}"}',
      rec,
      'application/json',
    );
    expect(JSON.parse(body)).toEqual({
      title: 'Title with {{status}}',
      keep: '{{unknown}}',
    });
  });

  it('keeps plain substitution for non-JSON Content-Type and non-JSON text templates', () => {
    expect(renderHttpBodyTemplate('title={{title}}', trickyRecord, 'text/plain')).toBe(
      `title=${trickyRecord.title}`,
    );
    expect(renderHttpBodyTemplate('Запись #{{id}}: {{title}}', trickyRecord, 'application/json')).toBe(
      `Запись #42: ${trickyRecord.title}`,
    );
  });

  it('stepHttpRequest sends valid JSON payload via safeOutboundFetch for quoted record title', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT r.id, r.title, r.data')) {
        return {
          rows: [{ id: 42, title: 'Договор "Альфа"\nПриложение \\1', data: {}, statusKey: 'open' }],
        };
      }
      if (sql.includes('UPDATE workflow_runs')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    const wf = makeWorkflow({
      trigger: { type: 'manual' },
      steps: [{
        id: 'hook',
        type: 'http_request',
        config: {
          url: 'https://example.com/webhook',
          method: 'POST',
          bodyTemplate: '{"id": "{{id}}", "title": "{{title}}"}',
        },
      }],
    });

    const res = await executeWorkflow(wf, { accountId: 1, recordId: 42, triggerEvent: { source: 'manual' } }, 500);
    expect(res.status).toBe('success');
    expect(mocks.safeOutboundFetch).toHaveBeenCalledTimes(1);
    const [, init] = mocks.safeOutboundFetch.mock.calls[0] as [string, { body: string; headers: Record<string, string> }];
    expect(Object.getPrototypeOf(init.headers)).toBeNull();
    expect(init.headers['content-type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({
      id: '42',
      title: 'Договор "Альфа"\nПриложение \\1',
    });
  });

  it('aborts early in renderHttpBodyTemplate when JSON or text body exceeds HTTP_MAX_BODY_CHARS', async () => {
    const bigRec: TriggerRecord = { id: 1, title: 'x'.repeat(2_000), status: 'open', data: {} };
    const jsonBomb = `{"items":[${'{{title}},'.repeat(100)}"end"]}`;
    const textBomb = '{{title}}'.repeat(100);

    expect(() => renderHttpBodyTemplate(jsonBomb, bigRec, 'application/json')).toThrow('http_request: тело слишком велико');
    expect(() => renderHttpBodyTemplate(textBomb, bigRec, 'text/plain')).toThrow('http_request: тело слишком велико');

    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT r.id, r.title, r.data')) {
        return { rows: [{ id: 1, title: bigRec.title, data: {}, statusKey: 'open' }] };
      }
      if (sql.includes('UPDATE workflow_runs')) return { rows: [], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    const wf = makeWorkflow({
      trigger: { type: 'manual' },
      steps: [{
        id: 'hook-big',
        type: 'http_request',
        config: {
          url: 'https://example.com/webhook',
          method: 'POST',
          headers: { 'X-Custom': 'ok', constructor: 'ignored-proto' },
          bodyTemplate: jsonBomb,
        },
      }],
    });

    const res = await executeWorkflow(wf, { accountId: 1, recordId: 1, triggerEvent: { source: 'manual' } }, 501);
    expect(res.status).toBe('failed');
    expect(res.steps[0]?.detail).toContain('тело слишком велико');
    expect(mocks.safeOutboundFetch).not.toHaveBeenCalled();
  });
});
