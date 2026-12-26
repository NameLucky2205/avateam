// Отправка письма с задержкой: письмо ждёт в «Исходящих», его можно остановить.
//
// Было (жучки №114, №194, жалоба 10.11.2026): таймер задержки жил во вкладке, а
// письмо всё это время лежало в «Черновиках». Остановить его можно было только
// кнопкой в тосте; в «Исходящих» письмо появлялось, когда задержка кончилась, и
// остановить его там было уже нельзя. Уход со страницы обрывал отправку.
//
// Стало: «Отправить» сразу кладёт письмо в «Исходящие», а ждёт оно на сервере
// (настройка «Задержка отправки», next_send_at). «Остановить» — в тосте и в
// самом письме в «Исходящих» — возвращает его в «Черновики» и снова открывает.
// Закрытая вкладка отправке не мешает.
import { api, type MailSendInput } from '../api';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

export interface QueuedSendHooks {
  /** Письмо легло в «Исходящие» или вернулось из них: перечитать и следить за папкой. */
  refresh: () => Promise<unknown> | void;
  /** Отправку остановили — снова открыть письмо для правки. */
  reopen: (draftId: number) => Promise<unknown> | void;
}

// Сервер мог уже поменять папку до разрыва связи или ошибки чтения ответа.
// Только явный отказ позволяет показывать причину и предлагать исправления.
function rejectionStatus(error: unknown): number | null {
  const status = (error as { status?: number } | null)?.status;
  return status != null && status >= 400 && status < 500 && status !== 408 ? status : null;
}

export function notifySendFailure(error: unknown, hooks: Pick<QueuedSendHooks, 'refresh'>, draftId?: number | null): void {
  const status = rejectionStatus(error);
  if (status == null) {
    toast.error(t('Не удалось подтвердить отправку. Перед повтором проверьте «Исходящие» и «Отправленные».'));
    void hooks.refresh();
    return;
  }
  const reason = error instanceof Error ? error.message : t('Не удалось отправить письмо');
  toast.error(draftId != null && (status === 400 || status === 422)
    ? t('{v0}. Письмо осталось в «Черновиках».', { v0: reason }) : reason);
}

async function enqueue(body: MailSendInput, hooks: QueuedSendHooks): Promise<number | null> {
  try {
    return (await api.mail.send(body)).id;
  } catch (e) {
    notifySendFailure(e, hooks, body.draftId);
    return null;
  }
}

/**
 * «Остановить»: вернуть письмо из «Исходящих» в «Черновики» и открыть его.
 * Письмо уже уходит — сервер отвечает 409 с причиной, её и показываем:
 * говорить «остановлено» о письме, которое получатель получит, нельзя.
 */
export async function stopQueuedMessage(id: number, hooks: QueuedSendHooks): Promise<boolean> {
  try {
    await api.mail.stopSend(id);
  } catch (e) {
    toast.error(rejectionStatus(e) != null && e instanceof Error
      ? e.message : t('Остановка не подтверждена. Проверьте «Черновики», «Исходящие» и «Отправленные».'));
    void hooks.refresh();
    return false;
  }
  toast.info(t('Отправка остановлена — письмо снова открыто'));
  void hooks.refresh();
  await hooks.reopen(id);
  return true;
}

/**
 * Отправить: письмо сразу в «Исходящие». seconds — задержка из настроек
 * (её же держит сервер): столько живёт тост с кнопкой «Остановить».
 */
export async function sendWithHold(
  body: MailSendInput, seconds: number, hooks: QueuedSendHooks,
): Promise<boolean> {
  const id = await enqueue(body, hooks);
  if (id == null) return false;
  void hooks.refresh();
  if (seconds <= 0) {
    toast.success(t('Письмо в «Исходящих» — отправится автоматически'));
    return true;
  }
  toast(t('Письмо в «Исходящих»'), {
    description: t('Уйдёт через {v0} сек. — до этого его можно остановить.', { v0: seconds }),
    duration: seconds * 1000,
    action: { label: t('Остановить'), onClick: () => { void stopQueuedMessage(id, hooks); } },
  });
  return true;
}
