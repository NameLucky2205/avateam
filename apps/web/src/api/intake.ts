import type { RejectReasonKey } from '@avateam/shared';
import { req } from '../http';

export type IntakeTab = 'open' | 'snoozed' | 'rejected';
/** Кто завёл задачу: человек, агент или интеграция GitLab (автор в ERP не найден). */
export type IntakeAuthorKind = 'person' | 'agent' | 'integration';
export type IntakeResolution = 'done' | 'wont_do' | 'duplicate' | 'cannot_reproduce';
export type IntakeState = 'open' | 'snoozed' | 'accepted' | 'rejected' | 'duplicate';

export interface IntakeAssignee {
  id: number;
  name: string;
  role: string;
}

export interface IntakeDuplicateHint {
  id: number;
  title: string;
  statusKey: string | null;
  projectId: number | null;
  projectName: string | null;
  similarityPct: number;
}

export interface IntakeItem {
  id: number;
  title: string;
  statusKey: string | null;
  projectId: number | null;
  projectName: string | null;
  priority: number | null;
  severity: string | null;
  area: string | null;
  module: string | null;
  assignees: IntakeAssignee[];
  gitIssueUrl: string | null;
  gitRepoPath: string | null;
  gitIssueIid: number | null;
  intakeState: IntakeState;
  snoozedUntil: string | null;
  waitAuthorReply: boolean;
  createdAt: string;
  duplicateHints: IntakeDuplicateHint[];
  authorId: number | null;
  authorName: string | null;
  authorKind: IntakeAuthorKind;
  /** Метки задачи GitLab — как пришли. */
  labels: string[];
  /** Начало описания задачи простым текстом. */
  excerpt: string | null;
  /** Только у отклонённых: причина, итог, кто и когда разобрал. */
  rejectReason: string | null;
  /** Причина из перечня; null — прежнее отклонение со свободным текстом. */
  rejectCode: string | null;
  resolution: string | null;
  triagedAt: string | null;
  triagedByName: string | null;
  /** Закрыла ли ERP задачу GitLab при отклонении; null — не записано. */
  gitlabClosed: boolean | null;
  /** Состояние задачи GitLab по последнему событию оттуда: opened или closed. */
  gitlabState: string | null;
  /** Сколько открытых обращений клиентов ждут эту задачу (GitLab #417). */
  waitingTicketCount?: number;
}

/** Сколько задач агента уже разобрано, сколько принято и из-за чего отклоняли. */
export interface IntakeAgentStat {
  triaged: number;
  accepted: number;
  rejected: number;
  /** Ключ причины → сколько раз отклонили с ней. */
  reasons: Record<string, number>;
}

/** Может ли сервер менять задачи GitLab; иначе reason говорит, почему нет. */
export interface IntakeGitlabAccess {
  available: boolean;
  reason: string | null;
}

export interface IntakeListResponse {
  tab: IntakeTab;
  items: IntakeItem[];
  /** rejectedRecent — отклонено за последние 30 дней. */
  counts: { open: number; snoozed: number; rejected: number; rejectedRecent: number };
  gitlab: IntakeGitlabAccess;
  agentStats: Record<number, IntakeAgentStat>;
}

export interface IntakeDutyConfig {
  projectId: number;
  userIds: number[];
  cursorIndex: number;
  canManage: boolean;
}

export interface AcceptIntakePayload {
  boardId?: number;
  columnId?: number;
  priority?: 1 | 2 | 3;
  severity?: string;
  area?: string;
  module?: string;
  assigneeId?: number;
  reason?: string;
}

export interface SnoozeIntakePayload {
  snoozedUntil?: string | null;
  waitAuthorReply?: boolean;
  reason?: string;
}

export interface RejectIntakePayload {
  reasonKey: RejectReasonKey;
  /** Пояснение по желанию. */
  note?: string;
  /** Закрыть связанную задачу GitLab с той же причиной. */
  closeGitlab: boolean;
  /** Прислать автору уведомление с причиной. */
  notifyAuthor: boolean;
}

