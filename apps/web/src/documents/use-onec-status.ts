import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { WorkflowOnecStatus } from '@avateam/shared';
import { hasCapability } from '../edition';
import { workflowApi } from './api';
import { errorText } from './format';
import { onecFreshness } from './freshness';

/** Цвет должен меняться сам: загрузка опоздала — точка желтеет без перезагрузки страницы. */
const RELOAD_MS = 5 * 60_000;
const TICK_MS = 60_000;

export function useOnecStatus(onSynced: () => void) {
  const status = ref<WorkflowOnecStatus | null>(null);
  const loadError = ref('');
  const importError = ref('');
  const busy = ref(false);
  const now = ref(Date.now());
  let reloadTimer: ReturnType<typeof setInterval> | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;

  const freshness = computed(() => onecFreshness(status.value, now.value));

  async function load(): Promise<void> {
    if (!hasCapability('contracts.onec_sync')) return;
    try {
      status.value = await workflowApi.onecStatus();
      loadError.value = '';
    } catch (caught) { loadError.value = errorText(caught); }
    now.value = Date.now();
  }

  async function runImport(): Promise<void> {
    if (busy.value) return;
    busy.value = true; importError.value = '';
    try {
      status.value = await workflowApi.onecImport();
      onSynced();
    } catch (caught) {
      importError.value = errorText(caught);
      // Неудача записана на сервере — подтягиваем её, чтобы точка покраснела сразу.
      await load();
    } finally {
      busy.value = false;
      now.value = Date.now();
    }
  }

  onMounted(() => {
    void load();
    reloadTimer = setInterval(() => { void load(); }, RELOAD_MS);
    tickTimer = setInterval(() => { now.value = Date.now(); }, TICK_MS);
  });
  onBeforeUnmount(() => { clearInterval(reloadTimer); clearInterval(tickTimer); });

  return { status, freshness, loadError, importError, busy, load, runImport };
}
