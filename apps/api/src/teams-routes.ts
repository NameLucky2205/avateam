import express, { type NextFunction, type Request, type Response } from 'express';
import { requireRole } from './auth/middleware.js';
import {
  addMember, createTeam, deleteTeam, listMembers, listTeams, removeMember, renameTeam,
} from './teams.js';
import { t } from '@avateam/shared';

// Команды: чтение доступно всем авторизованным (для фильтра/выбора), изменения —
// только owner/admin (requireRole на конкретных роутах, без утечки на чтение).
export const teamsRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const onlyAdmins = requireRole('owner', 'admin');
const MAX_TEAM_NAME_LEN = 200;

function parsePositiveId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseTeamName(body: unknown): { name?: string; error?: string } {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).name : undefined;
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) return { error: t('Нужно название команды') };
  if (name.length > MAX_TEAM_NAME_LEN) return { error: t('Название команды слишком длинное') };
  return { name };
}

// --- чтение (все роли) ---
teamsRouter.get('/teams', wrap(async (_req, res) => res.json(await listTeams())));
teamsRouter.get('/teams/:id/members', wrap(async (req, res) => {
  const teamId = parsePositiveId(req.params.id);
  if (teamId == null) return res.status(400).json({ error: t('Некорректный идентификатор команды') });
  res.json(await listMembers(teamId));
}));

// --- изменения (owner/admin) ---
teamsRouter.post('/teams', onlyAdmins, wrap(async (req, res) => {
  const parsed = parseTeamName(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  res.status(201).json(await createTeam(parsed.name!));
}));

teamsRouter.patch('/teams/:id', onlyAdmins, wrap(async (req, res) => {
  const teamId = parsePositiveId(req.params.id);
  if (teamId == null) return res.status(400).json({ error: t('Некорректный идентификатор команды') });
  const parsed = parseTeamName(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  await renameTeam(teamId, parsed.name!);
  res.json({ ok: true });
}));

teamsRouter.delete('/teams/:id', onlyAdmins, wrap(async (req, res) => {
  const teamId = parsePositiveId(req.params.id);
  if (teamId == null) return res.status(400).json({ error: t('Некорректный идентификатор команды') });
  await deleteTeam(teamId);
  res.json({ ok: true });
}));

teamsRouter.post('/teams/:id/members', onlyAdmins, wrap(async (req, res) => {
  const teamId = parsePositiveId(req.params.id);
  if (teamId == null) return res.status(400).json({ error: t('Некорректный идентификатор команды') });
  const userId = parsePositiveId(req.body?.userId);
  if (userId == null) return res.status(400).json({ error: t('Нужен userId') });
  await addMember(teamId, userId);
  res.status(201).json({ ok: true });
}));

teamsRouter.delete('/teams/:id/members/:userId', onlyAdmins, wrap(async (req, res) => {
  const teamId = parsePositiveId(req.params.id);
  if (teamId == null) return res.status(400).json({ error: t('Некорректный идентификатор команды') });
  const userId = parsePositiveId(req.params.userId);
  if (userId == null) return res.status(400).json({ error: t('Нужен userId') });
  await removeMember(teamId, userId);
  res.json({ ok: true });
}));
