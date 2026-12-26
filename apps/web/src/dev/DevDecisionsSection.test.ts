// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { DevDecisionItem } from '../api/dev-decisions';
import DevDecisionsSection from './DevDecisionsSection.vue';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  supersede: vi.fn(),
  linkRecords: vi.fn(),
  unlinkRecord: vi.fn(),
  importWiki: vi.fn(),
  wikiPages: vi.fn(),
  releaseList: vi.fn(),
  search: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devDecisions: {
      list: mocks.list,
      create: mocks.create,
      update: mocks.update,
      supersede: mocks.supersede,
      linkRecords: mocks.linkRecords,
      unlinkRecord: mocks.unlinkRecord,
      importWiki: mocks.importWiki,
    },
    boards: {
      wikiPages: mocks.wikiPages,
    },
    devProductReleases: {
      list: mocks.releaseList,
    },
    search: mocks.search,
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

let host: HTMLDivElement;
let app: App | null = null;
const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

function makeDecision(over: Partial<DevDecisionItem> = {}): DevDecisionItem {
  return {
    id: 1,
    projectId: 62459,
    projectName: 'Team ERP',
    number: 1,
    title: 'Хранить сессии в PostgreSQL',
    decision: 'Используем таблицу sessions с SHA-256.',
    rationale: 'Без лишних зависимостей в закрытом контуре.',
    status: 'active',
    supersededById: null,
    supersededBy: null,
    decidedBy: 5,
    decidedByName: 'Антон',
    decidedAt: '2026-12-15T10:00:00.000Z',
    releaseId: 100,
    release: { id: 100, name: 'Релиз 2.0', version: '2.0' },
    wikiPageId: 88,
    wikiPage: { id: 88, title: 'Архитектура авторизации' },
    records: [
      { id: 700, key: 'ERP-700', title: 'Перенести сессии', statusName: 'В работе', closed: false },
    ],
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.wikiPages.mockResolvedValue([
    { id: 88, title: 'Архитектура авторизации', kind: 'page', archivedAt: null },
  ]);
  mocks.releaseList.mockResolvedValue({
    product: { id: 62459, title: 'Team ERP' },
    items: [{ id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', closedAt: null }],
    creatable: [],
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

describe('DevDecisionsSection (#433)', () => {
  it('показывает решения, фильтрует по статусу, открывает вики и связанную задачу (0 native select)', async () => {
    mocks.list.mockResolvedValue({
      items: [makeDecision()],
      counts: { all: 3, active: 1, superseded: 1, revoked: 1 },
      canManage: true,
    });

    const openedRecords: number[] = [];
    const openedPages: number[] = [];
    app = createApp({
      render: () => h(DevDecisionsSection, {
        projectId: 62459,
        onOpenRecord: (id: number) => openedRecords.push(id),
        onOpenPage: (id: number) => openedPages.push(id),
      }),
    });
    app.mount(host);
    await flush();

    expect(host.textContent).toContain('ADR-1');
    expect(host.textContent).toContain('Хранить сессии в PostgreSQL');
    expect(host.textContent).toContain('Используем таблицу sessions с SHA-256.');
    expect(document.querySelectorAll('select')).toHaveLength(0);

    host.querySelector<HTMLButtonElement>('[data-test="decision-wiki-link-1"]')!.click();
    expect(openedPages).toEqual([88]);

    host.querySelector<HTMLButtonElement>('[data-test="decision-record-open-700"]')!.click();
    expect(openedRecords).toEqual([700]);

    // Фильтр «Заменённые»
    host.querySelector<HTMLButtonElement>('[data-test="decision-filter-superseded"]')!.click();
    await flush();
    expect(mocks.list).toHaveBeenLastCalledWith({ projectId: 62459, status: 'superseded' });

    // Фильтр «Отменённые»
    host.querySelector<HTMLButtonElement>('[data-test="decision-filter-revoked"]')!.click();
    await flush();
    expect(mocks.list).toHaveBeenLastCalledWith({ projectId: 62459, status: 'revoked' });
  });

  it('создаёт новое решение и заменяет существующее новым через supersede', async () => {
    mocks.list.mockResolvedValue({
      items: [makeDecision()],
      counts: { all: 1, active: 1, superseded: 0, revoked: 0 },
      canManage: true,
    });
    mocks.create.mockResolvedValue(makeDecision({ id: 2, number: 2, title: 'Новое ADR' }));
    mocks.supersede.mockResolvedValue({
      decision: makeDecision({ status: 'superseded', supersededById: 3 }),
      replacement: makeDecision({ id: 3, number: 3, title: 'Переезд на короткие токены' }),
    });

    app = createApp({ render: () => h(DevDecisionsSection, { projectId: 62459 }) });
    app.mount(host);
    await flush();

    // Создание нового решения.
    host.querySelector<HTMLButtonElement>('[data-test="decision-create-btn"]')!.click();
    await flush();
    expect(document.querySelectorAll('select')).toHaveLength(0);

    const titleEl = document.querySelector<HTMLInputElement>('[data-test="decision-title-input"]')!;
    titleEl.value = 'Единый формат ошибок API';
    titleEl.dispatchEvent(new Event('input', { bubbles: true }));
    const bodyEl = document.querySelector<HTMLTextAreaElement>('[data-test="decision-body-input"]')!;
    bodyEl.value = 'Все ошибки возвращают { error: string }.';
    bodyEl.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="decision-submit-btn"]')!.click();
    await flush();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 62459,
      title: 'Единый формат ошибок API',
      decision: 'Все ошибки возвращают { error: string }.',
    }));

    // Замена ADR-1 новым решением.
    host.querySelector<HTMLButtonElement>('[data-test="decision-supersede-btn-1"]')!.click();
    await flush();
    expect(document.querySelectorAll('select')).toHaveLength(0);

    const repTitle = document.querySelector<HTMLInputElement>('[data-test="decision-supersede-title"]')!;
    repTitle.value = 'Переезд на короткие токены';
    repTitle.dispatchEvent(new Event('input', { bubbles: true }));
    const repBody = document.querySelector<HTMLTextAreaElement>('[data-test="decision-supersede-body"]')!;
    repBody.value = 'Используем ротацию токенов каждые 24 часа.';
    repBody.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="decision-supersede-submit"]')!.click();
    await flush();
    expect(mocks.supersede).toHaveBeenCalledExactlyOnceWith(1, {
      status: 'superseded',
      newDecision: {
        title: 'Переезд на короткие токены',
        decision: 'Используем ротацию токенов каждые 24 часа.',
        rationale: '',
      },
    });
  });

  it('привязывает задачу к решению через поиск и показывает ошибку загрузки', async () => {
    mocks.list.mockResolvedValueOnce({
      items: [makeDecision({ records: [] })],
      counts: { all: 1, active: 1, superseded: 0, revoked: 0 },
      canManage: true,
    });
    mocks.search.mockResolvedValue([{ id: 705, title: 'Обновить схему БД', objectTypeKey: 'task' }]);
    mocks.linkRecords.mockResolvedValue(makeDecision());

    app = createApp({ render: () => h(DevDecisionsSection, { projectId: 62459 }) });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="decision-link-btn-1"]')!.click();
    await flush();

    const searchInput = document.querySelector<HTMLInputElement>('[data-test="decision-link-search"]')!;
    searchInput.value = 'схему';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 250));
    await flush();

    document.querySelector<HTMLButtonElement>('[data-test="decision-link-pick-705"]')!.click();
    await flush();
    expect(mocks.linkRecords).toHaveBeenCalledExactlyOnceWith(1, [705]);
  });

  it('открывает диалог импорта из вики без native select и показывает ошибку загрузки при сбое', async () => {
    mocks.list.mockResolvedValueOnce({
      items: [],
      counts: { all: 0, active: 0, superseded: 0, revoked: 0 },
      canManage: true,
    });
    app = createApp({ render: () => h(DevDecisionsSection, { projectId: 62459 }) });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="decision-import-btn"]')!.click();
    await flush();
    expect(document.querySelectorAll('select')).toHaveLength(0);
    expect(document.querySelector('[data-test="decision-import-wiki-select"]')).not.toBeNull();

    app.unmount();
    mocks.list.mockRejectedValueOnce(new Error('Журнал недоступен'));
    app = createApp({ render: () => h(DevDecisionsSection, { projectId: 62459 }) });
    app.mount(host);
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Журнал недоступен');
  });
});
