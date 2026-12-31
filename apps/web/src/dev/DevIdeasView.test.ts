// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { DevIdeaItem } from '../api/dev-ideas';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  addOption: vi.fn(),
  vote: vi.fn(),
  addComment: vi.fn(),
  decide: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devIdeas: {
      list: mocks.list,
      create: mocks.create,
      update: mocks.update,
      addOption: mocks.addOption,
      vote: mocks.vote,
      addComment: mocks.addComment,
      decide: mocks.decide,
    },
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: vi.fn() },
}));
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
        return () => render('div', { 'data-ui-select': '', 'data-value': props.modelValue ?? '' }, slots.default?.());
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

import DevIdeasView from './DevIdeasView.vue';

let host: HTMLDivElement;
let app: App | null = null;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

function makeIdea(over: Partial<DevIdeaItem> = {}): DevIdeaItem {
  return {
    id: 1,
    projectId: 10,
    title: 'QA-TEST',
    summary: 'Короткое описание',
    problem: 'Описание проблемы',
    audience: 'Команда',
    audienceNote: '',
    successCriteria: 'Быстрее в 2 раза',
    sourceLabel: 'Совещание',
    estimateHint: '~5 оч.',
    status: 'discussing',
    decisionReason: null,
    decidedAt: null,
    decidedByName: null,
    createdBy: 1,
    createdByName: 'Антон',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    votesTotal: 0,
    myOptionId: null,
    options: [],
    commentsCount: 0,
    comments: [],
    epic: null,
    release: null,
    ...over,
  };
}

function mockListWith(item: DevIdeaItem): void {
  mocks.list.mockResolvedValue({
    projectId: 10,
    projectName: 'AvaTeam',
    counts: {
      all: 1,
      discussing: item.status === 'draft' || item.status === 'discussing' || item.status === 'ready' ? 1 : 0,
      accepted: item.status === 'accepted' ? 1 : 0,
      postponed: item.status === 'postponed' ? 1 : 0,
      rejected: item.status === 'rejected' ? 1 : 0,
    },
    items: [item],
    releases: [],
    canCreateEpic: true,
  });
}

function clickEditButton(): void {
  const panel = host.querySelector('[data-test="idea-detail-panel"]')!;
  const btn = Array.from(panel.querySelectorAll('button')).find((b) => b.textContent?.includes('Править'));
  expect(btn).toBeTruthy();
  btn!.click();
}
function pickStatus(value: string): void {
  expect(document.querySelectorAll('select')).toHaveLength(0);
  const root = document.querySelector<HTMLElement>('#idea-status')!.closest<HTMLElement>('[data-ui-select]')!;
  root.querySelector<HTMLButtonElement>(`[data-select-option="${value}"]`)!.click();
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.update.mockResolvedValue({ ok: true });
  mocks.create.mockResolvedValue({ id: 2 });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

describe('DevIdeasView / DevIdeaNewDialog (#738)', () => {
  it('не отправляет status при правке только текста замысла в обсуждении', async () => {
    mockListWith(makeIdea({ status: 'discussing' }));
    app = createApp({ render: () => h(DevIdeasView, { projectId: 10 }) });
    app.mount(host);
    await flush();

    clickEditButton();
    await flush();

    const titleInput = document.querySelector<HTMLInputElement>('#idea-title')!;
    titleInput.value = 'QA-TEST уточнённое название';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="idea-save-btn"]')!.click();
    await flush();

    expect(mocks.update).toHaveBeenCalledOnce();
    const [id, patch] = mocks.update.mock.calls[0]!;
    expect(id).toBe(1);
    expect(patch.title).toBe('QA-TEST уточнённое название');
    expect('status' in patch).toBe(false);
  });

  it('отправляет status только если пользователь явно изменил его в форме правки', async () => {
    mockListWith(makeIdea({ status: 'discussing' }));
    app = createApp({ render: () => h(DevIdeasView, { projectId: 10 }) });
    app.mount(host);
    await flush();

    clickEditButton();
    await flush();

    // Сначала меняем на ready и возвращаем обратно в discussing — status не должен уйти.
    pickStatus('ready');
    await nextTick();
    pickStatus('discussing');
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="idea-save-btn"]')!.click();
    await flush();

    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect('status' in mocks.update.mock.calls[0]![1]).toBe(false);

    // Теперь открываем снова и действительно переводим в ready — status отправляется.
    clickEditButton();
    await flush();
    pickStatus('ready');
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="idea-save-btn"]')!.click();
    await flush();

    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(mocks.update.mock.calls[1]![1]).toMatchObject({ status: 'ready' });
  });

  it('отправляет status при создании нового замысла и скрывает выбор статуса для решённого замысла', async () => {
    mockListWith(makeIdea({ status: 'postponed', decisionReason: 'Вернёмся в следующем квартале' }));
    app = createApp({ render: () => h(DevIdeasView, { projectId: 10 }) });
    app.mount(host);
    await flush();

    // Правка отложенного замысла не показывает #idea-status и не шлёт status.
    clickEditButton();
    await flush();
    expect(document.querySelector('#idea-status')).toBeNull();
    const editTitle = document.querySelector<HTMLInputElement>('#idea-title')!;
    editTitle.value = 'QA-TEST правка текста';
    editTitle.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="idea-save-btn"]')!.click();
    await flush();
    expect(mocks.update).toHaveBeenCalledOnce();
    expect('status' in mocks.update.mock.calls[0]![1]).toBe(false);

    // Создание нового замысла включает выбранный status.
    host.querySelector<HTMLButtonElement>('[data-test="ideas-new-btn"]')!.click();
    await flush();
    const newTitle = document.querySelector<HTMLInputElement>('#idea-title')!;
    newTitle.value = 'Новый замысел';
    newTitle.dispatchEvent(new Event('input', { bubbles: true }));
    pickStatus('draft');
    await flush();
    document.querySelector<HTMLButtonElement>('[data-test="idea-save-btn"]')!.click();
    await flush();
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({
      projectId: 10,
      title: 'Новый замысел',
      status: 'draft',
    });
  });
});
