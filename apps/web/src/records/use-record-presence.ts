import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { currentUser } from '../auth';
import { recordPresenceApi, type RecordViewer } from './record-presence-api';
import { t } from '@/i18n';

export const RECORD_PRESENCE_TTL = 45_000;
const HEARTBEAT_MS = 15_000;

/** У каждого открытия своя метка: закрытие одной вкладки не снимает остальные. */
export function useRecordPresence(recordId: () => number | null) {
  const snapshot = ref<Array<RecordViewer & { expiresAt: number }>>([]);
  const now = ref(Date.now());
  const serverOffset = ref(0);
  const error = ref('');
  const ready = ref(false);
  let mounted = false;
  let visit: { recordId: number; id: string; lastSuccess: number } | null = null;
  let pending: AbortController | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;

  const viewers = computed(() => snapshot.value.filter((v) => v.expiresAt > now.value));
  const allowed = () => !!currentUser.value && currentUser.value.isStaff !== false;
  function stop() {
    pending?.abort(); pending = null;
    const previous = visit;
    visit = null;
    if (previous) {
      // Потерянный keepalive не оставляет человека в задаче: сервер снимет его по TTL.
      void recordPresenceApi.leave(previous.recordId, previous.id).catch(() => {});
    }
  }
  async function refresh() {
    if (!mounted || document.visibilityState !== 'visible' || !allowed() || recordId() == null || pending) return;
    const id = recordId()!;
    if (visit && (visit.recordId !== id || (visit.lastSuccess > 0 && Date.now() - visit.lastSuccess >= RECORD_PRESENCE_TTL))) stop();
    if (!visit) visit = { recordId: id, id: crypto.randomUUID(), lastSuccess: 0 };
    const current = visit;
    const controller = new AbortController();
    pending = controller;
    try {
      const result = await recordPresenceApi.touch(id, current.id, controller.signal);
      if (visit !== current || pending !== controller || !mounted) return;
      const receivedAt = Date.now();
      const serverTime = new Date(result.serverTime).getTime();
      serverOffset.value = serverTime - receivedAt;
      now.value = receivedAt;
      snapshot.value = result.viewers.map((v) => ({ ...v,
        expiresAt: receivedAt + Math.max(0, Math.min(RECORD_PRESENCE_TTL,
          new Date(v.lastSeenAt).getTime() + RECORD_PRESENCE_TTL - serverTime)),
      }));
      current.lastSuccess = receivedAt;
      ready.value = true;
      error.value = '';
    } catch (e) {
      if (visit !== current || pending !== controller || !mounted) return;
      error.value = t('Не удалось обновить присутствие');
      if ((e as { status?: number }).status === 409) {
        stop();
        // Заснувший браузер мог пропустить срок визита. Новый UUID — новый вход.
        queueMicrotask(() => { void refresh(); });
      }
    } finally {
      if (pending === controller) pending = null;
    }
  }
  function visibility() {
    if (document.visibilityState === 'visible') void refresh();
    else { stop(); snapshot.value = []; ready.value = false; }
  }
  function pagehide() { stop(); snapshot.value = []; }
  const unwatch = watch([recordId, () => currentUser.value?.id, () => currentUser.value?.isStaff], () => {
    stop(); snapshot.value = []; ready.value = false; error.value = '';
    void refresh();
  }, { flush: 'sync' });
  onMounted(() => {
    mounted = true;
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pagehide);
    window.addEventListener('pageshow', visibility);
    heartbeat = setInterval(() => { void refresh(); }, HEARTBEAT_MS);
    clock = setInterval(() => { now.value = Date.now(); }, 1_000);
    void refresh();
  });
  onUnmounted(() => {
    mounted = false; unwatch(); stop(); clearInterval(heartbeat); clearInterval(clock);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', pagehide);
    window.removeEventListener('pageshow', visibility);
  });
  return { viewers, error, ready, now, serverOffset, refresh };
}
