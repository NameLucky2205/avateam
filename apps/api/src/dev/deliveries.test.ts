// Тесты поставок релизов заказчику и обещаний по внешним проектам (GitLab #418, #449).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  assertMayChangeTask: vi.fn(),
  getRecord: vi.fn(),
  recordReadScopeSql: vi.fn(),
  compositionOf: vi.fn(),
  releaseHeads: vi.fn(),
  productsOfProjects: vi.fn(),
  assertProjectAccess: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleCounterpartyTitles: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../permissions.js', () => ({ can: mocks.can }));
vi.mock('../records.js', () => ({
  assertMayChangeTask: mocks.assertMayChangeTask,
  getRecord: mocks.getRecord,
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  releaseHeads: mocks.releaseHeads,
}));
vi.mock('./products.js', () => ({
  productsOfProjects: mocks.productsOfProjects,
}));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  readScopeForRecords: mocks.readScopeForRecords,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({
  visibleCounterpartyTitles: mocks.visibleCounterpartyTitles,
  visibleProjectTitles: mocks.visibleProjectTitles,
}));

import {
  computePromiseRisk,
  computeVersionsBehind,
  createCustomerDelivery,
  createCustomerPromise,
  getCustomerDeliverySummary,
  listCustomerDeliveries,
  listCustomerPromises,
  normalizeChecklist,
  normalizeComposition,
  prefillDeliveryFromRelease,
  toggleDeliveryChecklistItem,
  updateCustomerDelivery,
  updateCustomerPromise,
} from './deliveries.js';

const staffViewer = { userId: 5, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 9, role: 'member' as const, isStaff: false };

function rawDelivery(over: Record<string, unknown> = {}) {
  return {
    id: '11',
    projectId: '701',
    customerRecordId: '42',
    contractRecordId: null,
    releaseId: '100',
    versionLabel: '2.0',
    environment: 'prod',
    deliveredAt: '2026-11-01T10:00:00.000Z',
    status: 'delivered',
    composition: [{ recordId: 501, key: 'EXT-501', title: 'Новый отчёт', kind: 'feature' }],
    checklist: [
      { id: 'chk-1', text: 'Снять бэкап', done: true, phase: 'upgrade' },
      { id: 'chk-2', text: 'Проверить откат', done: false, phase: 'rollback' },
    ],
    instructions: 'Запустить миграцию и рестарт.',
    knownIssues: 'Ограничение на старых браузерах.',
    createdBy: '5',
    createdByName: 'Антон',
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...over,
  };
}

function rawPromise(over: Record<string, unknown> = {}) {
  return {
    id: '21',
    projectId: '701',
    customerRecordId: '42',
    contractRecordId: null,
    releaseId: '102',
    title: 'Интеграция с 1С',
    promisedDate: '2026-12-20',
    status: 'open',
    notes: 'Обещано на встрече',
    createdBy: '5',
    createdByName: 'Антон',
    createdAt: '2026-11-10T09:00:00.000Z',
    updatedAt: '2026-11-10T09:00:00.000Z',
    ...over,
  };
}

