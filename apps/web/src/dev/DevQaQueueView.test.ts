// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { QaQueueItem, QaQueueResult } from '../api';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  approve: vi.fn(),
  returnTask: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devQa: {
      list: mocks.list,
      approve: mocks.approve,
      returnTask: mocks.returnTask,
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));
vi.mock('@/lib/confirm-dialog', () => ({
  openConfirmDialog: mocks.confirm,
}));
vi.mock('@/components/ui/dialog', () => {
  const pass = defineComponent({
    props: ['open'],
    setup: (props, { slots }) => () => (props.open === false ? null : h('div', slots.default?.())),
  });
  const wrap = defineComponent({ setup: (_p, { slots }) => () => h('div', slots.default?.()) });
  return {
    Dialog: pass,
    DialogContent: wrap,
    DialogHeader: wrap,
    DialogTitle: wrap,
    DialogFooter: wrap,
  };
});

import DevQaQueueView from './DevQaQueueView.vue';

const sampleItem = (id: number, over: Partial<QaQueueItem> = {}): QaQueueItem => ({
  id,
  key: `AVA-${id}`,
  title: `Задача ${id}`,
  statusKey: 'review',
  statusName: 'На проверке',
  columnName: 'Проверка',
  columnStage: 'review',
  waitingSince: '2026-12-14T10:00:00.000Z',
  waitingHours: 30,
  overdue: true,
  environment: 'staging',
  environmentName: 'staging',
  deployStatus: 'success',
  deployedAt: '2026-12-14T11:00:00.000Z',
  projectId: 7,
  projectName: 'Ядро',
  releaseId: 10,
  releaseBoardId: 100,
  releaseTitle: 'Релиз 1.0 · 1.0',
  assignees: [{ id: 2, name: 'Иван Петров' }],
  severity: 'P1',
  returnCount: 1,
  openChildren: 0,
  canChange: true,
  ...over,
});

const sampleResult = (): QaQueueResult => ({
  items: [
    sampleItem(501),
    sampleItem(502, {
      title: 'Выложена на тест',
      waitingHours: 3,
      overdue: false,
      environment: 'none',
      environmentName: null,
      deployStatus: 'none',
      deployedAt: null,
      severity: null,
      returnCount: 0,
      releaseId: null,
      releaseTitle: null,
    }),
  ],
  summary: { total: 2, overdue: 1, byEnv: { prod: 0, staging: 1, test: 0, none: 1 } },
  projects: [{ id: 7, name: 'Ядро' }, { id: 8, name: 'Портал' }],
  releases: [
    {
      id: 10, boardId: 100, name: 'Релиз 1.0', version: '1.0', productId: 5, productName: 'ERP',
      unverifiedCount: 1, total: 10, closed: 8, percent: 80,
    },
  ],
});

