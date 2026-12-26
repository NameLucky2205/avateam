/**
 * Open-Core edition model, capability catalog, plan matrix, CE limits,
 * and pure capability-check helpers shared between API and Web.
 */

export const EDITIONS = ['community', 'enterprise'] as const;
export type Edition = (typeof EDITIONS)[number];

export const PLAN_TIERS = ['community', 'pro', 'enterprise', 'cloud'] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const LICENSE_STATUSES = [
  'active',
  'grace',
  'expired',
  'invalid',
  'unlicensed',
] as const;
export type LicenseStatus = (typeof LICENSE_STATUSES)[number];

export const PRO_CAPABILITIES = [
  'crm.dadata',
  'crm.collections',
  'crm.data_quality',
  'crm.ai_summary',
  'contracts.docx_templates',
  'contracts.redline_diff',
  'contracts.onec_sync',
  'mail.brands',
  'channels.multibot',
  'channels.rostelecom',
  'helpdesk.contract_sla',
  'dev.external_bug_capture',
  'dev.kb_health',
  'dev.xlsx_export',
  'workflows.unlimited',
  'reports.subscriptions',
  'ai.unlimited_agents',
  'security.custom_roles',
  'security.field_row_perms',
] as const;

export const ENTERPRISE_ONLY_CAPABILITIES = [
  'finance.onec',
  'mail.admin_mirror',
  'dev.forecast',
  'dev.deliveries',
  'dev.incidents',
  'dev.osv_security',
  'mcp.org_governance',
  'mcp.action_audit',
  'dev.agent_analytics',
  'security.ip_allowlist',
  'security.activity_audit',
  'security.app_logs_ui',
  'security.sso',
] as const;

export const ALL_CAPABILITIES = [
  ...PRO_CAPABILITIES,
  ...ENTERPRISE_ONLY_CAPABILITIES,
] as const;

export type CapabilityKey = (typeof ALL_CAPABILITIES)[number];

const CAPABILITY_SET: ReadonlySet<string> = new Set(ALL_CAPABILITIES);

/** Type guard for validating untrusted capability keys (e.g. from license payloads). */
export function isCapabilityKey(value: unknown): value is CapabilityKey {
  return typeof value === 'string' && CAPABILITY_SET.has(value);
}

const COMMUNITY_CAPABILITIES: readonly CapabilityKey[] = Object.freeze([]);
const PRO_CAPABILITY_LIST: readonly CapabilityKey[] = Object.freeze([...PRO_CAPABILITIES]);
const FULL_CAPABILITY_LIST: readonly CapabilityKey[] = Object.freeze([...ALL_CAPABILITIES]);

export const PLAN_CAPABILITIES: Readonly<Record<PlanTier, readonly CapabilityKey[]>> = Object.freeze({
  community: COMMUNITY_CAPABILITIES,
  pro: PRO_CAPABILITY_LIST,
  enterprise: FULL_CAPABILITY_LIST,
  cloud: FULL_CAPABILITY_LIST,
});

export const CE_LIMITS = Object.freeze({
  maxTelegramBots: 1,
  maxBasicWorkflows: 5,
  maxRagAgents: 3,
} as const);

/**
 * Mapping of Enterprise/Pro-only MCP tool names (verified against apps/api/src/mcp/tools.ts)
 * to the capability required to expose and invoke each tool.
 */
export const EE_MCP_TOOL_CAPABILITY: Readonly<Record<string, CapabilityKey>> = Object.freeze({
  get_dev_forecast: 'dev.forecast',
  list_mcp_action_log: 'mcp.action_audit',
  list_user_activity: 'security.activity_audit',
  contract_create: 'contracts.docx_templates',
  contract_list: 'contracts.docx_templates',
});

export interface EditionContext {
  readonly edition: Edition;
  readonly plan: PlanTier;
  readonly status: LicenseStatus;
  readonly capabilities: readonly CapabilityKey[];
  readonly readOnlyCapabilities: readonly CapabilityKey[];
  readonly seatsLimit: number | null;
  readonly expiresAt: string | null;
  readonly graceEndsAt: string | null;
  readonly customer: string | null;
  readonly limits: typeof CE_LIMITS | null;
}

/** Return the immutable list of capabilities bundled in a given plan tier. */
export function capabilitiesForPlan(plan: PlanTier): readonly CapabilityKey[] {
  return PLAN_CAPABILITIES[plan];
}

/** Construct a fresh, frozen Community Edition context. */
export function communityEditionContext(): EditionContext {
  return Object.freeze({
    edition: 'community',
    plan: 'community',
    status: 'unlicensed',
    capabilities: COMMUNITY_CAPABILITIES,
    readOnlyCapabilities: COMMUNITY_CAPABILITIES,
    seatsLimit: null,
    expiresAt: null,
    graceEndsAt: null,
    customer: null,
    limits: CE_LIMITS,
  });
}

/**
 * Returns true if the context allows accessing the capability at all
 * (either fully active/grace or degraded to read-only after license expiry).
 */
export function hasCapability(ctx: EditionContext, cap: CapabilityKey): boolean {
  return ctx.capabilities.includes(cap) || ctx.readOnlyCapabilities.includes(cap);
}

/**
 * Returns true if the context allows mutating operations for the capability
 * (active or within grace period; false when expired to read-only or absent).
 */
export function canMutateCapability(ctx: EditionContext, cap: CapabilityKey): boolean {
  return ctx.capabilities.includes(cap);
}

/**
 * Returns true if the capability is available strictly in read-only mode
 * (present in readOnlyCapabilities and absent from active capabilities).
 */
export function isCapabilityReadOnly(ctx: EditionContext, cap: CapabilityKey): boolean {
  return !ctx.capabilities.includes(cap) && ctx.readOnlyCapabilities.includes(cap);
}
