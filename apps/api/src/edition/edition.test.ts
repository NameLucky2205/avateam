import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CE_LIMITS,
  capabilitiesForPlan,
  setLocaleProvider,
  type CapabilityKey,
  type EditionContext,
} from '@avateam/shared';
import { requestLocale, runWithLocale } from '../client-locale.js';
import { createCommunityPlugin } from './community.js';
import {
  DEFAULT_UPGRADE_URL,
  EDITION_CAPABILITY_ERROR_CODE,
  checkMcpToolAllowed,
  createRequireCapabilityMiddleware,
  evaluateSeatLimit,
} from './contract.js';
import { getEditionPlugin, loadEditionPlugin, setEditionPluginForTest } from './loader.js';

function makeMockRes() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  return {
    res: { status, json } as unknown as Response,
    status,
    json,
  };
}

function makeContext(overrides: Partial<EditionContext> = {}): EditionContext {
  return {
    edition: 'enterprise',
    plan: 'enterprise',
    status: 'active',
    capabilities: capabilitiesForPlan('enterprise'),
    readOnlyCapabilities: [],
    seatsLimit: 20,
    expiresAt: '2027-01-01T00:00:00.000Z',
    graceEndsAt: '2027-01-31T00:00:00.000Z',
    customer: 'ООО Тест',
    limits: null,
    ...overrides,
  };
}

