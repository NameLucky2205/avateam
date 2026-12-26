import type { WorkflowOnecStatus } from '@avateam/shared';
import { t } from '@/i18n';

/**
 * Свежесть данных 1С по шкале индикаторов свежести: зелёный — загрузка идёт по
 * расписанию, жёлтый — опаздывает, красный — последняя попытка упала или данных
 * нет больше суток, серый — 1С не подключена.
 */
export type FreshnessState = 'ok' | 'late' | 'bad' | 'off';
export interface Freshness {
  state: FreshnessState;
  /** Время последней удачной загрузки, ISO. */
  successAt: string | null;
  /** Ошибка новее последней удачи — это и есть «красный по факту». */
  failed: boolean;
  /** Загрузка идёт прямо сейчас. */
  running: boolean;
  nextAt: string | null;
}

/** Запас к интервалу: загрузка длится минуты, и на минуту опоздавшая — ещё не «опаздывает». */
const GRACE_MS = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const RUNNING_MS = 10 * 60_000;

const time = (value: string | null | undefined) => value ? Date.parse(value) : NaN;

export function onecFreshness(status: WorkflowOnecStatus | null, now = Date.now()): Freshness {
  if (!status?.configured) return { state: 'off', successAt: null, failed: false, running: false, nextAt: null };
  const intervalMs = (status.intervalMinutes ?? 60) * 60_000;
  // До первой попытки после выкладки истории попыток ещё нет — берём время последних данных.
  const successAt = status.lastSuccessAt ?? status.lastSync?.at ?? null;
  const success = time(successAt);
  const errorAt = time(status.lastErrorAt);
  const attempt = time(status.lastAttemptAt);
  const failed = Number.isFinite(errorAt) && (!Number.isFinite(success) || errorAt > success);
  const lastDone = Math.max(Number.isFinite(success) ? success : 0, Number.isFinite(errorAt) ? errorAt : 0);
  const running = Number.isFinite(attempt) && attempt > lastDone && now - attempt < RUNNING_MS;
  const base = Number.isFinite(attempt) ? attempt : success;
  const nextAt = Number.isFinite(base) ? new Date(base + intervalMs).toISOString() : null;
  let state: FreshnessState;
  if (failed) state = 'bad';
  else if (!Number.isFinite(success)) state = 'late';
  else if (now - success <= intervalMs + GRACE_MS) state = 'ok';
  else if (now - success <= DAY_MS) state = 'late';
  else state = 'bad';
  return { state, successAt, failed, running, nextAt };
}

/** Ошибка 1С приходит технической строкой; человеку — что случилось. */
export function onecErrorText(raw: string | null | undefined): string {
  if (!raw) return '';
  if (/network|timeout|redirect/i.test(raw)) return t('1С не ответила: нет связи или истекло время ожидания');
  if (/HTTP 40[13]/.test(raw)) return t('1С не приняла логин и пароль');
  if (/HTTP 5\d\d/.test(raw)) return t('1С вернула ошибку сервера');
  if (/HTTP \d+/.test(raw)) return t('1С отклонила запрос');
  if (/not assigned|configuration/i.test(raw)) return t('Подключение к 1С настроено неверно');
  if (/count changed|Incomplete|Inconsistent|Duplicate/i.test(raw)) return t('Данные в 1С менялись во время загрузки');
  if (/limit exceeded/i.test(raw)) return t('В 1С больше документов, чем разрешено загружать за раз');
  return t('Загрузка не удалась');
}
