import { onBeforeUnmount, ref, shallowRef } from 'vue';
import type { WorkflowHomePage, WorkflowHomeQuery } from '@avateam/shared';
import { t } from '@/i18n';

type Page = WorkflowHomePage;
type Query = WorkflowHomeQuery;
type Reader = (query: Query, signal?: AbortSignal) => Promise<Page>;

function identity(query: Query): string {
  return JSON.stringify({ ...query, filters: Object.fromEntries(Object.entries(query.filters).sort()), offset: 0, limit: 0, revision: undefined });
}

function rowKey(row: Page['rows'][number]): string {
  return 'type' in row ? `${row.type}:${row.id}` : `today:${row.id}`;
}

/** A changed query owns a new list; late responses can never enter its pages. */
export function useWorkflowPages(read: Reader) {
  const page = shallowRef<Page | null>(null);
  const loading = ref(false);
  const loadingMore = ref(false);
  const error = ref('');
  const notice = ref('');
  let currentQuery: Query | null = null;
  let currentIdentity = '';
  let controller: AbortController | null = null;
  let generation = 0;
  let disposed = false;

  async function request(query: Query, append: boolean): Promise<void> {
    if (disposed) return;
    const key = identity(query);
    if (append && (loading.value || loadingMore.value || key !== currentIdentity)) return;
    controller?.abort();
    const abort = new AbortController();
    controller = abort;
    const version = ++generation;
    if (currentQuery && (query.scope !== currentQuery.scope || query.tab !== currentQuery.tab)) page.value = null;
    currentIdentity = key;
    currentQuery = { ...query, filters: { ...query.filters } };
    loading.value = !append;
    loadingMore.value = append;
    error.value = '';
    notice.value = '';
    try {
      const result = await read(query, abort.signal);
      if (disposed || version !== generation || key !== currentIdentity) return;
      if (append && page.value) {
        const seen = new Set(page.value.rows.map(rowKey));
        const rows = [...page.value.rows];
        for (const row of result.rows) if (!seen.has(rowKey(row))) { seen.add(rowKey(row)); rows.push(row); }
        page.value = { ...result, offset: page.value.offset, rows };
      } else page.value = result;
    } catch (cause) {
      if (disposed || version !== generation || abort.signal.aborted) return;
      if (query.offset > 0 && cause && typeof cause === 'object' && 'status' in cause && cause.status === 409) {
        page.value = null;
        await request({ ...query, offset: 0, limit: 100, revision: undefined }, false);
        if (page.value && currentIdentity === key) notice.value = t('Список изменился. Загружена первая страница с актуальными итогами.');
        return;
      }
      error.value = cause instanceof Error ? cause.message : t('Не удалось загрузить список. Повторите попытку.');
    } finally {
      if (version === generation) {
        loading.value = false;
        loadingMore.value = false;
        controller = null;
      }
    }
  }

  function load(query: WorkflowHomeQuery): Promise<void> {
    return request({ ...query, offset: 0, revision: undefined }, false);
  }
  function loadMore(): Promise<void> {
    if (!currentQuery || !page.value || page.value.nextOffset == null) return Promise.resolve();
    return request({ ...currentQuery, offset: page.value.nextOffset, limit: 200, revision: page.value.revision }, true);
  }
  function loadAt(offset: number): Promise<void> {
    if (!currentQuery || !page.value) return Promise.resolve();
    return request({ ...currentQuery, offset, limit: 100, revision: offset > 0 ? page.value.revision : undefined }, false);
  }
  function dispose(): void {
    disposed = true;
    generation++;
    controller?.abort();
  }
  function invalidate(clear = false): void {
    generation++;
    controller?.abort();
    controller = null;
    if (clear) page.value = null;
    loading.value = true;
    loadingMore.value = false;
    error.value = '';
    notice.value = '';
  }
  onBeforeUnmount(dispose);
  return { page, loading, loadingMore, error, notice, load, loadMore, loadAt, invalidate, dispose };
}
