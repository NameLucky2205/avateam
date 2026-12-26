import { inject, onScopeDispose, provide, ref, shallowRef, watch, type InjectionKey, type Ref, type ShallowRef } from 'vue';
import { t } from '@/i18n';

// Один сигнал на открытый раздел. 403 из любой вкладки или расшифровки
// одновременно очищает её и сохранённый в родителе «Обзор».
const denialKey: InjectionKey<ShallowRef<{ error: Error } | null>> = Symbol('finance-denied');

interface FinanceLoad<T> {
  report: ShallowRef<T | null>;
  loading: Ref<boolean>;
  refreshing: Ref<boolean>;
  error: Ref<string | Error>;
  load: (fresh?: boolean) => Promise<void>;
  rejectIfDenied: (error: unknown) => boolean;
  accessGuard: () => () => boolean;
}

export function useFinanceLoad<T>(
  read: (fresh: boolean) => Promise<T>,
  fallback: string,
  clearDetails?: () => void,
): FinanceLoad<T> {
  const denial = inject(denialKey, null) ?? shallowRef<{ error: Error } | null>(null);
  provide(denialKey, denial);
  const report = shallowRef<T | null>(null);
  const loading = ref(true);
  const refreshing = ref(false);
  const error = ref<string | Error>('');
  let generation = 0;
  let active = true;
  onScopeDispose(() => { active = false; generation++; });

  watch(denial, (event) => {
    if (!event) return;
    generation++;
    report.value = null;
    clearDetails?.();
    error.value = event.error;
    loading.value = false;
    refreshing.value = false;
  }, { flush: 'sync' });

  function rejectIfDenied(e: unknown): boolean {
    if (!e || typeof e !== 'object' || !('status' in e) || e.status !== 403) return false;
    denial.value = { error: e instanceof Error ? e : Object.assign(new Error(t('Нет доступа к финансам')), { status: 403 }) };
    return true;
  }

  // Дополнительные запросы плана тоже не должны восстанавливать старый снимок.
  function accessGuard() {
    const start = generation;
    return () => active && start === generation;
  }

  async function load(fresh = false): Promise<void> {
    const seq = ++generation;
    loading.value = !fresh || !report.value;
    refreshing.value = fresh;
    error.value = '';
    try {
      const result = await read(fresh);
      if (seq === generation) report.value = result;
    } catch (e) {
      if (rejectIfDenied(e) || seq !== generation) return;
      error.value = e instanceof Error ? e : fallback;
    } finally {
      if (seq === generation) {
        loading.value = false;
        refreshing.value = false;
      }
    }
  }

  return { report, loading, refreshing, error, load, rejectIfDenied, accessGuard };
}
