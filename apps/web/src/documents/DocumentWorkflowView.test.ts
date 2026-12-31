// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { WorkflowHomeQuery } from '@avateam/shared';
const mocks = vi.hoisted(() => ({
  detail: vi.fn(), neighbors: vi.fn(), reload: vi.fn(), create: vi.fn(),
  open: (_id: number) => {}, registry: () => {}, startCreate: () => {},
}));
vi.mock('./api', () => ({ workflowApi: { detail: mocks.detail, neighbors: mocks.neighbors } }));
vi.mock('../api', () => ({ api: { createRecord: mocks.create } }));
vi.mock('../auth', async () => { const { ref } = await import('vue'); return { currentUser: ref({ id: 7, role: 'owner' }) }; });
vi.mock('../calendar/calendar-timezone', async () => {
  const { ref } = await import('vue'); return { calendarTimeZone: ref('UTC'), loadCalendarTimeZone: async () => {} };
});
vi.mock('./WorkflowEditor.vue', () => ({
  default: { props: ['open'], setup: (props: { open: boolean }) => () => props.open ? h('aside', { 'data-editor': '' }) : null },
}));
vi.mock('./WorkflowHome.vue', async () => {
  const { h } = await import('vue');
  return { default: { setup: (_props: unknown, { emit, expose }: { emit: (name: string, ...args: unknown[]) => void; expose: (value: object) => void }) => {
    expose({ reload: mocks.reload });
    mocks.open = id => emit('open-case', id, { scope: 'all', tab: 'deal', filters: {}, search: '', sort: { key: 'pay', dir: 1 }, group: '',
      offset: 0, limit: 100, today: '2030-01-01', mode: 'table', viewFilters: [], revision: 'a'.repeat(64) }, 'Выборка');
    mocks.registry = () => emit('open-registry');
    mocks.startCreate = () => emit('create', 'deal');
    return () => h('div');
  } } };
});
vi.mock('../contracts/ContractRegistry.vue', async () => {
  const { h } = await import('vue');
  return { __esModule: true, default: { props: ['backLabel'], emits: ['back'], setup: (props: { backLabel?: string }, { emit }: { emit: (name: string) => void }) =>
    () => h('section', { 'data-registry': '' }, [h('button', { onClick: () => emit('back') }, props.backLabel)]) } };
});
vi.mock('./CaseWindow.vue', async () => {
  const { h } = await import('vue');
  return { default: { props: ['position', 'total', 'detail'], setup: (props: { position: number; total: number; detail: { record: { id: number } } | null },
    { emit, expose }: { emit: (name: string, ...args: unknown[]) => void; expose: (value: object) => void }) => {
    expose({ focus: () => {} });
    return () => h('section', { 'data-case': props.detail?.record.id }, [
      h('span', { 'data-counter': '' }, `${props.position}/${props.total}`), h('button', { onClick: () => emit('step', 1) }, 'Далее'),
      h('button', { 'data-refresh': '', onClick: () => emit('refresh') }),
    ]); } } };
});
import DocumentWorkflowView from './DocumentWorkflowView.vue';

let app: App | undefined;
let host: HTMLDivElement;
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); await nextTick(); }
async function mount() {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(DocumentWorkflowView) }); app.mount(host); await flush();
}
beforeEach(() => {
  history.replaceState(null, '', '/#view=documents');
  vi.clearAllMocks(); vi.stubGlobal('__APP_VERSION__', 'test');
  mocks.detail.mockImplementation(async (id: number) => ({ record: { id } }));
});
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; history.replaceState(null, '', '/'); vi.unstubAllGlobals(); });