let app: App | null = null;
let host: HTMLDivElement;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('DevQaQueueView (#429)', () => {
  it('отображает очередь QA, сводку, бейджи окружений/ожидания и не использует нативный <select>', async () => {
    mocks.list.mockResolvedValue(sampleResult());

    const opened: number[] = [];
    app = createApp({
      render: () => h(DevQaQueueView, {
        projectId: null,
        onOpenRecord: (id: number) => { opened.push(id); },
      }),
    });
    app.mount(host);
    await flush();

    expect(mocks.list).toHaveBeenCalledWith({ projectId: null, releaseId: null });
    expect(host.querySelector('select')).toBeNull();
    expect(host.querySelector('[data-test="qa-summary-total"]')?.textContent?.trim()).toBe('2');
    expect(host.querySelector('[data-test="qa-summary-overdue"]')?.textContent?.trim()).toBe('1');
    expect(host.querySelector('[data-test="qa-env-501"]')?.textContent?.trim()).toBe('staging');
    expect(host.querySelector('[data-test="qa-env-502"]')?.textContent?.trim()).toBe('нет выкладки');
    expect(host.querySelector('[data-test="qa-wait-501"]')?.textContent).toContain('1 дн. 6 ч');
    expect(host.querySelector('[data-test="qa-wait-502"]')?.textContent).toContain('3 ч');
    expect(host.querySelector('[data-test="qa-returns-501"]')?.textContent).toContain('возврат ×1');

    // Фильтр по окружению оставляет только staging.
    host.querySelector<HTMLButtonElement>('[data-test="qa-env-filter-staging"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="qa-row-501"]')).not.toBeNull();
    expect(host.querySelector('[data-test="qa-row-502"]')).toBeNull();

    // Клик по задаче открывает её карточку.
    host.querySelector<HTMLButtonElement>('[data-test="qa-open-501"]')!.click();
    expect(opened).toEqual([501]);
  });

  it('фильтрует очередь по релизу по клику на чип релиза', async () => {
    mocks.list.mockResolvedValue(sampleResult());
    const releaseChanges: Array<number | null> = [];
    app = createApp({
      render: () => h(DevQaQueueView, {
        projectId: null,
        onReleaseChange: (id: number | null) => { releaseChanges.push(id); },
      }),
    });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="qa-release-pill-10"]')!.click();
    await flush();

    expect(releaseChanges).toEqual([10]);
    expect(mocks.list).toHaveBeenLastCalledWith({ projectId: null, releaseId: 10 });
  });

  it('выполняет 1-клик «Принять» и обновляет очередь', async () => {
    mocks.list.mockResolvedValue(sampleResult());
    mocks.approve.mockResolvedValue({ ok: true, recordId: 501, statusKey: 'done' });
    let changed = 0;

    app = createApp({
      render: () => h(DevQaQueueView, {
        projectId: 7,
        onChanged: () => { changed += 1; },
      }),
    });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="qa-approve-501"]')!.click();
    await flush();

    expect(mocks.approve).toHaveBeenCalledWith(501, {});
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Задача AVA-501 принята');
    expect(changed).toBe(1);
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it('открывает диалог причины возврата (#404) по кнопке «Вернуть» и отправляет returnReason + returnNote', async () => {
    mocks.list.mockResolvedValue(sampleResult());
    mocks.returnTask.mockResolvedValue({ ok: true, recordId: 501, statusKey: 'in_progress' });
    let changed = 0;

    app = createApp({
      render: () => h(DevQaQueueView, {
        projectId: null,
        onChanged: () => { changed += 1; },
      }),
    });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="qa-return-501"]')!.click();
    await flush();

    // Открылся DevReturnReasonDialog (#404)
    expect(host.querySelector('[data-test="return-reason-dialog"]')).not.toBeNull();
    const submitBtn = host.querySelector<HTMLButtonElement>('[data-test="return-reason-submit"]')!;
    expect(submitBtn.disabled).toBe(true);

    // Выбираем «Не работает» и вводим пояснение.
    host.querySelector<HTMLButtonElement>('[data-test="return-reason-option-not_working"]')!.click();
    await flush();
    const noteEl = host.querySelector<HTMLTextAreaElement>('[data-test="return-reason-note"]')!;
    noteEl.value = 'Падает на пустом списке';
    noteEl.dispatchEvent(new Event('input'));
    await flush();

    expect(submitBtn.disabled).toBe(false);
    submitBtn.click();
    await flush();

    expect(mocks.returnTask).toHaveBeenCalledWith(501, {
      returnReason: 'not_working',
      returnNote: 'Падает на пустом списке',
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Задача AVA-501 возвращена в работу');
    expect(changed).toBe(1);
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it('#740: показывает сводку с сервера, предупреждение об усечении и фильтрует продукт на сервере по productId', async () => {
    mocks.list.mockResolvedValueOnce({
      ...sampleResult(),
      summary: { total: 301, overdue: 45, byEnv: { prod: 10, staging: 100, test: 50, none: 141 } },
      total: 301,
      limit: 300,
      truncated: true,
    });
    const productBItem = sampleItem(999, { title: 'QA-TEST продукта B', projectId: 8, projectName: 'Портал' });
    mocks.list.mockResolvedValueOnce({
      items: [productBItem],
      summary: { total: 1, overdue: 1, byEnv: { prod: 0, staging: 1, test: 0, none: 0 } },
      projects: [{ id: 8, name: 'Портал' }],
      releases: [],
      total: 1,
      limit: 300,
      truncated: false,
    });

    const activeProductId = ref<number | null>(null);
    app = createApp({
      render: () => h(DevQaQueueView, {
        projectId: null,
        productId: activeProductId.value,
      }),
    });
    app.mount(host);
    await flush();

    // Счётчик «Всего на проверке» берётся с сервера (301), а не по усечённым items (2), и виден баннер усечения.
    expect(mocks.list).toHaveBeenNthCalledWith(1, { projectId: null, releaseId: null });
    expect(host.querySelector('[data-test="qa-summary-total"]')?.textContent?.trim()).toBe('301');
    expect(host.querySelector('[data-test="qa-summary-overdue"]')?.textContent?.trim()).toBe('45');
    expect(host.querySelector('[data-test="qa-truncated"]')?.textContent)
      .toContain('Показаны первые 2 из 301');

    // Выбор продукта B в полосе продуктов отправляет productId на сервер и показывает задачу продукта B.
    activeProductId.value = 55;
    await flush();

    expect(mocks.list).toHaveBeenNthCalledWith(2, { projectId: null, productId: 55, releaseId: null });
    expect(host.querySelector('[data-test="qa-summary-total"]')?.textContent?.trim()).toBe('1');
    expect(host.querySelector('[data-test="qa-truncated"]')).toBeNull();
    expect(host.querySelector('[data-test="qa-row-999"]')?.textContent).toContain('QA-TEST продукта B');
  });

  it('#740: для группы без productId (внешние / без продукта) отправляет projectIds на сервер', async () => {
    mocks.list.mockResolvedValueOnce(sampleResult());
    const ids = new Set([7, 8]);
    app = createApp({
      render: () => h(DevQaQueueView, {
        projectId: null,
        productId: null,
        projectIds: ids,
      }),
    });
    app.mount(host);
    await flush();

    expect(mocks.list).toHaveBeenCalledWith({ projectId: null, projectIds: ids, releaseId: null });
  });
});
