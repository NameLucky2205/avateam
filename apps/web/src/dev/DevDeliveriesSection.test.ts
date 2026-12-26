// @vitest-environment happy-dom
// Тесты компонента поставок заказчику и обещаний (GitLab #418, #449).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { CustomerDeliveryItem, CustomerPromiseItem } from '../api/dev-deliveries';
import DevDeliveriesSection from './DevDeliveriesSection.vue';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  releasePrefill: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  toggleChecklist: vi.fn(),
  remove: vi.fn(),
  listPromises: vi.fn(),
  createPromise: vi.fn(),
  updatePromise: vi.fn(),
  removePromise: vi.fn(),
  releaseList: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devDeliveries: {
      list: mocks.list,
      releasePrefill: mocks.releasePrefill,
      create: mocks.create,
      update: mocks.update,
      toggleChecklist: mocks.toggleChecklist,
      remove: mocks.remove,
      listPromises: mocks.listPromises,
      createPromise: mocks.createPromise,
      updatePromise: mocks.updatePromise,
      removePromise: mocks.removePromise,
    },
    devProductReleases: {
      list: mocks.releaseList,
    },
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

let host: HTMLDivElement;
let app: App | null = null;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

function makeDelivery(over: Partial<CustomerDeliveryItem> = {}): CustomerDeliveryItem {
  return {
    id: 11,
    projectId: 701,
    projectName: 'Внедрение Ромашка',
    customerRecordId: 42,
    customerName: 'ООО Ромашка',
    contractRecordId: null,
    contractTitle: null,
    releaseId: 100,
    release: { id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-10-01', closedAt: '2026-10-01T00:00:00.000Z' },
    versionLabel: '2.0',
    environment: 'prod',
    deliveredAt: '2026-10-05T10:00:00.000Z',
    status: 'delivered',
    composition: [
      { recordId: 501, key: 'EXT-501', title: 'Выгрузка актов сверки', kind: 'feature' },
    ],
    checklist: [
      { id: 'chk-1', text: 'Снять бэкап БД', done: true, phase: 'upgrade' },
      { id: 'chk-2', text: 'Проверить план отката', done: false, phase: 'rollback' },
    ],
    checklistDone: 1,
    checklistTotal: 2,
    instructions: 'Применить миграцию и перезапустить воркер.',
    knownIssues: 'Ограничение на экспорт более 50 тыс. строк.',
    versionsBehind: 2,
    latestProductVersion: '2.2',
    createdBy: 5,
    createdByName: 'Антон',
    createdAt: '2026-10-05T09:00:00.000Z',
    updatedAt: '2026-10-05T10:00:00.000Z',
    ...over,
  };
}

function makePromise(over: Partial<CustomerPromiseItem> = {}): CustomerPromiseItem {
  return {
    id: 21,
    projectId: 701,
    projectName: 'Внедрение Ромашка',
    customerRecordId: 42,
    customerName: 'ООО Ромашка',
    contractRecordId: null,
    contractTitle: null,
    releaseId: 102,
    release: { id: 102, boardId: 12, name: 'Релиз 2.2', version: '2.2', endsOn: '2026-12-28', closedAt: null },
    title: 'Интеграция с 1С',
    promisedDate: '2026-12-20',
    status: 'open',
    effectiveStatus: 'at_risk',
    atRisk: true,
    missed: false,
    slipReason: 'Срок релиза (2026-12-28) позже обещанной даты (2026-12-20)',
    daysToDue: 5,
    notes: 'Согласовано с финансовым директором',
    createdBy: 5,
    createdByName: 'Антон',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.releaseList.mockResolvedValue({
    product: { id: 600, title: 'Team ERP' },
    items: [{ id: 102, boardId: 12, name: 'Релиз 2.2', version: '2.2', endsOn: '2026-12-28', closedAt: null }],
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

describe('DevDeliveriesSection (#418, #449)', () => {
  it('показывает текущую версию, отставание на N версий, карточку подготовки и переключает чек-лист (0 native select)', async () => {
    const delivery = makeDelivery();
    mocks.list.mockResolvedValue({
      items: [delivery],
      latestProductVersion: '2.2',
      currentInstalled: delivery,
      canManage: true,
    });
    mocks.listPromises.mockResolvedValue({
      items: [makePromise()],
      counts: { all: 1, open: 0, atRisk: 1, missed: 0, delivered: 0 },
      canManage: true,
    });
    mocks.toggleChecklist.mockResolvedValue(makeDelivery({
      checklist: [
        { id: 'chk-1', text: 'Снять бэкап БД', done: true, phase: 'upgrade' },
        { id: 'chk-2', text: 'Проверить план отката', done: true, phase: 'rollback' },
      ],
      checklistDone: 2,
      checklistTotal: 2,
    }));

    const opened: number[] = [];
    app = createApp({
      render: () => h(DevDeliveriesSection, {
        projectId: 701,
        customerId: 42,
        customerName: 'ООО Ромашка',
        onOpenRecord: (id: number) => opened.push(id),
      }),
    });
    app.mount(host);
    await flush();

    // Ноль нативных <select>
    expect(document.querySelectorAll('select')).toHaveLength(0);

    expect(host.querySelector('[data-test="delivery-lag-badge"]')?.textContent).toContain('Отстаёт на 2 версии');
    expect(host.querySelector('[data-test="delivery-prep-card-11"]')?.textContent).toContain('Применить миграцию');
    expect(host.querySelector('[data-test="delivery-prep-card-11"]')?.textContent).toContain('Ограничение на экспорт');

    // Клик по задаче из состава открывает карточку
    const compBtn = [...host.querySelectorAll('[data-test="delivery-prep-card-11"] button')]
      .find((b) => b.textContent?.includes('EXT-501')) as HTMLButtonElement | undefined;
    expect(compBtn).toBeDefined();
    compBtn!.click();
    expect(opened).toEqual([501]);

    // Переключение пункта чек-листа
    const chk = host.querySelector<HTMLButtonElement>('[data-test="delivery-chk-11-chk-2"]');
    expect(chk).not.toBeNull();
    chk!.click();
    await flush();
    expect(mocks.toggleChecklist).toHaveBeenCalledWith(11, 'chk-2', true);
  });

  it('показывает обещания с предупреждением о сдвиге сроков и позволяет отметить выполненным', async () => {
    mocks.list.mockResolvedValue({
      items: [],
      latestProductVersion: '2.2',
      currentInstalled: null,
      canManage: true,
    });
    mocks.listPromises.mockResolvedValue({
      items: [makePromise()],
      counts: { all: 1, open: 0, atRisk: 1, missed: 0, delivered: 0 },
      canManage: true,
    });
    mocks.updatePromise.mockResolvedValue(makePromise({ status: 'delivered', effectiveStatus: 'delivered', atRisk: false, slipReason: null }));

    app = createApp({
      render: () => h(DevDeliveriesSection, { projectId: 701 }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="promises-slip-badge"]')?.textContent?.trim()).toBe('1');
    host.querySelector<HTMLButtonElement>('[data-test="promises-tab-btn"]')!.click();
    await flush();

    expect(host.querySelector('[data-test="promise-slip-21"]')?.textContent).toContain('2026-12-28');
    host.querySelector<HTMLButtonElement>('[data-test="promise-done-21"]')!.click();
    await flush();
    expect(mocks.updatePromise).toHaveBeenCalledWith(21, { status: 'delivered' });
  });
});
