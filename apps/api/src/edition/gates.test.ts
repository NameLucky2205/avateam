import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CE_LIMITS,
  capabilitiesForPlan,
  type CapabilityKey,
  type EditionContext,
} from '@avateam/shared';
import { createCommunityPlugin } from './community.js';
import {
  EDITION_CAPABILITY_ERROR_CODE,
  checkMcpToolAllowed,
  createRequireCapabilityMiddleware,
  evaluateSeatLimit,
  type EditionPlugin,
} from './contract.js';
import {
  mountAuthedEditionGates,
  mountPreAuthEditionGates,
  type EditionLimitCounters,
} from './gates.js';

function makePlugin(ctx: EditionContext): EditionPlugin {
  return {
    edition: ctx.edition,
    getContext: () => ctx,
    requireCapability: (cap, opts) => createRequireCapabilityMiddleware(() => ctx, cap, opts),
    isMcpToolAllowed: (tool, override) => checkMcpToolAllowed(tool, override ?? ctx),
    mountPreAuthRoutes: () => undefined,
    mountAuthedRoutes: () => undefined,
    mountAdminRoutes: () => undefined,
    registerBackgroundJobs: () => undefined,
    checkSeatLimit: (n) => evaluateSeatLimit(ctx, n),
  };
}

function makeEnterprisePlugin(plan: 'pro' | 'enterprise', status: 'active' | 'expired' = 'active'): EditionPlugin {
  const caps = capabilitiesForPlan(plan);
  return makePlugin({
    edition: 'enterprise',
    plan,
    status,
    capabilities: status === 'active' ? caps : [],
    readOnlyCapabilities: status === 'expired' ? caps : [],
    seatsLimit: 100,
    expiresAt: '2027-01-01T00:00:00.000Z',
    graceEndsAt: null,
    customer: 'Test Corp',
    limits: null,
  });
}

let server: Server | null = null;

