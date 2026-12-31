// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App, type Slots } from 'vue';
import type { WorkflowHomeInvoice } from '@avateam/shared';
const mocks = vi.hoisted(() => ({ linkTargets: vi.fn(), onecLink: vi.fn(), onecCreateContract: vi.fn() }));
vi.mock('./api', () => ({ workflowApi: mocks }));
vi.mock('@/components/ui/dialog', async () => {
  const { h } = await import('vue');
  const pass = { setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('div', {}, slots.default?.()) };
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogHeader: pass, DialogTitle: pass };
});
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h: render, inject, provide, computed } = await import('vue');
  const KEY = Symbol('select');
  return {
    Select: defineComponent({
      props: { modelValue: String, disabled: Boolean },
      emits: ['update:modelValue'],
      setup(props, { emit, slots }) {
        provide(KEY, {
          value: computed(() => props.modelValue ?? ''),
          select: (v: string) => emit('update:modelValue', v),
        });
        return () => render('div', { 'data-ui-select': '' }, slots.default?.());
      },
    }),
    SelectTrigger: defineComponent({
      setup(_props, { attrs, slots }) {
        return () => render('button', { type: 'button', ...attrs }, slots.default?.());
      },
    }),
    SelectValue: defineComponent({
      props: { placeholder: String },
      setup(props) {
        const ctx = inject<{ value: { value: string } }>(KEY);
        return () => render('span', ctx?.value.value || props.placeholder || '');
      },
    }),
    SelectContent: defineComponent({
      setup(_props, { slots }) {
        return () => render('div', { 'data-ui-select-content': '' }, slots.default?.());
      },
    }),
    SelectItem: defineComponent({
      props: { value: { type: String, required: true }, disabled: Boolean },
      setup(props, { slots }) {
        const ctx = inject<{ select: (v: string) => void }>(KEY);
        return () => render('button', {
          type: 'button',
          'data-select-option': props.value,
          disabled: props.disabled,
          onClick: () => ctx?.select(props.value),
        }, slots.default?.());
      },
    }),
  };
});
vi.mock('@/components/ActionHelp.vue', () => ({ default: { render: () => null } }));
import OnecLinkDialog from './OnecLinkDialog.vue';

let app: App | undefined;
let host: HTMLDivElement;
const invoice = (id: number, partyId: number): WorkflowHomeInvoice => ({ id, partyId, caseId: null,
  number: '123', issuedAt: null, dueAt: null, amount: 100, paid: 0, currency: 'RUB',
  onecContract: { id: 3, number: '456', issuedAt: null, link: 'none' } });
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await nextTick(); }
async function mount() {
  const selected = ref(invoice(1, 10));
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(OnecLinkDialog, { open: true, invoice: selected.value, partyTitle: 'Клиент', scope: 'all' }) });
  app.mount(host); await vi.advanceTimersByTimeAsync(1); await flush();
  return selected;
}
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; vi.useRealTimers(); });

describe('on-demand workflow link targets', () => {
  it('uses the current scope and loads further targets without a full home response', async () => {
    mocks.linkTargets.mockResolvedValueOnce({ rows: [{ id: 1000, title: 'Вне первой страницы', kind: 'contract' }], total: 2, nextOffset: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 1001, title: 'Другая карточка', kind: 'deal' }], total: 2, nextOffset: null });
    await mount();
    expect(mocks.linkTargets.mock.calls[0]![0]).toEqual({ scope: 'all', partyId: 10, search: '', offset: 0, limit: 50 });
    expect(host.textContent).toContain('Вне первой страницы');
    [...host.querySelectorAll('button')].find(item => item.textContent?.includes('Показать ещё'))!.click(); await flush();
    expect(mocks.linkTargets.mock.calls[1]![0]).toMatchObject({ offset: 1, limit: 50 });
    expect(host.querySelectorAll('select')).toHaveLength(0);
    expect(host.querySelectorAll('[data-select-option]')).toHaveLength(2);
  });

  it('ignores an old customer response after the invoice changes', async () => {
    let finish!: (value: unknown) => void;
    mocks.linkTargets.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ rows: [{ id: 2000, title: 'Новый клиент', kind: 'deal' }], total: 1, nextOffset: null });
    const selected = await mount();
    selected.value = invoice(2, 20); await nextTick(); await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.linkTargets.mock.calls[0]![1].aborted).toBe(true);
    finish({ rows: [{ id: 1000, title: 'Старый клиент', kind: 'contract' }], total: 1, nextOffset: null }); await flush();
    expect(host.textContent).toContain('Новый клиент');
    expect(host.textContent).not.toContain('Старый клиент');
  });

  it('debounces text search and aborts loading when unmounted', async () => {
    mocks.linkTargets.mockResolvedValueOnce({ rows: [], total: 0, nextOffset: null })
      .mockReturnValueOnce(new Promise(() => {}));
    await mount();
    const input = host.querySelector('input')!;
    expect(input.maxLength).toBe(200);
    input.value = 'номер'; input.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
    await vi.advanceTimersByTimeAsync(199); expect(mocks.linkTargets).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(mocks.linkTargets.mock.calls[1]![0]).toMatchObject({ search: 'номер' });
    app!.unmount(); app = undefined;
    expect(mocks.linkTargets.mock.calls[1]![1].aborted).toBe(true);
  });

  it('allows retry after a failed options request without creating or linking a record', async () => {
    mocks.linkTargets.mockRejectedValueOnce(new Error('Не удалось загрузить'))
      .mockResolvedValueOnce({ rows: [{ id: 1000, title: 'Договор', kind: 'contract' }], total: 1, nextOffset: null });
    await mount();
    [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Повторить загрузку')!.click(); await flush();
    expect(host.querySelectorAll('[data-select-option]')).toHaveLength(1);
    expect(mocks.onecLink).not.toHaveBeenCalled();
  });

  it('#564: позволяет заново создать договор ERP из договора 1С для отвязанного счёта', async () => {
    mocks.linkTargets.mockResolvedValueOnce({ rows: [], total: 0, nextOffset: null });
    mocks.onecCreateContract.mockResolvedValueOnce({ recordId: 777 });
    await mount();
    const createBtn = [...host.querySelectorAll('button')]
      .find(button => button.textContent?.includes('Создать договор ERP из договора 1С'))!;
    expect(createBtn.disabled).toBe(false);
    createBtn.click(); await flush();
    expect(mocks.onecCreateContract).toHaveBeenCalledWith(3);
  });
});
