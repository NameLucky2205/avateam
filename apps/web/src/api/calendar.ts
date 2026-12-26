import { req, reqText } from '../http';
import { taskScopeQuery } from '../tasks/task-view-scope';
import type { OverviewScope } from './reports';

// --- календарь (мои задачи + встречи + внешние календари) ---
export type CalendarProvider = 'google' | 'yandex' | 'caldav' | 'ics' | 'outlook';
export interface CalendarAccount {
  id: number;
  provider: CalendarProvider;
  name: string;
  color: string;
  active: boolean;
  /** Когда подключение в последний раз опрашивалось успешно. */
  lastSyncAt: string | null;
  /** Причина последнего отказа; null — синхронизация в порядке. */
  lastError: string | null;
  /**
   * Может ли подключение ходить за событиями. false — заведено, но кредов нет
   * (Google без токенов): «Синхронизирован» для такого писать нельзя.
   */
  configured?: boolean;
}
export interface CalendarEvent {
  crmRecordId?: number | null;
  canEdit?: boolean;
  readOnlyFields?: Array<'location' | 'allDay'>;
  id: string;                    // уникальный: 'task:N' | 'meeting:N' | 'ext:N'
  source: 'task' | 'meeting' | 'external';
  title: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  color: string | null;
  recordId: number | null;            // для source='task' — id записи (для открытия)
  calendarAccountId: number | null;   // для source='external' — какой внешний календарь
}
export interface CalendarExternalSyncAccount {
  accountId: number;
  provider: string;
  color: string;
  status: 'fresh' | 'pending' | 'stale' | 'error' | 'unconfigured';
  refreshing: boolean;
  lastSuccessAt: string | null;
  error: string | null;
  retryAt: string | null;
}
export interface CalendarExternalSync {
  accounts: CalendarExternalSyncAccount[];
  pollAfterMs: number | null;
}
export interface CalendarEventsSnapshot {
  events: CalendarEvent[];
  externalSync: CalendarExternalSync;
}
export interface CalendarInviteCandidate { id: number; name: string; email: string }
export interface CalendarInviteResult {
  sent: string[];
  failed: { email: string; error: string }[];
}
export interface CalendarEventInput {
  recordId?: number | null;
  participantIds?: number[];
  agenda?: string | null;
  reminderMinutes?: number | null;
  contacts?: Array<{ id: number; response: 'pending' | 'accepted' | 'declined' | 'tentative' }>;
  outcome?: { dealId: number; text: string; nextContactDate?: string; version?: string | null; operationId?: string };
  title: string;
  startAt: string;
  endAt?: string | null;
  allDay?: boolean;
  location?: string | null;
}
export interface MeetingRepeat {
  frequency: 'daily' | 'weekly' | 'monthly';
  /** Общее число отдельных встреч, включая первую. */
  count: number;
}
export interface CalendarInvitationDraft {
  title: string;
  startAt: string | null;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  joinUrl: string | null;
  platformName: string | null;
  fromIcs: boolean;
  sourceTimeZone?: string | null;
}
export interface CalendarSuggestion extends CalendarInvitationDraft {
  id: string;
  source: 'mail' | 'record' | 'comment';
  sourceId: number;
  sourceTitle: string;
  recordId: number | null;
  preview: string;
  details?: string;
  detailsTruncated?: boolean;
}
export interface CalendarSuggestionsResult {
  items: CalendarSuggestion[];
  truncated: boolean;
}
export interface CalendarTimePreferences {
  timeZone: string;
  personalTimeZone: string | null;
  organizationTimeZone: string;
}
export interface CalendarAccountInput {
  provider: CalendarProvider;
  name: string;
  color?: string;
  url?: string;          // для caldav/ics/yandex
  email?: string;        // для google/yandex
  username?: string;     // CalDAV/ICS Basic-логин
  password?: string;     // CalDAV/ICS Basic-пароль
}

