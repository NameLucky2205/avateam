// Догрузка списка страницами: порядок строк и число заходов в сеть.
//
// Страницы теперь идут пачками, а не по одной, и именно здесь легко всё
// испортить: пачка приходит вразнобой, и список может перемешаться. Порядок —
// не косметика: по нему человек ищет строку глазами и им же задаётся выделение.
import { describe, test, expect, vi, beforeEach } from 'vitest';

// vi.mock поднимается выше объявлений, поэтому заглушку заводим через vi.hoisted:
// иначе фабрика видит ещё не созданную переменную.
const { searchRecords } = vi.hoisted(() => ({ searchRecords: vi.fn() }));
vi.mock('../api', () => ({ api: { searchRecords } }));

const { fetchAllRecords, fetchMoreRecords, recordQuery } = await import('./server-query');
const { setTaskViewScope, resetTaskViewScope } = await import('../tasks/task-view-scope');

describe('персональный срез задач', () => {
  beforeEach(() => resetTaskViewScope());
  const ctx = { userId: 7, statuses: [{ key: 'open', active: true }], now: new Date('2026-10-07T00:00:00Z') };

  test('по умолчанию сервер отбирает назначенные мне задачи, без прежнего OR по автору', () => {
    const query = recordQuery({ objectTypeKey: 'task', filter: { mine: true, statusState: 'open' }, ctx });
    expect(query.taskScope).toBe('mine');
    expect(JSON.stringify(query.filter)).not.toContain('authorId');
    expect(JSON.stringify(query.filter)).not.toContain('assignee');
    expect(JSON.stringify(query.filter)).toContain('open');
  });

  test('выбор человека фиксируется в запросе и сохраняет остальные условия', () => {
    setTaskViewScope({ mode: 'user', userId: 19 });
    const query = recordQuery({ objectTypeKey: 'task', teamId: 3, filter: { search: 'Календарь', mine: true }, ctx });
    resetTaskViewScope();
    expect(query).toMatchObject({ taskScope: 'user', taskUserId: 19 });
    expect(JSON.stringify(query.filter)).toContain('Календарь');
    expect(JSON.stringify(query.filter)).toContain('teamId');
  });

  test('«Мои в работе» у обращений — только где я исполнитель, без постановщика (у импорта он владелец)', () => {
    const query = recordQuery({ objectTypeKey: 'ticket', filter: { mine: true, statusState: 'open' }, ctx });
    const text = JSON.stringify(query.filter);
    expect(text).not.toContain('authorId');
    expect(text).toContain('{"field":"assignee","op":"eq","value":7}');
    expect(text).toContain('open');
    expect(query.taskScope).toBeUndefined();
  });

  test('срез задач не меняет фильтр моих сделок', () => {
    setTaskViewScope({ mode: 'all' });
    const query = recordQuery({ objectTypeKey: 'deal', filter: { mine: true }, ctx });
    expect(query.taskScope).toBeUndefined();
    expect(JSON.stringify(query.filter)).toContain('authorId');
  });
});

/** Сервер с заданным числом записей: страница отдаёт свой кусок. */
function serverWith(total: number): void {
  searchRecords.mockImplementation(async (body: { page?: number; limit?: number; withTotal?: boolean }) => {
    const limit = body.limit ?? 200;
    const page = body.page ?? 1;
    const from = (page - 1) * limit;
    const data = Array.from(
      { length: Math.max(0, Math.min(limit, total - from)) },
      (_, i) => ({ id: from + i + 1 })
    );
    // Как сервер: withTotal:false — count(*) не считается, total = null.
    return { data, meta: { total: body.withTotal === false ? null : total, page, limit } };
  });
}

