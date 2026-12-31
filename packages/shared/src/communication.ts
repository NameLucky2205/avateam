/** Операционная очередь: факт ответа и обработка обращения — разные признаки. */
export type CommunicationChannel = 'email' | 'telegram' | 'whatsapp' | 'max' | 'phone';
export type CommunicationProcessingState = 'needs_reply' | 'in_progress' | 'handled';
export type CommunicationResponseState = 'answered' | 'unanswered' | 'unknown' | 'queued' | 'failed';
export interface CommunicationPerson { id: number; name: string }
export interface CommunicationBot { id: number; title: string; username: string }
export interface CommunicationCallRoute {
  state: string;
  occurredAt: string;
  from: string | null;
  target: string | null;
  fromExtension: string | null;
  targetExtension: string | null;
  fromName?: string | null;
  targetName?: string | null;
}
export interface CommunicationCallDetails {
  sessionId: string;
  outcome: 'answered' | 'missed' | 'not_answered' | 'unknown';
  outcomeSource: 'events' | 'call_info' | 'unknown';
  /** Соединение с голосовым меню не доказывает, что клиенту ответил человек. */
  answerEvidence?: 'operator' | 'pbx' | 'unknown';
  voicemail?: boolean | null;
  durationSeconds: number | null;
  requestedNumber: string | null;
  answeredBy: {
    extension: string | null; sipUri: string | null; displayName: string | null;
    employeeId: number | null; employeeName: string | null;
  } | null;
  ivrSelection: string | null;
  ivrSelectionAvailable: boolean;
  historyComplete: boolean;
  route: CommunicationCallRoute[];
  answeredAt?: string | null;
  endedAt?: string | null;
  startedAt?: string | null;
  /** Протокол провайдера не подменяет подтверждение ответа сотрудника или выбор IVR. */
  providerLog?: Array<{ elapsedSeconds: number; code: string; value: string }>;
  providerLogTruncated?: boolean;
  providerCheckedAt?: string | null;
  recordingAvailable?: boolean;
  /** Запись разговора: «не велась», «ещё не получена», «получена», «не удалось получить», «удалена по сроку». */
  recording?: 'none' | 'pending' | 'stored' | 'failed' | 'expired';
  /** Сотрудник, начавший звонок из карточки. */
  initiatedBy?: { id: number; name: string } | null;
  enrichmentStatus?: 'available' | 'not_configured' | 'unavailable';
  enrichmentMessage?: string | null;
}
export interface CommunicationQueueEntry {
  actionId: number; recordId: number; recordTitle: string; recordTypeKey: string;
  channel: CommunicationChannel; direction: 'in' | 'out'; text: string;
  occurredAt: string; receivedAt: string;
  contact: { id: number; title: string } | null;
  companyTitle: string | null; bot: CommunicationBot | null;
  via: string | null; recipient: string | null;
  response: {
    status: CommunicationResponseState; answeredAt: string | null;
    answeredBy: CommunicationPerson | null; answerActionId: number | null;
  };
  processing: {
    status: CommunicationProcessingState; assignees: CommunicationPerson[];
    handledBy: CommunicationPerson | null; handledAt: string | null; note: string | null;
  };
  ticketStatus: { key: string; title: string; active: boolean } | null;
  call: CommunicationCallDetails | null;
  permissions: { canTake: boolean; canHandle: boolean; canReply: boolean };
}
export interface CommunicationQueuePage {
  entries: CommunicationQueueEntry[]; total: number; limit: number; offset: number;
  counts: {
    all: number; needsReply: number; inProgress: number; handled: number;
    byChannel: Partial<Record<CommunicationChannel, number>>;
  };
}
export interface CommunicationTimelineEvent {
  actionId: number; type: string; channel: CommunicationChannel | null;
  direction: 'in' | 'out' | null; text: string; occurredAt: string;
  author: CommunicationPerson | null; bot: CommunicationBot | null;
  via: string | null; recipient: string | null;
  delivery: 'sent' | 'queued' | 'failed' | 'unknown' | null;
  handling: { state: CommunicationProcessingState; note: string | null } | null;
  call: CommunicationCallDetails | null;
}
export interface CommunicationQueueDetail {
  entry: CommunicationQueueEntry; timeline: CommunicationTimelineEvent[];
  timelineTotal: number; hasMoreTimeline: boolean;
}
export type CommunicationTimelineEntry = CommunicationTimelineEvent;
export type CommunicationProcessingStatus = CommunicationProcessingState;

/** Подключён ли канал: для точек у фильтра журнала и раздела «Настройки → Каналы». */
export type ChannelConnectionState = 'connected' | 'disconnected' | 'error';
/**
 * Состояние канала без секретов: ни токенов, ни адресов ящиков. Видят все, кто
 * видит журнал, — иначе «Telegram 0» не отличить от «бот не подключён».
 */
export interface ChannelStatusSummary {
  channel: CommunicationChannel;
  label: string;
  state: ChannelConnectionState;
  /** Приём или отправка настроены: заданы переменные сервера или подключена хотя бы одна точка. */
  configured: boolean;
  /** Система умеет отвечать в этот канал, а не только принимать. */
  canSend: boolean;
  /** Подключённых точек приёма: ботов у мессенджеров, ящиков у почты; у телефона всегда 0 — АТС одна. */
  points: number;
  /** Только для почты. Счётчики включённых ящиков взаимоисключающие. */
  mailSync?: {
    failed: number;
    /** Без последней ошибки, но без успешного опроса более суток. */
    stale: number;
    /** Без последней ошибки и без отметки об успешном опросе. */
    unchecked: number;
    /** Самый свежий успешный опрос среди включённых ящиков. */
    latestSuccessAt: string | null;
  };
  /** Когда пришло последнее входящее событие; null — ещё не было. */
  lastInboundAt: string | null;
  /** Последняя ошибка платформы одной фразой; пусто, если всё в порядке. */
  lastError: string;
  /** Что сделать, чтобы канал заработал; пусто, если он подключён. */
  hint: string;
}
