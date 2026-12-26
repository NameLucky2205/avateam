import { ref } from 'vue';
import type { WorkflowCaseDetail } from '@avateam/shared';
import { workflowApi } from './api';
import { errorText } from './format';

type Client = Pick<typeof workflowApi, 'detail'>;
/** Each request owns its result. A slow response can never replace the newly selected case. */
export function useDocumentWorkflows(client: Client = workflowApi) {
  const detail = ref<WorkflowCaseDetail | null>(null);
  const selectedId = ref<number | null>(null);
  const detailLoading = ref(false);
  const detailError = ref('');
  let detailController: AbortController | null = null;
  let detailVersion = 0;

  async function select(id: number | null, refresh = false): Promise<void> {
    const version = ++detailVersion;
    detailController?.abort();
    detailController = new AbortController();
    selectedId.value = id;
    detailError.value = '';
    if (!refresh || detail.value?.record.id !== id) detail.value = null;
    detailLoading.value = id !== null;
    if (id === null) return;
    try {
      const result = await client.detail(id, detailController.signal);
      if (version === detailVersion) detail.value = result;
    } catch (error) {
      if (version === detailVersion) { detail.value = null; detailError.value = errorText(error); }
    } finally {
      if (version === detailVersion) detailLoading.value = false;
    }
  }

  function acceptDetail(result: WorkflowCaseDetail): void {
    // A mutation started on another case must not take over the current workspace.
    if (selectedId.value === result.record.id) detail.value = result;
  }

  function dispose(): void {
    detailVersion += 1;
    detailController?.abort();
  }

  return { detail, selectedId, detailLoading, detailError, select, acceptDetail, dispose };
}
