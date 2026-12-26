import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import {
  CE_LIMITS,
  canMutateCapability,
  type CapabilityKey,
  type EditionContext,
} from '@avateam/shared';
import { pool } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import {
  buildCapabilityRequiredPayload,
  type EditionPlugin,
} from './contract.js';

export interface EditionLimitCounters {
  readonly countWorkflows: () => Promise<number>;
  readonly countAiAgents: () => Promise<number>;
  readonly countChannelBots: () => Promise<number>;
}

const DEFAULT_COUNTERS: EditionLimitCounters = {
  async countWorkflows(): Promise<number> {
    const r = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM workflows');
    return Number(r.rows[0]?.n ?? 0);
  },
  async countAiAgents(): Promise<number> {
    const r = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM ai_agents');
    return Number(r.rows[0]?.n ?? 0);
  },
  async countChannelBots(): Promise<number> {
    const r = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM channel_bots');
    return Number(r.rows[0]?.n ?? 0);
  },
};

function sendCapabilityRequired(res: Response, ctx: EditionContext, cap: CapabilityKey): void {
  res.status(402).json(buildCapabilityRequiredPayload(cap, ctx));
}

/**
 * Gate routes mounted BEFORE the global requireAuth middleware (telephony webhooks,
 * external commercial ingest endpoints, and authenticated MCP governance/audit routes).
 *
 * Auth-order invariant: `/api/mcp/agent-rules` and `/api/mcp/action-log` enforce
 * `authMiddleware` (401) BEFORE checking commercial capabilities (402) so unauthenticated
 * callers never learn the server's edition or license entitlement state.
 */
export function mountPreAuthEditionGates(
  app: Express,
  plugin: EditionPlugin,
  authMiddleware: RequestHandler = requireAuth,
): void {
  app.use('/api/inbound/phone/rostelecom', plugin.requireCapability('channels.rostelecom'));
  app.post('/api/dev/security/vulnerabilities/ingest', plugin.requireCapability('dev.osv_security'));
  app.post('/api/bug-capture/external', plugin.requireCapability('dev.external_bug_capture'));
  app.use('/api/mcp/agent-rules', authMiddleware, plugin.requireCapability('mcp.org_governance', { allowReadOnly: true }));
  app.use('/api/mcp/action-log', authMiddleware, plugin.requireCapability('mcp.action_audit', { allowReadOnly: true }));
}

function createCountLimitGate(
  plugin: EditionPlugin,
  capability: CapabilityKey,
  limit: number,
  counter: () => Promise<number>,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST') { next(); return; }
    const ctx = plugin.getContext();
    if (canMutateCapability(ctx, capability)) { next(); return; }
    void counter()
      .then((count) => {
        if (count >= limit) {
          sendCapabilityRequired(res, ctx, capability);
          return;
        }
        next();
      })
      .catch(next);
  };
}

function createChannelBotLimitGate(
  plugin: EditionPlugin,
  countBots: () => Promise<number>,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST') { next(); return; }
    const ctx = plugin.getContext();
    if (canMutateCapability(ctx, 'channels.multibot')) { next(); return; }
    const body = req.body as { channel?: unknown } | undefined;
    const channel = typeof body?.channel === 'string' ? body.channel.trim().toLowerCase() : '';
    if (channel && channel !== 'telegram') {
      sendCapabilityRequired(res, ctx, 'channels.multibot');
      return;
    }
    void countBots()
      .then((count) => {
        if (count >= CE_LIMITS.maxTelegramBots) {
          sendCapabilityRequired(res, ctx, 'channels.multibot');
          return;
        }
        next();
      })
      .catch(next);
  };
}

function createMailBrandGate(plugin: EditionPlugin): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'POST' && req.method !== 'PUT') { next(); return; }
    const ctx = plugin.getContext();
    if (canMutateCapability(ctx, 'mail.brands')) { next(); return; }
    const body = req.body as { brand?: unknown; defaultBrand?: unknown } | undefined;
    const requestedBrand = typeof body?.brand === 'string'
      ? body.brand.trim()
      : typeof body?.defaultBrand === 'string'
        ? body.defaultBrand.trim()
        : '';
    if (requestedBrand.length > 0) {
      sendCapabilityRequired(res, ctx, 'mail.brands');
      return;
    }
    next();
  };
}

/**
 * Gate commercial modules mounted AFTER requireAuth + RLS account context.
 * Exact prefixes ensure unrelated CE routes are never intercepted.
 * Expired licenses keep read/export access (`allowReadOnly: true`).
 */
