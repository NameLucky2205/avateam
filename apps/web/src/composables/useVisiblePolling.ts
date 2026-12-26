/**
 * Периодическое обновление только на видимой вкладке.
 *
 * Очередь обращений должна сама показывать новые сообщения клиентов: раньше
 * список и открытая карточка стояли, пока человек не обновит страницу (аудит
 * 12.10.2026). Скрытая вкладка в сеть не ходит; при возврате на неё — сразу
 * одно обновление.
 */
import { onBeforeUnmount, onMounted } from 'vue';

export function useVisiblePolling(tick: () => unknown, intervalMs: number, enabled: () => boolean): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const run = (): void => {
    if (enabled() && document.visibilityState === 'visible') void tick();
  };
  const onVisible = (): void => { if (document.visibilityState === 'visible') run(); };
  onMounted(() => {
    timer = setInterval(run, intervalMs);
    document.addEventListener('visibilitychange', onVisible);
  });
  onBeforeUnmount(() => {
    if (timer) clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
  });
}
