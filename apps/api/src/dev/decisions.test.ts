import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  txQuery: vi.fn(),
  accountId: vi.fn(),
  can: vi.fn(),
  assertMayChangeTask: vi.fn(),
  recordReadScopeSql: vi.fn(),
  releaseHeads: vi.fn(),
  assertProjectAccess: vi.fn(),
  readScopeForRecords: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
  getPage: vi.fn(),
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
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./product-releases.js', () => ({ releaseHeads: mocks.releaseHeads }));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  readScopeForRecords: mocks.readScopeForRecords,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({ visibleProjectTitles: mocks.visibleProjectTitles }));
vi.mock('./wiki.js', () => ({ getPage: mocks.getPage }));
vi.mock('./wiki-access.js', () => ({ wikiVisibleSql: () => 'TRUE' }));

import {
  createDevDecision,
  importDecisionsFromWiki,
  linkDecisionRecords,
  listDevDecisions,
  parseWikiDecisions,
  supersedeDevDecision,
  updateDevDecision,
} from './decisions.js';

const staffViewer = { userId: 5, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 9, role: 'member' as const, isStaff: false };

function rawDecision(over: Record<string, unknown> = {}) {
  return {
    id: '1',
    projectId: '62459',
    number: 1,
    title: 'Хранить сессии в PostgreSQL',
    decision: 'Используем таблицу sessions в PostgreSQL с хешем SHA-256.',
    rationale: 'Не требуется отдельный Redis и упрощается деплой в закрытом контуре.',
    status: 'active',
    supersededById: null,
    decidedBy: '5',
    decidedByName: 'Антон',
    decidedAt: '2026-12-15T10:00:00.000Z',
    releaseId: null,
    wikiPageId: null,
    createdAt: '2026-12-15T10:00:00.000Z',
    updatedAt: '2026-12-15T10:00:00.000Z',
    ...over,
  };
}

