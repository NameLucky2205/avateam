import { runWithAccount } from '../db.js';
import { log } from '../logger.js';
import { singleFlight } from '../single-flight.js';
import { googleOAuthAppConfig } from './google.js';
import { getCalendarProvider, isCalendarConfigured } from './provider.js';
import { claimCalendarSnapshot, completeCalendarSnapshot, failCalendarSnapshot } from './snapshot-store.js';

const lg = log('calendar-sync');

/** Только фиксированные сообщения: ответ провайдера может содержать секретный URL. */
export function calendarSyncErrorText(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'CALENDAR_NOT_CONFIGURED') return 'Подключение календаря не настроено. Проверьте настройки интеграции.';
  if (code === 'CALENDAR_INCOMPLETE') return 'В календаре слишком много событий для этого окна. Выберите меньший период.';
  if (code === 'CALENDAR_SOURCE_CHANGED') return 'Подключение календаря изменилось. Данные будут обновлены заново.';
  const message = error instanceof Error ? error.message : '';
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    || /timeout|aborted|превышено время/i.test(message)) {
    return 'Сервер календаря не ответил вовремя. Повторим синхронизацию позже.';
  }
  if (/\b401\b|unauthor|invalid_grant/i.test(message)) {
    return 'Доступ к календарю отклонён. Переподключите календарь.';
  }
  if (/\b403\b|forbidden/i.test(message)) return 'Сервер календаря отказал в доступе. Проверьте права подключения.';
  if (/\b404\b/.test(message)) return 'Календарь не найден. Проверьте адрес подключения.';
  return 'Не удалось обновить календарь. Повторим синхронизацию позже.';
}

/** Один lease за тик; запрос к провайдеру выполняется после освобождения DB-транзакции. */
export const calendarSyncTick = singleFlight(async (): Promise<void> => {
  const job = await claimCalendarSnapshot();
  if (!job) return;
  await runWithAccount(job.tenantId, async () => {
    try {
      const ref = { ...job.ref, accountId: job.tenantId, userId: job.userId, syncRevision: job.revision };
      if (!isCalendarConfigured(ref) || ref.provider === 'google' && !googleOAuthAppConfig()) {
        throw Object.assign(new Error('Calendar provider is not configured'), { code: 'CALENDAR_NOT_CONFIGURED' });
      }
      const events = await getCalendarProvider(ref).fetchEvents(job.from, job.to);
      await completeCalendarSnapshot(job, events);
    } catch (error) {
      const safeError = calendarSyncErrorText(error);
      lg.warn({ calendarAccountId: job.accountId, provider: job.ref.provider, error: safeError },
        'не удалось обновить снимок календаря');
      await failCalendarSnapshot(job, safeError);
    }
  });
});
