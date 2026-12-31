import { createHash } from 'node:crypto';
import { phoneKey } from '@avateam/shared';
import type { PhoneCallMetadata } from './inbound.js';

export type RostelecomCallType = 'incoming' | 'outbound' | 'internal';
export type RostelecomCallState = 'new' | 'calling' | 'connected' | 'disconnected' | 'end';

/** Только проверенные поля события; исходное время сохраняем отдельно для разбора расхождений АТС. */
export interface RostelecomCallEvent {
  domain: string;
  sessionId: string;
  type: RostelecomCallType;
  state: RostelecomCallState;
  originalTimestamp: string;
  occurredAt: string;
  receivedAt: string;
  fromNumber: string;
  requestNumber: string;
  fromPin?: string;
  requestPin?: string;
  disconnectReason?: string;
  recordingAvailable: boolean;
}

/** Современный API РТК передаёт даты без зоны по Москве; явная зона всегда главнее. */
export function normalizeRostelecomTimestamp(value: string): string | null {
  const match = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)?$/i.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() + 1 !== Number(match[2]) || date.getUTCDate() !== Number(match[3])) return null;
  const iso = value.replace(' ', 'T');
  const qualified = /(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : `${iso}+03:00`;
  const timestamp = Date.parse(qualified);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

/** Повтор той же доставки не создаёт событие; другой участник с тем же временем — создаёт. */
export function rostelecomEventKey(event: RostelecomCallEvent): string {
  return createHash('sha256').update(JSON.stringify([
    event.domain, event.sessionId, event.type, event.state, event.occurredAt,
    event.fromNumber, event.requestNumber, event.fromPin ?? null, event.requestPin ?? null,
    event.disconnectReason ?? null, event.recordingAvailable,
  ])).digest('hex');
}

function sipUser(value: string): string {
  const trimmed = value.trim().replace(/^<|>$/g, '');
  return /^sips?:([^@;]+)@/i.exec(trimmed)?.[1] ?? trimmed;
}

/** Добавочный из SIP не становится внешним клиентом: у внешнего номера минимум семь цифр. */
export function rostelecomClientPhone(value: string): string | null {
  const user = sipUser(value);
  if (!/^\+?[\d\s().-]+$/.test(user)) return null;
  const key = phoneKey(user);
  return key && key.length >= 7 && key.length <= 15 ? key : null;
}

function extension(explicit: string | undefined, address: string): string | null {
  if (explicit?.trim()) return explicit.trim();
  const value = sipUser(address);
  return /^\d{1,6}$/.test(value) ? value : null;
}

const rank: Record<RostelecomCallState, number> = { new: 0, calling: 1, connected: 2, disconnected: 3, end: 4 };

export interface RostelecomSessionSummary {
  ended: boolean;
  clientPhone: string | null;
  call: PhoneCallMetadata;
}

/**
 * Сводка строится по всем полученным событиям: поздний connected уточняет уже сохранённый end.
 * Нельзя выводить пропуск из единственного end, а внутреннее плечо не меняет внешнего клиента.
 */
export function summarizeRostelecomSession(
  input: readonly RostelecomCallEvent[], knownEmployeeExtensions: ReadonlySet<string> = new Set(),
): RostelecomSessionSummary | null {
  if (!input.length) return null;
  const first = input[0]!;
  if (input.some((event) => event.domain !== first.domain || event.sessionId !== first.sessionId)) {
    throw new Error('События разных сессий Ростелекома нельзя объединить');
  }
  const events = [...new Map(input.map((event) => [rostelecomEventKey(event), event])).values()]
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || rank[a.state] - rank[b.state] || rostelecomEventKey(a).localeCompare(rostelecomEventKey(b)));
  const external = events.filter((event) => event.type !== 'internal');
  if (!external.length) return null;
  const root = external.find((event) => event.state === 'new') ?? external[0]!;
  const direction = root.type as 'incoming' | 'outbound';
  const identity = external.find((event) => event.type === direction
    && rostelecomClientPhone(direction === 'incoming' ? event.fromNumber : event.requestNumber));
  const clientPhone = identity ? rostelecomClientPhone(direction === 'incoming' ? identity.fromNumber : identity.requestNumber) : null;
  const start = external.find((event) => event.state === 'new');
  const ends = external.filter((event) => event.state === 'end');
  const end = ends[ends.length - 1];
  const connected = external.find((event) => event.state === 'connected');
  const internalConnected = events.some((event) => event.type === 'internal' && event.state === 'connected');
  const complete = Boolean(start && end);
  const outcome = connected ? 'answered' : complete && !internalConnected
    ? direction === 'incoming' ? 'missed' : 'not_answered'
    : 'unknown';
  const connectedEvents = external.filter((event) => event.state === 'connected');
  const participant = (event: RostelecomCallEvent) => ({
    pin: direction === 'incoming' ? extension(event.requestPin, event.requestNumber) : extension(event.fromPin, event.fromNumber),
    uri: direction === 'incoming' ? event.requestNumber : event.fromNumber,
  });
  const verifiedConnection = connectedEvents.find((event) => {
    const candidate = participant(event);
    return (candidate.pin != null && knownEmployeeExtensions.has(candidate.pin)) || knownEmployeeExtensions.has(candidate.uri);
  });
  // PIN может принадлежать группе или IVR: без справочника это кандидат, а не доказанный оператор.
  const answerCandidate = verifiedConnection ?? connectedEvents.find((event) => direction === 'incoming' ? event.requestPin : event.fromPin) ?? connected;
  const answeredAddress = answerCandidate ? participant(answerCandidate).uri : null;
  const answeredExtension = answerCandidate ? participant(answerCandidate).pin : null;
  const duration = start && end ? (Date.parse(end.occurredAt) - Date.parse(start.occurredAt)) / 1000 : null;
  const lastDisconnect = [...external].reverse().find((event) => event.disconnectReason);
  return {
    ended: Boolean(end), clientPhone,
    call: {
      provider: 'rostelecom', domain: first.domain, sessionId: first.sessionId, direction,
      eventAt: (end ?? external[external.length - 1]!).occurredAt,
      fromNumber: (identity ?? root).fromNumber, requestNumber: root.requestNumber,
      ...(root.fromPin ? { fromPin: root.fromPin } : {}), ...(root.requestPin ? { requestPin: root.requestPin } : {}),
      ...(lastDisconnect?.disconnectReason ? { disconnectReason: lastDisconnect.disconnectReason } : {}),
      recordingAvailable: events.some((event) => event.recordingAvailable),
      outcome, outcomeSource: outcome === 'unknown' ? 'unknown' : 'events',
      answerEvidence: verifiedConnection ? 'operator' : connected ? 'pbx' : 'unknown',
      durationSeconds: duration != null && duration >= 0 ? Math.floor(duration) : null,
      requestedNumber: root.requestNumber, answeredAt: answerCandidate?.occurredAt ?? null, endedAt: end?.occurredAt ?? null,
      answeredBy: answerCandidate ? { extension: answeredExtension, sipUri: answeredAddress,
        displayName: null, employeeId: null, employeeName: null } : null,
      ivrSelection: null, ivrSelectionAvailable: false, historyComplete: complete,
      route: events.map((event) => ({ state: event.state, type: event.type, occurredAt: event.occurredAt,
        from: event.fromNumber, target: event.requestNumber,
        fromExtension: extension(event.fromPin, event.fromNumber), targetExtension: extension(event.requestPin, event.requestNumber) })),
    },
  };
}

