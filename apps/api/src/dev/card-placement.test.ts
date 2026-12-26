import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Постановка закрытой задачи на доску не переоткрывает её молча.
 *
 * Жучки №148 и №158 (QA, 17.10.2026): «Добавить существующую задачу» поставила
 * выполненную #60732 в Backlog, и задача стала «Новой» — первое размещение
 * главное, а колонка проецирует статус. Здесь — без базы: решение и отказ.
 * Живая база (CI) — test/board-add-closed-task.test.ts.
 */
const { query, transactionQuery, tx, changeStatus } = vi.hoisted(() => ({
  query: vi.fn(), transactionQuery: vi.fn(), tx: vi.fn(), changeStatus: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query }, tx }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../records.js', () => ({ recordReadScopeSql: vi.fn(), setStatusInTransaction: changeStatus }));
import { moveRecord } from './boards.js';
import { closedTaskConflict, reopensClosedTask, takesOverStatus } from './card-placement.js';

const client = { query: transactionQuery };
const row = (rows: unknown[]) => ({ rows, rowCount: rows.length });
const done = { statusKey: 'done', statusName: 'Выполнена', statusActive: false };
const working = { statusKey: 'in_progress', statusName: 'В работе', statusActive: true };

describe('когда размещение начинает вести статус', () => {
  it('карточки на доске не было и размещение главное — да', () => {
    expect(takesOverStatus(undefined, true)).toBe(true);
  });

  it('второстепенная карточка становится главной (главное место переехало сюда) — да', () => {
    expect(takesOverStatus({ isPrimary: false }, true)).toBe(true);
  });

  it('главная карточка двигается по своей доске — нет, это осознанный перенос', () => {
    expect(takesOverStatus({ isPrimary: true }, true)).toBe(false);
  });

  it('размещение не главное — статус ведёт другая доска — нет', () => {
    expect(takesOverStatus(undefined, false)).toBe(false);
    expect(takesOverStatus({ isPrimary: false }, false)).toBe(false);
  });
});

describe('когда постановка переоткрыла бы задачу', () => {
  it('выполненная, размещение начинает вести статус, колонка «Бэклог» — да', () => {
    expect(reopensClosedTask({ task: done, columnStatusKey: 'new', takesOverStatus: true })).toBe(true);
  });

  it('колонка того же статуса («Готово») — нет', () => {
    expect(reopensClosedTask({ task: done, columnStatusKey: 'done', takesOverStatus: true })).toBe(false);
  });

  it('размещение статус не перенимает (своя доска или чужое главное) — не спрашиваем', () => {
    expect(reopensClosedTask({ task: done, columnStatusKey: 'new', takesOverStatus: false })).toBe(false);
  });

  it('колонка без статуса и рабочая задача — нет', () => {
    expect(reopensClosedTask({ task: done, columnStatusKey: null, takesOverStatus: true })).toBe(false);
    expect(reopensClosedTask({ task: working, columnStatusKey: 'new', takesOverStatus: true })).toBe(false);
  });

  it('отказ называет статус, колонку и куда положить — 409', () => {
    const e = closedTaskConflict(done, 'Backlog', 'Готово');
    expect(e).toMatchObject({ status: 409 });
    expect(e.message).toBe(
      'Задача «Выполнена»: в колонке «Backlog» она вернётся в работу. '
      + 'Положите её в колонку «Готово» или подтвердите возврат в работу.'
    );
  });

  it('на доске нет колонки её статуса — отказ всё равно говорит, что делать', () => {
    expect(closedTaskConflict(done, 'Backlog', null).message).toContain('Подтвердите возврат в работу');
  });
});

describe('moveRecord: выполненная задача и колонка «Бэклог»', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Колонка «Бэклог» (статус new) доски 2; доска открыта.
    query.mockResolvedValueOnce(row([{ boardId: 2, statusKey: 'new', columnName: 'Backlog' }]))
      .mockResolvedValueOnce(row([{ closedAt: null }]));
    transactionQuery.mockResolvedValue(row([]));
    tx.mockImplementation(async (run) => run(client));
  });

  it('без согласия — 409, размещения нет, статус не тронут', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9, ...done }])) // запись под блокировкой
      .mockResolvedValueOnce(row([]))                                   // на этой доске её нет
      .mockResolvedValueOnce(row([]))                                   // главного размещения нет
      .mockResolvedValueOnce(row([{ name: 'Готово' }]));                // колонка её статуса
    await expect(moveRecord(9, 20, 81)).rejects.toMatchObject({
      status: 409, message: expect.stringContaining('Положите её в колонку «Готово»'),
    });
    expect(transactionQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT'))).toBe(false);
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it('с согласием (reopen) — встаёт и возвращается в работу', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9, ...done }]))
      .mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([]));
    await expect(moveRecord(9, 20, 81, undefined, undefined, undefined, { reopen: true }))
      .resolves.toEqual({ statusChanged: true });
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'new', 81);
  });

  it('рабочая задача встаёт как прежде, без вопросов', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9, ...working }]))
      .mockResolvedValueOnce(row([])).mockResolvedValueOnce(row([]));
    await expect(moveRecord(9, 20, 81)).resolves.toEqual({ statusChanged: true });
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'new', 81);
  });

  it('главное место переезжает на второстепенную карточку другой доски — тоже 409 (находка ревью)', async () => {
    // Задача главная в «Готово» доски 1 и второстепенная в «Бэклоге» доски 2;
    // переносим с доски 1 в «Бэклог» доски 2.
    transactionQuery.mockResolvedValueOnce(row([{ id: 9, ...done }]))    // запись под блокировкой
      .mockResolvedValueOnce(row([]))                                     // видимость проекта исходной доски
      .mockResolvedValueOnce(row([{ removed: 1, wasPrimary: true }]))     // снята с доски 1, была главной
      .mockResolvedValueOnce(row([{ isPrimary: false }]))                 // на доске 2 уже лежит второстепенной
      .mockResolvedValueOnce(row([{ name: 'Готово' }]));                  // колонка её статуса на доске 2
    await expect(moveRecord(9, 20, 81, undefined, 1)).rejects.toMatchObject({ status: 409, code: 'closed_task' });
    expect(transactionQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO record_locations'))).toBe(false);
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it('карточку уже унесли с исходной доски — 409 со своим кодом', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9, ...done }]))
      .mockResolvedValueOnce(row([]))
      .mockResolvedValueOnce(row([{ removed: 0, wasPrimary: false }]));
    await expect(moveRecord(9, 20, 81, undefined, 1)).rejects.toMatchObject({ status: 409, code: 'already_moved' });
  });

  it('перетаскивание по колонкам своей доски не спрашивает', async () => {
    transactionQuery.mockResolvedValueOnce(row([{ id: 9, ...done }]))
      .mockResolvedValueOnce(row([{ isPrimary: true }]));
    await expect(moveRecord(9, 20, 81)).resolves.toEqual({ statusChanged: true });
    expect(changeStatus).toHaveBeenCalledWith(client, 9, 'new', 81);
  });
});
