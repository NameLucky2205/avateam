import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { CalendarEvent, CalendarEventsSnapshot, CalendarExternalSync } from '../api';
import { t } from '@/i18n';

const MIN_POLL_MS = 1000;
const MAX_POLL_MS = 30_000;

/** Опрос живёт только у открытого календаря; старое окно не может заменить новое. */
export function useCalendarSnapshot(read: (signal: AbortSignal) => Promise<CalendarEventsSnapshot>) {
  const events = ref<CalendarEvent[]>([]);
  const externalSync = ref<CalendarExternalSync>({ accounts: [], pollAfterMs: null });
  // Пустой снимок ещё не доказывает отсутствие событий у незагруженного источника.
  const externalReady = computed(() => externalSync.value.accounts.every(account => account.status === 'fresh' && !account.refreshing));
  const loading = ref(false);
  const error = ref('');
  const generation = ref(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let disposed = false;

  function clearPoll(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function schedulePoll(): void {
    clearPoll();
    const { accounts, pollAfterMs } = externalSync.value;
    if (disposed || document.hidden || pollAfterMs == null || !Number.isFinite(pollAfterMs)
      || !accounts.some(account => account.status === 'pending' || account.refreshing)) return;
    const current = generation.value;
    timer = setTimeout(() => {
      timer = undefined;
      if (current === generation.value && !document.hidden) void refresh();
    }, Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, pollAfterMs)));
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    clearPoll();
    controller?.abort();
    const current = ++generation.value;
    const request = new AbortController();
    controller = request;
    loading.value = true;
    error.value = '';
    try {
      const snapshot = await read(request.signal);
      if (disposed || current !== generation.value) return;
      events.value = snapshot.events;
      externalSync.value = snapshot.externalSync;
      schedulePoll();
    } catch (cause) {
      if (disposed || current !== generation.value || request.signal.aborted) return;
      // Сбой проверки не стирает уже показанные задачи и сохранённые события.
      error.value = cause instanceof Error ? cause.message : t('Не удалось обновить календарь. Повторите проверку.');
    } finally {
      if (current === generation.value) {
        controller = undefined;
        loading.value = false;
      }
    }
  }

  function onFocus(): void {
    if (!document.hidden && !loading.value) void refresh();
  }
  function onVisibilityChange(): void {
    if (document.hidden) clearPoll();
    else onFocus();
  }

  onMounted(() => {
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
  });
  onBeforeUnmount(() => {
    disposed = true;
    generation.value++;
    clearPoll();
    controller?.abort();
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  });

  return { events, externalSync, externalReady, loading, error, generation, refresh };
}
