import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CHANNEL_BOT_ASSIGNEE_IDS_MAX,
  EXTERNAL_ARRAY_ISSUE_CAP,
  HELPDESK_TEMPLATES_MAX,
  INN_DUPLICATE_GROUPS_MAX,
  INN_DUPLICATE_SOURCES_MAX,
  ONEC_PARTY_INNS_MAX,
  REPORT_FORMULAS_MAX,
  REPORT_SUBSCRIPTION_RECIPIENTS_MAX,
  WEBHOOK_EVENTS_MAX,
  WIKI_BLOCKS_MAX,
  WORKFLOW_STEPS_MAX,
  channelBotAssigneeIdsSchema,
  helpdeskReplyTemplatesSchema,
  innDuplicateGroupsSchema,
  onecPartyInnsSchema,
  reportFormulasSchema,
  reportSubscriptionRecipientsSchema,
  webhookEventsSchema,
  wikiBlocksSchema,
  wikiBoardsSchema,
  workflowStepsSchema,
} from './bounded-array.js';

const here = dirname(fileURLToPath(import.meta.url));
const apiRoot = join(here, '../..');

function unreadItems(length: number): { values: unknown[]; reads: () => number } {
  let reads = 0;
  const values = new Proxy(Array.from({ length }, () => null), {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) reads += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { values, reads: () => reads };
}

function issuesOf(result: { success: true } | { success: false; error: z.ZodError }): z.ZodIssue[] {
  if (result.success) throw new Error('expected failure');
  return result.error.issues;
}

describe('G1 document workflows', () => {
  const parties = z.object({
    months: z.number().int().min(1).max(36),
    inns: onecPartyInnsSchema,
  }).strict();
  const merge = z.object({ groups: innDuplicateGroupsSchema });

  it('ИНН: граница 2000, max+1 до элементов, strict и regex', () => {
    expect(ONEC_PARTY_INNS_MAX).toBe(2000);
    const inns = Array.from({ length: ONEC_PARTY_INNS_MAX }, () => '1234567890');
    expect(parties.parse({ months: 12, inns }).inns).toHaveLength(ONEC_PARTY_INNS_MAX);
    expect(parties.parse({ months: 1, inns: ['123456789012'] }).inns).toEqual(['123456789012']);
    const sample = unreadItems(ONEC_PARTY_INNS_MAX + 1);
    const issues = issuesOf(parties.safeParse({ months: 12, inns: sample.values }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('too_big');
    expect(issues[0]?.path).toEqual(['inns']);
    expect(sample.reads()).toBe(0);
    expect(issuesOf(parties.safeParse({ months: 12, inns: [] }))[0]?.code).toBe('too_small');
    const invalid = issuesOf(parties.safeParse({ months: 12, inns: Array(12).fill('nope') }));
    expect(invalid.length).toBeGreaterThan(1);
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(issuesOf(parties.safeParse({ months: 12, inns: ['1234567890'], extra: 1 }))[0]?.code).toBe('unrecognized_keys');
  });

  it('группы дублей: 100/20, вложенный overflow до элементов, coerce id', () => {
    expect(INN_DUPLICATE_GROUPS_MAX).toBe(100);
    expect(INN_DUPLICATE_SOURCES_MAX).toBe(20);
    const sources = Array.from({ length: INN_DUPLICATE_SOURCES_MAX }, (_, i) => i + 2);
    const groups = Array.from({ length: INN_DUPLICATE_GROUPS_MAX }, () => ({
      targetId: 1,
      sourceIds: [2],
    }));
    expect(merge.parse({ groups }).groups).toHaveLength(INN_DUPLICATE_GROUPS_MAX);
    expect(merge.parse({
      groups: [{ targetId: '7', sourceIds: sources.map(String) }],
    }).groups[0]).toEqual({ targetId: 7, sourceIds: sources });
    const outer = unreadItems(INN_DUPLICATE_GROUPS_MAX + 1);
    const outerIssues = issuesOf(merge.safeParse({ groups: outer.values }));
    expect(outerIssues).toHaveLength(1);
    expect(outerIssues[0]?.path).toEqual(['groups']);
    expect(outer.reads()).toBe(0);
    const inner = unreadItems(INN_DUPLICATE_SOURCES_MAX + 1);
    const innerIssues = issuesOf(merge.safeParse({
      groups: [{ targetId: 1, sourceIds: inner.values }],
    }));
    expect(innerIssues).toHaveLength(1);
    expect(innerIssues[0]?.code).toBe('too_big');
    expect(inner.reads()).toBe(0);
    expect(issuesOf(merge.safeParse({ groups: [] }))[0]?.code).toBe('too_small');
    const stripped = merge.parse({
      groups: [{ targetId: 1, sourceIds: [2], note: 'x' }],
    });
    expect(stripped.groups[0]).toEqual({ targetId: 1, sourceIds: [2] });
  });
});

describe('G1 helpdesk, боты, вебхуки, автоматизации', () => {
  it('шаблоны: 50, пустой список, max+1 и потолок issues', () => {
    expect(HELPDESK_TEMPLATES_MAX).toBe(50);
    const row = { title: 'Имя', text: 'Текст' };
    expect(helpdeskReplyTemplatesSchema.parse([])).toEqual([]);
    expect(helpdeskReplyTemplatesSchema.parse(Array(HELPDESK_TEMPLATES_MAX).fill(row))).toHaveLength(50);
    const sample = unreadItems(HELPDESK_TEMPLATES_MAX + 1);
    const issues = issuesOf(helpdeskReplyTemplatesSchema.safeParse(sample.values));
    expect(issues).toHaveLength(1);
    expect(sample.reads()).toBe(0);
    const invalid = issuesOf(helpdeskReplyTemplatesSchema.safeParse(Array(12).fill({ title: '', text: '' })));
    expect(invalid.length).toBeGreaterThan(1);
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(invalid.some((issue) => issue.message.includes('название'))).toBe(true);
  });

  it('assigneeIds бота: optional, 0..20, overflow до элементов', () => {
    expect(CHANNEL_BOT_ASSIGNEE_IDS_MAX).toBe(20);
    const body = z.object({ assigneeIds: channelBotAssigneeIdsSchema.optional() });
    expect(body.parse({}).assigneeIds).toBeUndefined();
    expect(body.parse({ assigneeIds: [] }).assigneeIds).toEqual([]);
    const ids = Array.from({ length: CHANNEL_BOT_ASSIGNEE_IDS_MAX }, (_, i) => i + 1);
    expect(body.parse({ assigneeIds: ids }).assigneeIds).toEqual(ids);
    const sample = unreadItems(CHANNEL_BOT_ASSIGNEE_IDS_MAX + 1);
    const issues = issuesOf(body.safeParse({ assigneeIds: sample.values }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toBe('не больше 20');
    expect(sample.reads()).toBe(0);
  });

  it('события вебхука: default [], граница 50, max+1', () => {
    expect(WEBHOOK_EVENTS_MAX).toBe(50);
    const create = z.object({
      name: z.string().min(1).max(200),
      url: z.string().min(1).max(2048),
      events: webhookEventsSchema.default([]),
    });
    expect(create.parse({ name: 'n', url: 'https://example.test/hook' }).events).toEqual([]);
    const events = Array.from({ length: WEBHOOK_EVENTS_MAX }, (_, i) => `ev${i}`);
    expect(create.parse({ name: 'n', url: 'https://example.test/hook', events }).events).toHaveLength(50);
    const sample = unreadItems(WEBHOOK_EVENTS_MAX + 1);
    const issues = issuesOf(create.safeParse({
      name: 'n', url: 'https://example.test/hook', events: sample.values,
    }));
    expect(issues).toHaveLength(1);
    expect(sample.reads()).toBe(0);
    const update = z.object({ events: webhookEventsSchema.optional() });
    expect(update.parse({}).events).toBeUndefined();
  });

  it('шаги автоматизации: default [], запись {}, граница 200', () => {
    expect(WORKFLOW_STEPS_MAX).toBe(200);
    const create = z.object({
      name: z.string().min(1).max(200),
      steps: workflowStepsSchema.default([]),
    });
    expect(create.parse({ name: 'wf' }).steps).toEqual([]);
    expect(workflowStepsSchema.parse([{}])).toEqual([{}]);
    const steps = Array.from({ length: WORKFLOW_STEPS_MAX }, () => ({ type: 'stop' }));
    expect(create.parse({ name: 'wf', steps }).steps).toHaveLength(WORKFLOW_STEPS_MAX);
    const sample = unreadItems(WORKFLOW_STEPS_MAX + 1);
    const issues = issuesOf(create.safeParse({ name: 'wf', steps: sample.values }));
    expect(issues).toHaveLength(1);
    expect(sample.reads()).toBe(0);
    const invalid = issuesOf(workflowStepsSchema.safeParse(Array(12).fill(1)));
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
  });
});

describe('G1 вики, подписки, формулы', () => {
  it('блоки и доски: 60, пустой список, неизвестный вид, max+1', () => {
    expect(WIKI_BLOCKS_MAX).toBe(60);
    const text = { type: 'text' as const, html: '<p>x</p>' };
    expect(wikiBlocksSchema.parse([])).toEqual([]);
    expect(wikiBlocksSchema.parse(Array(WIKI_BLOCKS_MAX).fill(text))).toHaveLength(WIKI_BLOCKS_MAX);
    const blocks = unreadItems(WIKI_BLOCKS_MAX + 1);
    expect(issuesOf(wikiBlocksSchema.safeParse(blocks.values))).toHaveLength(1);
    expect(blocks.reads()).toBe(0);
    expect(wikiBlocksSchema.parse([{ type: 'board', boardId: 3, view: 'columns' }])).toEqual([
      { type: 'board', boardId: 3, view: 'columns' },
    ]);
    expect(wikiBlocksSchema.safeParse([{ type: 'board', boardId: 3, view: 'tree' }]).success).toBe(false);
    const boards = Array.from({ length: WIKI_BLOCKS_MAX }, (_, i) => ({ boardId: i + 1, view: 'summary' as const }));
    expect(wikiBoardsSchema.parse(boards)).toHaveLength(WIKI_BLOCKS_MAX);
    const extra = unreadItems(WIKI_BLOCKS_MAX + 1);
    const patch = z.object({ boards: wikiBoardsSchema.optional() });
    expect(issuesOf(patch.safeParse({ boards: extra.values }))).toHaveLength(1);
    expect(extra.reads()).toBe(0);
    expect(patch.parse({}).boards).toBeUndefined();
  });

  it('получатели рассылки: 1..20, trim, overflow до элементов', () => {
    expect(REPORT_SUBSCRIPTION_RECIPIENTS_MAX).toBe(20);
    const body = z.object({ recipients: reportSubscriptionRecipientsSchema });
    const emails = Array.from({ length: REPORT_SUBSCRIPTION_RECIPIENTS_MAX }, (_, i) => `u${i}@example.com`);
    expect(body.parse({ recipients: emails }).recipients).toEqual(emails);
    expect(body.parse({ recipients: ['  a@b.co  '] }).recipients).toEqual(['a@b.co']);
    expect(issuesOf(body.safeParse({ recipients: [] }))[0]?.code).toBe('too_small');
    const sample = unreadItems(REPORT_SUBSCRIPTION_RECIPIENTS_MAX + 1);
    const issues = issuesOf(body.safeParse({ recipients: sample.values }));
    expect(issues).toHaveLength(1);
    expect(sample.reads()).toBe(0);
    const invalid = issuesOf(body.safeParse({ recipients: Array(12).fill('not-an-email') }));
    expect(invalid.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
    expect(invalid.some((issue) => issue.message.includes('Неверный адрес'))).toBe(true);
  });

  it('формулы отчёта: optional, 4 колонки, name/expr, max+1 до элементов', () => {
    expect(REPORT_FORMULAS_MAX).toBe(4);
    const config = z.object({ formulas: reportFormulasSchema.optional() });
    expect(config.parse({}).formulas).toBeUndefined();
    expect(config.parse({ formulas: [] }).formulas).toEqual([]);
    const formulas = Array.from({ length: REPORT_FORMULAS_MAX }, (_, i) => ({ name: `c${i}`, expr: 'total' }));
    expect(config.parse({ formulas }).formulas).toEqual(formulas);
    const sample = unreadItems(REPORT_FORMULAS_MAX + 1);
    const issues = issuesOf(config.safeParse({ formulas: sample.values }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toEqual(['formulas']);
    expect(sample.reads()).toBe(0);
    const longName = issuesOf(config.safeParse({ formulas: [{ name: 'x'.repeat(61), expr: '1' }] }));
    expect(longName.length).toBeGreaterThan(0);
    expect(longName.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
  });
});

describe('G1 схемы подключены, роли не ослаблены', () => {
  const server = readFileSync(join(here, '../server.ts'), 'utf8');
  const gate = server.indexOf("app.use('/api', requireAuth)");

  it('документы, helpdesk, боты, вебхуки и автоматизации', () => {
    const docs = readFileSync(join(here, '../document-workflows/routes.ts'), 'utf8');
    const helpdesk = readFileSync(join(here, '../helpdesk/routes.ts'), 'utf8');
    const bots = readFileSync(join(here, '../channels/bots/routes.ts'), 'utf8');
    const webhooks = readFileSync(join(here, '../webhooks/routes.ts'), 'utf8');
    const workflows = readFileSync(join(here, '../workflows/routes.ts'), 'utf8');
    expect(docs).toContain('onecPartyInnsSchema');
    expect(docs).toContain('innDuplicateGroupsSchema');
    expect(docs).toContain("post('/document-workflows/onec/parties',requireRole('owner','admin')");
    expect(docs).toContain("post('/document-workflows/inn-duplicates/merge',requireRole('owner','admin')");
    expect(docs).not.toContain('z.array(');
    expect(helpdesk).toContain('helpdeskReplyTemplatesSchema');
    expect(helpdesk).toContain("put('/helpdesk/reply-templates', admin");
    expect(helpdesk).toContain("if (!viewerOf(req).isStaff)");
    expect(helpdesk).not.toContain('z.array(');
    expect(bots).toContain('channelBotAssigneeIdsSchema');
    expect(bots).toContain("post('/channel-bots', admin");
    expect(bots).toContain("patch('/channel-bots/:id', admin");
    expect(bots).not.toContain('z.array(');
    expect(webhooks).toContain('webhookEventsSchema');
    expect(webhooks).toContain("use('/webhooks', requireRole('owner', 'admin'))");
    expect(webhooks).not.toContain('z.array(');
    expect(workflows).toContain('workflowStepsSchema');
    expect(workflows).toContain("workflowsRouter.use('/workflows', requirePermissionAdministration)");
    expect(workflows).not.toContain('z.array(');
    expect(gate).toBeGreaterThan(0);
    for (const needle of [
      "app.use('/api', webhooksRouter)",
      "app.use('/api', workflowsRouter)",
      "app.use('/api', channelBotsRouter)",
      "app.use('/api', helpdeskRouter)",
      "app.use('/api', documentWorkflowsRouter)",
    ]) {
      expect(server.indexOf(needle)).toBeGreaterThan(gate);
    }
  });

  it('вики, подписки и отчёты остаются за requireAuth', () => {
    const wiki = readFileSync(join(here, '../dev/wiki.ts'), 'utf8');
    const wikiRoutes = readFileSync(join(here, '../routes/wiki-routes.ts'), 'utf8');
    const subs = readFileSync(join(here, '../report-subscriptions.ts'), 'utf8');
    const reports = readFileSync(join(here, '../reports.ts'), 'utf8');
    const reportsRoutes = readFileSync(join(here, '../routes/reports-routes.ts'), 'utf8');
    expect(wiki).toContain('wikiBlocksSchema');
    expect(wiki).toContain('wikiBoardsSchema');
    expect(wiki).toContain('assertWikiStaff');
    expect(wiki).not.toContain('z.array(');
    expect(subs).toContain('reportSubscriptionRecipientsSchema');
    expect(subs).not.toContain('z.array(');
    expect(reports).toContain('reportFormulasSchema');
    expect(reports).not.toContain('z.array(');
    expect(wikiRoutes).toContain('pageInputSchema.parse');
    expect(wikiRoutes).toContain('pagePatchSchema.parse');
    expect(wikiRoutes).not.toContain('z.array(');
    expect(reportsRoutes).toContain("reportsRouter.post('/report-subscriptions', requireRole('owner', 'admin')");
    expect(reportsRoutes).toContain('config: reportConfigSchema');
    expect(reportsRoutes).not.toContain('z.array(');
    expect(server.indexOf("app.use('/api', wikiRouter)")).toBeGreaterThan(gate);
    expect(server.indexOf("app.use('/api', reportsRouter)")).toBeGreaterThan(gate);
  });
});

describe('900000 ИНН на loopback при heap 64', () => {
  it('onec parties: 4xx одним issue, процесс жив', () => {
    const script = join(here, '__tests__/bounded-array-g1-heap-repro.ts');
    const result = spawnSync(process.execPath, ['--max-old-space-size=64', '--import', 'tsx', script], {
      cwd: apiRoot,
      encoding: 'utf8',
      timeout: 20_000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.status, output).toBe(0);
    const line = result.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
    const report = JSON.parse(line) as {
      status: number;
      issues: number;
      error: string;
      body_bytes: number;
      response_bytes: number;
      elapsed_ms: number;
      followup_status: number;
      exec_argv: string[];
      heap_size_limit: number;
    };
    expect(report.status).toBe(400);
    expect(report.issues).toBe(1);
    expect(report.error).toContain('не больше 2000');
    expect(report.body_bytes).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(report.response_bytes).toBeLessThan(8000);
    expect(report.elapsed_ms).toBeLessThan(5000);
    expect(report.followup_status).toBe(200);
    expect(report.exec_argv).toContain('--max-old-space-size=64');
    expect(report.heap_size_limit).toBeLessThan(512 * 1024 * 1024);
  }, 30_000);
});