export interface RejectIntakeResponse {
  ok: true;
  recordId: number;
  state: 'rejected';
  resolution: IntakeResolution;
  reasonKey: RejectReasonKey;
  reason: string;
  statusTo: string | null;
  authorNotified: boolean;
  gitlabSync: { synced: boolean; note: string };
}

export interface RestoreIntakeResponse {
  ok: true;
  recordId: number;
  state: 'open';
  statusTo: string | null;
  authorNotified: boolean;
  /** null — GitLab не трогали: при отклонении ERP его не закрывала. */
  gitlabSync: { synced: boolean; note: string } | null;
}

export interface MergeDuplicateResponse {
  ok: true;
  recordId: number;
  targetRecordId: number;
  state: 'duplicate';
  resolution: 'duplicate';
  transferredAttachments: number;
  transferredWatchers: number;
  transferredLinks: number;
  sourceGitIssueUrl: string | null;
  statusTo: string | null;
}

export const intakeApi = {
  list(opts: { tab?: IntakeTab; projectId?: number | null; projectIds?: ReadonlySet<number> | null; limit?: number; hasWaitingTickets?: boolean } = {}): Promise<IntakeListResponse> {
    const q = new URLSearchParams();
    if (opts.tab) q.set('tab', opts.tab);
    if (opts.projectId != null && opts.projectId > 0) q.set('projectId', String(opts.projectId));
    // Пустой продукт — «0»: сервер вернёт пустой список, а не задачи всех проектов.
    if (opts.projectIds) q.set('projectIds', [...opts.projectIds].sort((a, b) => a - b).join(',') || '0');
    if (opts.limit != null && opts.limit > 0) q.set('limit', String(opts.limit));
    if (opts.hasWaitingTickets) q.set('hasWaitingTickets', '1');
    const qs = q.toString();
    return req<IntakeListResponse>(`/api/dev/intake${qs ? `?${qs}` : ''}`);
  },
  duplicates(id: number): Promise<{ recordId: number; candidates: IntakeDuplicateHint[] }> {
    return req<{ recordId: number; candidates: IntakeDuplicateHint[] }>(`/api/dev/intake/${id}/duplicates`);
  },
  accept(id: number, body: AcceptIntakePayload): Promise<{ ok: true; recordId: number; state: 'accepted' }> {
    return req<{ ok: true; recordId: number; state: 'accepted' }>(`/api/dev/intake/${id}/accept`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  snooze(id: number, body: SnoozeIntakePayload): Promise<{ ok: true; recordId: number; state: 'snoozed' }> {
    return req<{ ok: true; recordId: number; state: 'snoozed' }>(`/api/dev/intake/${id}/snooze`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  reject(id: number, body: RejectIntakePayload): Promise<RejectIntakeResponse> {
    return req<RejectIntakeResponse>(`/api/dev/intake/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  /** Какие из задач человек вправе отклонить. */
  rejectCheck(ids: readonly number[]): Promise<{ allowedIds: number[] }> {
    return req<{ allowedIds: number[] }>(`/api/dev/intake/reject-check?ids=${ids.join(',')}`);
  },
  restore(id: number): Promise<RestoreIntakeResponse> {
    return req<RestoreIntakeResponse>(`/api/dev/intake/${id}/restore`, { method: 'POST' });
  },
  mergeDuplicate(id: number, targetRecordId: number, reason?: string): Promise<MergeDuplicateResponse> {
    return req<MergeDuplicateResponse>(`/api/dev/intake/${id}/merge-duplicate`, {
      method: 'POST',
      body: JSON.stringify({ targetRecordId, ...(reason ? { reason } : {}) }),
    });
  },
  getDuty(projectId = 0): Promise<IntakeDutyConfig> {
    const qs = projectId > 0 ? `?projectId=${projectId}` : '';
    return req<IntakeDutyConfig>(`/api/dev/intake/duty${qs}`);
  },
  saveDuty(userIds: number[], projectId = 0): Promise<IntakeDutyConfig> {
    return req<IntakeDutyConfig>('/api/dev/intake/duty', {
      method: 'PUT',
      body: JSON.stringify({ projectId, userIds }),
    });
  },
};
