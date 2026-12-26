import type { Express, RequestHandler, Router } from 'express';
import {
  EE_MCP_TOOL_CAPABILITY,
  canMutateCapability,
  getLocale,
  hasCapability,
  isCapabilityReadOnly,
  t,
  type CapabilityKey,
  type Edition,
  type EditionContext,
} from '@avateam/shared';

export const EDITION_CAPABILITY_ERROR_CODE = 'EDITION_CAPABILITY_REQUIRED' as const;
export const DEFAULT_UPGRADE_URL = 'https://avateam.ru/pricing';

const READ_ONLY_LICENSE_ERROR_RU =
  'Срок действия лицензии истёк: модуль доступен только для чтения и экспорта. Обновите лицензию, чтобы продолжить редактирование.';
const READ_ONLY_LICENSE_ERROR_EN =
  'License expired: this module is available in read-only and export mode. Renew your license to continue editing.';
const FEATURE_UNAVAILABLE_ERROR_RU =
  'Функция недоступна в текущей редакции AVATEAM. Перейдите на подходящий тариф или обновите лицензию.';
const FEATURE_UNAVAILABLE_ERROR_EN =
  'This feature is not available in your current AVATEAM edition. Upgrade your plan or renew your license.';
const SEAT_LIMIT_ERROR_TEMPLATE_RU =
  'Превышен лимит лицензии: активных сотрудников {current} при лимите {limit}. Обновите лицензию.';

/** EE-only MCP tools that strictly read data and remain accessible during expired read-only mode. */
const READ_ONLY_EE_MCP_TOOLS: ReadonlySet<string> = new Set([
  'get_dev_forecast',
  'list_mcp_action_log',
  'list_user_activity',
  'contract_list',
]);

export interface RequireCapabilityOptions {
  readonly allowReadOnly?: boolean;
}

export interface CapabilityRequiredPayload {
  readonly error: string;
  readonly code: typeof EDITION_CAPABILITY_ERROR_CODE;
  readonly capability: CapabilityKey;
  readonly upgradeUrl: string;
}

export interface SeatLimitCheckResult {
  readonly allowed: boolean;
  readonly currentSeats: number;
  readonly seatsLimit: number | null;
  readonly remaining: number | null;
  readonly canAddSeat: boolean;
  readonly message?: string;
}

export interface BackgroundJobDeps {
  readonly register?: (name: string, intervalMs: number, handler: () => Promise<void>) => void;
  readonly [key: string]: unknown;
}

/**
 * CE-side plugin contract implemented by both Community Edition (no-op defaults)
 * and the optional Enterprise Edition module.
 */
export interface EditionPlugin {
  readonly edition: Edition;
  getContext(): EditionContext;
  requireCapability(cap: CapabilityKey, opts?: RequireCapabilityOptions): RequestHandler;
  isMcpToolAllowed(toolName: string, ctx?: EditionContext): boolean;
  mountPreAuthRoutes(app: Express): void;
  mountAuthedRoutes(router: Router): void;
  mountAdminRoutes(router: Router): void;
  registerBackgroundJobs(deps: BackgroundJobDeps): void;
  checkSeatLimit(currentStaffSeats: number): SeatLimitCheckResult;
}

/** Resolve the configured upgrade URL without leaking unexpected env strings. */
export function resolveUpgradeUrl(override?: string): string {
  const candidate = override ?? process.env.AVATEAM_UPGRADE_URL;
  return typeof candidate === 'string' && candidate.trim().length > 0
    ? candidate.trim()
    : DEFAULT_UPGRADE_URL;
}

/** Build the standard 402 Payment Required payload for capability gating. */
export function buildCapabilityRequiredPayload(
  cap: CapabilityKey,
  ctx: EditionContext,
  upgradeUrl?: string,
): CapabilityRequiredPayload {
  const locale = getLocale();
  const readOnly = isCapabilityReadOnly(ctx, cap);
  const ruMsg = readOnly ? READ_ONLY_LICENSE_ERROR_RU : FEATURE_UNAVAILABLE_ERROR_RU;
  const translated = t(ruMsg, undefined, locale);
  const error = locale === 'en' && translated === ruMsg
    ? (readOnly ? READ_ONLY_LICENSE_ERROR_EN : FEATURE_UNAVAILABLE_ERROR_EN)
    : translated;

  return {
    error,
    code: EDITION_CAPABILITY_ERROR_CODE,
    capability: cap,
    upgradeUrl: resolveUpgradeUrl(upgradeUrl),
  };
}

/** Express middleware factory enforcing capability access with optional read-only degradation. */
export function createRequireCapabilityMiddleware(
  getContext: () => EditionContext,
  cap: CapabilityKey,
  opts?: RequireCapabilityOptions,
  upgradeUrl?: string,
): RequestHandler {
  const allowReadOnly = opts?.allowReadOnly === true;
  return (req, res, next) => {
    const ctx = getContext();
    if (canMutateCapability(ctx, cap)) {
      next();
      return;
    }
    const method = (req.method ?? 'GET').toUpperCase();
    const isReadMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
    if (allowReadOnly && isReadMethod && isCapabilityReadOnly(ctx, cap)) {
      next();
      return;
    }
    res.status(402).json(buildCapabilityRequiredPayload(cap, ctx, upgradeUrl));
  };
}

/**
 * Determine whether an MCP tool is permitted under the provided edition context.
 * Core CE tools are always allowed; EE tools follow capability and read-only rules.
 */
export function checkMcpToolAllowed(toolName: string, ctx: EditionContext): boolean {
  const requiredCap = EE_MCP_TOOL_CAPABILITY[toolName];
  if (!requiredCap) {
    return true;
  }
  if (READ_ONLY_EE_MCP_TOOLS.has(toolName)) {
    return hasCapability(ctx, requiredCap);
  }
  return canMutateCapability(ctx, requiredCap);
}

/** Evaluate whether the active staff count fits within the licensed seat limit. */
export function evaluateSeatLimit(
  ctx: EditionContext,
  currentStaffSeats: number,
): SeatLimitCheckResult {
  const normalizedSeats = Number.isFinite(currentStaffSeats)
    ? Math.max(0, Math.trunc(currentStaffSeats))
    : 0;
  const limit = ctx.seatsLimit;

  if (limit === null) {
    return {
      allowed: true,
      currentSeats: normalizedSeats,
      seatsLimit: null,
      remaining: null,
      canAddSeat: true,
    };
  }

  const allowed = normalizedSeats <= limit;
  const remaining = Math.max(0, limit - normalizedSeats);
  const canAddSeat = normalizedSeats < limit;

  if (allowed) {
    return {
      allowed: true,
      currentSeats: normalizedSeats,
      seatsLimit: limit,
      remaining,
      canAddSeat,
    };
  }

  const locale = getLocale();
  const hasCatalogEntry = locale !== 'ru' && t(SEAT_LIMIT_ERROR_TEMPLATE_RU, undefined, locale) !== SEAT_LIMIT_ERROR_TEMPLATE_RU;
  const message = locale === 'en' && !hasCatalogEntry
    ? `License seat limit exceeded: ${normalizedSeats} active staff members (limit: ${limit}). Upgrade your license.`
    : t(SEAT_LIMIT_ERROR_TEMPLATE_RU, { current: normalizedSeats, limit }, locale);

  return {
    allowed: false,
    currentSeats: normalizedSeats,
    seatsLimit: limit,
    remaining: 0,
    canAddSeat: false,
    message,
  };
}
