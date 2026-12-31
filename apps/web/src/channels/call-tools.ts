import { t } from '@/i18n';
// Запись разговора и звонок из карточки: подписи без сети (GitLab #289, #290).
export type CallRecordingState = 'none' | 'pending' | 'stored' | 'failed' | 'expired';

/** Четыре разных «нет записи» — человеку важно, ждать её, повторять или срок хранения истёк. */
export function recordingLabel(state: CallRecordingState | null | undefined): string {
  if (state === 'stored') return t('Запись разговора');
  if (state === 'pending') return t('Запись ещё не получена из АТС');
  if (state === 'failed') return t('Запись не удалось получить из АТС');
  if (state === 'expired') return t('Запись удалена по истечении срока хранения');
  return t('Запись не велась');
}

/** Номер, который можно отдать АТС: у старых звонков вместо номера бывает служебная метка. */
export function dialable(phone: string | null | undefined): boolean {
  const digits = String(phone ?? '').replace(/[\s().+-]/g, '');
  return /^\d{10,15}$/.test(digits);
}

export interface CallAvailability { available: boolean; extension: string | null; reason: string | null }

/** Что сказать после нажатия: телефон сотрудника зазвонит первым. */
export function callStartedText(extension: string | null): string {
  return extension ? t('АТС звонит на ваш добавочный {v0}. Снимите трубку — соединим с клиентом.', { v0: extension })
    : t('АТС звонит на ваш телефон. Снимите трубку — соединим с клиентом.');
}

export interface CallFacts {
  /** Был ли разговор: «да», «нет» или по данным АТС сказать нельзя. */
  talked: 'yes' | 'no' | 'unknown';
  label: string;
  /** Длительность словами; пусто, если АТС её не передала. */
  duration: string;
  /** Кто говорил со стороны компании: имя или добавочный. */
  who: string;
  recording: CallRecordingState;
}

const asObject = (value: unknown): Record<string, unknown> =>
  value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function durationText(seconds: unknown): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const whole = Math.floor(seconds); const minutes = Math.floor(whole / 60); const rest = whole % 60;
  return [minutes ? t('{v0} мин', { v0: minutes }) : '', rest ? t('{v0} с', { v0: rest }) : ''].filter(Boolean).join(' ');
}

/**
 * Итог звонка для ленты карточки: был ли разговор, сколько длился, кто говорил, есть ли запись.
 * null — в действии нет сведений о звонке (старый или внесённый вручную).
 *
 * Входящий, который «соединён с АТС», разговором не называем: трубку могло
 * снять голосовое меню. Исходящий с ответом — разговор: ответить мог только клиент.
 */
export function callFactsOf(payload: unknown): CallFacts | null {
  const call = asObject(asObject(payload).call);
  if (!asText(call.sessionId)) return null;
  const outbound = call.direction === 'outbound';
  const person = asObject(call.answeredBy); const starter = asObject(call.initiatedBy);
  const extension = asText(person.extension);
  const who = asText(starter.name) || asText(person.employeeName) || asText(person.displayName) || (extension ? t('доб. {v0}', { v0: extension }) : '');
  const stored = asObject(call.recording).status;
  const recording: CallRecordingState = stored === 'stored' || stored === 'pending' || stored === 'failed' || stored === 'expired' ? stored
    : call.recordingAvailable === true ? 'pending' : 'none';
  const duration = durationText(call.durationSeconds);
  const base = { duration, who, recording };
  if (call.outcome === 'answered') {
    return outbound || call.answerEvidence === 'operator'
      ? { ...base, talked: 'yes', label: t('Разговор состоялся') }
      : { ...base, talked: 'unknown', label: t('Соединён с АТС — ответ сотрудника не подтверждён') };
  }
  if (call.outcome === 'not_answered') return { ...base, duration: '', talked: 'no', label: t('Не дозвонились — разговора не было') };
  if (call.outcome === 'missed') return { ...base, duration: '', talked: 'no', label: t('Пропущен — разговора не было') };
  return { ...base, talked: 'unknown', label: t('Итог звонка неизвестен') };
}
