import express, { type NextFunction, type Request, type Response } from 'express';
import { t } from '@avateam/shared';
import { requireAuth, viewerOf } from '../auth/middleware.js';
import { runWithActingRole } from '../auth/acting-role.js';
import { runWithAccount } from '../db.js';
import { getEditionPlugin } from '../edition/loader.js';
import { runWithPermissionRole } from '../permission-context.js';
import type { Viewer } from '../records.js';
import { makeLimiter } from '../security/rate-limit.js';
import { availableMcpTools } from './access-gate.js';
import { mcpRole } from './access-role.js';
import { extractActionRecordId, recordMcpAction, sanitizeActionSummary } from './action-log.js';
import {
  createCodeSkill,
  createCodeSkillSchema,
  deleteCodeSkill,
  getCodeSkill,
  listCodeSkills,
  runCodeSkillById,
  runCodeSkillInputSchema,
  skillIdOf,
  updateCodeSkill,
  updateCodeSkillSchema,
} from './code-skills.js';
import { isEffectiveDryRun, toolSupportsDryRun } from './idempotency.js';
import { findTool } from './tools.js';

/**
 * Автономный Express-роутер управления сохранёнными навыками MCP Code Mode.
 * Подключается к `mcpRouter` при интеграции (`mcpRouter.use(mcpSkillsRouter)`).
 *
 * Все маршруты защищены сессией (`requireAuth`), выполняются в контексте
 * аккаунта (`runWithAccount`) и ограничивающей роли (`runWithPermissionRole`).
 */
export const mcpSkillsRouter: express.Router = express.Router();

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };

function personalViewer(req: Request): Viewer {
  const viewer = viewerOf(req);
  return { ...viewer, role: mcpRole(viewer.role, req.auth?.permissionRoleId) };
}

function assertStaffReq(req: Request): void {
  if (!req.auth?.isStaff) {
    throw Object.assign(new Error(t('Навыки Code Mode доступны только сотрудникам')), { status: 403 });
  }
}

async function assertMcpPolicyAllowed(acc: number, userId: number): Promise<Set<string>> {
  const available = await availableMcpTools(acc, userId);
  if (!available.size) {
    throw Object.assign(
      new Error(t('Организация ограничила доступ к MCP. Обратитесь к администратору.')),
      { status: 403, code: 'mcp_access_denied' },
    );
  }
  return available;
}

mcpSkillsRouter.get('/mcp/skills', requireAuth, wrap(async (req, res) => {
  assertStaffReq(req);
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  await assertMcpPolicyAllowed(acc, viewer.userId);
  const skills = await runWithAccount(acc, () =>
    runWithPermissionRole(viewer.userId, () => listCodeSkills(acc, viewer)),
  );
  res.json(skills);
}));

mcpSkillsRouter.get('/mcp/skills/:id', requireAuth, wrap(async (req, res) => {
  assertStaffReq(req);
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  await assertMcpPolicyAllowed(acc, viewer.userId);
  const id = skillIdOf(req.params.id);
  const skill = await runWithAccount(acc, () =>
    runWithPermissionRole(viewer.userId, () => getCodeSkill(acc, id, viewer)),
  );
  if (!skill) {
    res.status(404).json({ error: t('Навык не найден') });
    return;
  }
  res.json(skill);
}));

const skillWriteLimiter = makeLimiter(60_000, 30);

mcpSkillsRouter.post('/mcp/skills', requireAuth, skillWriteLimiter, wrap(async (req, res) => {
  assertStaffReq(req);
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  await assertMcpPolicyAllowed(acc, viewer.userId);
  const body = createCodeSkillSchema.parse(req.body ?? {});
  const created = await runWithAccount(acc, () =>
    runWithPermissionRole(viewer.userId, () => createCodeSkill(acc, viewer, body)),
  );
  res.status(201).json(created);
}));

mcpSkillsRouter.patch('/mcp/skills/:id', requireAuth, skillWriteLimiter, wrap(async (req, res) => {
  assertStaffReq(req);
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  await assertMcpPolicyAllowed(acc, viewer.userId);
  const id = skillIdOf(req.params.id);
  const patch = updateCodeSkillSchema.parse(req.body ?? {});
  const updated = await runWithAccount(acc, () =>
    runWithPermissionRole(viewer.userId, () => updateCodeSkill(acc, viewer, id, patch)),
  );
  res.json(updated);
}));