export function mountAuthedEditionGates(
  app: Express,
  plugin: EditionPlugin,
  counters: EditionLimitCounters = DEFAULT_COUNTERS,
): void {
  // Enterprise modules
  app.use('/api/finance', plugin.requireCapability('finance.onec', { allowReadOnly: true }));
  app.use('/api/dev/forecast', plugin.requireCapability('dev.forecast', { allowReadOnly: true }));
  app.use('/api/dev/incidents', plugin.requireCapability('dev.incidents', { allowReadOnly: true }));
  app.use('/api/dev/security', plugin.requireCapability('dev.osv_security', { allowReadOnly: true }));
  app.use('/api/dev/deliveries', plugin.requireCapability('dev.deliveries', { allowReadOnly: true }));
  app.use('/api/dev/promises', plugin.requireCapability('dev.deliveries', { allowReadOnly: true }));
  app.use('/api/dev/agent-analytics', plugin.requireCapability('dev.agent_analytics', { allowReadOnly: true }));
  app.use('/api/security', plugin.requireCapability('security.ip_allowlist', { allowReadOnly: true }));
  app.use('/api/app-logs', plugin.requireCapability('security.app_logs_ui', { allowReadOnly: true }));
  app.use('/api/admin/users/presence', plugin.requireCapability('security.activity_audit', { allowReadOnly: true }));
  app.use('/api/admin/users/:userId/activity', plugin.requireCapability('security.activity_audit', { allowReadOnly: true }));
  app.use('/api/mail/mirrors', plugin.requireCapability('mail.admin_mirror', { allowReadOnly: true }));
  app.use('/api/mail/mirror-sources', plugin.requireCapability('mail.admin_mirror', { allowReadOnly: true }));
  app.use('/api/mail/mirror-connect', plugin.requireCapability('mail.admin_mirror', { allowReadOnly: true }));

  // Pro modules
  app.use('/api/dev/export', plugin.requireCapability('dev.xlsx_export', { allowReadOnly: true }));
  app.use('/api/kb/health', plugin.requireCapability('dev.kb_health', { allowReadOnly: true }));
  app.use('/api/bug-capture/tokens', plugin.requireCapability('dev.external_bug_capture', { allowReadOnly: true }));
  app.use('/api/contracts', plugin.requireCapability('contracts.docx_templates', { allowReadOnly: true }));
  app.use('/api/document-templates', plugin.requireCapability('contracts.docx_templates', { allowReadOnly: true }));
  app.use('/api/document-workflows/onec', plugin.requireCapability('contracts.onec_sync', { allowReadOnly: true }));
  app.use('/api/dadata', plugin.requireCapability('crm.dadata', { allowReadOnly: true }));
  app.use('/api/records/:id/dadata', plugin.requireCapability('crm.dadata', { allowReadOnly: true }));
  app.use('/api/crm/receivables', plugin.requireCapability('crm.collections', { allowReadOnly: true }));
  app.use('/api/crm/cases/:id/collections', plugin.requireCapability('crm.collections', { allowReadOnly: true }));
  app.use('/api/data-quality', plugin.requireCapability('crm.data_quality', { allowReadOnly: true }));
  app.use('/api/crm/contacts/:id/summary', plugin.requireCapability('crm.ai_summary', { allowReadOnly: true }));
  app.use('/api/report-subscriptions', plugin.requireCapability('reports.subscriptions', { allowReadOnly: true }));
  app.use('/api/permission-roles', plugin.requireCapability('security.custom_roles', { allowReadOnly: true }));
  app.use('/api/permission-role-users', plugin.requireCapability('security.custom_roles', { allowReadOnly: true }));
  app.use('/api/permission-audit', plugin.requireCapability('security.custom_roles', { allowReadOnly: true }));

  // Granular mutations & quantitative CE limits (CE retains core usage cleanly)
  app.put('/api/object-types/:key/permissions', plugin.requireCapability('security.field_row_perms'));
  const mailBrandGate = createMailBrandGate(plugin);
  app.post('/api/mail/send', mailBrandGate);
  app.put('/api/mail/settings', mailBrandGate);

  app.post(
    '/api/workflows',
    createCountLimitGate(plugin, 'workflows.unlimited', CE_LIMITS.maxBasicWorkflows, counters.countWorkflows),
  );
  app.post(
    '/api/ai/agents',
    createCountLimitGate(plugin, 'ai.unlimited_agents', CE_LIMITS.maxRagAgents, counters.countAiAgents),
  );
  app.post(
    '/api/channel-bots',
    createChannelBotLimitGate(plugin, counters.countChannelBots),
  );
}