async function startTestApp(
  plugin: EditionPlugin,
  counters: Partial<EditionLimitCounters> = {},
  options: { requireAuthHeader?: boolean } = {},
): Promise<string> {
  const app = express();
  app.use(express.json());
  const fakeAuth: express.RequestHandler = (req, res, next) => {
    if (options.requireAuthHeader && !req.get('authorization')) {
      res.status(401).json({ error: 'Требуется вход' });
      return;
    }
    next();
  };
  mountPreAuthEditionGates(app, plugin, fakeAuth);
  mountAuthedEditionGates(app, plugin, {
    countWorkflows: counters.countWorkflows ?? (async () => 0),
    countAiAgents: counters.countAiAgents ?? (async () => 0),
    countChannelBots: counters.countChannelBots ?? (async () => 0),
  });
  app.use('/api', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  if (!server) return;
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe('Open-Core HTTP edition gates & CE limits', () => {
  const GATED_ROUTES: Array<[string, string, CapabilityKey]> = [
    ['POST', '/api/inbound/phone/rostelecom/call_events', 'channels.rostelecom'],
    ['POST', '/api/dev/security/vulnerabilities/ingest', 'dev.osv_security'],
    ['POST', '/api/bug-capture/external', 'dev.external_bug_capture'],
    ['GET', '/api/mcp/agent-rules', 'mcp.org_governance'],
    ['GET', '/api/mcp/action-log', 'mcp.action_audit'],
    ['GET', '/api/finance/summary', 'finance.onec'],
    ['GET', '/api/dev/forecast/1', 'dev.forecast'],
    ['GET', '/api/dev/export/board/1', 'dev.xlsx_export'],
    ['GET', '/api/dev/incidents', 'dev.incidents'],
    ['GET', '/api/dev/security/summary', 'dev.osv_security'],
    ['GET', '/api/dev/deliveries', 'dev.deliveries'],
    ['GET', '/api/dev/promises', 'dev.deliveries'],
    ['GET', '/api/dev/agent-analytics', 'dev.agent_analytics'],
    ['GET', '/api/kb/health', 'dev.kb_health'],
    ['GET', '/api/security/ip-allowlist', 'security.ip_allowlist'],
    ['GET', '/api/app-logs', 'security.app_logs_ui'],
    ['GET', '/api/admin/users/presence', 'security.activity_audit'],
    ['GET', '/api/admin/users/42/activity', 'security.activity_audit'],
    ['GET', '/api/mail/mirrors', 'mail.admin_mirror'],
    ['GET', '/api/mail/mirror-sources', 'mail.admin_mirror'],
    ['POST', '/api/mail/mirror-connect', 'mail.admin_mirror'],
    ['GET', '/api/bug-capture/tokens', 'dev.external_bug_capture'],
    ['GET', '/api/contracts', 'contracts.docx_templates'],
    ['GET', '/api/document-templates/docx', 'contracts.docx_templates'],
    ['GET', '/api/document-workflows/onec/parties', 'contracts.onec_sync'],
    ['GET', '/api/dadata/status', 'crm.dadata'],
    ['POST', '/api/records/10/dadata', 'crm.dadata'],
    ['GET', '/api/crm/receivables', 'crm.collections'],
    ['GET', '/api/crm/cases/10/collections', 'crm.collections'],
    ['GET', '/api/data-quality', 'crm.data_quality'],
    ['POST', '/api/crm/contacts/10/summary', 'crm.ai_summary'],
    ['GET', '/api/report-subscriptions', 'reports.subscriptions'],
    ['GET', '/api/permission-roles', 'security.custom_roles'],
    ['GET', '/api/permission-role-users', 'security.custom_roles'],
    ['GET', '/api/permission-audit', 'security.custom_roles'],
    ['PUT', '/api/object-types/task/permissions', 'security.field_row_perms'],
  ];

  it('blocks every commercial endpoint with 402 EDITION_CAPABILITY_REQUIRED in Community Edition', async () => {
    const base = await startTestApp(createCommunityPlugin());
    for (const [method, path, expectedCap] of GATED_ROUTES) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(method !== 'GET' ? { body: '{}' } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(402);
      const body = (await res.json()) as { code: string; capability: string; upgradeUrl: string };
      expect(body.code).toBe(EDITION_CAPABILITY_ERROR_CODE);
      expect(body.capability).toBe(expectedCap);
      expect(body.upgradeUrl).toMatch(/^https?:\/\//);
    }

    // Core CE endpoints remain open (including GET permissions, CORS preflight & unbranded mail)
    const freeChecks = [
      ['GET', '/api/records'],
      ['GET', '/api/object-types/task/permissions'],
      ['OPTIONS', '/api/bug-capture/external'],
      ['POST', '/api/mail/send', { to: 'a@example.com', text: 'hello' }],
      ['PUT', '/api/mail/settings', { defaultBrand: null, density: 'compact' }],
    ] as const;
    for (const entry of freeChecks) {
      const [method, path, payload] = entry;
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      expect(res.status, `CE free ${method} ${path}`).toBe(200);
    }
  });

  it('enforces 401 before 402 on pre-auth-mounted MCP governance/audit endpoints', async () => {
    const base = await startTestApp(createCommunityPlugin(), {}, { requireAuthHeader: true });
    expect((await fetch(`${base}/api/mcp/agent-rules`)).status).toBe(401);
    expect((await fetch(`${base}/api/mcp/action-log`)).status).toBe(401);

    expect((await fetch(`${base}/api/mcp/agent-rules`, { headers: { authorization: 'Bearer test' } })).status).toBe(402);
    expect((await fetch(`${base}/api/mcp/action-log`, { headers: { authorization: 'Bearer test' } })).status).toBe(402);
  });

  it('gates branded email in CE while keeping plain email free', async () => {
    const base = await startTestApp(createCommunityPlugin());
    const brandedSend = await fetch(`${base}/api/mail/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: 'a@example.com', brand: 'primary' }),
    });
    expect(brandedSend.status).toBe(402);
    expect((await brandedSend.json()).capability).toBe('mail.brands');

    const brandedPrefs = await fetch(`${base}/api/mail/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaultBrand: 'primary' }),
    });
    expect(brandedPrefs.status).toBe(402);
    expect((await brandedPrefs.json()).capability).toBe('mail.brands');
  });

  it('enforces quantitative CE_LIMITS on workflows, AI agents, and channel bots', async () => {
    let wfCount = CE_LIMITS.maxBasicWorkflows - 1;
    let aiCount = CE_LIMITS.maxRagAgents - 1;
    let botCount = 0;

    const base = await startTestApp(createCommunityPlugin(), {
      countWorkflows: async () => wfCount,
      countAiAgents: async () => aiCount,
      countChannelBots: async () => botCount,
    });

    // Within CE limits -> 200
    expect((await fetch(`${base}/api/workflows`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
    expect((await fetch(`${base}/api/ai/agents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
    expect((await fetch(`${base}/api/channel-bots`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'telegram' }) })).status).toBe(200);

    // Exceeding CE limits -> 402
    wfCount = CE_LIMITS.maxBasicWorkflows;
    aiCount = CE_LIMITS.maxRagAgents;
    botCount = CE_LIMITS.maxTelegramBots;

    const wfBlocked = await fetch(`${base}/api/workflows`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(wfBlocked.status).toBe(402);
    expect((await wfBlocked.json()).capability).toBe('workflows.unlimited');

    const aiBlocked = await fetch(`${base}/api/ai/agents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(aiBlocked.status).toBe(402);
    expect((await aiBlocked.json()).capability).toBe('ai.unlimited_agents');

    const secondTgBot = await fetch(`${base}/api/channel-bots`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'telegram' }) });
    expect(secondTgBot.status).toBe(402);
    expect((await secondTgBot.json()).capability).toBe('channels.multibot');

    // Non-Telegram channel blocked even when 0 bots exist in CE
    botCount = 0;
    const waBot = await fetch(`${base}/api/channel-bots`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'whatsapp' }) });
    expect(waBot.status).toBe(402);
    expect((await waBot.json()).capability).toBe('channels.multibot');
  });

  it('allows all gated endpoints in Enterprise active mode and preserves read-only in expired mode', async () => {
    const entBase = await startTestApp(makeEnterprisePlugin('enterprise', 'active'), {
      countWorkflows: async () => 999,
      countAiAgents: async () => 999,
      countChannelBots: async () => 999,
    });
    for (const [method, path] of GATED_ROUTES) {
      const res = await fetch(`${entBase}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(method !== 'GET' ? { body: '{}' } : {}),
      });
      expect(res.status, `Enterprise active ${method} ${path}`).toBe(200);
    }
    expect((await fetch(`${entBase}/api/workflows`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);

    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;

    const expiredBase = await startTestApp(makeEnterprisePlugin('enterprise', 'expired'));
    // GET stays allowed (read-only export access), POST/PUT blocked with 402
    expect((await fetch(`${expiredBase}/api/finance/summary`)).status).toBe(200);
    expect((await fetch(`${expiredBase}/api/contracts`)).status).toBe(200);
    expect((await fetch(`${expiredBase}/api/finance/entries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(402);
    expect((await fetch(`${expiredBase}/api/contracts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(402);
  });
});