mcpSkillsRouter.delete('/mcp/skills/:id', requireAuth, wrap(async (req, res) => {
  assertStaffReq(req);
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  await assertMcpPolicyAllowed(acc, viewer.userId);
  const id = skillIdOf(req.params.id);
  await runWithAccount(acc, () =>
    runWithPermissionRole(viewer.userId, () => deleteCodeSkill(acc, viewer, id)),
  );
  res.json({ ok: true });
}));

const skillRunLimiter = makeLimiter(60_000, 20);

mcpSkillsRouter.post('/mcp/skills/:id/run', requireAuth, skillRunLimiter, wrap(async (req, res) => {
  assertStaffReq(req);
  const acc = req.auth!.accountId;
  const viewer = personalViewer(req);
  const available = await assertMcpPolicyAllowed(acc, viewer.userId);
  const id = skillIdOf(req.params.id);
  const body = runCodeSkillInputSchema.parse(req.body ?? {});
  const startedAt = Date.now();

  const result = await runWithAccount(acc, () =>
    runWithPermissionRole(viewer.userId, () =>
      runWithActingRole(viewer, async () => {
        const edition = getEditionPlugin();
        const allowedTools = [...available].filter((name) => edition.isMcpToolAllowed(name));

        const callTool = async (toolName: string, args: Record<string, unknown>): Promise<unknown> => {
          const callStart = Date.now();
          try {
            if (!edition.isMcpToolAllowed(toolName)) {
              throw Object.assign(
                new Error(t('Инструмент доступен в коммерческой редакции AVATEAM')),
                { status: 403, code: 'edition_capability_required' },
              );
            }
            if (!available.has(toolName)) {
              throw Object.assign(
                new Error(t('Инструмент "{tool}" не разрешён политикой MCP', { tool: toolName })),
                { status: 403, code: 'tool_not_allowed' },
              );
            }
            const tool = findTool(toolName);
            if (!tool) {
              throw Object.assign(new Error(t('Инструмент не найден: {tool}', { tool: toolName })), { status: 404 });
            }
            const effectiveDryRun = isEffectiveDryRun(tool.name, args, toolSupportsDryRun(tool.inputSchema));
            const output = await tool.handler(args, viewer);
            const status = effectiveDryRun ? 'dry_run' : 'ok';
            await recordMcpAction({
              accountId: acc,
              userId: viewer.userId,
              apiKeyId: null,
              agentRunId: null,
              toolName: tool.name,
              recordId: extractActionRecordId(tool.name, args, output),
              status,
              summary: sanitizeActionSummary(tool.name, args, { status }),
              durationMs: Date.now() - callStart,
            });
            return output;
          } catch (callErr) {
            await recordMcpAction({
              accountId: acc,
              userId: viewer.userId,
              apiKeyId: null,
              agentRunId: null,
              toolName,
              recordId: extractActionRecordId(toolName, args),
              status: 'error',
              summary: sanitizeActionSummary(toolName, args, { status: 'error', error: callErr }),
              durationMs: Date.now() - callStart,
            });
            throw callErr;
          }
        };

        try {
          const runResult = await runCodeSkillById(id, {
            acc,
            viewer,
            allowedTools,
            callTool,
            input: body.input,
            dryRun: body.dryRun,
            timeoutMs: body.timeoutMs,
            enableSkillBridge: true,
          });
          const status = body.dryRun ? 'dry_run' : 'ok';
          await recordMcpAction({
            accountId: acc,
            userId: viewer.userId,
            apiKeyId: null,
            agentRunId: null,
            toolName: 'code_skill_run',
            recordId: null,
            status,
            summary: sanitizeActionSummary(
              'code_skill_run',
              { skillId: id, name: runResult.skill.slug, dry_run: body.dryRun },
              { status },
            ),
            durationMs: Date.now() - startedAt,
          });
          return runResult;
        } catch (runErr) {
          await recordMcpAction({
            accountId: acc,
            userId: viewer.userId,
            apiKeyId: null,
            agentRunId: null,
            toolName: 'code_skill_run',
            recordId: null,
            status: 'error',
            summary: sanitizeActionSummary(
              'code_skill_run',
              { skillId: id, dry_run: body.dryRun },
              { status: 'error', error: runErr },
            ),
            durationMs: Date.now() - startedAt,
          });
          throw runErr;
        }
      }),
    ),
  );

  res.json(result);
}));
