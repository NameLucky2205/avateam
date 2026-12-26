// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowCaseDetail, WorkflowCaseSummary } from '@avateam/shared';
import { useDocumentWorkflows } from './use-document-workflows';

vi.mock('./api', () => ({ workflowApi: {} }));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function record(id: number): WorkflowCaseSummary {
  return { id, kind: 'deal', title: `Сделка ${id}`, stage: 'new', stageName: 'Новая', stageColor: null, party: null, assignees: [], amount: 100, currency: 'RUB', invoicedAmount: 0, paidAmount: null, dueAt: null, updatedAt: '2026-10-08T00:00:00Z' };
}
function detail(id: number): WorkflowCaseDetail {
  return { record: record(id), workflow: { revision: 1, amount: 100, currency: 'RUB', contactId: null, notes: '', paymentTerms: '', plannedDueAt: null, actualCompletedAt: null, updatedAt: null }, party: null, contacts: [], contracts: [], documents: [], invoices: [], payments: [], onecContracts: [], events: [], stages: [], stageActive: true, capabilities: { canEdit: true, canGenerate: true, canSendEdo: false, edoReason: 'Не подключено', paymentDataComplete: false, templates: 0, canEditTemplates: false } };
}
describe('workflow request ownership', () => {
  it('clears previous customer immediately and ignores an older detail response', async () => {
    const first = deferred<WorkflowCaseDetail>();
    const second = deferred<WorkflowCaseDetail>();
    const client = { detail: vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise) };
    const store = useDocumentWorkflows(client);
    const firstLoad = store.select(1);
    const secondLoad = store.select(2);
    expect(client.detail.mock.calls[0]![1].aborted).toBe(true);
    expect(store.detail.value).toBeNull();
    second.resolve(detail(2)); await secondLoad;
    first.resolve(detail(1)); await firstLoad;
    expect(store.detail.value?.record.id).toBe(2);
    expect(store.detailLoading.value).toBe(false);
  });
  it('never retains another customer when the new customer fails to load', async () => {
    const client = { detail: vi.fn().mockResolvedValueOnce(detail(1)).mockRejectedValueOnce(new Error('Доступ закрыт')) };
    const store = useDocumentWorkflows(client);
    await store.select(1); await store.select(2);
    expect(store.detail.value).toBeNull();
    expect(store.detailError.value).toBe('Доступ закрыт');
  });
  it('a mutation on a previous selection does not replace the open case', async () => {
    const store = useDocumentWorkflows({ detail: vi.fn().mockResolvedValue(detail(2)) });
    await store.select(2); store.acceptDetail(detail(1));
    expect(store.detail.value?.record.id).toBe(2);
  });
});