export const calendarApi = {
  preferences: () => req<CalendarTimePreferences>('/api/calendar/preferences'),
  savePreferences: (personalTimeZone: string | null) =>
    req<CalendarTimePreferences>('/api/calendar/preferences', {
      method: 'PATCH', body: JSON.stringify({ personalTimeZone }),
    }),
  suggestions: (teamId?: number | null) =>
    req<CalendarSuggestionsResult>(`/api/calendar/suggestions${teamId != null ? `?team=${teamId}` : ''}`),
  suggestion: (id: string) =>
    req<CalendarSuggestion>(`/api/calendar/suggestions/${encodeURIComponent(id)}`),
  parseInvitation: (text: string, timeZone?: string) =>
    req<CalendarInvitationDraft>('/api/calendar/invitations/parse', {
      method: 'POST', body: JSON.stringify({ text, timeZone }),
    }),
  acceptSuggestion: (id: string, body: CalendarEventInput) =>
    req<CalendarEvent>(`/api/calendar/suggestions/${encodeURIComponent(id)}/accept`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  dismissSuggestion: (id: string) =>
    req<{ ok: true }>(`/api/calendar/suggestions/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST', body: JSON.stringify({}),
    }),
  events: (from: string, to: string, scope: OverviewScope = 'mine', teamId?: number | null) =>
    req<CalendarEvent[]>(`/api/calendar/events?from=${from}&to=${to}&scope=${scope}&${taskScopeQuery()}${teamId != null ? `&team=${teamId}` : ''}`),
  snapshotEvents: (from: string, to: string, scope: OverviewScope = 'mine', teamId?: number | null, signal?: AbortSignal) =>
    req<CalendarEventsSnapshot>(`/api/calendar/events/snapshot?from=${from}&to=${to}&scope=${scope}&${taskScopeQuery()}${teamId != null ? `&team=${teamId}` : ''}`, { signal }),
  accounts: () => req<CalendarAccount[]>('/api/calendar/accounts'),
  connectAccount: (body: CalendarAccountInput) =>
    req<CalendarAccount>('/api/calendar/accounts', { method: 'POST', body: JSON.stringify(body) }),
  // Google OAuth: статус (настроена ли интеграция на сервере) + старт (URL согласия).
  googleStatus: () => req<{ configured: boolean }>('/api/calendar/google/status'),
  googleAuthUrl: () => req<{ url: string }>('/api/calendar/oauth/google/start'),
  outlookStatus: () => req<{ configured: boolean }>('/api/calendar/outlook/status'),
  outlookAuthUrl: () => req<{ url: string }>('/api/calendar/oauth/outlook/start', { method: 'POST' }),
  updateAccount: (id: number, patch: { name?: string; color?: string; active?: boolean }) =>
    req<CalendarAccount>(`/api/calendar/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteAccount: (id: number) => req<{ ok: true }>(`/api/calendar/accounts/${id}`, { method: 'DELETE' }),
  createMeeting: (body: CalendarEventInput & { repeat?: MeetingRepeat }) =>
    req<CalendarEvent>('/api/calendar/events', { method: 'POST', body: JSON.stringify(body) }),
  updateMeeting: (id: number, body: CalendarEventInput) =>
    req<CalendarEvent>(`/api/calendar/events/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMeeting: (id: number) => req<{ ok: true }>(`/api/calendar/events/${id}`, { method: 'DELETE' }),
  // --- файл встречи (.ics) и приглашения сотрудникам ---
  /** Текст .ics встречи (скачивание идёт через авторизованный запрос). */
  ics: (id: number) => reqText(`/api/calendar/events/${id}/ics`),
  inviteCandidates: () => req<CalendarInviteCandidate[]>('/api/calendar/invite-candidates'),
  sendInvites: (id: number, body: { userIds?: number[]; emails?: string[]; note?: string }) =>
    req<CalendarInviteResult>(`/api/calendar/events/${id}/invite`, { method: 'POST', body: JSON.stringify(body) })
};