describe('API edition plugin contract & loader', () => {
  afterEach(() => {
    setEditionPluginForTest(null);
    setLocaleProvider(null);
  });

  it('creates a pure Community Edition plugin with CE limits and 402 gating', () => {
    const plugin = createCommunityPlugin();
    expect(plugin.edition).toBe('community');
    expect(plugin.getContext()).toMatchObject({
      edition: 'community',
      plan: 'community',
      status: 'unlicensed',
      capabilities: [],
      readOnlyCapabilities: [],
      limits: CE_LIMITS,
    });

    const { res, status, json } = makeMockRes();
    const next = vi.fn() as unknown as NextFunction;
    plugin.requireCapability('crm.dadata')({} as Request, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(402);
    expect(json).toHaveBeenCalledWith({
      error: expect.stringContaining('недоступна'),
      code: EDITION_CAPABILITY_ERROR_CODE,
      capability: 'crm.dadata',
      upgradeUrl: DEFAULT_UPGRADE_URL,
    });
  });

  it('requireCapability allows active/grace caps and respects allowReadOnly during expired state', () => {
    const runGate = (ctx: EditionContext, cap: CapabilityKey, allowReadOnly = false) => {
      const { res, status, json } = makeMockRes();
      const next = vi.fn();
      const mw = createRequireCapabilityMiddleware(() => ctx, cap, { allowReadOnly });
      mw({} as Request, res, next as unknown as NextFunction);
      return { calledNext: next.mock.calls.length > 0, status, json };
    };

    const activePro = makeContext({
      plan: 'pro',
      capabilities: capabilitiesForPlan('pro'),
    });
    expect(runGate(activePro, 'crm.dadata').calledNext).toBe(true);
    expect(runGate(activePro, 'finance.onec').calledNext).toBe(false);

    const graceEnt = makeContext({ status: 'grace' });
    expect(runGate(graceEnt, 'finance.onec').calledNext).toBe(true);

    const expiredEnt = makeContext({
      status: 'expired',
      capabilities: [],
      readOnlyCapabilities: capabilitiesForPlan('enterprise'),
    });
    const mutateBlocked = runGate(expiredEnt, 'finance.onec', false);
    expect(mutateBlocked.calledNext).toBe(false);
    expect(mutateBlocked.status).toHaveBeenCalledWith(402);
    expect(mutateBlocked.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: EDITION_CAPABILITY_ERROR_CODE,
        capability: 'finance.onec',
        error: expect.stringContaining('только для чтения'),
      }),
    );

    const readAllowed = runGate(expiredEnt, 'finance.onec', true);
    expect(readAllowed.calledNext).toBe(true);
    expect(readAllowed.status).not.toHaveBeenCalled();

    const expiredPro = makeContext({
      plan: 'pro',
      status: 'expired',
      capabilities: [],
      readOnlyCapabilities: capabilitiesForPlan('pro'),
    });
    // Unlicensed Enterprise cap remains blocked even with allowReadOnly
    expect(runGate(expiredPro, 'finance.onec', true).calledNext).toBe(false);
    expect(runGate(expiredPro, 'crm.dadata', true).calledNext).toBe(true);
  });

  it('gates EE-only MCP tools while always allowing core CE tools', () => {
    const community = createCommunityPlugin();
    expect(community.isMcpToolAllowed('list_records')).toBe(true);
    expect(community.isMcpToolAllowed('create_record')).toBe(true);
    expect(community.isMcpToolAllowed('wiki_search')).toBe(true);
    expect(community.isMcpToolAllowed('get_dev_forecast')).toBe(false);
    expect(community.isMcpToolAllowed('list_mcp_action_log')).toBe(false);
    expect(community.isMcpToolAllowed('list_user_activity')).toBe(false);
    expect(community.isMcpToolAllowed('contract_create')).toBe(false);
    expect(community.isMcpToolAllowed('contract_list')).toBe(false);

    const proCtx = makeContext({ plan: 'pro', capabilities: capabilitiesForPlan('pro') });
    expect(checkMcpToolAllowed('contract_create', proCtx)).toBe(true);
    expect(checkMcpToolAllowed('contract_list', proCtx)).toBe(true);
    expect(checkMcpToolAllowed('get_dev_forecast', proCtx)).toBe(false);
    expect(checkMcpToolAllowed('list_mcp_action_log', proCtx)).toBe(false);
    expect(checkMcpToolAllowed('list_user_activity', proCtx)).toBe(false);

    const entCtx = makeContext();
    expect(checkMcpToolAllowed('get_dev_forecast', entCtx)).toBe(true);
    expect(checkMcpToolAllowed('list_mcp_action_log', entCtx)).toBe(true);
    expect(checkMcpToolAllowed('list_user_activity', entCtx)).toBe(true);

    const expiredEntCtx = makeContext({
      status: 'expired',
      capabilities: [],
      readOnlyCapabilities: capabilitiesForPlan('enterprise'),
    });
    expect(checkMcpToolAllowed('contract_create', expiredEntCtx)).toBe(false);
    expect(checkMcpToolAllowed('contract_list', expiredEntCtx)).toBe(true);
    expect(checkMcpToolAllowed('get_dev_forecast', expiredEntCtx)).toBe(true);
  });

  it('evaluates seat limits for unlimited CE and capped EE licenses', () => {
    const ce = createCommunityPlugin();
    expect(ce.checkSeatLimit(500)).toEqual({
      allowed: true,
      currentSeats: 500,
      seatsLimit: null,
      remaining: null,
      canAddSeat: true,
    });

    const capped = makeContext({ seatsLimit: 15 });
    expect(evaluateSeatLimit(capped, 14)).toEqual({
      allowed: true,
      currentSeats: 14,
      seatsLimit: 15,
      remaining: 1,
      canAddSeat: true,
    });
    expect(evaluateSeatLimit(capped, 15)).toEqual({
      allowed: true,
      currentSeats: 15,
      seatsLimit: 15,
      remaining: 0,
      canAddSeat: false,
    });
    const over = evaluateSeatLimit(capped, 16);
    expect(over.allowed).toBe(false);
    expect(over.remaining).toBe(0);
    expect(over.canAddSeat).toBe(false);
    expect(over.message).toContain('Превышен лимит лицензии');
  });

  it('localizes 402 capability errors and seat limit messages for en requests', () => {
    setLocaleProvider(() => requestLocale());
    const ce = createCommunityPlugin();
    const { res, status, json } = makeMockRes();
    const next = vi.fn() as unknown as NextFunction;
    runWithLocale('en', () => {
      ce.requireCapability('crm.dadata')({} as Request, res, next);
    });
    expect(status).toHaveBeenCalledWith(402);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({
      code: EDITION_CAPABILITY_ERROR_CODE,
      error: expect.stringContaining('not available in your current AVATEAM edition'),
    }));

    const expiredEnt = makeContext({
      status: 'expired',
      capabilities: [],
      readOnlyCapabilities: capabilitiesForPlan('enterprise'),
    });
    const expMock = makeMockRes();
    runWithLocale('en', () => {
      createRequireCapabilityMiddleware(() => expiredEnt, 'finance.onec')({} as Request, expMock.res, vi.fn() as unknown as NextFunction);
    });
    expect(expMock.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.stringContaining('read-only and export mode'),
    }));

    const overEn = runWithLocale('en', () => evaluateSeatLimit(makeContext({ seatsLimit: 10 }), 12));
    expect(overEn.allowed).toBe(false);
    expect(overEn.message).toContain('License seat limit exceeded: 12');
    expect(overEn.message).toContain('limit: 10');
  });

  it('falls back to Community Edition when AVATEAM_EDITION=community or ee/ is absent', async () => {
    const spyImport = vi.fn();
    const explicitCe = await loadEditionPlugin({
      env: { AVATEAM_EDITION: 'community' },
      importEnterprise: spyImport,
    });
    expect(explicitCe.edition).toBe('community');
    expect(spyImport).not.toHaveBeenCalled();
    expect(getEditionPlugin().edition).toBe('community');

    const missingErr = Object.assign(new Error("Cannot find module '../../ee/index.js'"), {
      code: 'ERR_MODULE_NOT_FOUND',
    });
    const fallbackCe = await loadEditionPlugin({
      env: { AVATEAM_EDITION: 'enterprise' },
      importEnterprise: async () => {
        throw missingErr;
      },
    });
    expect(fallbackCe.edition).toBe('community');
    expect(getEditionPlugin().edition).toBe('community');
  });

  it('dynamically loads Enterprise plugin when enterprise module is present and falls back to CE when stripped', async () => {
    const hasEnterpriseModule = existsSync(fileURLToPath(new URL('../../ee/index.ts', import.meta.url)));
    const loaded = await loadEditionPlugin({
      env: { AVATEAM_ENTERPRISE_DEV: '1', AVATEAM_LICENSE_FILE: '/nonexistent/lic' },
    });
    const expectedEdition = hasEnterpriseModule ? 'enterprise' : 'community';
    expect(loaded.edition).toBe(expectedEdition);
    expect(getEditionPlugin().edition).toBe(expectedEdition);

    const injected = await loadEditionPlugin({
      env: {},
      importEnterprise: async () => ({
        createEnterprisePlugin: () => ({ ...createCommunityPlugin(), edition: 'enterprise' as const }),
      }),
    });
    expect(injected.edition).toBe('enterprise');

    await expect(
      loadEditionPlugin({
        env: {},
        importEnterprise: async () => {
          throw new SyntaxError('Broken ee module');
        },
      }),
    ).rejects.toThrow('Broken ee module');
  });
});