/** Поздние вебхуки не стирают подтверждённый ответ оператора и данные, полученные от call_info. */
export function mergeRostelecomCallMetadata(
  previous: PhoneCallMetadata | null | undefined, incoming: PhoneCallMetadata,
): PhoneCallMetadata {
  if (!previous || previous.provider !== incoming.provider || previous.sessionId !== incoming.sessionId
    || previous.direction !== incoming.direction || (previous.domain && incoming.domain && previous.domain !== incoming.domain)) return incoming;
  const hasOperator = previous.answerEvidence === 'operator' || incoming.answerEvidence === 'operator';
  const authoritative = incoming.outcomeSource === 'call_info' ? incoming
    : previous.outcomeSource === 'call_info' ? previous : incoming;
  const outcome = hasOperator ? 'answered' : authoritative.outcome ?? previous.outcome ?? 'unknown';
  const provenAnswers = [previous, incoming].filter((call) => call.answerEvidence === 'operator');
  const answeredTime = (call: PhoneCallMetadata) => call.answeredAt && Number.isFinite(Date.parse(call.answeredAt)) ? Date.parse(call.answeredAt) : Infinity;
  const chosenAnswer = provenAnswers.sort((a, b) => answeredTime(a) - answeredTime(b))[0] ?? authoritative;
  const sameParticipant = previous.answeredBy && incoming.answeredBy && (
    (previous.answeredBy.extension && previous.answeredBy.extension === incoming.answeredBy.extension)
    || (previous.answeredBy.sipUri && previous.answeredBy.sipUri === incoming.answeredBy.sipUri));
  const answeredBy = sameParticipant ? {
    extension: incoming.answeredBy!.extension ?? previous.answeredBy!.extension,
    sipUri: incoming.answeredBy!.sipUri ?? previous.answeredBy!.sipUri,
    displayName: incoming.answeredBy!.displayName ?? previous.answeredBy!.displayName,
    employeeId: incoming.answeredBy!.employeeId ?? previous.answeredBy!.employeeId,
    employeeName: incoming.answeredBy!.employeeName ?? previous.answeredBy!.employeeName,
  } : chosenAnswer.answeredBy ?? incoming.answeredBy ?? previous.answeredBy ?? null;
  const steps = new Map<string, NonNullable<PhoneCallMetadata['route']>[number]>();
  for (const event of [...(previous.route ?? []), ...(incoming.route ?? [])]) {
    const key = JSON.stringify([event.state, event.type ?? null, event.occurredAt, event.from, event.target,
      event.fromExtension, event.targetExtension]);
    const known = steps.get(key);
    steps.set(key, { ...known, ...event, fromName: event.fromName || known?.fromName,
      targetName: event.targetName || known?.targetName });
  }
  const route = [...steps.values()].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const previousRecording = (previous as PhoneCallMetadata & { recording?: { status?: string } }).recording;
  const recordingExpired = previousRecording?.status === 'expired';
  return { ...previous, ...incoming, outcome,
    outcomeSource: (hasOperator ? chosenAnswer.outcomeSource : authoritative.outcomeSource) ?? 'unknown', answerEvidence: hasOperator ? 'operator' : outcome === 'answered' ? 'pbx' : 'unknown',
    durationSeconds: authoritative.durationSeconds ?? incoming.durationSeconds ?? previous.durationSeconds ?? null,
    requestedNumber: authoritative.requestedNumber ?? incoming.requestedNumber ?? previous.requestedNumber ?? null,
    answeredBy, answeredAt: chosenAnswer.answeredAt ?? incoming.answeredAt ?? previous.answeredAt ?? null,
    recordingAvailable: recordingExpired ? false : (previous.recordingAvailable || incoming.recordingAvailable),
    ...(recordingExpired ? { recording: previousRecording } : {}),
    historyComplete: previous.historyComplete === true || incoming.historyComplete === true, route,
  };
}
