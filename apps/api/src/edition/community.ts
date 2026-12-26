import { communityEditionContext, type CapabilityKey, type EditionContext } from '@avateam/shared';
import {
  checkMcpToolAllowed,
  createRequireCapabilityMiddleware,
  evaluateSeatLimit,
  type EditionPlugin,
  type RequireCapabilityOptions,
} from './contract.js';

export interface CommunityPluginOptions {
  readonly upgradeUrl?: string;
}

/**
 * Create the Apache-2.0 Community Edition plugin.
 * Contains zero references to proprietary ee/ modules.
 */
export function createCommunityPlugin(options: CommunityPluginOptions = {}): EditionPlugin {
  const context = communityEditionContext();
  const getContext = (): EditionContext => context;

  return {
    edition: 'community',
    getContext,
    requireCapability(cap: CapabilityKey, opts?: RequireCapabilityOptions) {
      return createRequireCapabilityMiddleware(getContext, cap, opts, options.upgradeUrl);
    },
    isMcpToolAllowed(toolName: string, ctx?: EditionContext): boolean {
      return checkMcpToolAllowed(toolName, ctx ?? context);
    },
    mountPreAuthRoutes(): void {
      // Community Edition exposes no proprietary pre-auth routes.
    },
    mountAuthedRoutes(): void {
      // Community Edition exposes no proprietary authenticated routes.
    },
    mountAdminRoutes(): void {
      // Community Edition exposes no proprietary admin routes.
    },
    registerBackgroundJobs(): void {
      // Community Edition registers no proprietary background jobs.
    },
    checkSeatLimit(currentStaffSeats: number) {
      return evaluateSeatLimit(context, currentStaffSeats);
    },
  };
}