describe('dev/deliveries (#418, #449)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.readScopeForRecords.mockResolvedValue(undefined);
    mocks.productsOfProjects.mockResolvedValue(new Map([[701, 600]]));
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[501, 'EXT'], [502, 'EXT']]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[701, 'Внедрение Ромашка']]));
    mocks.visibleCounterpartyTitles.mockResolvedValue(new Map([[42, 'ООО Ромашка']]));
    mocks.releaseHeads.mockResolvedValue([]);
    mocks.compositionOf.mockResolvedValue([]);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
    mocks.query.mockResolvedValue({ rows: [], rowCount: 0 });
    mocks.txQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  });

  describe('чистые расчёты отставания и риска обещаний', () => {
    const released = [
      { id: 100, version: '2.0', name: 'Релиз 2.0', releasedAt: '2026-10-01T00:00:00.000Z' },
      { id: 101, version: '2.1', name: 'Релиз 2.1', releasedAt: '2026-11-01T00:00:00.000Z' },
      { id: 102, version: '2.2', name: 'Релиз 2.2', releasedAt: '2026-12-01T00:00:00.000Z' },
    ];

    it('computeVersionsBehind считает отставание по releaseId, версии и дате поставки', () => {
      expect(computeVersionsBehind({ releaseId: 100, versionLabel: '2.0', deliveredAt: null }, released))
        .toEqual({ versionsBehind: 2, latestProductVersion: '2.2' });
      expect(computeVersionsBehind({ releaseId: 102, versionLabel: '2.2', deliveredAt: null }, released))
        .toEqual({ versionsBehind: 0, latestProductVersion: '2.2' });
      expect(computeVersionsBehind({ releaseId: null, versionLabel: 'v2.1', deliveredAt: null }, released))
        .toEqual({ versionsBehind: 1, latestProductVersion: '2.2' });
      expect(computeVersionsBehind({ releaseId: null, versionLabel: 'custom', deliveredAt: '2026-10-15T00:00:00.000Z' }, released))
        .toEqual({ versionsBehind: 2, latestProductVersion: '2.2' });
      expect(computeVersionsBehind({ releaseId: null, versionLabel: '1.0', deliveredAt: null }, []))
        .toEqual({ versionsBehind: 0, latestProductVersion: null });
    });

    it('computePromiseRisk определяет риск при сдвиге релиза и срыв при просрочке', () => {
      const slipped = computePromiseRisk(
        { status: 'open', promisedDate: '2026-12-20', releaseEndsOn: '2026-12-28', releaseClosedAt: null },
        '2026-12-15',
      );
      expect(slipped.effectiveStatus).toBe('at_risk');
      expect(slipped.atRisk).toBe(true);
      expect(slipped.missed).toBe(false);
      expect(slipped.slipReason).toContain('2026-12-28');

      const overdue = computePromiseRisk(
        { status: 'open', promisedDate: '2026-12-10', releaseEndsOn: '2026-12-20', releaseClosedAt: null },
        '2026-12-15',
      );
      expect(overdue.effectiveStatus).toBe('missed');
      expect(overdue.missed).toBe(true);
      expect(overdue.daysToDue).toBe(-5);

      const delivered = computePromiseRisk(
        { status: 'delivered', promisedDate: '2026-12-10', releaseEndsOn: '2026-12-20', releaseClosedAt: null },
        '2026-12-15',
      );
      expect(delivered.effectiveStatus).toBe('delivered');
      expect(delivered.atRisk).toBe(false);
      expect(delivered.missed).toBe(false);
    });

    it('нормализует чек-лист (фазы, уникальные id) и состав поставки', () => {
      const checklist = normalizeChecklist([
        { id: 'a', text: '  Шаг 1  ', done: true, phase: 'install' },
        { id: 'a', text: 'Шаг 2', done: false, phase: 'rollback' },
        { text: '   ', phase: 'upgrade' },
        { text: 'Шаг 3', phase: 'unknown' },
      ]);
      expect(checklist).toEqual([
        { id: 'a', text: 'Шаг 1', done: true, phase: 'install' },
        { id: 'a-2', text: 'Шаг 2', done: false, phase: 'rollback' },
        { id: 'item-3', text: 'Шаг 3', done: false, phase: 'install' },
      ]);

      const comp = normalizeComposition([
        { recordId: 501, key: 'EXT-501', title: 'Фича', kind: 'feature' },
        { title: '   ' },
      ]);
      expect(comp).toEqual([{ recordId: 501, key: 'EXT-501', title: 'Фича', kind: 'feature' }]);
    });
  });

  it('не пускает внешних пользователей', async () => {
    await expect(listCustomerDeliveries(externalViewer, { projectId: 701 })).rejects.toMatchObject({ status: 403 });
    await expect(listCustomerPromises(externalViewer, { projectId: 701 })).rejects.toMatchObject({ status: 403 });
    await expect(getCustomerDeliverySummary(42, externalViewer)).rejects.toMatchObject({ status: 403 });
  });

  it('prefillDeliveryFromRelease заполняет состав из закрытых задач и известные ограничения из открытых', async () => {
    mocks.releaseHeads.mockResolvedValueOnce([{
      id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-12-20', closedAt: null, productId: 600, productName: 'Team ERP',
    }]);
    mocks.compositionOf.mockResolvedValueOnce([
      { releaseId: 100, recordId: 501 },
      { releaseId: 100, recordId: 502 },
    ]);
    mocks.query.mockResolvedValueOnce({
      rows: [
        { id: '501', title: 'Исправить экспорт PDF', statusKey: 'done', statusName: 'Готово', isOpen: false, resolution: 'fixed' },
        { id: '502', title: 'Нестабильный вебхук', statusKey: 'in_progress', statusName: 'В работе', isOpen: true, resolution: null },
      ],
    });

    const prefill = await prefillDeliveryFromRelease(100, staffViewer);
    expect(prefill.versionLabel).toBe('2.0');
    expect(prefill.composition).toEqual([
      { recordId: 501, key: 'EXT-501', title: 'Исправить экспорт PDF', kind: 'fix' },
    ]);
    expect(prefill.knownIssues).toContain('EXT-502 Нестабильный вебхук (В работе)');
    expect(prefill.defaultChecklist.length).toBeGreaterThanOrEqual(3);
  });

  it('createCustomerDelivery автозаполняет состав из релиза и наследует контрагента проекта', async () => {
    const head = {
      id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-12-20', closedAt: null, productId: 600, productName: 'Team ERP',
    };
    mocks.releaseHeads.mockResolvedValue([head]);
    mocks.compositionOf.mockResolvedValueOnce([{ releaseId: 100, recordId: 501 }]);
    mocks.query
      // projectDefaultCounterparty
      .mockResolvedValueOnce({ rows: [{ counterparty_id: '42' }] })
      // prefillDeliveryFromRelease tasks
      .mockResolvedValueOnce({
        rows: [{ id: '501', title: 'Новый отчёт', statusKey: 'done', statusName: 'Готово', isOpen: false, resolution: null }],
      })
      // INSERT RETURNING id
      .mockResolvedValueOnce({ rows: [{ id: '11' }] })
      // SELECT created delivery
      .mockResolvedValueOnce({ rows: [rawDelivery({ status: 'planned', deliveredAt: null })] })
      // releasedVersionsByProject
      .mockResolvedValueOnce({
        rows: [
          { id: '100', productId: '600', version: '2.0', name: 'Релиз 2.0', releasedAt: '2026-10-01T00:00:00.000Z' },
          { id: '101', productId: '600', version: '2.1', name: 'Релиз 2.1', releasedAt: '2026-11-01T00:00:00.000Z' },
        ],
      });

    const created = await createCustomerDelivery({ projectId: 701, releaseId: 100 }, staffViewer);
    expect(created.customerRecordId).toBe(42);
    expect(created.versionLabel).toBe('2.0');
    expect(created.versionsBehind).toBe(1);
    expect(created.latestProductVersion).toBe('2.1');
    const insertCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO dev_customer_deliveries'));
    expect(insertCall?.[1]?.[2]).toBe(42);
    expect(JSON.parse(String(insertCall?.[1]?.[9]))).toEqual([
      { recordId: 501, key: 'EXT-501', title: 'Новый отчёт', kind: 'feature' },
    ]);
  });

  it('toggleDeliveryChecklistItem переключает пункт чек-листа в транзакции FOR UPDATE и отдаёт 404 на неизвестный пункт', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ projectId: '701' }] })
      .mockResolvedValueOnce({ rows: [] }); // releasedVersionsByProject
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ checklist: rawDelivery().checklist }] }) // SELECT checklist FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }) // UPDATE checklist
      .mockResolvedValueOnce({
        rows: [rawDelivery({
          checklist: [
            { id: 'chk-1', text: 'Снять бэкап', done: true, phase: 'upgrade' },
            { id: 'chk-2', text: 'Проверить откат', done: true, phase: 'rollback' },
          ],
        })],
      });

    const updated = await toggleDeliveryChecklistItem(11, 'chk-2', true, staffViewer);
    expect(updated.checklistDone).toBe(2);
    expect(updated.checklistTotal).toBe(2);
    expect(mocks.tx).toHaveBeenCalledTimes(1);
    expect(String(mocks.txQuery.mock.calls[0]?.[0])).toContain('FOR UPDATE');

    mocks.query.mockResolvedValueOnce({ rows: [{ projectId: '701' }] });
    mocks.txQuery.mockResolvedValueOnce({ rows: [{ checklist: rawDelivery().checklist }] });
    await expect(toggleDeliveryChecklistItem(11, 'missing', true, staffViewer)).rejects.toMatchObject({ status: 404 });
  });

  it('#700: параллельное переключение двух пунктов чек-листа сериализуется через tx + FOR UPDATE без потери отметки', async () => {
    let storedChecklist = [
      { id: 'chk-1', text: 'Снять бэкап', done: false, phase: 'upgrade' },
      { id: 'chk-2', text: 'Проверить откат', done: false, phase: 'rollback' },
    ];
    let lock = Promise.resolve();
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT project_id AS "projectId"')) return { rows: [{ projectId: '701' }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    // Эмулируем построчную блокировку PostgreSQL FOR UPDATE внутри tx().
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => Promise<unknown>) => {
      const prev = lock;
      let release!: () => void;
      lock = new Promise<void>((r) => { release = r; });
      await prev;
      try {
        const clientQuery = vi.fn(async (sql: string, params?: unknown[]) => {
          if (sql.includes('FOR UPDATE')) {
            // Отдаём актуальный снимок под блокировкой + небольшая асинхронная пауза.
            await new Promise((r) => setTimeout(r, 5));
            return { rows: [{ checklist: storedChecklist.map((item) => ({ ...item })) }], rowCount: 1 };
          }
          if (sql.includes('UPDATE dev_customer_deliveries')) {
            storedChecklist = JSON.parse(String(params?.[2]));
            return { rows: [], rowCount: 1 };
          }
          return { rows: [rawDelivery({ checklist: storedChecklist.map((item) => ({ ...item })) })], rowCount: 1 };
        });
        return await fn({ query: clientQuery });
      } finally {
        release();
      }
    });

    const [first, second] = await Promise.all([
      toggleDeliveryChecklistItem(11, 'chk-1', true, staffViewer),
      toggleDeliveryChecklistItem(11, 'chk-2', true, staffViewer),
    ]);

    expect(first.checklist.find((i) => i.id === 'chk-1')?.done).toBe(true);
    expect(second.checklist.find((i) => i.id === 'chk-1')?.done).toBe(true);
    expect(second.checklist.find((i) => i.id === 'chk-2')?.done).toBe(true);
    expect(storedChecklist).toEqual([
      { id: 'chk-1', text: 'Снять бэкап', done: true, phase: 'upgrade' },
      { id: 'chk-2', text: 'Проверить откат', done: true, phase: 'rollback' },
    ]);
  });

  it('createCustomerPromise и getCustomerDeliverySummary собирают сводку для карточки CRM с рисками и отставанием', async ({ onTestFinished }) => {
    // Срок обещания ещё не прошёл, риск возникает из-за более позднего релиза.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T12:00:00Z') });
    onTestFinished(() => { vi.useRealTimers(); });
    mocks.releaseHeads.mockResolvedValue([{
      id: 102, boardId: 12, name: 'Релиз 2.2', version: '2.2', endsOn: '2026-12-30', closedAt: null, productId: 600, productName: 'Team ERP',
    }]);
    mocks.query
      .mockResolvedValueOnce({ rows: [{ counterparty_id: '42' }] })
      .mockResolvedValueOnce({ rows: [{ id: '21' }] })
      .mockResolvedValueOnce({ rows: [rawPromise({ promisedDate: '2026-12-20' })] });

    const promise = await createCustomerPromise(
      { projectId: 701, releaseId: 102, title: 'Интеграция с 1С', promisedDate: '2026-12-20' },
      staffViewer,
    );
    expect(promise.customerRecordId).toBe(42);
    expect(promise.atRisk).toBe(true);
    expect(promise.slipReason).toContain('2026-12-30');

    // Сводка CRM по карточке контрагента (42)
    mocks.getRecord.mockResolvedValueOnce({ id: 42, objectTypeKey: 'counterparty', title: 'ООО Ромашка', counterpartyId: null });
    mocks.query
      .mockResolvedValueOnce({ rows: [rawDelivery()] })
      .mockResolvedValueOnce({ rows: [rawPromise({ promisedDate: '2026-12-20' })] })
      .mockResolvedValueOnce({
        rows: [
          { id: '100', productId: '600', version: '2.0', name: 'Релиз 2.0', releasedAt: '2026-10-01T00:00:00.000Z' },
          { id: '101', productId: '600', version: '2.1', name: 'Релиз 2.1', releasedAt: '2026-11-01T00:00:00.000Z' },
          { id: '102', productId: '600', version: '2.2', name: 'Релиз 2.2', releasedAt: '2026-12-01T00:00:00.000Z' },
        ],
      });

    const summary = await getCustomerDeliverySummary(42, staffViewer);
    expect(summary.customerName).toBe('ООО Ромашка');
    expect(summary.installedVersions).toHaveLength(1);
    expect(summary.installedVersions[0]!.versionsBehind).toBe(2);
    expect(summary.stats.maxVersionsBehind).toBe(2);
    expect(summary.stats.atRiskPromises).toBe(1);
    expect(summary.stats.missedPromises).toBe(0);
  });

  it('#780: сохраняет связь поставки и обещания с архивным или скрытым релизом при редактировании других полей и при releaseId: null', async () => {
    // 1. Поставка с релизом 100, который архивирован или скрыт (releaseHeads возвращает []).
    mocks.releaseHeads.mockResolvedValue([]);
    mocks.query
      .mockResolvedValueOnce({ rows: [rawDelivery({ releaseId: '100' })] }) // SELECT existing
      .mockResolvedValueOnce({ rows: [] }) // UPDATE
      .mockResolvedValueOnce({ rows: [rawDelivery({ releaseId: '100', instructions: 'Обновлённая инструкция' })] }) // SELECT updated
      .mockResolvedValueOnce({ rows: [] }); // releasedVersionsByProject

    const updatedDelivery = await updateCustomerDelivery(
      11,
      { releaseId: null, instructions: 'Обновлённая инструкция' },
      staffViewer,
    );
    const updateDeliveryCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE dev_customer_deliveries'));
    // release_id (5-й параметр) остался 100, не затёрт в NULL!
    expect(updateDeliveryCall?.[1]?.[4]).toBe(100);
    expect(updatedDelivery.releaseId).toBeNull();
    expect(updatedDelivery.release).toBeNull();
    expect(updatedDelivery.releaseHidden).toBe(true);

    // 2. Обещание с релизом 102, который архивирован или скрыт.
    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce({ rows: [rawPromise({ releaseId: '102' })] }) // SELECT existing
      .mockResolvedValueOnce({ rows: [] }) // UPDATE
      .mockResolvedValueOnce({ rows: [rawPromise({ releaseId: '102', notes: 'Новая заметка' })] }); // SELECT updated

    const updatedPromise = await updateCustomerPromise(
      21,
      { releaseId: null, notes: 'Новая заметка' },
      staffViewer,
    );
    const updatePromiseCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE dev_customer_promises'));
    expect(updatePromiseCall?.[1]?.[4]).toBe(102);
    expect(updatedPromise.releaseId).toBeNull();
    expect(updatedPromise.release).toBeNull();
    expect(updatedPromise.releaseHidden).toBe(true);

    // 3. Если релиз ВИДИМ, явная передача releaseId: null по-прежнему отвязывает его, и releaseHidden = false.
    mocks.query.mockReset();
    mocks.releaseHeads.mockResolvedValue([{
      id: 100, boardId: 10, name: 'Релиз 2.0', version: '2.0', endsOn: '2026-12-20', closedAt: null, productId: 600, productName: 'Team ERP',
    }]);
    mocks.query
      .mockResolvedValueOnce({ rows: [rawDelivery({ releaseId: '100' })] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [rawDelivery({ releaseId: null })] })
      .mockResolvedValueOnce({ rows: [] });

    const unlinked = await updateCustomerDelivery(11, { releaseId: null }, staffViewer);
    const unlinkCall = mocks.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE dev_customer_deliveries'));
    expect(unlinkCall?.[1]?.[4]).toBeNull();
    expect(unlinked.releaseId).toBeNull();
    expect(unlinked.releaseHidden).toBe(false);
  });
});
