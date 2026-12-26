import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { boundedArray } from '../security/bounded-array.js';
import { keyIdOf } from './keys.js';
import { MAX_KEY_TOOLS } from './key-policy.js';
import { MCP_DATA_CATEGORIES } from './data-categories.js';
import { mcpAdminOverview, revokeManagedMcpKey, saveMcpPolicy } from './access-policy.js';
import { t } from '@avateam/shared';

export const mcpAdminRouter: express.Router = express.Router();

// Ранний роутер MCP. requireRole устанавливает контекст аккаунта и автора аудита,
// а также проверяет ограничивающую роль до любых запросов к настройкам.
mcpAdminRouter.use('/mcp/admin', requireAuth, requireRole('owner', 'admin'));
mcpAdminRouter.use('/mcp/admin', (req, res, next) => {
  if (!req.auth?.isStaff) {
    res.status(403).json({ error: t('Доступ к настройкам MCP разрешён только сотрудникам') });
    return;
  }
  next();
});

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const ids = boundedArray(z.number().int().positive().safe(), 5000);
const policySchema = z.object({
  version: z.number().int().nonnegative().safe(),
  mode: z.enum(['off', 'selected', 'all']),
  userIds: ids,
  teamIds: ids,
  deniedUserIds: ids,
  allowedTools: boundedArray(z.string().min(1).max(120), MAX_KEY_TOOLS),
  blockedCategories: boundedArray(z.enum(MCP_DATA_CATEGORIES), MCP_DATA_CATEGORIES.length),
}).strict();

mcpAdminRouter.get('/mcp/admin', wrap(async (req, res) => {
  const { accountId, role } = req.auth!;
  res.json(await mcpAdminOverview(accountId, role));
}));

mcpAdminRouter.put('/mcp/admin/policy', wrap(async (req, res) => {
  const policy = policySchema.parse(req.body);
  res.json(await saveMcpPolicy(req.auth!.accountId, policy));
}));

mcpAdminRouter.delete('/mcp/admin/keys/:id', wrap(async (req, res) => {
  const { accountId, role } = req.auth!;
  await revokeManagedMcpKey(accountId, role, keyIdOf(req.params.id));
  res.json({ ok: true });
}));
