import type {
  InnDuplicateGroup, InnMergeRequest, InnMergeResult, OnecPartiesPreview, OnecReconciliation, OnecPartiesResult, WorkflowCaseDetail, WorkflowHome, WorkflowHomePage, WorkflowHomeQuery, WorkflowOnecStatus, WorkflowPatch,
} from '@avateam/shared';
import { req } from '../http';
import { authHeader, clearAuth } from '../auth';

const PREFIX = '/api/document-workflows';
const DEADLINE = { timeoutMs: 20_000, timeoutMessage: 'Документооборот долго не отвечает. Повторите загрузку.' };
export interface WorkflowLinkTarget { id: number; title: string; kind: 'deal' | 'contract' }
export interface WorkflowNeighbors { previousId: number | null; nextId: number | null; total: number; position: number | null }
export const workflowApi = {
  query(input: WorkflowHomeQuery, signal?: AbortSignal): Promise<WorkflowHomePage> {
    return req(`${PREFIX}/home/query`, { method: 'POST', body: JSON.stringify(input), signal }, { ...DEADLINE, timeoutMs: 40_000 });
  },
  export(input: WorkflowHomeQuery & { columns: string[] }, signal?: AbortSignal): Promise<{ csv: string; count: number }> {
    return req(`${PREFIX}/home/export`, { method: 'POST', body: JSON.stringify(input), signal }, { ...DEADLINE, timeoutMs: 40_000 });
  },
  neighbors(input: WorkflowHomeQuery & { caseId: number }, signal?: AbortSignal): Promise<WorkflowNeighbors> {
    return req(`${PREFIX}/home/neighbors`, { method: 'POST', body: JSON.stringify(input), signal }, { ...DEADLINE, timeoutMs: 40_000 });
  },
  linkTargets(input: { scope: 'mine' | 'all'; partyId: number; search: string; offset: number; limit: number }, signal?: AbortSignal): Promise<{
    rows: WorkflowLinkTarget[]; total: number; nextOffset: number | null;
  }> {
    return req(`${PREFIX}/home/link-targets`, { method: 'POST', body: JSON.stringify(input), signal }, DEADLINE);
  },
  /** Входной экран: сделки, договоры, счета и клиенты одним ответом. */
  home(scope: 'mine' | 'all', signal?: AbortSignal): Promise<WorkflowHome> {
    return req(`${PREFIX}/home?scope=${scope}`, { signal }, { ...DEADLINE, timeoutMs: 40_000 });
  },
  detail(id: number, signal?: AbortSignal): Promise<WorkflowCaseDetail> {
    return req(`${PREFIX}/cases/${id}`, { signal }, DEADLINE);
  },
  update(id: number, patch: WorkflowPatch): Promise<WorkflowCaseDetail> {
    return req(`${PREFIX}/cases/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }, DEADLINE);
  },
  generate(id: number, templateId: number, contactId: number | null): Promise<WorkflowCaseDetail> {
    return req(`${PREFIX}/cases/${id}/documents`, { method: 'POST', body: JSON.stringify({ templateId, contactId }) }, { ...DEADLINE, timeoutMs: 45_000 });
  },
  onecStatus(signal?: AbortSignal): Promise<WorkflowOnecStatus> {
    return req(`${PREFIX}/onec`, { signal }, DEADLINE);
  },
  /** Полная выгрузка договоров и счетов из 1С идёт до пары минут. */
  onecImport(): Promise<WorkflowOnecStatus> {
    return req(`${PREFIX}/onec/import`, { method: 'POST' }, { timeoutMs: 180_000, timeoutMessage: '1С долго отвечает. Данные подтянутся при следующей синхронизации.' });
  },
  /** Привязать договор 1С к сделке или договору ERP вручную: синхронизация это решение не затрёт. */
  onecLink(contractId: number, recordId: number): Promise<{ recordId: number }> {
    return req(`${PREFIX}/onec/contracts/${contractId}/link`, { method: 'POST', body: JSON.stringify({ recordId }) }, DEADLINE);
  },
  onecUnlink(contractId: number): Promise<{ ok: true }> {
    return req(`${PREFIX}/onec/contracts/${contractId}/link`, { method: 'DELETE' }, DEADLINE);
  },
  onecCreateContract(contractId: number): Promise<{ recordId: number }> {
    return req(`${PREFIX}/onec/contracts/${contractId}/contract`, { method: 'POST' }, DEADLINE);
  },
  /** «Завести клиентов из 1С»: сначала список, потом заведение подтверждённых ИНН. */
  onecParties(months: number): Promise<OnecPartiesPreview> {
    return req(`${PREFIX}/onec/parties?months=${months}`, undefined, DEADLINE);
  },
  onecApplyParties(months: number, inns: string[]): Promise<OnecPartiesResult> {
    return req(`${PREFIX}/onec/parties`, { method: 'POST', body: JSON.stringify({ months, inns }) }, { ...DEADLINE, timeoutMs: 120_000 });
  },
  /** Сверка долга с 1С — администратору, только чтение. */
  onecReconciliation(): Promise<OnecReconciliation> {
    return req(`${PREFIX}/onec/reconciliation`, undefined, DEADLINE);
  },
  /** Дубли клиентов по ИНН — администратору. */
  innDuplicates(): Promise<{ groups: InnDuplicateGroup[] }> {
    return req(`${PREFIX}/inn-duplicates`, undefined, DEADLINE);
  },
  mergeInnDuplicates(groups: InnMergeRequest[]): Promise<InnMergeResult> {
    return req(`${PREFIX}/inn-duplicates/merge`, { method: 'POST', body: JSON.stringify({ groups }) }, { ...DEADLINE, timeoutMs: 180_000 });
  },
};

export async function downloadAttachment(id: number, filename: string): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`/api/attachments/${id}/download`, { headers: authHeader(), signal: controller.signal });
    if (response.status === 401) { clearAuth(); throw new Error('Требуется вход'); }
    if (!response.ok) throw new Error('Не удалось скачать документ. Повторите попытку.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } finally { clearTimeout(timer); }
}
