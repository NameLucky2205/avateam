// HTTP-маршруты безопасности зависимостей (GitLab #450):
//   • POST /api/dev/security/vulnerabilities/ingest — приём OSV-Scanner / находок (admin/owner, MCP-ключ или CI-токен);
//   • GET  /api/dev/security/vulnerabilities/summary — сводка открытых опасных уязвимостей для релиза/проекта.
import type { Request } from 'express';
import { z } from 'zod';
import { runWithActingRole } from '../auth/acting-role.js';
import { viewerOf } from '../auth/middleware.js';
import { pool, runWithAccount } from '../db.js';
import {
  getSecurityVulnerabilitiesSummary,
  ingestSecurityVulnerabilities,
  safeHttpUrl,
  type VulnIngestPayload,
} from '../dev/security-vulns.js';
import { authenticateApiKey, KEY_EXPIRED_MESSAGE } from '../mcp/auth.js';
import { keyAllowsTool } from '../mcp/key-policy.js';
import { runWithPermissionRole } from '../permission-context.js';
import { inPrimaryAccount } from '../primary-account.js';
import type { Viewer } from '../records.js';
import { sectionAllowed, sectionsOfUser } from '../sections.js';
import { safeEqual } from '../security/inbound-guard.js';
import { makeLimiter } from '../security/rate-limit.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const devSecurityIngestRouter = createApiRouter();
export const devSecurityRouter = createApiRouter();

const ingestLimiter = makeLimiter(60_000, 60);

const summaryQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
  releaseId: recordIdSchema.optional(),
});

const ingestQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
});

const findingSchema = z.object({
  advisoryId: z.string().trim().min(1).max(200),
  packageName: z.string().trim().min(1).max(240),
  ecosystem: z.string().trim().max(80).optional(),
  severity: z.string().trim().max(40).optional(),
  cvssScore: z.number().min(0).max(10).nullable().optional(),
  title: z.string().trim().max(400).optional(),
  summary: z.string().trim().max(400).optional(),
  fixedVersion: z.string().trim().max(120).nullable().optional(),
  installedVersion: z.string().trim().max(120).nullable().optional(),
  url: z.string().trim().max(1000).refine(
    (v) => !v || safeHttpUrl(v) !== null,
    { message: 'url должен начинаться с http:// или https://' },
  ).nullable().optional(),
  projectId: recordIdSchema.optional(),
});

const ingestBodySchema = z.union([
  z.object({
    projectId: recordIdSchema.optional(),
    findings: z.array(findingSchema).max(500),
  }),
  z.object({
    projectId: recordIdSchema.optional(),
    results: z.array(z.object({
      source: z.object({ path: z.string().optional(), type: z.string().optional() }).optional(),
      packages: z.array(z.object({
        package: z.object({
          name: z.string().optional(),
          version: z.string().optional(),
          ecosystem: z.string().optional(),
        }).optional(),
        vulnerabilities: z.array(z.object({
          id: z.string().optional(),
          aliases: z.array(z.string()).max(50).optional(),
          summary: z.string().optional(),
          details: z.string().optional(),
          severity: z.array(z.object({ type: z.string().optional(), score: z.string().optional() })).max(20).optional(),
          database_specific: z.object({ severity: z.string().optional(), cvss_score: z.number().optional() }).passthrough().optional(),
          affected: z.array(z.object({
            ranges: z.array(z.object({
              events: z.array(z.object({ introduced: z.string().optional(), fixed: z.string().optional() })).max(100).optional(),
            })).max(20).optional(),
          }).passthrough()).max(50).optional(),
          references: z.array(z.object({ type: z.string().optional(), url: z.string().optional() })).max(50).optional(),
        }).passthrough()).max(200).optional(),
        groups: z.array(z.object({
          ids: z.array(z.string()).max(200).optional(),
          max_severity: z.string().optional(),
        }).passthrough()).max(200).optional(),
      }).passthrough()).max(500).optional(),
    }).passthrough()).max(50),
  }),
]);

function matchesCiIngestToken(req: Request): boolean {
  const configured = (process.env.DEV_SECURITY_INGEST_TOKEN || '').trim();
  if (!configured) return false;
  const headerToken = req.header('x-security-token')?.trim() ?? '';
  if (headerToken && safeEqual(headerToken, configured)) return true;
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m?.[1] && safeEqual(m[1].trim(), configured)) return true;
  }
  return false;
}

