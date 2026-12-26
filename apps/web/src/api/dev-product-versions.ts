// API экранов «Версии всех продуктов» и «Страница версии» (GitLab #393).
import { req } from '../http';
import type { ReleaseForecast, ReleaseProduct, ReleaseState } from './dev-product-releases';

export type VersionSourceKind = 'deploy' | 'release';
export type VersionKey = `${VersionSourceKind}:${number}`;
export type VersionEnvKind = 'prod' | 'preprod' | 'test' | 'other';
export type VersionRatingValue = 'ok' | 'minor' | 'major';

export interface VersionRatingsSummary {
  ok: number;
  minor: number;
  major: number;
  total: number;
}

export interface CadenceMonth {
  month: string;
  label: string;
  count: number;
}

export interface ReleaseCadence6m {
  months: CadenceMonth[];
  total: number;
  avgIntervalDays: number | null;
}

export interface VersionStandSlot {
  versionKey: VersionKey;
  source: VersionSourceKind;
  version: string;
  sha: string | null;
  at: string;
  envKind: VersionEnvKind;
  envLabel: string;
  stageName: string;
  rollback: boolean;
  ratings: VersionRatingsSummary;
  releaseBoardId: number | null;
  releaseName: string | null;
  tasksCount: number | null;
  waitingReviewCount: number | null;
  preprodNote: string | null;
}

export interface ProductInWorkRelease {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  state: ReleaseState;
  total: number;
  closed: number;
  percent: number;
  endsOn: string | null;
  forecast: ReleaseForecast | null;
}

export interface VersionQuickLink {
  versionKey: VersionKey;
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
}

export interface ProductVersionRow {
  productId: number;
  title: string;
  logoUrl: string | null;
  projectsCount: number;
  schemeSummary: string | null;
  hasTestEnv: boolean;
  prod: VersionStandSlot | null;
  test: VersionStandSlot | null;
  inWork: ProductInWorkRelease | null;
  cadence6m: ReleaseCadence6m;
  subscribed: boolean;
  latestVersions: VersionQuickLink[];
}

export interface ExternalInstallationsGroup {
  productId: number | null;
  title: string;
  installationsCount: number;
  projects: Array<{ id: number; title: string; status: string | null }>;
  nextReleaseName: string | null;
}

export interface RecentVersionCard {
  productId: number;
  productName: string;
  versionKey: VersionKey;
  source: VersionSourceKind;
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  ratings: VersionRatingsSummary;
}

export interface ProductVersionsOverview {
  checkedAt: string;
  product: { id: number; title: string } | null;
  recent: RecentVersionCard[];
  products: ProductVersionRow[];
  externalGroups: ExternalInstallationsGroup[];
  creatable: ReleaseProduct[];
  allSubscribed: boolean;
}

export interface TimelineDot {
  versionKey: VersionKey;
  label: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  percent: number;
  tasksCount: number | null;
}

export interface TimelineMonthTick {
  month: string;
  label: string;
  percent: number;
}

export interface VersionTimeline {
  months: TimelineMonthTick[];
  points: TimelineDot[];
}

export interface VersionChangeItem {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  closed: boolean;
  waitingCheck: boolean;
  mrIids: number[];
}

export interface VersionRatingItem {
  id: number;
  userId: number;
  userName: string;
  isAgent: boolean;
  rating: VersionRatingValue;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  taskId: number | null;
  taskKey: string | null;
}

export interface VersionCommentItem {
  id: number;
  authorId: number | null;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface VersionOtherItem {
  versionKey: VersionKey;
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  at: string;
  rollback: boolean;
  subtitle: string | null;
}

export interface VersionPageData {
  productId: number;
  productName: string;
  versionKey: VersionKey;
  source: VersionSourceKind;
  version: string;
  envKind: VersionEnvKind;
  envLabel: string;
  stageName: string;
  buildTypeLabel: string;
  at: string;
  deployedBy: string | null;
  rollback: boolean;
  replaces: { versionKey: VersionKey; version: string } | null;
  currentProd: { versionKey: VersionKey; version: string; at: string } | null;
  release: {
    id: number;
    boardId: number;
    name: string;
    version: string | null;
    state: ReleaseState;
    total: number;
    closed: number;
    percent: number;
    endsOn: string | null;
    forecast: ReleaseForecast | null;
  } | null;
  timeline: VersionTimeline;
  recentChips: VersionOtherItem[];
  changes: {
    added: VersionChangeItem[];
    fixed: VersionChangeItem[];
    total: number;
    waitingCheck: number;
    sourceNote: string;
  };
  ratings: {
    summary: VersionRatingsSummary;
    myRating: VersionRatingItem | null;
    items: VersionRatingItem[];
  };
  comments: VersionCommentItem[];
  meta: {
    productName: string;
    version: string;
    buildType: string;
    deployedAt: string;
    releaseLabel: string | null;
    tasksCount: number;
    mrCount: number;
    branch: string | null;
    sha: string | null;
    commitUrl: string | null;
    repoName: string | null;
  };
  next: {
    releaseBoardId: number;
    releaseName: string;
    releaseVersion: string | null;
    openTasks: number;
    totalTasks: number;
    waitingReview: number;
    endsOn: string | null;
    forecast: ReleaseForecast | null;
  } | null;
  others: VersionOtherItem[];
  subscribed: boolean;
  projects: Array<{ id: number; title: string }>;
}

export interface RateVersionInput {
  rating: VersionRatingValue;
  comment?: string | null;
  projectId?: number | null;
}

export interface RateVersionResult {
  summary: VersionRatingsSummary;
  myRating: VersionRatingItem;
  createdTask: { id: number; key: string; title: string } | null;
}

const ROOT = '/api/dev/product-versions';

export const devProductVersionsApi = {
  overview: (projectId: number | null) =>
    req<ProductVersionsOverview>(`${ROOT}${projectId === null ? '' : `?projectId=${projectId}`}`),
  page: (productId: number, versionKey: string) =>
    req<{ version: VersionPageData }>(`${ROOT}/${productId}/${encodeURIComponent(versionKey)}`),
  rate: (productId: number, versionKey: string, input: RateVersionInput) =>
    req<RateVersionResult>(`${ROOT}/${productId}/${encodeURIComponent(versionKey)}/rating`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  addComment: (productId: number, versionKey: string, body: string) =>
    req<{ comment: VersionCommentItem }>(`${ROOT}/${productId}/${encodeURIComponent(versionKey)}/comments`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),
  setSubscriptions: (productIds: readonly number[], subscribed: boolean) =>
    req<{ subscribedProductIds: number[] }>(`${ROOT}/subscriptions`, {
      method: 'PUT',
      body: JSON.stringify({ productIds: [...productIds], subscribed }),
    }),
};
