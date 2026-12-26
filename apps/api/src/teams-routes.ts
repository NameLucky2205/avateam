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

// --- чтение (все роли) ---
teamsRouter.get('/teams', wrap(async (_req, res) => res.json(await listTeams())));
teamsRouter.get('/teams/:id/members', wrap(async (req, res) => {
  res.json(await listMembers(Number(req.params.id)));
}));

// --- изменения (owner/admin) ---
teamsRouter.post('/teams', onlyAdmins, wrap(async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) return res.status(400).json({ error: t('Нужно название команды') });
  res.status(201).json(await createTeam(name));
}));

teamsRouter.patch('/teams/:id', onlyAdmins, wrap(async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) return res.status(400).json({ error: t('Нужно название команды') });
  await renameTeam(Number(req.params.id), name);
  res.json({ ok: true });
}));

teamsRouter.delete('/teams/:id', onlyAdmins, wrap(async (req, res) => {
  await deleteTeam(Number(req.params.id));
  res.json({ ok: true });
}));

teamsRouter.post('/teams/:id/members', onlyAdmins, wrap(async (req, res) => {
  const userId = Number(req.body?.userId);
  if (!Number.isFinite(userId)) return res.status(400).json({ error: t('Нужен userId') });
  await addMember(Number(req.params.id), userId);
  res.status(201).json({ ok: true });
}));

teamsRouter.delete('/teams/:id/members/:userId', onlyAdmins, wrap(async (req, res) => {
  await removeMember(Number(req.params.id), Number(req.params.userId));
  res.json({ ok: true });
}));
