import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const { query, managerReport, executiveReport } = vi.hoisted(() => ({
  query: vi.fn(), managerReport: vi.fn(), executiveReport: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1, getObjectTypeByKey: async () => null }));
vi.mock('../permissions.js', () => ({
  applyFieldViewRules: (_rules: unknown, data: unknown) => data,
  fieldRuleCache: () => vi.fn(), hiddenKeysOf: () => new Set(), assertNoHiddenFields: vi.fn(),
}));
vi.mock('../records.js', () => ({
  recordReadScopeSql: () => 'AND scope_is_checked',
  getRecord: async () => ({ objectTypeKey: 'project', title: 'Тестовый проект' }),
}));
vi.mock('../user-timezone.js', () => ({ userTimezone: async () => 'Asia/Yakutsk' }));
vi.mock('./boards.js', () => ({ assertBoardAccess: vi.fn(), boardCardScopeSql: () => '' }));
vi.mock('./project-access.js', () => ({ readScopeOf: () => ({}), notHiddenSql: () => 'TRUE' }));
vi.mock('./wiki-access.js', () => ({ wikiVisibleSql: () => 'TRUE' }));
vi.mock('./reports.js', () => ({ managerReport, executiveReport }));

import { exportProjectFull, exportTasksView, MAX_EXPORT_ROWS } from './dev-export.js';
import { exportManagerRisks, exportExecutiveSummary } from './dev-export-reports.js';

const viewer: Viewer = { userId: 7, role: 'owner', isStaff: true };
const task = { id: 21, title: 'Задача', data: {}, assignees: [] };

beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset().mockResolvedValue({ rows: [] });
});

describe('Экспорт отобранных задач (#347)', () => {
  it.each([{ ids: [] }, { ids: [21, 33, 21] }])('ограничивает список ID и правами пользователя, даже когда выбор пуст (%#)', async ({ ids }) => {
    await exportTasksView('csv', { projectId: 5, release: 'r1' }, viewer, ids);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toContain('scope_is_checked');
    expect(sql).toContain('JOIN unnest(');
    expect(sql).toContain('ORDER BY picked.pos');
    expect(sql).toContain('r.project_id =');
    expect(sql).toContain('fixedInRelease');
    expect(params).toContainEqual([...new Set(ids)]);
    expect(params).toContain('r1');
  });
  it('выгружает только выбранный вид риска, в том числе WIP без номера задачи', async () => {
    managerReport.mockResolvedValue({ risks: [
      { kind: 'overdue', recordId: 13, title: 'Просроченная задача', detail: 'Поздно' },
      { kind: 'wip', recordId: null, title: 'Колонка', detail: '4 при пределе 3' },
    ] });
    const file = await exportManagerRisks(8, 'wip', 'csv', viewer);
    expect(managerReport).toHaveBeenCalledWith(8, viewer);
    expect(file.body.toString()).toContain('4 при пределе 3');
    expect(file.body.toString()).not.toContain('Просроченная');
    expect(query).not.toHaveBeenCalled();
  });
  it('риски выгружаются в том же срезе, что на экране', async () => {
    managerReport.mockResolvedValue({ risks: [] });
    const filter = { slice: 'code' as const, discipline: null };
    await exportManagerRisks(8, 'overdue', 'csv', viewer, filter);
    expect(managerReport).toHaveBeenCalledWith(8, viewer, filter);
  });
  it('тип проекта оставляет в сводке доски внутренних или внешних проектов; productsOnly — прежнее имя «внутренних»', async () => {
    executiveReport.mockResolvedValue([
      { name: 'Продукт', totalCards: 4, doneCards: 1, isProduct: true, projectKind: 'internal' },
      { name: 'Заказ', totalCards: 2, doneCards: 1, isProduct: false, projectKind: 'external' },
    ]);
    const all = (await exportExecutiveSummary('csv', viewer)).body.toString();
    expect(all).toContain('Продукт');
    expect(all).toContain('Заказ');
    const products = (await exportExecutiveSummary('csv', viewer, true)).body.toString();
    expect(products).toContain('Продукт');
    expect(products).not.toContain('Заказ');
    const external = (await exportExecutiveSummary('csv', viewer, false, 'external')).body.toString();
    expect(external).toContain('Заказ');
    expect(external).not.toContain('Продукт');
  });
  it('срез отчёта попадает в запрос выгрузки задач, «все» запрос не меняет', async () => {
    await exportTasksView('csv', { projectId: 5, report: { slice: 'nocode', discipline: 'design' } }, viewer);
    const sliced = String(query.mock.calls[0]![0]);
    expect(sliced).toContain('git_links');
    expect(sliced).toContain("= 'design'");
    query.mockClear();
    await exportTasksView('csv', { projectId: 5, report: { slice: 'all', discipline: null } }, viewer);
    expect(String(query.mock.calls[0]![0])).not.toContain('git_links');
  });
  it('берёт непустые доски из доступной пользователю сводки руководства', async () => {
    executiveReport.mockResolvedValue([
      { name: 'Пустая', totalCards: 0 }, { name: 'Релиз', totalCards: 4, doneCards: 3 },
    ]);
    const file = await exportExecutiveSummary('csv', viewer);
    expect(executiveReport).toHaveBeenCalledWith(viewer);
    expect(file.body.toString()).toContain('Релиз');
    expect(file.body.toString()).not.toContain('Пустая');
  });
});

