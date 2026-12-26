import { phoneKey, type CommunicationCallDetails, type CommunicationChannel,
  type CommunicationProcessingState, type CommunicationQueueEntry } from '@avateam/shared';

import { recordingStateOf } from './call-recording-rules.js';

type Json = Record<string, unknown>;
export const objectOf = (value: unknown): Json => value != null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
export const textOf = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
export const idOf = (value: unknown): number | null => {
  const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null;
};
export const isoOf = (value: unknown): string | null => {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
export const PROCESSING_STATES = ['needs_reply', 'in_progress', 'handled'] as const;
export function isProcessingState(value: unknown): value is CommunicationProcessingState {
  return PROCESSING_STATES.includes(value as CommunicationProcessingState);
}

/** A chat id is deliberately absent from the messenger message key. */
export function canonicalCommunicationKeySql(a = 'a', m = 'm'): string {
  return `CASE WHEN ${a}.channel='email' THEN COALESCE(
    'mail:'||NULLIF(regexp_replace(${m}.message_id,'#dup[0-9]+$',''),''),'mail#'||${m}.id::text,
    'mail:'||NULLIF(${a}.external_id,''),'action:'||${a}.id::text)
    WHEN ${a}.channel='phone' AND NULLIF(${a}.payload->'call'->>'sessionId','') IS NOT NULL THEN
      'phone:'||COALESCE(${a}.payload->'call'->>'provider','')||':'||COALESCE(${a}.payload->'call'->>'domain','')||':'||(${a}.payload->'call'->>'sessionId')
    ELSE 'action:'||${a}.id::text END`;
}

export interface CommunicationFact {
  actionId: number; recordId: number; accountId?: number;
  channel: CommunicationChannel; direction: 'in' | 'out'; externalId: string | null;
  occurredAt: string; payload: Json; authorId?: number | null; authorName?: string | null;
  mail?: { sentAt: string | null; folder: string; sendError: string | null; imapAccountId?: number | null;
    fromEmail?: string | null; toAddrs?: Array<{ email?: string; address?: string }> } | null;
}
export interface ConversationIdentity {
  channel: CommunicationChannel; recipient: string; botId: number | null; via: string | null;
}

/** Chat id identifies a conversation, not a message. Email addresses are compared exactly. */
export function conversationOf(action: CommunicationFact): ConversationIdentity {
  const from = objectOf(action.payload.from);
  const call = objectOf(action.payload.call);
  const via = textOf(String(action.payload.via ?? action.mail?.imapAccountId ?? ''));
  let recipient = textOf(action.externalId);
  if (action.channel === 'email') {
    recipient = action.direction === 'in'
      ? textOf(from.email) ?? textOf(action.mail?.fromEmail)
      : recipient ?? textOf(action.mail?.toAddrs?.[0]?.email) ?? textOf(action.mail?.toAddrs?.[0]?.address);
    recipient = recipient?.toLowerCase() ?? null;
  } else if (action.channel === 'phone') {
    const raw = textOf(from.phone) ?? textOf(action.direction === 'in' ? call.fromNumber : call.requestNumber);
    recipient = raw ? phoneKey(raw) || null : null;
  }
  // Missing recipient must not join unrelated legacy communications into one thread.
  return { channel: action.channel, recipient: recipient ?? `action:${action.actionId}`,
    botId: idOf(action.payload.botId), via };
}

export function sameConversation(a: CommunicationFact, b: CommunicationFact): boolean {
  if (a.recordId !== b.recordId || (a.accountId != null && b.accountId != null && a.accountId !== b.accountId)) return false;
  const left = conversationOf(a); const right = conversationOf(b);
  if (left.channel !== right.channel || left.botId !== right.botId || left.via !== right.via) return false;
  if (left.recipient === right.recipient) return true;
  return a.channel === 'email' && b.direction === 'out'
    && (b.mail?.toAddrs ?? []).some((to) => (to.email ?? to.address ?? '').trim().toLowerCase() === left.recipient);
}

export function deliveryOf(action: CommunicationFact): 'sent' | 'queued' | 'failed' | 'unknown' {
  if (action.payload.sent === false) return 'failed';
  if (action.channel === 'email') {
    if (!action.mail) return 'unknown';
    if (action.mail.sentAt) return 'sent';
    return action.mail.folder === 'outbox' && !action.mail.sendError ? 'queued' : 'failed';
  }
  if (action.channel === 'phone') {
    const call = normalizeCall(action.payload.call);
    return call?.outcome === 'answered' && call.answerEvidence === 'operator' ? 'sent' : 'unknown';
  }
  // Human messenger replies are persisted only after successful transport delivery.
  return action.payload.by === 'user' || action.payload.sent === true ? 'sent' : 'unknown';
}

export function responseFor(source: CommunicationFact, candidates: readonly CommunicationFact[]): CommunicationQueueEntry['response'] {
  const replies = candidates.filter((a) => a.direction === 'out' && a.actionId !== source.actionId
    && sameConversation(source, a) && new Date(a.occurredAt).getTime() >= new Date(source.occurredAt).getTime())
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.actionId - b.actionId);
  const delivered = replies.find((a) => deliveryOf(a) === 'sent');
  const ownCall = source.channel === 'phone' ? normalizeCall(source.payload.call) : null;
  if (delivered || (ownCall?.outcome === 'answered' && ownCall.answerEvidence === 'operator')) {
    const action = delivered ?? source;
    const employee = delivered ? null : ownCall?.answeredBy;
    return { status: 'answered', answeredAt: delivered?.mail?.sentAt ?? action.occurredAt,
      answeredBy: action.authorId ? { id: action.authorId, name: action.authorName ?? `Сотрудник #${action.authorId}` }
        : employee?.employeeId ? { id: employee.employeeId, name: employee.employeeName ?? employee.displayName ?? `Сотрудник #${employee.employeeId}` } : null,
      answerActionId: action.actionId };
  }
  const last = replies.at(-1);
  const delivery = last ? deliveryOf(last) : null;
  return { status: delivery === 'queued' || delivery === 'failed' ? delivery
    : ownCall && (ownCall.outcome === 'unknown' || (ownCall.outcome === 'answered' && ownCall.answerEvidence !== 'operator'))
      ? 'unknown' : 'unanswered', answeredAt: null, answeredBy: null, answerActionId: null };
}

