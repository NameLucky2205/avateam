// @vitest-environment happy-dom
// Проверка удаления входящей связи в DevBacklogPanel + RecordLinks (#749).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, inject, nextTick, provide, ref, type App, type Ref } from 'vue';
import type { BacklogItem, RecordLink } from '../api';

const mocks = vi.hoisted(() => ({
  recordLinks: vi.fn(),
  addLink: vi.fn(),
  deleteLink: vi.fn(),
  search: vi.fn(),
  recordPage: vi.fn(),
  record: vi.fn(),
  confirmAction: vi.fn(),
}));

vi.mock('../api', () => ({ api: mocks }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));
vi.mock('../records/RecordHistory.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/tabs', () => {
  const TAB_KEY = Symbol('tab');
  const Tabs = defineComponent({
    props: { modelValue: { type: String, default: 'plan' } },
    emits: ['update:modelValue'],
    setup(props, { slots, emit }) {
      const active = ref(props.modelValue);
      provide(TAB_KEY, {
        active,
        select: (v: string) => { active.value = v; emit('update:modelValue', v); },
      });
      return () => h('div', slots.default?.());
    },
  });
  const TabsList = defineComponent({ setup(_p, { slots }) { return () => h('div', slots.default?.()); } });
  const TabsTrigger = defineComponent({
    props: { value: { type: String, required: true } },
    setup(props, { slots, attrs }) {
      const ctx = inject<{ active: Ref<string>; select: (v: string) => void }>(TAB_KEY)!;
      return () => h('button', { ...attrs, type: 'button', onClick: () => ctx.select(props.value) }, slots.default?.());
    },
  });
  const TabsContent = defineComponent({
    props: { value: { type: String, required: true } },
    setup(props, { slots }) {
      const ctx = inject<{ active: Ref<string> }>(TAB_KEY)!;
      return () => (ctx.active.value === props.value ? h('div', slots.default?.()) : null);
    },
  });
  return { Tabs, TabsList, TabsTrigger, TabsContent };
});

import DevBacklogPanel from './DevBacklogPanel.vue';

const itemB: BacklogItem = {
  id: 20,
  title: 'Задача B',
  authorName: 'Анна К.',
  authorKind: 'person',
  triagedByName: null,
  since: '2026-12-11T09:00:00Z',
  updatedAt: '2026-12-11T09:00:00Z',
  estimate: 3,
  severity: null,
  component: null,
  labels: [],
  milestoneId: null,
  parentId: null,
  sprintId: null,
  boardId: 1,
  hasDescription: true,
  hasAcceptance: true,
  blockers: 1,
  canChange: true,
};

const incomingAB: RecordLink = {
  id: 7,
  fromId: 10,
  toId: 20,
  kind: 'blocks',
  dir: 'in',
  otherId: 10,
  otherTitle: 'Задача A',
  otherTypeKey: 'task',
  otherStatusKey: 'new',
  otherStatusName: 'Новая',
};
const outgoingBD: RecordLink = {
  id: 8,
  fromId: 20,
  toId: 40,
  kind: 'rel',
  dir: 'out',
  otherId: 40,
  otherTitle: 'Задача D',
  otherTypeKey: 'task',
  otherStatusKey: 'new',
  otherStatusName: 'Новая',
};
const foreignAC: RecordLink = {
  id: 9,
  fromId: 10,
  toId: 30,
  kind: 'rel',
  dir: 'out',
  otherId: 30,
  otherTitle: 'Чужая связь C',
  otherTypeKey: 'task',
  otherStatusKey: 'new',
  otherStatusName: 'Новая',
};

let app: App | null = null;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirmAction.mockResolvedValue(true);
  mocks.recordPage.mockResolvedValue({ content: '' });
  mocks.record.mockResolvedValue({ data: {} });
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('DevBacklogPanel: удаление входящей связи (#749)', () => {
  it('сохраняет собственные связи B — D и не подменяет их чужими связями источника A — C', async () => {
    const onReload = vi.fn();
    let deleted = false;
    mocks.recordLinks.mockImplementation(async () => (deleted ? [outgoingBD] : [incomingAB, outgoingBD]));
    mocks.deleteLink.mockImplementation(async () => {
      deleted = true;
      return [foreignAC];
    });

    app = createApp({
      render: () => h(DevBacklogPanel, {
        item: itemB,
        taskKey: 'ERP-20',
        parentKey: null,
        projectName: 'Team ERP',
        boardName: 'Доска',
        scale: 'fibonacci',
        milestones: [],
        sprints: [],
        velocity: null,
        busy: false,
        canCreateSprint: false,
        onReload,
      }),
    });
    app.mount(host);
    await flush();

    const linksTab = host.querySelector<HTMLButtonElement>('[data-test="backlog-tab-links"]')!;
    expect(linksTab.textContent).toContain('2');
    linksTab.click();
    await flush();

    const removeButtons = [...host.querySelectorAll<HTMLButtonElement>('[data-test="link-remove"]')];
    expect(removeButtons).toHaveLength(2);
    removeButtons[0]!.click();
    await flush();

    expect(mocks.deleteLink).toHaveBeenCalledWith(7);
    expect(onReload).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Задача D');
    expect(host.textContent).not.toContain('Чужая связь C');
    expect(linksTab.textContent).toContain('1');
  });
});