describe('server neighbors for workflow detail', () => {
  it('navigates beyond the loaded page with exact global position and selection revision', async () => {
    mocks.neighbors.mockResolvedValueOnce({ previousId: 299, nextId: 301, total: 1000, position: 300 })
      .mockResolvedValueOnce({ previousId: 300, nextId: 302, total: 1000, position: 301 });
    await mount(); mocks.open(300); await flush();
    expect(host.querySelector('[data-counter]')?.textContent).toBe('300/1000');
    expect(mocks.neighbors.mock.calls[0]![0]).toMatchObject({ caseId: 300, offset: 0, revision: 'a'.repeat(64) } as Partial<WorkflowHomeQuery>);
    [...host.querySelectorAll('button')].find(button => button.textContent === 'Далее')!.click(); await flush();
    expect(mocks.detail).toHaveBeenLastCalledWith(301, expect.any(AbortSignal));
    expect(host.querySelector('[data-counter]')?.textContent).toBe('301/1000');
  });

  it('ignores a delayed neighbor response from a previously selected case', async () => {
    let finish!: (value: unknown) => void;
    mocks.neighbors.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ previousId: null, nextId: null, total: 1, position: 0 });
    await mount(); mocks.open(300); await flush(); mocks.open(700); await flush();
    finish({ previousId: 299, nextId: 301, total: 1000, position: 300 }); await flush();
    expect(mocks.neighbors.mock.calls[0]![1].aborted).toBe(true);
    expect(host.querySelector('[data-counter]')?.textContent).toBe('0/1');
    expect(host.querySelector('[data-case]')?.getAttribute('data-case')).toBe('700');
  });

  it('does not navigate using old IDs when the selected data changed', async () => {
    mocks.neighbors.mockRejectedValue(Object.assign(new Error('Изменился список'), { status: 409 }));
    await mount(); mocks.open(300); await flush();
    expect(host.textContent).toContain('Выборка изменилась');
    [...host.querySelectorAll('button')].find(button => button.textContent === 'Далее')!.click(); await flush();
    expect(mocks.detail).toHaveBeenCalledTimes(1);
  });

  it('«Реестр договоров» открывается отдельным режимом раздела и возвращает к списку', async () => {
    await mount();
    expect(host.querySelector('[data-registry]')).toBeNull();
    mocks.registry(); await vi.dynamicImportSettled(); await flush();
    expect(host.querySelector('[data-registry]')).not.toBeNull();
    expect(window.location.hash).toBe('#view=documents&contracts=1');
    [...host.querySelectorAll('button')].find(button => button.textContent === 'Документооборот')!.click(); await flush();
    expect(host.querySelector('[data-registry]')).toBeNull();
    expect(window.location.hash).toBe('#view=documents');
  });

  it('открывает реестр при входе по прямой ссылке', async () => {
    history.replaceState(null, '', '/#view=documents&contracts=1');
    await mount(); await vi.dynamicImportSettled(); await flush();
    expect(host.querySelector('[data-registry]')).not.toBeNull();
    expect(window.location.hash).toBe('#view=documents&contracts=1');
  });
});