describe('Полнота выгрузки проекта (#347)', () => {
  it.each(['wiki', 'time'] as const)('не ограничивает раздел %s первыми 5000 задачами проекта', async (section) => {
    const isWiki = section === 'wiki';
    const source = isWiki ? 'FROM dev_wiki_pages' : 'FROM time_entries';
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('SELECT DISTINCT ON (r.id)')) return { rows: Array(MAX_EXPORT_ROWS + 1).fill(task) };
      if (!sql.includes(source)) return { rows: [] };
      expect(sql).toContain('scope_is_checked');
      expect(sql).toContain('r.project_id = $2');
      expect(sql).toContain('b.project_id = $2');
      expect(sql).not.toContain('r.data');
      expect(sql.match(/LIMIT /g)).toHaveLength(1);
      expect(params.slice(0, 2)).toEqual([1, 8]);
      expect(params.at(-1)).toBe(isWiki ? 1001 : MAX_EXPORT_ROWS + 1);
      return { rows: isWiki
        ? [{ id: 3, title: 'Документ', blocks: [] }]
        : [{ recordId: 5001, taskTitle: 'Задача', userName: 'Иван', minutes: 30, spentOn: '2026-12-01' }] };
    });
    const file = await exportProjectFull(8, 'csv', viewer, section);
    expect(file.body.toString()).toContain(isWiki ? 'Документ' : 'AVA-5001');
  });

  it.each([
    { section: 'Задачи', from: 'SELECT DISTINCT ON (r.id)', limit: MAX_EXPORT_ROWS },
    { section: 'Вики', from: 'FROM dev_wiki_pages', limit: 1000 },
    { section: 'Время', from: 'FROM time_entries', limit: MAX_EXPORT_ROWS },
  ])('отказывается отдавать обрезанный раздел $section', async ({ section, from, limit }) => {
    query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes(from)) {
        expect(params).toContain(limit + 1);
        return { rows: Array(limit + 1).fill(task) };
      }
      return { rows: sql.includes('SELECT DISTINCT ON (r.id)') ? [task] : [] };
    });
    await expect(exportProjectFull(8, 'xlsx', viewer)).rejects.toMatchObject({
      status: 422, message: expect.stringMatching(new RegExp(section + '.*' + limit)),
    });
  });
  it('отдельной выгрузке задач не мешают ограничения других разделов', async () => {
    query.mockImplementation(async (sql: string) => {
      if (/FROM (dev_wiki_pages|time_entries)/.test(sql)) throw new Error('Лишний раздел');
      return { rows: sql.includes('SELECT DISTINCT ON (r.id)') ? [task] : [] };
    });
    const file = await exportProjectFull(8, 'csv', viewer, 'tasks');
    expect(file.body.toString()).toContain('AVA-21');
  });
  it('перенаправляет к CSV, если длинный текст не уместится в ячейке XLSX', async () => {
    query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('FROM dev_wiki_pages')
        ? [{ id: 3, title: 'Документ', blocks: [{ type: 'text', html: 'a'.repeat(32768) }] }]
        : [],
    }));
    await expect(exportProjectFull(8, 'xlsx', viewer)).rejects.toMatchObject({
      status: 422, message: expect.stringMatching(/Вики.*32767.*CSV/),
    });
  });
  it('возвращает статью длиннее 10 тысяч символов без обрезки', async () => {
    query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('FROM dev_wiki_pages')
        ? [{ id: 3, title: 'Документ', blocks: [{ type: 'text', html: 'a'.repeat(10000) + 'Финал' }] }]
        : [],
    }));
    const file = await exportProjectFull(8, 'csv', viewer);
    expect(file.body.toString()).toContain('Финал');
  });
});