describe('dev/decisions (#433)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.can.mockResolvedValue(true);
    mocks.assertMayChangeTask.mockResolvedValue(undefined);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.readScopeForRecords.mockResolvedValue(undefined);
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[700, 'ERP']]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[62459, 'Team ERP']]));
    mocks.releaseHeads.mockResolvedValue([]);
    mocks.tx.mockImplementation(async (fn: (c: { query: typeof mocks.txQuery }) => unknown) => fn({ query: mocks.txQuery }));
  });

  it('не пускает внешних пользователей', async () => {
    await expect(listDevDecisions(externalViewer, { projectId: 62459 })).rejects.toMatchObject({ status: 403 });
  });

  it('parseWikiDecisions разбирает заголовки и разделяет Решение / Обоснование без потери текста', () => {
    const parsed = parseWikiDecisions('Архитектурные решения', [
      {
        type: 'text',
        html: '<p>Вводный контекст команды перед заголовками.</p>'
          + '<h2>Переход на Vue 3</h2><p>Решение: использовать Composition API.</p><p>Обоснование: строгая типизация и меньший бандл.</p>'
          + '<h3>RLS в PostgreSQL</h3><p>Изоляция по account_id на уровне БД.</p>',
      },
    ]);

    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({
      title: 'Архитектурные решения',
      decision: 'Вводный контекст команды перед заголовками.',
      rationale: '',
    });
    expect(parsed[1]).toEqual({
      title: 'Переход на Vue 3',
      decision: 'использовать Composition API.',
      rationale: 'строгая типизация и меньший бандл.',
    });
    expect(parsed[2]).toEqual({
      title: 'RLS в PostgreSQL',
      decision: 'Изоляция по account_id на уровне БД.',
      rationale: '',
    });
  });

  it('parseWikiDecisions сохраняет страницу без заголовков целиком', () => {
    const parsed = parseWikiDecisions('Выбор брокера', [
      { type: 'text', html: '<p>Первый абзац.</p><p>Второй абзац без заголовков.</p>' },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.title).toBe('Выбор брокера');
    expect(parsed[0]!.decision).toContain('Первый абзац.');
    expect(parsed[0]!.decision).toContain('Второй абзац без заголовков.');
  });

  it('создаёт решение с автоинкрементом номера внутри проекта и привязкой задач', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // assertRecordsVisible
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '42', number: 3 })] }) // readRawDecision
      .mockResolvedValueOnce({ rows: [{ decisionId: '42', recordId: '700' }] }) // dev_decision_records
      .mockResolvedValueOnce({ rows: [{ id: '700', title: 'Сделать авторизацию', statusName: 'В работе', closed: false }] }); // records

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ nextNum: 3 }] }) // MAX(number)+1
      .mockResolvedValueOnce({ rows: [{ id: '42' }] }) // INSERT dev_decisions
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT dev_decision_records

    const created = await createDevDecision({
      projectId: 62459,
      title: 'Хранить сессии в PostgreSQL',
      decision: 'Используем таблицу sessions.',
      rationale: 'Проще эксплуатировать.',
      recordIds: [700],
    }, staffViewer);

    expect(created.id).toBe(42);
    expect(created.number).toBe(3);
    expect(created.records).toHaveLength(1);
    expect(created.records[0]!.key).toBe('ERP-700');
  });

  it('возвращает список решений с фильтрацией по recordId и счётчиками по статусам', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: '700' }] }) // assertRecordsVisible
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '1', number: 1 })] }) // SELECT decisions
      .mockResolvedValueOnce({ rows: [{ status: 'active', cnt: 2 }, { status: 'superseded', cnt: 1 }] }) // counts
      .mockResolvedValueOnce({ rows: [{ decisionId: '1', recordId: '700' }] }) // links
      .mockResolvedValueOnce({ rows: [{ id: '700', title: 'Задача 700', statusName: 'Открыта', closed: false }] });

    const list = await listDevDecisions(staffViewer, { recordId: 700 });
    expect(list.items).toHaveLength(1);
    expect(list.counts).toEqual({ all: 3, active: 2, superseded: 1, revoked: 0 });
  });

  it('запрещает замену решения самим собой (400) и атомарно создаёт заменяющее решение в supersedeDevDecision', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [rawDecision({ id: '1' })] });
    await expect(
      updateDevDecision(1, { status: 'superseded', supersededById: 1 }, staffViewer),
    ).rejects.toMatchObject({ status: 400 });

    mocks.query
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '1', number: 1 })] }) // existing
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '1', number: 1, status: 'superseded', supersededById: '2' })] }) // updatedRow
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '2', number: 2, title: 'Новое решение' })] }) // repRow
      .mockResolvedValueOnce({ rows: [{ id: '2', number: 2, title: 'Новое решение' }] }) // supersededBy enrich
      .mockResolvedValueOnce({ rows: [] }); // links

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] }) // advisory lock
      .mockResolvedValueOnce({ rows: [{ nextNum: 2 }] })
      .mockResolvedValueOnce({ rows: [{ id: '2' }] }) // INSERT replacement
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // UPDATE old

    const res = await supersedeDevDecision(1, {
      status: 'superseded',
      newDecision: { title: 'Новое решение', decision: 'Перешли на новый механизм' },
    }, staffViewer);

    expect(res.decision.status).toBe('superseded');
    expect(res.decision.supersededBy?.id).toBe(2);
    expect(res.replacement?.number).toBe(2);
  });

  it('импортирует решения со страницы вики с сохранением wikiPageId', async () => {
    mocks.getPage.mockResolvedValueOnce({
      id: 88,
      title: 'Решения по БД',
      blocks: [
        { type: 'text', html: '<h2>Индексы</h2><p>Всегда CONCURRENTLY.</p><h2>RLS</h2><p>FORCE ROW LEVEL SECURITY.</p>' },
      ],
    });
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ nextNum: 4 }] })
      .mockResolvedValueOnce({ rows: [{ id: '101' }] })
      .mockResolvedValueOnce({ rows: [{ id: '102' }] });
    mocks.query
      .mockResolvedValueOnce({
        rows: [
          rawDecision({ id: '101', number: 4, title: 'Индексы', decision: 'Всегда CONCURRENTLY.', wikiPageId: '88' }),
          rawDecision({ id: '102', number: 5, title: 'RLS', decision: 'FORCE ROW LEVEL SECURITY.', wikiPageId: '88' }),
        ],
      })
      .mockResolvedValueOnce({ rows: [{ id: '88', title: 'Решения по БД' }] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await importDecisionsFromWiki(62459, 88, staffViewer);
    expect(res.count).toBe(2);
    expect(res.imported[0]!.number).toBe(4);
    expect(res.imported[1]!.number).toBe(5);
    expect(res.imported[0]!.wikiPage?.id).toBe(88);
  });

  it('linkDecisionRecords привязывает видимые задачи к решению', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '1' })] })
      .mockResolvedValueOnce({ rows: [{ id: '700' }] })
      .mockResolvedValueOnce({ rows: [rawDecision({ id: '1' })] })
      .mockResolvedValueOnce({ rows: [{ decisionId: '1', recordId: '700' }] })
      .mockResolvedValueOnce({ rows: [{ id: '700', title: 'Задача 700', statusName: 'Новая', closed: false }] });
    mocks.txQuery.mockResolvedValue({ rowCount: 1, rows: [] });

    const updated = await linkDecisionRecords(1, [700], staffViewer);
    expect(updated.records.map((r) => r.id)).toEqual([700]);
  });
});
