// Звонок в ленте контакта и записи: состояние записи разговора и кто начал звонок.
// Один разбор для обеих лент (contacts.ts и crm/communication-links.ts).
import { idOf, objectOf, textOf } from './communication-response.js';
import { recordingStateOf, type RecordingState } from './call-recording-rules.js';

/** Колонки к запросу действий; алиас record_actions — a. */
export const CALL_FEED_COLUMNS = `(a.payload->'call'->>'recordingAvailable') AS "callRecordingAvailable",
  a.payload->'call'->'recording'->>'status' AS "callRecordingStatus", a.payload->'call'->'initiatedBy' AS "callInitiatedBy"`;

export interface CallFeedFields { recording?: RecordingState; userId?: number; userName?: string }

/** Запись разговора — внутренний материал: клиенту личного кабинета её состояние не отдаётся. */
export function callFeedFields(row: Record<string, unknown>, isStaff: boolean): CallFeedFields {
  if (row.type !== 'call') return {};
  const starter = objectOf(row.callInitiatedBy); const starterId = row.userId == null ? idOf(starter.id) : null;
  const recording: RecordingState = row.callRecordingStatus === 'expired'
    ? 'expired'
    : recordingStateOf(row.callRecordingAvailable === 'true', row.callRecordingStatus);
  return {
    ...(isStaff ? { recording } : {}),
    ...(starterId ? { userId: starterId, userName: textOf(starter.name) ?? `Сотрудник #${starterId}` } : {}),
  };
}
