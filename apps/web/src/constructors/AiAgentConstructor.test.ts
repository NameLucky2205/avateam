// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  aiAgents: vi.fn(),
  aiAgent: vi.fn(),
  updateAiAgent: vi.fn(),
  createAiAgent: vi.fn(),
  deleteAiAgent: vi.fn(),
  addAiSource: vi.fn(),
  deleteAiSource: vi.fn(),
  runAiAgent: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    aiAgents: mocks.aiAgents,
    aiAgent: mocks.aiAgent,
    updateAiAgent: mocks.updateAiAgent,
    createAiAgent: mocks.createAiAgent,
    deleteAiAgent: mocks.deleteAiAgent,
    addAiSource: mocks.addAiSource,
    deleteAiSource: mocks.deleteAiSource,
    runAiAgent: mocks.runAiAgent,
  },
}));
vi.mock('@/lib/action-help', () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h: render, inject, provide, computed } = await import('vue');
  const KEY = Symbol('select');
  return {
    Select: defineComponent({
      props: { modelValue: String },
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
        return () => render('button', { type: 'button', 'data-select-trigger': '', ...attrs }, slots.default?.());
      },
    }),
    SelectValue: defineComponent({
      setup(_props, { slots }) {
        return () => render('span', { 'data-select-value': '' }, slots.default?.());
      },
    }),
    SelectContent: defineComponent({
      setup(_props, { slots }) {
        return () => render('div', { 'data-ui-select-content': '' }, slots.default?.());
      },
    }),
    SelectItem: defineComponent({
      props: { value: { type: String, required: true } },
      setup(props, { slots }) {
        const ctx = inject<{ select: (v: string) => void }>(KEY);
        return () => render('button', {
          type: 'button',
          'data-select-option': props.value,
          onClick: () => ctx?.select(props.value),
        }, slots.default?.());
      },
    }),
  };
});

import AiAgentConstructor from './AiAgentConstructor.vue';

let app: App | null = null;
let root: HTMLDivElement | null = null;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = null;
  root = null;
});

describe('#626 AiAgentConstructor separates server default (null) from explicit mock provider', () => {
  it('displays server default for provider=null and saves explicit "mock" without resetting to null', async () => {
    let savedProvider: string | null = null;
    mocks.aiAgents.mockResolvedValue([{ id: 1, name: 'Саппорт', model: 'main', sourceCount: 0 }]);
    mocks.aiAgent.mockImplementation(async () => ({
      id: 1,
      name: 'Саппорт',
      systemPrompt: 'Помогай клиентам',
      model: 'main',
      temperature: 0.4,
      provider: savedProvider,
      toolsEnabled: false,
      sources: [],
    }));
    mocks.updateAiAgent.mockImplementation(async (_id: number, patch: { provider?: string | null }) => {
      savedProvider = patch.provider ?? null;
      return {
        id: 1,
        name: 'Саппорт',
        systemPrompt: 'Помогай клиентам',
        model: 'main',
        temperature: 0.4,
        provider: savedProvider,
        toolsEnabled: false,
        sources: [],
      };
    });

    root = document.createElement('div');
    document.body.append(root);
    app = createApp({ setup: () => () => h(AiAgentConstructor) });
    app.mount(root);
    await flush();
    await flush();

    // Изначально provider === null -> отображается «По умолчанию», а не «Мок».
    expect(root.querySelector('[data-select-value]')?.textContent?.trim()).toBe('По умолчанию');

    // Выбираем явный провайдер «Мок (офлайн-заглушка)» и сохраняем.
    const mockOption = root.querySelector<HTMLButtonElement>('[data-select-option="mock"]');
    expect(mockOption).not.toBeNull();
    mockOption!.click();
    await nextTick();
    expect(root.querySelector('[data-select-value]')?.textContent?.trim()).toBe('Мок (офлайн-заглушка)');

    const saveBtn = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!;
    saveBtn.click();
    await flush();
    await flush();

    expect(mocks.updateAiAgent).toHaveBeenCalledWith(1, expect.objectContaining({ provider: 'mock' }));
    expect(root.querySelector('[data-select-value]')?.textContent?.trim()).toBe('Мок (офлайн-заглушка)');

    // Возврат на «По умолчанию» отправляет provider: null.
    const defaultOption = root.querySelector<HTMLButtonElement>('[data-select-option="default"]');
    expect(defaultOption).not.toBeNull();
    defaultOption!.click();
    await nextTick();
    saveBtn.click();
    await flush();
    await flush();

    expect(mocks.updateAiAgent).toHaveBeenLastCalledWith(1, expect.objectContaining({ provider: null }));
    expect(root.querySelector('[data-select-value]')?.textContent?.trim()).toBe('По умолчанию');
  });
});
