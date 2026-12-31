// @vitest-environment happy-dom
// Тесты компонента поставок заказчику и обещаний (GitLab #418, #449).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { CustomerDeliveryItem, CustomerPromiseItem } from '../api/dev-deliveries';
import * as devDates from './dev-dates';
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

  it('#780: редактирование инструкции поставки и заметки обещания не отправляет releaseId: null при скрытом или архивном релизе', async () => {
    const hiddenDelivery = makeDelivery({ releaseId: null, release: null, releaseHidden: true });
    const hiddenPromise = makePromise({ releaseId: null, release: null, releaseHidden: true, slipReason: null, atRisk: false, effectiveStatus: 'open' });
    mocks.list.mockResolvedValue({
      items: [hiddenDelivery],
      latestProductVersion: '2.2',
      currentInstalled: hiddenDelivery,
      canManage: true,
    });
    mocks.listPromises.mockResolvedValue({
      items: [hiddenPromise],
      counts: { all: 1, open: 1, atRisk: 0, missed: 0, delivered: 0 },
      canManage: true,
    });
    mocks.update.mockResolvedValue(makeDelivery({ releaseId: null, release: null, releaseHidden: true, instructions: 'Новая инструкция' }));
    mocks.updatePromise.mockResolvedValue(makePromise({ releaseId: null, release: null, releaseHidden: true, notes: 'Новая заметка' }));

    app = createApp({
      render: () => h(DevDeliveriesSection, { projectId: 701 }),
    });
    app.mount(host);
    await flush();

    // В строке поставки отображается отметка о недоступном релизе
    expect(host.querySelector('[data-test="delivery-release-hidden-11"]')?.textContent).toContain('недоступен');

    // Открываем редактирование поставки, меняем только инструкцию и сохраняем
    host.querySelector<HTMLButtonElement>('[data-test="delivery-edit-11"]')!.click();
    await flush();
    const instrInput = document.querySelector<HTMLTextAreaElement>('[data-test="delivery-instructions-input"]');
    expect(instrInput).not.toBeNull();
    instrInput!.value = 'Новая инструкция';
    instrInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const deliverySubmit = document.querySelector<HTMLButtonElement>('[data-test="delivery-submit-btn"]');
    expect(deliverySubmit).not.toBeNull();
    deliverySubmit!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.update).toHaveBeenCalledTimes(1);
    const deliveryPatch = mocks.update.mock.calls[0]![1] as Record<string, unknown>;
    expect(deliveryPatch.instructions).toBe('Новая инструкция');
    expect('releaseId' in deliveryPatch).toBe(false);

    // Переключаемся на вкладку «Обещания», редактируем только заметку и сохраняем
    host.querySelector<HTMLButtonElement>('[data-test="promises-tab-btn"]')!.click();
    await flush();
    expect(host.querySelector('[data-test="promise-release-hidden-21"]')?.textContent).toContain('недоступен');

    host.querySelector<HTMLButtonElement>('[data-test="promise-edit-21"]')!.click();
    await flush();
    const notesInput = document.querySelector<HTMLTextAreaElement>('[data-test="promise-notes-input"]');
    expect(notesInput).not.toBeNull();
    notesInput!.value = 'Новая заметка';
    notesInput!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const promiseSubmit = document.querySelector<HTMLButtonElement>('[data-test="promise-submit-btn"]');
    expect(promiseSubmit).not.toBeNull();
    promiseSubmit!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.updatePromise).toHaveBeenCalledTimes(1);
    const promisePatch = mocks.updatePromise.mock.calls[0]![1] as Record<string, unknown>;
    expect(promisePatch.notes).toBe('Новая заметка');
    expect('releaseId' in promisePatch).toBe(false);
  });

  it('#700: быстрая отметка двух пунктов чек-листа подряд сериализует запросы и сохраняет обе отметки', async () => {
    const initial = makeDelivery({
      checklist: [
        { id: 'chk-1', text: 'Снять бэкап БД', done: false, phase: 'upgrade' },
        { id: 'chk-2', text: 'Проверить план отката', done: false, phase: 'rollback' },
      ],
      checklistDone: 0,
      checklistTotal: 2,
    });
    mocks.list.mockResolvedValue({
      items: [initial],
      latestProductVersion: '2.2',
      currentInstalled: initial,
      canManage: true,
    });
    mocks.listPromises.mockResolvedValue({
      items: [],
      counts: { all: 0, open: 0, atRisk: 0, missed: 0, delivered: 0 },
      canManage: true,
    });

    let resolveFirst!: (val: CustomerDeliveryItem) => void;
    let resolveSecond!: (val: CustomerDeliveryItem) => void;
    mocks.toggleChecklist
      .mockImplementationOnce(() => new Promise<CustomerDeliveryItem>((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise<CustomerDeliveryItem>((r) => { resolveSecond = r; }));

    app = createApp({
      render: () => h(DevDeliveriesSection, { projectId: 701 }),
    });
    app.mount(host);
    await flush();

    const chk1 = host.querySelector<HTMLButtonElement>('[data-test="delivery-chk-11-chk-1"]')!;
    const chk2 = host.querySelector<HTMLButtonElement>('[data-test="delivery-chk-11-chk-2"]')!;

    // Быстро кликаем оба пункта подряд до ответа сервера.
    chk1.click();
    chk2.click();
    await flush();

    // Второй запрос ждёт завершения первого, а оба чекбокса заблокированы до завершения своих операций.
    expect(mocks.toggleChecklist).toHaveBeenCalledTimes(1);
    expect(mocks.toggleChecklist).toHaveBeenNthCalledWith(1, 11, 'chk-1', true);
    expect(chk1.disabled).toBe(true);
    expect(chk2.disabled).toBe(true);

    // Ответ на первый запрос.
    resolveFirst(makeDelivery({
      checklist: [
        { id: 'chk-1', text: 'Снять бэкап БД', done: true, phase: 'upgrade' },
        { id: 'chk-2', text: 'Проверить план отката', done: false, phase: 'rollback' },
      ],
      checklistDone: 1,
      checklistTotal: 2,
    }));
    await flush();

    // Теперь ушёл второй запрос; первый пункт уже разблокирован.
    expect(mocks.toggleChecklist).toHaveBeenCalledTimes(2);
    expect(mocks.toggleChecklist).toHaveBeenNthCalledWith(2, 11, 'chk-2', true);
    expect(chk1.disabled).toBe(false);
    expect(chk2.disabled).toBe(true);

    // Ответ на второй запрос содержит обе отметки.
    resolveSecond(makeDelivery({
      checklist: [
        { id: 'chk-1', text: 'Снять бэкап БД', done: true, phase: 'upgrade' },
        { id: 'chk-2', text: 'Проверить план отката', done: true, phase: 'rollback' },
      ],
      checklistDone: 2,
      checklistTotal: 2,
    }));
    await flush();

    expect(chk2.disabled).toBe(false);
    expect(host.querySelector('[data-test="delivery-prep-card-11"]')?.textContent).toContain('(2/2)');
  });

  it('#700: ошибка первого переключения не блокирует следующее в очереди', async () => {
    const initial = makeDelivery({
      checklist: [
        { id: 'chk-1', text: 'Снять бэкап БД', done: false, phase: 'upgrade' },
        { id: 'chk-2', text: 'Проверить план отката', done: false, phase: 'rollback' },
      ],
      checklistDone: 0,
      checklistTotal: 2,
    });
    mocks.list.mockResolvedValue({
      items: [initial],
      latestProductVersion: '2.2',
      currentInstalled: initial,
      canManage: true,
    });
    mocks.listPromises.mockResolvedValue({
      items: [],
      counts: { all: 0, open: 0, atRisk: 0, missed: 0, delivered: 0 },
      canManage: true,
    });

    mocks.toggleChecklist
      .mockRejectedValueOnce(new Error('Сеть недоступна'))
      .mockResolvedValueOnce(makeDelivery({
        checklist: [
          { id: 'chk-1', text: 'Снять бэкап БД', done: false, phase: 'upgrade' },
          { id: 'chk-2', text: 'Проверить план отката', done: true, phase: 'rollback' },
        ],
        checklistDone: 1,
        checklistTotal: 2,
      }));

    app = createApp({
      render: () => h(DevDeliveriesSection, { projectId: 701 }),
    });
    app.mount(host);
    await flush();

    host.querySelector<HTMLButtonElement>('[data-test="delivery-chk-11-chk-1"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-test="delivery-chk-11-chk-2"]')!.click();
    await flush();

    expect(mocks.toastError).toHaveBeenCalledWith('Сеть недоступна');
    expect(mocks.toggleChecklist).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-test="delivery-prep-card-11"]')?.textContent).toContain('(1/2)');
  });

  it('#699: передаёт в dayWithYear полный ISO-момент deliveredAt без обрезки UTC-даты', async () => {
    const spy = vi.spyOn(devDates, 'dayWithYear');
    const earlyLocal = new Date(2026, 11, 27, 0, 30);
    const iso = earlyLocal.toISOString();
    const delivery = makeDelivery({ id: 77, deliveredAt: iso });
    mocks.list.mockResolvedValue({
      items: [delivery],
      latestProductVersion: '2.2',
      currentInstalled: delivery,
      canManage: true,
    });
    mocks.listPromises.mockResolvedValue({
      items: [],
      counts: { all: 0, open: 0, atRisk: 0, missed: 0, delivered: 0 },
      canManage: true,
    });

    app = createApp({
      render: () => h(DevDeliveriesSection, { projectId: 701 }),
    });
    app.mount(host);
    await flush();

    expect(spy).toHaveBeenCalledWith(iso);
    expect(spy).not.toHaveBeenCalledWith(iso.slice(0, 10));
    expect(host.querySelector('[data-test="delivery-date-77"]')?.textContent).toContain(devDates.dayWithYear(iso));
    spy.mockRestore();
  });
});
