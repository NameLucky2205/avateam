// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App, type Ref } from 'vue';
import type { WorkflowCaseDetail } from '@avateam/shared';
import WorkflowEditor from './WorkflowEditor.vue';

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('./api', () => ({ workflowApi: { update } }));
// Оставляем настоящий template/Vue v-model/save; убираем только portal/focus shell.
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const Shell = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog: Shell, DialogContent: Shell, DialogHeader: Shell, DialogTitle: Shell };
});

function detail(amount: number | null = null, recordAmount: number | null = null): WorkflowCaseDetail {
  return {
    record: { id: 42, kind: 'contract', title: 'Синтетический договор', stage: 'active', stageName: 'В работе',
      stageColor: null, party: null, assignees: [], amount: recordAmount, currency: 'RUB', invoicedAmount: null,
      paidAmount: null, dueAt: null, updatedAt: '2026-10-29T00:00:00Z' },
    workflow: { revision: 7, amount, currency: 'RUB', contactId: null, notes: 'Сохранённые заметки',
      paymentTerms: 'Аванс 30%', plannedDueAt: null, actualCompletedAt: null, updatedAt: null },
    party: null, contacts: [], contracts: [], documents: [], invoices: [], payments: [], onecContracts: [], events: [],
    stages: [{ key: 'active', name: 'В работе', color: 'blue', active: true }], stageActive: true,
    capabilities: { canEdit: true, canGenerate: false, canSendEdo: false, edoReason: '', paymentDataComplete: true,
      templates: 0, canEditTemplates: false },
  };
}

let app: App | undefined;
let host: HTMLDivElement;
let open: Ref<boolean>;
let current: Ref<WorkflowCaseDetail>;
const saved = vi.fn();
const vueErrors: unknown[] = [];

async function mount(value = detail()): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  open = ref(false); current = ref(value);
  update.mockResolvedValue(value);
  app = createApp({ render: () => h(WorkflowEditor, {
    open: open.value, detail: current.value, onSaved: saved,
    'onUpdate:open': (value: boolean) => { open.value = value; },
  }) });
  app.config.errorHandler = error => { vueErrors.push(error); };
  app.mount(host); open.value = true; await nextTick();
}
async function enter(value: string, selector = 'input[inputmode="decimal"]'): Promise<void> {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
}
async function submit(): Promise<void> {
  host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await nextTick(); await Promise.resolve(); await nextTick();
}
afterEach(() => {
  app?.unmount(); host?.remove(); app = undefined; vueErrors.length = 0; vi.clearAllMocks();
});

describe('стоимость в настоящем Vue input → submit', () => {
  it('сохраняет введённые 1700000 числом и сохраняет форму PATCH', async () => {
    await mount(); await enter('1700000'); await submit();
    expect(vueErrors).toEqual([]);
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(42, { revision: 7, amount: 1700000, currency: 'RUB',
      plannedDueAt: null, actualCompletedAt: null, contactId: null, notes: 'Сохранённые заметки', paymentTerms: 'Аванс 30%' });
    expect(saved).toHaveBeenCalledOnce(); expect(open.value).toBe(false);
  });

  it.each(['1 700 000,50', '1\u00a0700\u00a0000,50', '1\u202f700\u202f000,50'])('принимает вставку %s', async value => {
    await mount(); await enter(value); await submit();
    expect(vueErrors).toEqual([]); expect(update.mock.calls[0]?.[1].amount).toBe(1700000.5);
  });

  it.each(['12000', '12 000,00'])('не делает сумму карточки собственной после ввода %s', async value => {
    await mount(detail(null, 12000)); await enter(value);
    expect(host.textContent).toContain('из карточки договора');
    await submit(); expect(update.mock.calls[0]?.[1].amount).toBeNull(); expect(vueErrors).toEqual([]);
  });

  it('сохраняет существующую собственную сумму даже при равной сумме карточки', async () => {
    await mount(detail(12000, 12000)); await enter('12 000,00'); await submit();
    expect(update.mock.calls[0]?.[1].amount).toBe(12000);
  });

  it.each([0, 12000, 0.29, 999999999999])('без редактирования сохраняет допустимую собственную сумму %s', async amount => {
    await mount(detail(amount)); await submit();
    expect(update.mock.calls[0]?.[1].amount).toBe(amount); expect(vueErrors).toEqual([]);
  });

  it.each([0, 12000, 1e21, 1e-7])('без редактирования оставляет сумму карточки %s у карточки', async amount => {
    await mount(detail(null, amount)); await submit();
    expect(update.mock.calls[0]?.[1].amount).toBeNull(); expect(vueErrors).toEqual([]);
  });

  it.each([['', null], ['0', 0]] as const)('передаёт %j как %s', async (input, amount) => {
    await mount(detail(12000)); await enter(input); await submit();
    expect(update.mock.calls[0]?.[1].amount).toBe(amount); expect(vueErrors).toEqual([]);
  });

  it.each(['-1', 'abc', '0x10', '1e3', 'Infinity', '1 00', '1'.repeat(129), '0.001', '12,345', '1000000000000'])('отклоняет %s и позволяет исправить без потери полей', async value => {
    await mount(); await enter('Новые заметки', 'textarea[placeholder^="Договорённости"]');
    await enter('Оплата после акта', 'textarea[placeholder^="Аванс"]');
    await enter(value); await submit();
    expect(update).not.toHaveBeenCalled(); expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/сумм/);
    expect(open.value).toBe(true); expect(vueErrors).toEqual([]);
    await enter('12,50'); await submit();
    expect(update.mock.calls[0]?.[1]).toMatchObject({ amount: 12.5, notes: 'Новые заметки', paymentTerms: 'Оплата после акта' });
  });

  it('после ошибки API повторяет те же поля и не теряет введённую сумму', async () => {
    await mount(); update.mockRejectedValueOnce(new Error('Сеть недоступна'));
    await enter('12 000,50'); await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Сеть недоступна'); expect(saved).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.value).toBe('12 000,50');
    await submit(); expect(update).toHaveBeenCalledTimes(2); expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
    expect(saved).toHaveBeenCalledOnce(); expect(vueErrors).toEqual([]);
  });

  it('после повторного открытия берёт сумму и revision из нового ответа', async () => {
    await mount(); await enter('bad'); await submit();
    open.value = false; await nextTick(); current.value = detail(45); current.value.workflow.revision = 8;
    open.value = true; await nextTick();
    expect(host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!.value).toBe('45');
    expect(host.querySelector('[role="alert"]')).toBeNull(); await submit();
    expect(update.mock.calls[0]?.[1]).toMatchObject({ amount: 45, revision: 8 });
  });
});
