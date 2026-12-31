// Клиент API базы знаний: «Ознакомлен», наборы для новичков (#438) и «Помогло» / «Устарело» (#439).
import { req } from '../http';
import type { KbSpace } from './kb';

export type KbFeedbackKind = 'helpful' | 'outdated';
export type KbFeedbackStatus = 'open' | 'resolved';

export type KbAckRequestMode = 'add' | 'new_revision';

export interface KbAckReceiptItem {
  userId: number;
  userName: string;
  acknowledgedAt: string | null;
  revisionVersion?: number;
}

export interface KbAckRequestItem {
  id: number;
  pageId: number;
  revisionVersion: number;
  requestedBy: number | null;
  requestedByName: string | null;
  requestedAt: string;
  note: string;
  totalCount: number;
  acknowledgedCount: number;
  pendingCount: number;
  receipts: KbAckReceiptItem[];
}

export interface KbPageAckSummary {
  pageId: number;
  latestRequest: KbAckRequestItem | null;
  history: KbAckRequestItem[];
  myPending: boolean;
  myAcknowledgedAt: string | null;
  myPendingRequestId?: number | null;
  myPendingRevision?: number | null;
  myPendingNote?: string;
  activeReceipts?: KbAckReceiptItem[];
  totalCount?: number;
  acknowledgedCount?: number;
  pendingCount?: number;
  canRequest: boolean;
}

export interface KbOnboardingPackPage {
  id: number;
  title: string;
  space: KbSpace;
  acknowledgedByMe: boolean;
}

export interface KbOnboardingPackItem {
  id: number;
  roleKey: string;
  title: string;
  pageIds: number[];
  pages: KbOnboardingPackPage[];
  completedCount: number;
  totalCount: number;
  percent: number;
  createdBy: number | null;
  createdByName: string | null;
  updatedAt: string;
}

export interface KbOnboardingPackListResult {
  items: KbOnboardingPackItem[];
  canManage: boolean;
}

export interface KbFeedbackItem {
  id: number;
  pageId: number;
  userId: number;
  userName: string;
  kind: KbFeedbackKind;
  comment: string;
  status: KbFeedbackStatus;
  resolvedBy: number | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface KbPageFeedbackSummary {
  pageId: number;
  helpfulCount: number;
  outdatedCount: number;
  openOutdatedCount: number;
  userMarkedHelpful: boolean;
  canResolve: boolean;
  openOutdated: KbFeedbackItem[];
  recentResolved: KbFeedbackItem[];
}

export interface KbPageEngagement {
  pageId: number;
  acknowledgements: KbPageAckSummary;
  feedback: KbPageFeedbackSummary;
}

export interface KbFeedbackStatItem {
  pageId: number;
  title: string;
  space: KbSpace;
  helpfulCount: number;
  outdatedCount: number;
  openOutdatedCount: number;
  totalVotes: number;
  helpfulRatio: number | null;
  lastOutdatedAt: string | null;
  lastOutdatedComment: string | null;
}

export interface KbFeedbackStatsResult {
  items: KbFeedbackStatItem[];
  totalPages?: number;
  totals: {
    helpful: number;
    outdated: number;
    openOutdated: number;
    pagesWithOpenOutdated: number;
  };
}

export const kbEngagementApi = {
  getPageEngagement: (pageId: number) =>
    req<KbPageEngagement>(`/api/kb/pages/${pageId}/engagement`),
  getAcknowledgements: (pageId: number) =>
    req<KbPageAckSummary>(`/api/kb/pages/${pageId}/acknowledgements`),
  requestAcknowledgements: (pageId: number, body: { userIds: number[]; note?: string; mode?: KbAckRequestMode }) =>
    req<KbAckRequestItem>(`/api/kb/pages/${pageId}/acknowledgements`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  acknowledge: (pageId: number, requestId?: number) =>
    req<KbPageAckSummary>(`/api/kb/pages/${pageId}/acknowledge`, {
      method: 'POST',
      body: JSON.stringify(requestId != null ? { requestId } : {}),
    }),
  getFeedback: (pageId: number) =>
    req<KbPageFeedbackSummary>(`/api/kb/pages/${pageId}/feedback`),
  submitFeedback: (pageId: number, body: { kind: KbFeedbackKind; comment?: string }) =>
    req<KbFeedbackItem>(`/api/kb/pages/${pageId}/feedback`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resolveFeedback: (feedbackId: number) =>
    req<KbFeedbackItem>(`/api/kb/feedback/${feedbackId}/resolve`, { method: 'POST' }),
  feedbackStats: (opts: { space?: KbSpace | 'all'; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.space) params.set('space', opts.space);
    if (opts.limit != null) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return req<KbFeedbackStatsResult>(`/api/kb/feedback/stats${qs ? `?${qs}` : ''}`);
  },
  listOnboardingPacks: (roleKey?: string) => {
    const qs = roleKey ? `?roleKey=${encodeURIComponent(roleKey)}` : '';
    return req<KbOnboardingPackListResult>(`/api/kb/onboarding-packs${qs}`);
  },
  createOnboardingPack: (body: { roleKey: string; title: string; pageIds: number[] }) =>
    req<KbOnboardingPackItem>('/api/kb/onboarding-packs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateOnboardingPack: (id: number, patch: { roleKey?: string; title?: string; pageIds?: number[] }) =>
    req<KbOnboardingPackItem>(`/api/kb/onboarding-packs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteOnboardingPack: (id: number) =>
    req<{ ok: true }>(`/api/kb/onboarding-packs/${id}`, { method: 'DELETE' }),
  assignOnboardingPack: (id: number, body: { userIds: number[]; note?: string }) =>
    req<{ packId: number; assignedPages: number }>(`/api/kb/onboarding-packs/${id}/assign`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
