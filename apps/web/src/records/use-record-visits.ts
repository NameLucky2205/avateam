import { onUnmounted, ref, watch } from 'vue';
import { recordPresenceApi, type RecordVisit } from './record-presence-api';
import { t } from '@/i18n';

export function useRecordVisits(recordId: () => number, open: () => boolean) {
  const items = ref<RecordVisit[]>([]);
  const nextCursor = ref<string | null>(null);
  const loading = ref(false);
  const error = ref('');
  let pending: AbortController | null = null;
  let generation = 0;
  let loadedMore = false;
  let retryMore = false;
  let retrySilent = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  function cancel() { generation++; pending?.abort(); pending = null; loading.value = false; }
  async function load(more = false, silent = false) {
    if (!open() || loading.value) return;
    const id = recordId();
    const cursor = more ? nextCursor.value : null;
    if (more && !cursor) return;
    const sequence = generation;
    retryMore = more;
    retrySilent = silent;
    const controller = new AbortController();
    pending = controller;
    loading.value = true;
    if (!silent) error.value = '';
    try {
      const result = await recordPresenceApi.visits(id, cursor, controller.signal);
      if (sequence !== generation || !open() || recordId() !== id) return;
      // Долгий визит может уйти на вторую страницу. Обновляем весь уже открытый
      // диапазон, иначе живому сотруднику нарисуется выход через 45 секунд.
      const oldest = silent && loadedMore ? items.value.at(-1)?.id : undefined;
      const cursors = new Set<string>();
      while (oldest && !result.items.some((i) => BigInt(i.id) <= BigInt(oldest)) && result.nextCursor) {
        const before = result.nextCursor;
        if (cursors.has(before)) throw new Error(t('Повтор курсора истории'));
        cursors.add(before);
        const page = await recordPresenceApi.visits(id, before, controller.signal);
        if (sequence !== generation || !open() || recordId() !== id) return;
        result.items.push(...page.items);
        result.nextCursor = page.nextCursor;
      }
      if (more) {
        const known = new Set(items.value.map((i) => i.id));
        items.value.push(...result.items.filter((i) => !known.has(i.id)));
        nextCursor.value = result.nextCursor;
        loadedMore = true;
      } else {
        items.value = result.items; nextCursor.value = result.nextCursor;
        if (!silent) loadedMore = false;
      }
      error.value = '';
    } catch {
      if (sequence === generation && open()) error.value = t('Не удалось загрузить историю посещений. Повторите попытку.');
    } finally {
      if (sequence === generation) { loading.value = false; pending = null; }
    }
  }
  watch([recordId, open], () => {
    cancel(); clearInterval(timer); items.value = []; nextCursor.value = null; error.value = ''; loadedMore = false;
    if (open()) {
      void load();
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') void load(false, true);
      }, 15_000);
    }
  }, { immediate: true });
  onUnmounted(() => { cancel(); clearInterval(timer); });
  const retry = () => load(retryMore, retrySilent);
  return { items, nextCursor, loading, error, load, retry };
}
