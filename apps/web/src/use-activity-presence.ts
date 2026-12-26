import { onMounted, onUnmounted, watch } from 'vue';
import { currentUser } from './auth';
import { req } from './http';
import { parseRecordId } from './records/record-link';
import { readOpenRecordId } from './records/view-hash';

export function presenceIdleSeconds(lastInput: number, now: number, visible: boolean): number | null {
  const idle = Math.max(0, (now - lastInput) / 1000);
  return visible && idle < 120 ? idle : null;
}

/** Только время ввода и открытый раздел/карточка. Содержимое ввода не собираем. */
export function useActivityPresence(context: () => { view: string; recordId: number | null }): void {
  let lastInput = Date.now();
  let lastSent = 0;
  let busy = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const send = async () => {
    const idleSeconds = presenceIdleSeconds(lastInput, Date.now(), document.visibilityState === 'visible');
    if (stopped || busy || !currentUser.value || idleSeconds === null) return;
    busy = true;
    lastSent = Date.now();
    try { await req('/api/activity/heartbeat', { method: 'POST', body: JSON.stringify({ ...context(), recordId: context().recordId ?? parseRecordId() ?? readOpenRecordId(), idleSeconds }) }); }
    catch { /* Телеметрия не блокирует работу. Следующий тик повторит запрос. */ }
    finally { busy = false; }
  };
  const schedule = () => {
    clearTimeout(pending);
    pending = setTimeout(() => { void send(); }, 700);
  };
  const input = () => {
    lastInput = Date.now();
    if (Date.now() - lastSent > 25_000) schedule();
  };
  const focus = () => { if (document.visibilityState === 'visible') { lastInput = Date.now(); schedule(); } };
  watch(context, schedule, { deep: true });
  watch(currentUser, () => { lastInput = Date.now(); schedule(); });
  onMounted(() => {
    document.addEventListener('pointerdown', input, { passive: true });
    document.addEventListener('keydown', input, { passive: true });
    document.addEventListener('scroll', input, { passive: true, capture: true });
    document.addEventListener('visibilitychange', focus);
    window.addEventListener('focus', focus);
    window.addEventListener('avateam:navigation', schedule);
    window.addEventListener('popstate', schedule);
    timer = setInterval(() => { void send(); }, 30_000);
    schedule();
  });
  onUnmounted(() => {
    stopped = true;
    clearInterval(timer); clearTimeout(pending);
    document.removeEventListener('pointerdown', input);
    document.removeEventListener('keydown', input);
    document.removeEventListener('scroll', input, true);
    document.removeEventListener('visibilitychange', focus);
    window.removeEventListener('focus', focus);
    window.removeEventListener('avateam:navigation', schedule);
    window.removeEventListener('popstate', schedule);
  });
}
