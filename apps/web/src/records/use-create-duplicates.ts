// Поиск дублей в форме создания (жучок №171): правила сравнения —
// create-duplicates.ts, здесь — запрос к серверу с задержкой и отсечкой
// устаревших ответов.

import { onUnmounted, ref, watch, type Ref } from 'vue';
import { api, type FilterItem } from '../api';
import { exactDuplicates, type DuplicateHit } from './create-duplicates';

const DEBOUNCE_MS = 300;
const MIN_TITLE = 2;

/**
 * Следить за названием и ИНН в форме создания и искать дубли того же типа.
 * Ошибка поиска не мешает создать запись: проверка — подсказка, а не замок.
 *
 * settle() — проверить сейчас, не дожидаясь паузы в наборе: «Создать», нажатое
 * сразу после ввода названия, проходило мимо проверки — её ответ ещё не пришёл,
 * список дублей был пуст (GitLab #112).
 */
export function useCreateDuplicates(opts: {
  enabled: () => boolean;
  typeKey: () => string;
  title: () => string;
  inn: () => string;
}): { hits: Ref<DuplicateHit[]>; acknowledged: Ref<boolean>; settle: () => Promise<DuplicateHit[]> } {
  const hits = ref<DuplicateHit[]>([]);
  const acknowledged = ref(false);
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Проверка, которую ещё предстоит выполнить (ждёт паузы в наборе). */
  let pending: (() => Promise<void>) | null = null;
  /** Проверка, которая уже идёт. */
  let running: Promise<void> | null = null;

  function query(mine: number, typeKey: string, title: string, inn: string): () => Promise<void> {
    return async () => {
      const items: FilterItem[] = [];
      if (title.length >= MIN_TITLE) items.push({ field: 'title', op: 'contains', value: title });
      if (inn) items.push({ field: 'data.inn', op: 'eq', value: inn });
      try {
        const res = await api.searchRecords({ objectTypeKey: typeKey, limit: 20, filter: { logic: 'OR', items } });
        if (mine === seq) hits.value = exactDuplicates(res.data, title, inn).slice(0, 5);
      } catch {
        if (mine === seq) hits.value = [];
      }
    };
  }

  function start(run: () => Promise<void>): Promise<void> {
    pending = null;
    const p = run().finally(() => { if (running === p) running = null; });
    running = p;
    return p;
  }

  watch([opts.enabled, opts.typeKey, opts.title, opts.inn], ([enabled, typeKey, rawTitle, rawInn]) => {
    const mine = ++seq;
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
    hits.value = [];
    acknowledged.value = false;
    const title = rawTitle.trim();
    const inn = rawInn.replace(/[\s-]/g, '');
    if (!enabled || (title.length < MIN_TITLE && inn.replace(/\D/g, '').length < 10)) return;
    const run = query(mine, typeKey, title, inn);
    pending = run;
    timer = setTimeout(() => { timer = null; void start(run); }, DEBOUNCE_MS);
  });

  async function settle(): Promise<DuplicateHit[]> {
    if (pending) {
      if (timer) clearTimeout(timer);
      timer = null;
      await start(pending);
    } else if (running) {
      await running;
    }
    return hits.value;
  }

  onUnmounted(() => { if (timer) clearTimeout(timer); seq++; });
  return { hits, acknowledged, settle };
}