describe('переходы по ссылкам в открытом разделе документов', () => {
  async function navigate(hash: string, event = 'hashchange') {
    history.replaceState(null, '', '/#' + hash);
    window.dispatchEvent(new Event(event));
    await flush();
  }
  const activeCase = () => host.querySelector('[data-case]')?.getAttribute('data-case');

  it('при обновлении оставляет форму письма, при смене сделки создаёт новую', async () => {
    await mount(); await navigate('view=documents&case=1');
    const first = host.querySelector('[data-case]');
    host.querySelector<HTMLButtonElement>('[data-refresh]')!.click(); await flush();
    expect(host.querySelector('[data-case]')).toBe(first);
    await navigate('view=documents&case=2');
    expect(activeCase()).toBe('2');
    expect(host.querySelector('[data-case]')).not.toBe(first);
  });

  it.each(['создание', 'загрузка карточки'])('не открывает редактор другой сделки, если задержано %s', async delay => {
    let finish!: (value: unknown) => void;
    const slow = new Promise(resolve => { finish = resolve; });
    mocks.create.mockResolvedValue({ id: 1 });
    if (delay === 'создание') mocks.create.mockReturnValueOnce(slow);
    else mocks.detail.mockReturnValueOnce(slow);
    await mount(); mocks.startCreate(); await flush();
    const title = document.querySelector<HTMLInputElement>('.dw-form input')!;
    title.value = 'Новая сделка';
    title.dispatchEvent(new Event('input'));
    title.form!.dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    expect(mocks.create).toHaveBeenCalledOnce();
    await navigate('view=documents&case=2');
    finish(delay === 'создание' ? { id: 1 } : { record: { id: 1 } }); await flush();
    expect(activeCase()).toBe('2');
    expect(location.hash).toBe('#view=documents&case=2');
    expect(host.querySelector('[data-editor]')).toBeNull();
  });

  it('меняет сделку, открывает список и возвращается по истории без второго запроса', async () => {
    history.replaceState(null, '', '/#view=documents&case=1');
    await mount();
    expect(activeCase()).toBe('1');
    await navigate('view=documents&case=2', 'popstate');
    await navigate('view=documents&case=2');
    expect(activeCase()).toBe('2');
    await navigate('view=documents');
    expect(activeCase()).toBeUndefined();
    await navigate('view=documents&case=1', 'popstate');
    expect(activeCase()).toBe('1');
    expect(mocks.detail.mock.calls.map(([id]) => id)).toEqual([1, 2, 1]);
  });

  it('убирает прежнюю выборку и не возвращает запоздалый ответ после перехода в реестр', async () => {
    mocks.neighbors.mockResolvedValueOnce({ previousId: 7, nextId: 9, total: 3, position: 1 });
    await mount(); mocks.open(8); await flush();
    await navigate('view=documents&case=8&tab=1');
    expect(host.querySelector('[data-counter]')?.textContent).toBe('1/3');
    let finish!: (value: unknown) => void;
    mocks.detail.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await navigate('view=documents&case=9');
    expect(host.querySelector('[data-counter]')?.textContent).toBe('0/1');
    await navigate('view=documents&contracts=1');
    await vi.dynamicImportSettled();
    expect(mocks.detail.mock.calls[1]![1].aborted).toBe(true);
    finish({ record: { id: 9 } }); await flush();
    expect(activeCase()).toBeUndefined();
    expect(host.querySelector('[data-registry]')).not.toBeNull();
    await navigate('view=documents');
    expect(host.querySelector('[data-registry]')).toBeNull();
  });

  it('не открывает чужой раздел, некорректный номер или ссылку после размонтирования', async () => {
    await mount();
    await navigate('view=mail&case=12');
    await navigate('view=documents&case=1e2');
    await navigate('view=documents&case=9007199254740992');
    app?.unmount(); app = undefined;
    await navigate('view=documents&case=3');
    expect(mocks.detail).not.toHaveBeenCalled();
  });
});

describe('#667 · горячие клавиши окна сделки не срабатывают при скрытом разделе или открытом диалоге', () => {
  const activeCase = () => host.querySelector('[data-case]')?.getAttribute('data-case');

  it('при видимом разделе Alt+↓/Alt+↑ переключают соседние сделки, а Esc возвращает к списку', async () => {
    mocks.neighbors
      .mockResolvedValueOnce({ previousId: 299, nextId: 301, total: 3, position: 1 })
      .mockResolvedValueOnce({ previousId: 300, nextId: null, total: 3, position: 2 })
      .mockResolvedValueOnce({ previousId: 299, nextId: 301, total: 3, position: 1 });
    await mount();
    mocks.open(300); await flush();
    expect(activeCase()).toBe('300');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
    await flush();
    expect(activeCase()).toBe('301');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    await flush();
    expect(activeCase()).toBe('300');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(activeCase()).toBeUndefined();
    expect(window.location.hash).toBe('#view=documents');
  });

  it('когда раздел скрыт под полной карточкой (v-show -> display: none на родителе), Esc и Alt+стрелки ничего не делают', async () => {
    mocks.neighbors.mockResolvedValue({ previousId: 299, nextId: 301, total: 3, position: 1 });
    await mount();
    mocks.open(300); await flush();
    expect(activeCase()).toBe('300');

    // App.vue прячет <main> с DocumentWorkflowView через v-show="!showGlobalDetailPanel".
    host.style.display = 'none';
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();

    expect(activeCase()).toBe('300');
    expect(mocks.detail).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#view=documents&case=300');

    // После закрытия полной карточки горячие клавиши снова работают.
    host.style.display = '';
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush();
    expect(activeCase()).toBeUndefined();
  });

  it('при открытом диалоге ([role="dialog"] или [role="alertdialog"]) блокируются и Esc, и Alt+стрелки', async () => {
    mocks.neighbors.mockResolvedValue({ previousId: 299, nextId: 301, total: 3, position: 1 });
    await mount();
    mocks.open(300); await flush();

    for (const role of ['dialog', 'alertdialog']) {
      const modal = document.createElement('div');
      modal.setAttribute('role', role);
      document.body.append(modal);
      try {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await flush();
        expect(activeCase()).toBe('300');
      } finally {
        modal.remove();
      }
    }
  });
});
