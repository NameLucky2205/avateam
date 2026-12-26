import { req } from '../http';

export type KbSpace = 'wiki' | 'helpdesk';
export type KbSearchSpace = KbSpace | 'all';
export type KbLinkKind = 'wiki_link' | 'mention' | 'manual';
export type KbTicketEventAction = 'open' | 'insert_link' | 'insert_quote';
export type KbSearchMissSource = 'kb' | 'ticket_drawer' | 'ticket_suggest' | 'ai' | 'mcp';

export interface KbSpaceInfo {
  key: KbSpace;
  label: string;
  canRead: boolean;
  canManage: boolean;
}

export interface TicketKbSuggestion {
  id: number;
  title: string;
  space: 'helpdesk';
  matchedIn: 'title' | 'text';
  snippet: string | null;
  rank: number;
}

export interface TicketKbSuggestionsResult {
  ticketId: number;
  query: string;
  items: TicketKbSuggestion[];
}

export interface KbArticleRequestItem {
  id: number;
  ticketId: number | null;
  userId: number | null;
  userName: string | null;
  space: KbSpace;
  topic: string;
  details: string;
  status: 'open' | 'done' | 'dismissed';
  resolvedPageId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface KbUsageStatsResult {
  days: number;
  topArticles: Array<{
    pageId: number;
    title: string;
    space: KbSpace;
    opens: number;
    insertLinks: number;
    insertQuotes: number;
    totalEvents: number;
  }>;
  topSearchMisses: Array<{
    query: string;
    space: KbSearchSpace;
    count: number;
    lastSeenAt: string;
  }>;
  openRequestsCount: number;
  recentRequests: KbArticleRequestItem[];
}

export interface WikiSearchHit {
  id: number;
  title: string;
  kind: 'page' | 'folder';
  space: KbSpace;
  matchedIn: 'title' | 'text';
  snippet?: string | null;
  freshnessStatus?: 'unverified' | 'verified' | 'review_due' | 'stale';
  projectId?: number | null;
}

export interface WikiBacklink {
  pageId: number;
  title: string;
  kind: 'page' | 'folder';
  space: KbSpace;
  linkKind: KbLinkKind;
  updatedAt: string;
}

export interface ProjectDocumentInput {
  projectId: number;
  taskId?: number;
  title: string;
  template: 'spec' | 'decision' | 'retro';
}

export interface ProjectWikiReleaseItem {
  boardId: number;
  releaseId: number;
  productId: number;
  productName: string;
  name: string;
  version: string | null;
  state: 'draft' | 'planned' | 'active' | 'released' | 'archived';
  endsOn: string | null;
  closed: number;
  total: number;
  percent: number;
  pageId: number | null;
}

export interface WikiReleaseGroup {
  epicId: number | null;
  title: string;
  subtitle: string;
  closed: number;
  total: number;
  percent: number;
}

export interface WikiReleaseRelatedLink {
  kind: 'release' | 'version' | 'wiki' | 'record';
  title: string;
  subtitle: string;
  boardId?: number;
  productId?: number;
  versionKey?: string;
  pageId?: number;
  recordId?: number;
}

export interface WikiReleasePageData {
  boardId: number;
  releaseId: number;
  productId: number;
  productName: string;
  title: string;
  version: string | null;
  state: 'draft' | 'planned' | 'active' | 'released' | 'archived';
  pageId: number | null;
  canEdit?: boolean;
  updatedAt: string;
  updatedByName: string | null;
  kpi: {
    percent: number;
    closed: number;
    total: number;
    pointsDone: number;
    pointsTotal: number;
    endsOn: string | null;
    forecastDate: string | null;
    testVersion: string | null;
    testVersionAt: string | null;
    testVersionKey: string | null;
  };
  goal: string;
  groups: WikiReleaseGroup[];
  technicalChanges: string;
  incidents: string;
  related: WikiReleaseRelatedLink[];
}

export const kbApi = {
  spaces: () => req<{ spaces: KbSpaceInfo[] }>('/api/knowledge/spaces'),
  ticketSuggestions: (ticketId: number, limit?: number) => {
    const q = limit ? `?limit=${encodeURIComponent(String(limit))}` : '';
    return req<TicketKbSuggestionsResult>(`/api/helpdesk/tickets/${ticketId}/kb-suggestions${q}`);
  },
  logTicketEvent: (input: { ticketId: number; pageId: number; action: KbTicketEventAction }) =>
    req<{ id: number; ticketId: number; pageId: number; action: KbTicketEventAction; createdAt: string }>(
      '/api/kb/ticket-events',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  logSearchMiss: (input: { query: string; space?: KbSearchSpace; source?: KbSearchMissSource; ticketId?: number | null }) =>
    req<{ id: number; query: string; space: KbSearchSpace; source: KbSearchMissSource; ticketId: number | null; createdAt: string }>(
      '/api/kb/search-misses',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  createArticleRequest: (input: { topic: string; details?: string; ticketId?: number | null; space?: KbSpace }) =>
    req<KbArticleRequestItem>('/api/kb/article-requests', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  articleRequests: (params?: { status?: 'open' | 'done' | 'dismissed' | 'all'; space?: KbSearchSpace; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params?.status) sp.set('status', params.status);
    if (params?.space) sp.set('space', params.space);
    if (params?.limit) sp.set('limit', String(params.limit));
    const q = sp.toString();
    return req<{ items: KbArticleRequestItem[] }>(`/api/kb/article-requests${q ? `?${q}` : ''}`);
  },
  usageStats: (params?: { days?: number; space?: KbSearchSpace; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params?.days) sp.set('days', String(params.days));
    if (params?.space) sp.set('space', params.space);
    if (params?.limit) sp.set('limit', String(params.limit));
    const q = sp.toString();
    return req<KbUsageStatsResult>(`/api/kb/usage-stats${q ? `?${q}` : ''}`);
  },
  projectReleases: (projectId: number) =>
    req<{ projectId: number; projectName: string; items: ProjectWikiReleaseItem[] }>(
      `/api/dev/wiki/project-releases?projectId=${projectId}`,
    ),
  releasePage: (boardId: number) =>
    req<WikiReleasePageData>(`/api/dev/wiki/release-page/${boardId}`),
  ensureReleasePage: (boardId: number) =>
    req<{ pageId: number; created: boolean }>(`/api/dev/wiki/release-page/${boardId}/ensure`, {
      method: 'POST',
    }),
  projectDocumentAccess: (projectId: number) =>
    req<{ canCreateDocument: boolean }>(`/api/dev/wiki/project-documents/${projectId}/permissions`),
  createProjectDocument: (input: ProjectDocumentInput) =>
    req<{ id: number; title: string }>('/api/dev/wiki/project-documents', {
      method: 'POST', body: JSON.stringify(input),
    }),
  searchWiki: (query: string, space: KbSearchSpace = 'wiki', projectId?: number | null) =>
    req<WikiSearchHit[]>(
      `/api/dev/wiki/search?q=${encodeURIComponent(query)}&space=${encodeURIComponent(space)}${projectId != null ? `&projectId=${projectId}` : ''}`,
    ),
  pageBacklinks: (pageId: number) =>
    req<WikiBacklink[]>(`/api/dev/wiki/${pageId}/backlinks`),
  recordWikiMentions: (recordId: number) =>
    req<WikiBacklink[]>(`/api/records/${recordId}/wiki-mentions`),
  addRecordWikiMention: (recordId: number, pageId: number) =>
    req<WikiBacklink>(`/api/records/${recordId}/wiki-mentions`, {
      method: 'POST',
      body: JSON.stringify({ pageId }),
    }),
  removeRecordWikiMention: (recordId: number, pageId: number) =>
    req<{ ok: true }>(`/api/records/${recordId}/wiki-mentions/${pageId}`, {
      method: 'DELETE',
    }),
};