async function primaryOwnerActor(): Promise<Viewer> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE role IN ('owner', 'admin') AND status = 'active' ORDER BY (role = 'owner') DESC, id ASC LIMIT 1`,
  );
  const id = Number(rows[0]?.id ?? 0);
  if (!id) throw Object.assign(new Error('Не найден активный администратор аккаунта для CI-приёма'), { status: 500 });
  return { userId: id, role: 'owner', isStaff: true };
}

// Монтируется до requireAuth (после attachSession), чтобы принимать как сессию owner/admin,
// так и MCP API-ключ или CI-токен DEV_SECURITY_INGEST_TOKEN.
devSecurityIngestRouter.post('/dev/security/vulnerabilities/ingest', ingestLimiter, wrap(async (req, res) => {
  // 1. Пользовательская сессия (owner/admin).
  if (req.auth) {
    const query = ingestQuerySchema.parse(req.query);
    const body = ingestBodySchema.parse(req.body ?? {}) as VulnIngestPayload;
    const auth = req.auth;
    const viewer = viewerOf(req);
    const result = await runWithAccount(auth.accountId, () =>
      runWithPermissionRole(auth.userId, async () => {
        if (!sectionAllowed(await sectionsOfUser(auth.userId), 'dev')) {
          throw Object.assign(new Error('Раздел закрыт администратором'), { status: 403 });
        }
        return ingestSecurityVulnerabilities(body, viewer, { authKind: 'session', projectId: query.projectId });
      }),
    );
    res.status(result.created > 0 ? 201 : 200).json(result);
    return;
  }

  // 2. Выделенный CI-токен (DEV_SECURITY_INGEST_TOKEN).
  if (matchesCiIngestToken(req)) {
    const query = ingestQuerySchema.parse(req.query);
    const body = ingestBodySchema.parse(req.body ?? {}) as VulnIngestPayload;
    const result = await inPrimaryAccount(async () => {
      const actor = await primaryOwnerActor();
      return ingestSecurityVulnerabilities(body, actor, { authKind: 'ci_token', projectId: query.projectId });
    });
    res.status(result.created > 0 ? 201 : 200).json(result);
    return;
  }

  // 3. MCP API-ключ (Authorization: Bearer <key> или X-API-Key: <key>).
  const apiKeyCheck = await authenticateApiKey(req);
  if (!apiKeyCheck.ok) {
    if (apiKeyCheck.reason === 'expired') {
      res.status(401).json({ error: KEY_EXPIRED_MESSAGE });
      return;
    }
    res.status(401).json({ error: t('Требуется вход, MCP-ключ или CI-токен') });
    return;
  }

  const keyAuth = apiKeyCheck.auth;
  if (!keyAllowsTool(keyAuth.allowedTools, 'create_record')) {
    res.status(403).json({ error: t('MCP-ключ не разрешает создание записей') });
    return;
  }
  const query = ingestQuerySchema.parse(req.query);
  const body = ingestBodySchema.parse(req.body ?? {}) as VulnIngestPayload;
  const result = await runWithAccount(keyAuth.accountId, () =>
    runWithPermissionRole(keyAuth.viewer.userId, () =>
      runWithActingRole(keyAuth.viewer, async () => {
        if (!sectionAllowed(await sectionsOfUser(keyAuth.viewer.userId), 'dev')) {
          throw Object.assign(new Error(t('Раздел закрыт администратором')), { status: 403 });
        }
        return ingestSecurityVulnerabilities(body, keyAuth.viewer, {
          authKind: 'mcp',
          projectId: query.projectId,
          allowedTools: keyAuth.allowedTools,
        });
      }),
    ),
  );
  res.status(result.created > 0 ? 201 : 200).json(result);
}));

// Сводка открытых уязвимостей — обычный защищённый маршрут после requireAuth + sectionGate.
devSecurityRouter.get('/dev/security/vulnerabilities/summary', wrap(async (req, res) => {
  const q = summaryQuerySchema.parse(req.query);
  res.json(await getSecurityVulnerabilitiesSummary(viewerOf(req), q));
}));