/** Only a marker covering this exact conversation and cutoff can resolve the item. */
export function processingFor(source: CommunicationFact, response: CommunicationQueueEntry['response'], markers: readonly {
  throughActionId: number; conversation: ConversationIdentity; state: CommunicationProcessingState; occurredAt: string;
}[]): CommunicationProcessingState {
  const identity = conversationOf(source);
  const applicable = markers.filter((m) => m.throughActionId >= source.actionId
    && m.conversation.channel === identity.channel && m.conversation.recipient === identity.recipient
    && m.conversation.botId === identity.botId && m.conversation.via === identity.via)
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))[0];
  // Исходящий звонок ответа не требует: клиент ничего не спрашивал (GitLab #297).
  const outboundCall = source.channel === 'phone' && source.direction === 'out';
  return applicable?.state ?? (response.status === 'answered' || outboundCall ? 'handled' : 'needs_reply');
}

/** Missing legacy evidence remains unknown; no PIN is interpreted as an IVR digit. */
export function normalizeCall(value: unknown): CommunicationCallDetails | null {
  const c = objectOf(value); if (!textOf(c.sessionId)) return null;
  const allowed = ['answered', 'missed', 'not_answered', 'unknown'];
  const person = objectOf(c.answeredBy);
  const hasPerson = Object.keys(person).length > 0;
  return {
    sessionId: String(c.sessionId), outcome: allowed.includes(String(c.outcome)) ? c.outcome as CommunicationCallDetails['outcome'] : 'unknown',
    outcomeSource: c.outcomeSource === 'events' || c.outcomeSource === 'call_info' ? c.outcomeSource : 'unknown',
    answerEvidence: c.answerEvidence === 'operator' || c.answerEvidence === 'pbx' || c.answerEvidence === 'unknown'
      ? c.answerEvidence : 'unknown',
    voicemail: typeof c.voicemail === 'boolean' ? c.voicemail : null,
    durationSeconds: typeof c.durationSeconds === 'number' && Number.isFinite(c.durationSeconds) && c.durationSeconds >= 0 ? c.durationSeconds : null,
    requestedNumber: textOf(c.requestedNumber) ?? textOf(c.requestNumber),
    answeredBy: hasPerson ? { extension: textOf(person.extension), sipUri: textOf(person.sipUri), displayName: textOf(person.displayName),
      employeeId: idOf(person.employeeId), employeeName: textOf(person.employeeName) } : null,
    ivrSelection: c.ivrSelectionAvailable === true ? textOf(c.ivrSelection) : null,
    ivrSelectionAvailable: c.ivrSelectionAvailable === true,
    historyComplete: c.historyComplete === true,
    route: Array.isArray(c.route) ? c.route.filter((r) => r && typeof r === 'object').map((raw) => {
      const r = objectOf(raw); return { state: textOf(r.state) ?? 'unknown', occurredAt: isoOf(r.occurredAt) ?? '',
        from: textOf(r.from), target: textOf(r.target), fromExtension: textOf(r.fromExtension), targetExtension: textOf(r.targetExtension),
        fromName: textOf(r.fromName), targetName: textOf(r.targetName) };
    }) : [],
    providerLog: Array.isArray(c.providerLog) ? c.providerLog.slice(0,1000).map(objectOf)
      .filter((step) => typeof step.elapsedSeconds === 'number' && Number.isFinite(step.elapsedSeconds)
        && step.elapsedSeconds >= 0 && typeof step.code === 'string' && /^[a-z_\d-]{1,32}$/i.test(step.code) && typeof step.value === 'string')
      .map((step) => ({ elapsedSeconds: step.elapsedSeconds as number, code: step.code as string, value: (step.value as string).slice(0,2048) })) : [],
    providerLogTruncated: c.providerLogTruncated === true || (Array.isArray(c.providerLog) && c.providerLog.length > 1000),
    providerCheckedAt: isoOf(c.providerCheckedAt), startedAt: isoOf(c.startedAt),
    answeredAt: isoOf(c.answeredAt), endedAt: isoOf(c.endedAt), recordingAvailable: c.recordingAvailable === true,
    recording: recordingStateOf(c.recordingAvailable === true, objectOf(c.recording).status),
    initiatedBy: idOf(objectOf(c.initiatedBy).id) ? { id: Number(objectOf(c.initiatedBy).id), name: textOf(objectOf(c.initiatedBy).name) ?? `Сотрудник #${objectOf(c.initiatedBy).id}` } : null,
    ...(c.enrichmentStatus === 'available' || c.enrichmentStatus === 'not_configured' || c.enrichmentStatus === 'unavailable'
      ? { enrichmentStatus: c.enrichmentStatus } : {}), enrichmentMessage: textOf(c.enrichmentMessage),
  };
}