describe('fetchAllRecords', () => {
  // Тело в скобках не случайно: mockReset() возвращает саму заглушку, а
  // возвращённую из beforeEach функцию Vitest считает откатом и вызывает её
  // после теста — без аргументов, прямо внутрь нашей реализации.
  beforeEach(() => { searchRecords.mockReset(); });

  test('одна страница — один запрос', async () => {
    serverWith(50);
    const res = await fetchAllRecords({});
    expect(searchRecords).toHaveBeenCalledTimes(1);
    expect(res.rows).toHaveLength(50);
    expect(res.total).toBe(50);
    expect(res.truncated).toBe(false);
  });

  test('строки идут по порядку, как их отдал сервер', async () => {
    serverWith(1000);
    const res = await fetchAllRecords({});
    expect(res.rows.map((r) => (r as { id: number }).id)).toEqual(
      Array.from({ length: 1000 }, (_, i) => i + 1)
    );
  });

  test('потолок соблюдается: больше него не отдаём и говорим об этом', async () => {
    serverWith(5000);
    const res = await fetchAllRecords({});
    expect(res.rows).toHaveLength(2000);
    expect(res.total).toBe(5000);
    expect(res.truncated).toBe(true);
  });

  test('первые строки показываем, не дожидаясь остальных страниц', async () => {
    serverWith(1000);
    const sizes: number[] = [];
    await fetchAllRecords({}, undefined, (p) => sizes.push(p.rows.length));
    expect(sizes[0]).toBe(200);
    expect(sizes.at(-1)).toBe(1000);
  });

  test('пустая страница останавливает догрузку: записи исчезли между заходами', async () => {
    searchRecords.mockImplementation(async (body: { page?: number }) => ({
      data: (body.page ?? 1) === 1 ? [{ id: 1 }] : [],
      meta: { total: 2000, page: body.page ?? 1, limit: 200 },
    }));
    const res = await fetchAllRecords({});
    expect(res.rows).toHaveLength(1);
    // Первая страница + одна пачка: дальше крутиться незачем.
    expect(searchRecords).toHaveBeenCalledTimes(5);
  });

  test('общее число считается один раз — с первой страницы (перенос 6c99d774)', async () => {
    serverWith(1900);
    const res = await fetchAllRecords({});
    expect(res.total).toBe(1900);
    const bodies = searchRecords.mock.calls.map(([b]) => b as { page: number; withTotal?: boolean });
    expect(bodies).toHaveLength(10);
    expect(bodies.filter((b) => b.withTotal !== false).map((b) => b.page)).toEqual([1]);
  });
});

describe('fetchMoreRecords — «Загрузить ещё» после потолка (жучок №85)', () => {
  beforeEach(() => { searchRecords.mockReset(); });

  test('следующая порция начинается сразу за загруженными и идёт по порядку', async () => {
    serverWith(3248);
    const first = await fetchAllRecords({});
    expect(first.rows).toHaveLength(2000);
    expect(first.truncated).toBe(true);
    const more = await fetchMoreRecords({}, first.rows.length);
    expect(more.rows.map((r) => (r as { id: number }).id)).toEqual(Array.from({ length: 1248 }, (_, i) => i + 2001));
    expect(more.total).toBe(3248);
    expect(more.truncated).toBe(false);
    // В порции «ещё» число считает только её первая страница.
    const moreCalls = searchRecords.mock.calls.slice(10).map(([b]) => b as { withTotal?: boolean });
    expect(moreCalls.filter((b) => b.withTotal !== false)).toHaveLength(1);
  });
});

// Таблица не должна автоматически читать десять страниц, как доска.
describe('постраничная загрузка реестра', () => {
  beforeEach(() => { searchRecords.mockReset(); });

  test('первая страница и кнопка «ещё» читают ровно по 200, total остаётся полным', async () => {
    serverWith(3927);
    const first = await fetchAllRecords({}, 200);
    expect(searchRecords).toHaveBeenCalledTimes(1);
    expect(first.rows).toHaveLength(200);
    expect(first.total).toBe(3927);
    expect(first.truncated).toBe(true);
    const next = await fetchMoreRecords({}, first.rows.length, 200);
    expect(searchRecords).toHaveBeenCalledTimes(2);
    expect(next.rows[0]?.id).toBe(201);
    expect(next.rows.at(-1)?.id).toBe(400);
    expect(next.total).toBe(3927);
    expect(next.truncated).toBe(true);
  });
});
