import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
  bypassQuery: vi.fn(),
  runWithAccount: vi.fn((_acc: number, fn: () => Promise<unknown>) => fn()),
  currentAccountId: () => 1,
}));
vi.mock('../metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: async () => 'Europe/Moscow',
  forgetTimezoneCache: vi.fn(),
}));

import { resolveButtonWorkflowId } from '../admin.js';
import { normalizeSteps, normalizeTrigger } from './model.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationPath = resolve(here, '../../../../packages/db/migrations/0296_migrate_scenarios_to_workflows.sql');
const hasMigration0296 = existsSync(migrationPath);
const migrationSql = hasMigration0296 ? readFileSync(migrationPath, 'utf8') : '';

beforeEach(() => {
  vi.clearAllMocks();
});

describe.runIf(hasMigration0296)('Phase 2: 0296_migrate_scenarios_to_workflows.sql contract & idempotency', () => {
  it('inserts into valid workflows columns without referencing non-existent columns or dropping legacy tables', () => {
    expect(migrationSql).toContain('INSERT INTO workflows (account_id, name, trigger, steps, active)');
    expect(migrationSql).not.toMatch(/INSERT\s+INTO\s+workflows\s*\([^)]*\bdescription\b/i);
    expect(migrationSql).not.toMatch(/DROP\s+TABLE/i);
    expect(migrationSql).not.toMatch(/DROP\s+COLUMN/i);
  });

  it('guards every step for idempotency (insert, button bind, scenario disable)', () => {
    expect(migrationSql).toContain("w.trigger->>'_migratedFromScenarioId' = s.id::text");
    expect(migrationSql).toContain('WHERE NOT EXISTS');
    expect(migrationSql).toContain('AND b.scenario_id IS NOT NULL');
    expect(migrationSql).toContain('AND b.workflow_id IS NULL');
    expect(migrationSql).toContain('FROM object_types ot');
    expect(migrationSql).not.toContain('b.account_id');
    expect(migrationSql).toContain('UPDATE scenarios s');
    expect(migrationSql).toContain('SET enabled = FALSE');
    expect(migrationSql).toContain('WHERE s.enabled = TRUE');
  });

  it('maps all legacy trigger events and all 7 scenario operations', () => {
    for (const [legacyEvent, wfEvent] of [
      ['record.created', 'created'],
      ['record.updated', 'updated'],
      ['record.status_changed', 'status_changed'],
      ['record.field_changed', 'field_changed'],
      ['message.received', 'message_received'],
      ['record.sla_breached', 'sla_breached'],
    ]) {
      expect(migrationSql).toContain(`WHEN '${legacyEvent}'`);
      expect(migrationSql).toContain(`'event', '${wfEvent}'`);
    }
    expect(migrationSql).toContain("'type', 'manual'");
    expect(migrationSql).toContain("'objectTypeKey', u.object_type_key");

    for (const op of [
      'add_comment',
      'set_status',
      'set_field',
      'create_subtask',
      'http_request',
      'ai_draft_comment',
      'channel_reply',
    ]) {
      expect(migrationSql).toContain(`WHEN '${op}'`);
    }
    expect(migrationSql).toContain("'parentFromTrigger', TRUE");
    expect(migrationSql).toContain("'useLastAiDraft', TRUE");
    expect(migrationSql).toContain("prev.pa->>'op' = 'ai_draft_comment'");
  });

  it('wraps non-empty conditions into a root if step with top-level then[]', () => {
    expect(migrationSql).toContain("jsonb_typeof(m.conditions->'items') = 'array'");
    expect(migrationSql).toContain("jsonb_array_length(m.conditions->'items') > 0");
    expect(migrationSql).toContain("'id', 'if-migrated'");
    expect(migrationSql).toContain("'config', jsonb_build_object('conditions', m.conditions)");
    expect(migrationSql).toContain("'then', m.raw_steps");
  });

  it('produces trigger/step shapes accepted by workflows model normalizers for all 4 prod scenarios + conditional rule', () => {
    // #1 Авто-комментарий новой сделки
    expect(normalizeTrigger({
      type: 'record_event',
      event: 'created',
      objectTypeKey: 'deal',
      _migratedFromScenarioId: 1,
    })).toEqual({ type: 'record_event', event: 'created', objectTypeKey: 'deal' });

    // #2 ИИ-черновик на входящее
    expect(normalizeTrigger({
      type: 'record_event',
      event: 'message_received',
      objectTypeKey: 'ticket',
      _migratedFromScenarioId: 2,
    })).toEqual({ type: 'record_event', event: 'message_received', objectTypeKey: 'ticket' });

    // #7 Кнопка: ИИ-ответ
    expect(normalizeTrigger({
      type: 'manual',
      objectTypeKey: 'ticket',
      _migratedFromScenarioId: 7,
    })).toEqual({ type: 'manual' });

    // #16 ИИ авто-ответ в канал (ai_draft_comment + channel_reply with useLastAiDraft)
    const prod16Steps = normalizeSteps([
      { id: 'migrated-1', type: 'ai_draft_comment', config: {} },
      { id: 'migrated-2', type: 'channel_reply', config: { useLastAiDraft: true } },
    ]);
    expect(prod16Steps).toEqual([
      { id: 'migrated-1', type: 'ai_draft_comment', config: {} },
      { id: 'migrated-2', type: 'channel_reply', config: { useLastAiDraft: true } },
    ]);

    // Conditional scenario with create_subtask -> create_record(parentFromTrigger) & set_field
    const conditionalSteps = normalizeSteps([
      {
        id: 'if-migrated',
        type: 'if',
        config: {
          conditions: {
            logic: 'AND',
            items: [{ field: 'status', op: 'eq', value: 'new' }],
          },
        },
        then: [
          { id: 'migrated-1', type: 'set_field', config: { fieldKey: 'priority', value: 'high' } },
          {
            id: 'migrated-2',
            type: 'create_record',
            config: { objectTypeKey: 'task', title: 'Подзадача', parentFromTrigger: true },
          },
        ],
      },
    ]);
    expect(conditionalSteps[0]?.type).toBe('if');
    expect(conditionalSteps[0]?.then?.map((s) => s.type)).toEqual(['set_field', 'create_record']);
  });
});

describe('Phase 3: button CRUD workflowId validation (resolveButtonWorkflowId)', () => {
  it('returns null without querying DB when workflowId is null or undefined', async () => {
    await expect(resolveButtonWorkflowId(null)).resolves.toBeNull();
    await expect(resolveButtonWorkflowId(undefined)).resolves.toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects non-positive, non-integer, or non-numeric workflowId with HTTP 400', async () => {
    for (const bad of [0, -5, 1.5, Number.NaN, '12', true, {}]) {
      await expect(resolveButtonWorkflowId(bad)).rejects.toMatchObject({ status: 400 });
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('rejects workflowId that does not exist in current account with HTTP 400', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    await expect(resolveButtonWorkflowId(999)).rejects.toMatchObject({ status: 400 });
    expect(mocks.query).toHaveBeenCalledWith(
      'SELECT id FROM workflows WHERE id = $1 AND account_id = $2',
      [999, 1]
    );
  });

  it('accepts existing workflowId in current account', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 12 }] });
    await expect(resolveButtonWorkflowId(12)).resolves.toBe(12);
    expect(mocks.query).toHaveBeenCalledWith(
      'SELECT id FROM workflows WHERE id = $1 AND account_id = $2',
      [12, 1]
    );
  });
});
