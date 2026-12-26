// Клиент API для актуальности, владения и панели «Здоровье базы» (GitLab #309).
import { req } from '../http';
import type { KbSpace } from './kb';

export type KbFreshnessStatus = 'unverified' | 'verified' | 'review_due' | 'stale';

export interface KbPageFreshnessInfo {
  pageId: number;
  ownerId: number | null;
  ownerName: string | null;
  freshnessStatus: KbFreshnessStatus;
  verifiedAt: string | null;
  reviewDueAt: string | null;
  reviewIntervalDays: number | null;
  viewCount: number;
  lastViewedAt: string | null;
}

export interface UpdatePageOwnershipInput {
  ownerId?: number | null;
  reviewIntervalDays?: number | null;
  reviewDueAt?: string | null;
  freshnessStatus?: KbFreshnessStatus;
}

export interface VerifyPageInput {
  reviewIntervalDays?: number;
  resolveOutdatedFeedback?: boolean;
}

export interface BulkAssignOwnerInput {
  pageIds: number[];
  ownerId: number;
  reviewIntervalDays?: number | null;
}

export interface BulkAssignOwnerResult {
  updatedCount: number;
  pageIds: number[];
  ownerId: number;
  ownerName: string;
}

export interface KbHealthPageItem {
  id: number;
  title: string;
  space: KbSpace;
  projectId: number | null;
  projectName: string | null;
  ownerId: number | null;
  ownerName: string | null;
  freshnessStatus: KbFreshnessStatus;
  verifiedAt: string | null;
  reviewDueAt: string | null;
  reviewIntervalDays: number | null;
  viewCount: number;
  lastViewedAt: string | null;
  updatedAt: string;
  openOutdatedCount: number;
  lastOutdatedComment: string | null;
  canEdit: boolean;
}

export interface KbHealthReport {
  totals: {
    totalPages: number;
    verifiedPages: number;
    overdueCount: number;
    ownerlessCount: number;
    zeroViewsCount: number;
    orphansCount: number;
    openOutdatedFeedbackCount: number;
  };
  overdue: KbHealthPageItem[];
  ownerless: KbHealthPageItem[];
  zeroViews: KbHealthPageItem[];
  orphans: KbHealthPageItem[];
  openOutdatedFeedback: KbHealthPageItem[];
  canBulkAssign: boolean;
}

export const kbHealthApi = {
  health: (opts?: { space?: 'wiki' | 'helpdesk' | 'all'; projectId?: number | null; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts?.space) params.set('space', opts.space);
    if (opts?.projectId != null) params.set('projectId', String(opts.projectId));
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return req<KbHealthReport>(`/api/kb/health${qs ? `?${qs}` : ''}`);
  },
  updateOwnership: (pageId: number, body: UpdatePageOwnershipInput) =>
    req<KbPageFreshnessInfo>(`/api/kb/pages/${pageId}/ownership`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  verifyPage: (pageId: number, body?: VerifyPageInput) =>
    req<KbPageFreshnessInfo>(`/api/kb/pages/${pageId}/verify`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  bulkAssignOwner: (body: BulkAssignOwnerInput) =>
    req<BulkAssignOwnerResult>('/api/kb/pages/bulk-assign-owner', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
