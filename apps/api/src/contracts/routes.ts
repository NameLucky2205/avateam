// HTTP типовых договоров: форма создания (виды, ИНН, БИК), создание и реестр.
// Маршрут разбирает вход схемой и зовёт функцию модуля; права проверяют сами
// функции (create.ts, register.ts) — MCP-инструменты contract_create и
// contract_list идут через них же, и обойти проверку другим входом нельзя.

import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { CONTRACT_KIND_KEYS, isValidInn, type ContractKindKey } from '@avateam/shared';
import { viewerOf } from '../auth/middleware.js';
import { bankLookup, contractFormInfo, createContract, partyLookup } from './create.js';
import { listContracts } from './list.js';

export const contractsRouter: Router = Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

contractsRouter.get('/contracts/form', wrap(async (req, res) => {
  res.json(await contractFormInfo(viewerOf(req)));
}));

contractsRouter.get('/contracts/party', wrap(async (req, res) => {
  const { inn, kpp, counterpartyId } = z.object({
    inn: z.string().trim().refine(isValidInn, 'ИНН — 10 цифр у организации или 12 у ИП, с верной контрольной суммой'),
    kpp: z.string().trim().regex(/^\d{4}[\dA-Z]{2}\d{3}$/, 'КПП — 9 знаков').optional(),
    counterpartyId: z.coerce.number().int().positive().safe().optional(),
  }).parse(req.query);
  res.json(await partyLookup(inn, kpp, viewerOf(req), counterpartyId));
}));

contractsRouter.get('/contracts/bank', wrap(async (req, res) => {
  const { bic } = z.object({ bic: z.string().trim().regex(/^\d{9}$/, 'БИК — 9 цифр') }).parse(req.query);
  res.json(await bankLookup(bic, viewerOf(req)));
}));

contractsRouter.post('/contracts', wrap(async (req, res) => {
  res.status(201).json(await createContract(req.body, viewerOf(req)));
}));

export const contractListQuery = z.object({
  kind: z.enum(CONTRACT_KIND_KEYS as [ContractKindKey, ...ContractKindKey[]],
    { error: `Вид договора — один из: ${CONTRACT_KIND_KEYS.join(', ')}` }).optional(),
  status: z.string().trim().min(1).max(100).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).strict();

contractsRouter.get('/contracts', wrap(async (req, res) => {
  res.json(await listContracts(contractListQuery.parse(req.query), viewerOf(req)));
}));
