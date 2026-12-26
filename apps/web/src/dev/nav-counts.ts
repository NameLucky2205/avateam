// Числа на вкладках проекта (GitLab #402). Приходят отдельно и позже экрана:
// вкладки рисуются сразу, без чисел, и открытие экрана их не ждёт.
import { onScopeDispose, ref, watch, type Ref, type WatchSource } from 'vue';
import { api, type NavCounts } from '../api';

/** Пауза перед вопросом: сначала сервер отвечает самому экрану, а частые поводы сливаются в один запрос. */
const DELAY_MS = 400;

/**
 * Числа проекта. `reasons` — поводы спросить заново: сменился экран, перечитаны
 * доски. Не ответил сервер — остаются прежние числа этого проекта или никаких:
 * вкладка работает и без них.
 */
export function useNavCounts(projectId: Ref<number | null>, reasons: WatchSource[]): Ref<NavCounts | null> {
  const counts = ref<NavCounts | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  watch(projectId, () => { counts.value = null; }, { flush: 'sync' });
  watch([projectId, ...reasons], () => {
    clearTimeout(timer);
    const id = projectId.value;
    const mine = ++generation;
    if (id == null) return;
    timer = setTimeout(async () => {
      try {
        const next = await api.devBacklog.navCounts(id);
        if (mine === generation) counts.value = next;
      } catch { /* число — подсказка, ошибку о нём не показываем */ }
    }, DELAY_MS);
  }, { immediate: true });
  onScopeDispose(() => { clearTimeout(timer); generation += 1; });
  return counts;
}
