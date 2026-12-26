// Клиент API повестки, решений и поручений совещаний (GitLab #436).
import { req } from '../http';
import type { DevDecisionItem } from './dev-decisions';

export type MeetingAgendaDomain = 'project' | 'sales' | 'support';
export type MeetingOutcomeKind = 'action_item' | 'decision';

export interface MeetingAgendaItem {
  id: number;
  meetingRecordId: number;
  meetingTitle?: string;
  meetingStartAt?: string | null;
  domain: MeetingAgendaDomain;
  projectId: number | null;
  projectName: string | null;
  title: string;
  notes: string;
  position: number;
  createdAt: string;
}

export interface MeetingOutcomeLinkedRecord {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  closed: boolean;
}

export interface MeetingOutcomeLinkedDecision {
  id: number;
  projectId: number;
  number: number;
  title: string;
  status: string;
}

export interface MeetingOutcomeItem {
  id: number;
  meetingRecordId: number;
  meetingTitle?: string;
  meetingStartAt?: string | null;
  agendaItemId: number | null;
  domain: MeetingAgendaDomain;
  kind: MeetingOutcomeKind;
  projectId: number | null;
  projectName: string | null;
  title: string;
  assigneeId: number | null;
  assigneeName: string | null;
  dueAt: string | null;
  createdRecordId: number | null;
  createdRecord: MeetingOutcomeLinkedRecord | null;
  createdDecisionId: number | null;
  createdDecision: MeetingOutcomeLinkedDecision | null;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
}

export interface MeetingOutcomesBundle {
  meetingRecordId: number;
  agendaItems: MeetingAgendaItem[];
  groupedAgenda: Record<MeetingAgendaDomain, MeetingAgendaItem[]>;
  outcomes: MeetingOutcomeItem[];
  canManage: boolean;
  canPromoteTask: boolean;
  canPromoteDecision: boolean;
}

export interface ProjectMeetingItemsResult {
  projectId: number;
  agendaItems: MeetingAgendaItem[];
  actionItems: MeetingOutcomeItem[];
  decisions: MeetingOutcomeItem[];
  canPromoteTask: boolean;
  canPromoteDecision: boolean;
}

export interface CreateAgendaPayload {
  domain?: MeetingAgendaDomain;
  projectId?: number | null;
  title: string;
  notes?: string;
  position?: number;
}

export interface UpdateAgendaPayload {
  domain?: MeetingAgendaDomain;
  projectId?: number | null;
  title?: string;
  notes?: string;
  position?: number;
}

export interface CreateOutcomePayload {
  agendaItemId?: number | null;
  kind: MeetingOutcomeKind;
  projectId?: number | null;
  title: string;
  assigneeId?: number | null;
  dueAt?: string | null;
}

export interface UpdateOutcomePayload {
  agendaItemId?: number | null;
  kind?: MeetingOutcomeKind;
  projectId?: number | null;
  title?: string;
  assigneeId?: number | null;
  dueAt?: string | null;
}

export const meetingOutcomesApi = {
  list: (meetingId: number) =>
    req<MeetingOutcomesBundle>(`/api/meetings/${meetingId}/outcomes`),
  createAgenda: (meetingId: number, body: CreateAgendaPayload) =>
    req<MeetingAgendaItem>(`/api/meetings/${meetingId}/agenda`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateAgenda: (itemId: number, patch: UpdateAgendaPayload) =>
    req<MeetingAgendaItem>(`/api/meetings/agenda/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteAgenda: (itemId: number) =>
    req<{ ok: true }>(`/api/meetings/agenda/${itemId}`, { method: 'DELETE' }),
  createOutcome: (meetingId: number, body: CreateOutcomePayload) =>
    req<MeetingOutcomeItem>(`/api/meetings/${meetingId}/outcomes`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateOutcome: (outcomeId: number, patch: UpdateOutcomePayload) =>
    req<MeetingOutcomeItem>(`/api/meetings/outcomes/${outcomeId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteOutcome: (outcomeId: number) =>
    req<{ ok: true }>(`/api/meetings/outcomes/${outcomeId}`, { method: 'DELETE' }),
  promoteToTask: (outcomeId: number) =>
    req<{ outcome: MeetingOutcomeItem; taskId: number; alreadyCreated: boolean }>(
      `/api/meetings/outcomes/${outcomeId}/promote-task`,
      { method: 'POST' },
    ),
  promoteToDecision: (outcomeId: number) =>
    req<{ outcome: MeetingOutcomeItem; decisionId: number; decision: DevDecisionItem | null; alreadyCreated: boolean }>(
      `/api/meetings/outcomes/${outcomeId}/promote-decision`,
      { method: 'POST' },
    ),
  projectItems: (projectId: number) =>
    req<ProjectMeetingItemsResult>(`/api/dev/projects/${projectId}/meeting-items`),
};
