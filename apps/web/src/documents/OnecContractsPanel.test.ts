// @vitest-environment happy-dom
import { createApp, h } from 'vue';
import { expect, it, vi } from 'vitest';
import type { WorkflowOnecContract } from '@avateam/shared';
import OnecContractsPanel from './OnecContractsPanel.vue';

vi.mock('./api', () => ({ workflowApi: {} }));
vi.mock('../lib/action-help', () => ({ confirmAction: vi.fn() }));

it('отличает сумму договора от количества счетов в выгрузке с учётом архива ERP', () => {
  const agreement: WorkflowOnecContract = { id: 1, number: '87', issuedAt: null, amount: 200, currency: 'RUB',
    caseId: 7, link: 'auto', invoices: 2, linkedBy: null, linkedAt: null };
  const detail: InstanceType<typeof OnecContractsPanel>['$props']['detail'] = { record: { id: 7, kind: 'deal' }, capabilities: { canEdit: false }, contracts: [],
    onecContracts: [agreement, { ...agreement, id: 2, number: '88', caseId: null, link: 'none', invoices: 0, amount: null }],
  };
  const host = document.createElement('div');
  const app = createApp({ render: () => h(OnecContractsPanel, { detail }) });
  app.mount(host);
  try {
    expect(host.textContent).toContain('Счетов в выгрузке 1С с учётом архива ERP — 2');
    expect(host.textContent).toContain('сумма договора 200 ₽');
    expect(host.textContent).toContain('Счетов в выгрузке 1С с учётом архива ERP — 0');
    expect(host.textContent?.match(/сумма договора/g)).toHaveLength(1);
  } finally { app.unmount(); }
});
