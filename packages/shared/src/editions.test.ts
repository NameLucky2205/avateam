import { describe, expect, it } from 'vitest';
import {
  ALL_CAPABILITIES,
  CE_LIMITS,
  EE_MCP_TOOL_CAPABILITY,
  ENTERPRISE_ONLY_CAPABILITIES,
  PLAN_CAPABILITIES,
  PRO_CAPABILITIES,
  canMutateCapability,
  capabilitiesForPlan,
  communityEditionContext,
  hasCapability,
  isCapabilityKey,
  isCapabilityReadOnly,
  type EditionContext,
} from './editions.js';

describe('editions catalog & helpers', () => {
  it('defines disjoint Pro and Enterprise capability sets with expected plan matrix', () => {
    const proSet = new Set<string>(PRO_CAPABILITIES);
    const entSet = new Set<string>(ENTERPRISE_ONLY_CAPABILITIES);
    for (const cap of entSet) {
      expect(proSet.has(cap)).toBe(false);
    }

    expect(ALL_CAPABILITIES.length).toBe(PRO_CAPABILITIES.length + ENTERPRISE_ONLY_CAPABILITIES.length);
    expect(PLAN_CAPABILITIES.community).toEqual([]);
    expect(PLAN_CAPABILITIES.pro).toEqual([...PRO_CAPABILITIES]);
    expect(PLAN_CAPABILITIES.enterprise).toEqual([...ALL_CAPABILITIES]);
    expect(PLAN_CAPABILITIES.cloud).toEqual([...ALL_CAPABILITIES]);
    expect(capabilitiesForPlan('pro')).toEqual([...PRO_CAPABILITIES]);
    expect(capabilitiesForPlan('enterprise')).toEqual([...ALL_CAPABILITIES]);
    expect(capabilitiesForPlan('community')).toEqual([]);
  });

  it('validates capability keys via isCapabilityKey', () => {
    expect(isCapabilityKey('crm.dadata')).toBe(true);
    expect(isCapabilityKey('finance.onec')).toBe(true);
    expect(isCapabilityKey('security.sso')).toBe(true);
    expect(isCapabilityKey('unknown.cap')).toBe(false);
    expect(isCapabilityKey('')).toBe(false);
    expect(isCapabilityKey(null)).toBe(false);
    expect(isCapabilityKey(42)).toBe(false);
  });

  it('exposes frozen CE limits and valid EE MCP tool mappings', () => {
    expect(CE_LIMITS).toEqual({
      maxTelegramBots: 1,
      maxBasicWorkflows: 5,
      maxRagAgents: 3,
    });
    expect(Object.isFrozen(CE_LIMITS)).toBe(true);

    expect(EE_MCP_TOOL_CAPABILITY).toEqual({
      get_dev_forecast: 'dev.forecast',
      list_mcp_action_log: 'mcp.action_audit',
      list_user_activity: 'security.activity_audit',
      contract_create: 'contracts.docx_templates',
      contract_list: 'contracts.docx_templates',
    });

    for (const cap of Object.values(EE_MCP_TOOL_CAPABILITY)) {
      expect(isCapabilityKey(cap)).toBe(true);
    }
  });

  it('constructs a frozen Community Edition context with no paid capabilities', () => {
    const ctx = communityEditionContext();
    expect(ctx).toEqual({
      edition: 'community',
      plan: 'community',
      status: 'unlicensed',
      capabilities: [],
      readOnlyCapabilities: [],
      seatsLimit: null,
      expiresAt: null,
      graceEndsAt: null,
      customer: null,
      limits: CE_LIMITS,
    });
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(hasCapability(ctx, 'crm.dadata')).toBe(false);
    expect(canMutateCapability(ctx, 'crm.dadata')).toBe(false);
    expect(isCapabilityReadOnly(ctx, 'crm.dadata')).toBe(false);
  });

  it('distinguishes active, read-only expired, and missing capabilities', () => {
    const activePro: EditionContext = {
      edition: 'enterprise',
      plan: 'pro',
      status: 'active',
      capabilities: capabilitiesForPlan('pro'),
      readOnlyCapabilities: [],
      seatsLimit: 50,
      expiresAt: '2027-01-01T00:00:00.000Z',
      graceEndsAt: '2027-01-31T00:00:00.000Z',
      customer: 'ООО Пример',
      limits: null,
    };

    expect(hasCapability(activePro, 'crm.dadata')).toBe(true);
    expect(canMutateCapability(activePro, 'crm.dadata')).toBe(true);
    expect(isCapabilityReadOnly(activePro, 'crm.dadata')).toBe(false);

    expect(hasCapability(activePro, 'finance.onec')).toBe(false);
    expect(canMutateCapability(activePro, 'finance.onec')).toBe(false);
    expect(isCapabilityReadOnly(activePro, 'finance.onec')).toBe(false);

    const expiredPro: EditionContext = {
      ...activePro,
      status: 'expired',
      capabilities: [],
      readOnlyCapabilities: capabilitiesForPlan('pro'),
    };

    expect(hasCapability(expiredPro, 'crm.dadata')).toBe(true);
    expect(canMutateCapability(expiredPro, 'crm.dadata')).toBe(false);
    expect(isCapabilityReadOnly(expiredPro, 'crm.dadata')).toBe(true);

    expect(hasCapability(expiredPro, 'finance.onec')).toBe(false);
    expect(canMutateCapability(expiredPro, 'finance.onec')).toBe(false);
    expect(isCapabilityReadOnly(expiredPro, 'finance.onec')).toBe(false);
  });
});
