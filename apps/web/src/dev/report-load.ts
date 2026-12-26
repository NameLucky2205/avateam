// Загрузка одной части отчёта: «Считаем…», ошибка с повтором и защита от опоздавшего ответа.
import { ref, type Ref } from 'vue';
import { createLatestGuard } from '../lib/latest';
import { t } from '@/i18n';

export interface ReportLoad<T> { data: Ref<T | null>; loading: Ref<boolean>; error: Ref<string>; load: () => Promise<void> }

/** read возвращает null — считать пока не по чему: запроса не было. */
export function useReportLoad<T>(read: () => Promise<T> | null): ReportLoad<T> {
  const data = ref(null) as Ref<T | null>;
  const loading = ref(false);
  const error = ref('');
  const guard = createLatestGuard();
  async function load(): Promise<void> {
    const ticket = guard.begin();
    error.value = '';
    const request = read();
    if (!request) { data.value = null; loading.value = false; return; }
    loading.value = true;
    try {
      const result = await request;
      if (guard.isCurrent(ticket)) data.value = result;
    } catch (e) {
      if (guard.isCurrent(ticket)) error.value = e instanceof Error && e.message ? e.message : t('Не удалось построить отчёт');
    } finally {
      if (guard.isCurrent(ticket)) loading.value = false;
    }
  }
  return { data, loading, error, load };
}
