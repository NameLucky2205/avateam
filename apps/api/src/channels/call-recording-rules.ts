// Правила записи разговора без базы и сети (GitLab #289).
//
// Ссылка из get_record временная и одноразовая, а запись в АТС появляется не
// сразу после конца звонка — поэтому скачивание повторяется с нарастающей
// паузой, а после предела попыток честно становится «не удалось получить».

export type RecordingStatus = 'pending' | 'stored' | 'failed';
/** Что видит человек: «не велась», «ещё не получена» и «удалена по сроку» — разные состояния. */
export type RecordingState = 'none' | RecordingStatus | 'expired';

export const MAX_RECORDING_ATTEMPTS = 6;
/** Час разговора в mp3 — около 30 МБ; больше этого АТС не отдаёт одним файлом. */
export const MAX_RECORDING_BYTES = 80 * 1024 * 1024;
const MINUTE = 60_000;
/** Пауза перед попыткой №2, №3, …: запись в АТС дозревает минуты, сбой сети — часы. */
const RETRY_DELAYS_MS = [1 * MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE, 360 * MINUTE] as const;

export interface AttemptOutcome { status: 'pending' | 'failed'; attempts: number; nextAttemptAt: string | null }

/** Итог неудачной попытки: когда пробовать снова или что пробовать больше не будем. */
export function afterFailedAttempt(attemptsBefore: number, now: Date): AttemptOutcome {
  const attempts = attemptsBefore + 1;
  if (attempts >= MAX_RECORDING_ATTEMPTS) return { status: 'failed', attempts, nextAttemptAt: null };
  const delay = RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)]!;
  return { status: 'pending', attempts, nextAttemptAt: new Date(now.getTime() + delay).toISOString() };
}

/** Состояние для ленты: по признаку АТС «запись велась» и тому, что уже получено. */
export function recordingStateOf(recordingAvailable: boolean, status: unknown): RecordingState {
  if (status === 'stored' || status === 'failed' || status === 'pending' || status === 'expired') return status;
  return recordingAvailable ? 'pending' : 'none';
}

const RECORDING_HOST_SUFFIX = '.cloudpbx.rt.ru';

/**
 * Ссылку присылает АТС, но качает её наш сервер: чужой или внутренний адрес
 * превратил бы скачивание в запрос «куда скажут». Только https, только хосты
 * облачной АТС Ростелекома, без учётных данных и нестандартного порта.
 */
export function trustedRecordingUrl(raw: string): URL | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  return host.endsWith(RECORDING_HOST_SUFFIX) && host.length > RECORDING_HOST_SUFFIX.length ? url : null;
}

/** Тип по содержимому: вместо записи АТС может вернуть страницу ошибки с кодом 200. */
export function audioTypeOf(head: Buffer): 'audio/mpeg' | 'audio/wav' | 'audio/ogg' | null {
  if (head.length < 4) return null;
  if (head.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg';
  if (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0) return 'audio/mpeg';
  if (head.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg';
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WAVE') return 'audio/wav';
  return null;
}
