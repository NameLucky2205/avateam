// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { DocumentTemplate } from '../api';

const mocks = vi.hoisted(() => ({
  recordDocuments: vi.fn(),
  documentTemplates: vi.fn(),
  generateDocument: vi.fn(),
  deleteDocument: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    recordDocuments: mocks.recordDocuments,
    documentTemplates: mocks.documentTemplates,
    generateDocument: mocks.generateDocument,
    deleteDocument: mocks.deleteDocument,
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}));
vi.mock('@/components/ui/select', () => {
  const Select = defineComponent({
    props: ['modelValue'],
    emits: ['update:modelValue'],
    setup(props, { slots, emit }) {
      return () => h(
        'select',
        {
          'data-test': 'template-select',
          value: props.modelValue,
          onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
        },
        slots.default?.(),
      );
    },
  });
  const Passthrough = defineComponent({ inheritAttrs: false, setup(_, { slots }) { return () => slots.default?.(); } });
  const SelectItem = defineComponent({
    props: ['value'],
    setup(props, { slots }) {
      return () => h('option', { value: props.value }, slots.default?.());
    },
  });
  return {
    Select,
    SelectTrigger: Passthrough,
    SelectValue: Passthrough,
    SelectContent: Passthrough,
    SelectItem,
  };
});

import RecordDocuments from './RecordDocuments.vue';

let app: App;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

const tpl = (over: Partial<DocumentTemplate>): DocumentTemplate => ({
  id: 1,
  name: 'Счёт',
  objectTypeKey: 'deal',
  body: '{{title}}',
  format: 'markdown',
  isActive: true,
  createdAt: '2026-12-27T10:00:00Z',
  ...over,
});

async function mount(): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(RecordDocuments, { recordId: 42, objectTypeKey: 'deal' }) });
  app.mount(host);
  await flush();
}

afterEach(() => {
  app?.unmount();
  host?.remove();
  vi.resetAllMocks();
});

describe('RecordDocuments (#586)', () => {
  it('скрывает выключенные шаблоны и при отказе 400 обновляет список шаблонов', async () => {
    mocks.recordDocuments.mockResolvedValue([]);
    mocks.documentTemplates
      .mockResolvedValueOnce([
        tpl({ id: 1, name: 'Активный акт', isActive: true }),
        tpl({ id: 2, name: 'Выключенный акт', isActive: false }),
        tpl({ id: 3, name: 'Договор Word', isActive: true, format: 'docx' as unknown as DocumentTemplate['format'] }),
      ])
      .mockResolvedValueOnce([
        tpl({ id: 1, name: 'Активный акт', isActive: false }),
      ]);
    mocks.generateDocument.mockRejectedValueOnce(
      Object.assign(new Error('Шаблон выключен — генерация по нему недоступна'), { status: 400 }),
    );

    await mount();

    const options = [...host.querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toEqual(['Активный акт']);

    const select = host.querySelector<HTMLSelectElement>('[data-test="template-select"]')!;
    select.value = '1';
    select.dispatchEvent(new Event('change'));
    await flush();

    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Сгенерировать'))!;
    btn.click();
    await flush();

    expect(mocks.generateDocument).toHaveBeenCalledWith(42, 1);
    expect(mocks.toastError).toHaveBeenCalledWith('Шаблон выключен — генерация по нему недоступна');
    expect(mocks.documentTemplates).toHaveBeenCalledTimes(2);
    expect([...host.querySelectorAll('option')]).toEqual([]);
  });
});
