// Тесты чистых правил и сервиса экрана «Замыслы» (GitLab #399).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  epicProgressPercent,
  ideaGroupOf,
  isDecisionStatus,
  nextOptionLabel,
  optionVotePercent,
  summarizeIdeaCounts,
} from './ideas-rules.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import type { Viewer } from '../records.js';

const {
  poolQueryMock,
  txMock,
  accountIdMock,
  canMock,
  createRecordMock,
  assertMayChangeTaskMock,
  isRecordAuditorMock,
  visibleProjectTitlesMock,
  visibleProjectsAmongMock,
  productsOfProjectsMock,
  projectKeysOfRecordsMock,
} = vi.hoisted(() => ({
  poolQueryMock: vi.fn(),
  txMock: vi.fn(),
  accountIdMock: vi.fn(async () => 1),
  canMock: vi.fn(async () => true),
  createRecordMock: vi.fn(),
  assertMayChangeTaskMock: vi.fn(async () => {}),
  isRecordAuditorMock: vi.fn(async () => false),
  visibleProjectTitlesMock: vi.fn(async () => new Map<number, string>([[77, 'TeamERP']])),
  visibleProjectsAmongMock: vi.fn(async () => new Set<number>([77])),
  productsOfProjectsMock: vi.fn(async () => new Map<number, number>([[77, 77]])),
  projectKeysOfRecordsMock: vi.fn(async () => new Map<number, string>([[501, 'ERP']])),
}));

vi.mock('../db.js', () => ({
  pool: { query: poolQueryMock },
  tx: txMock,
}));
vi.mock('../metamodel.js', () => ({
  accountId: accountIdMock,
}));
vi.mock('../permission-context.js', () => ({
  runWithActorPermissions: async <T>(_userId: number, fn: () => Promise<T>): Promise<T> => fn(),
}));
vi.mock('../permissions.js', () => ({
  can: canMock,
}));
vi.mock('../records.js', () => ({
  createRecord: createRecordMock,
  assertMayChangeTask: assertMayChangeTaskMock,
  isRecordAuditor: isRecordAuditorMock,
  recordReadScopeSql: () => '',
}));
vi.mock('./project-access.js', () => ({
  readScopeForRecords: async () => ({}),
  readScopeOf: async () => ({}),
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: projectKeysOfRecordsMock,
  taskKeyFormatter: (map: Map<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./products.js', () => ({
  productsOfProjects: productsOfProjectsMock,
}));
vi.mock('./visible-projects.js', () => ({
  visibleProjectTitles: visibleProjectTitlesMock,
  visibleProjectsAmong: visibleProjectsAmongMock,
}));

import { createDevIdea, decideDevIdea, listDevIdeas, toggleDevIdeaVote, updateDevIdea } from './ideas.js';

const STAFF: Viewer = { userId: 10, role: 'member', isStaff: true };
const EXTERNAL: Viewer = { userId: 11, role: 'member', isStaff: false };

describe('ideas-rules (чистые правила замыслов)', () => {
  it('раскладывает статусы по трём таблицам макета 461:5596', () => {
    expect(ideaGroupOf('draft')).toBe('discussing');
    expect(ideaGroupOf('discussing')).toBe('discussing');
    expect(ideaGroupOf('ready')).toBe('discussing');
    expect(ideaGroupOf('accepted')).toBe('accepted');
    expect(ideaGroupOf('postponed')).toBe('closed');
    expect(ideaGroupOf('rejected')).toBe('closed');
  });

  it('выдаёт следующую свободную букву варианта и число при переполнении', () => {
    expect(nextOptionLabel([])).toBe('А');
    expect(nextOptionLabel(['а', 'Б'])).toBe('В');
    expect(nextOptionLabel(['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'К'])).toBe('11');
  });

  it('считает проценты голосов, сводку и прогресс эпика безопасно', () => {
    expect(optionVotePercent(0, 0)).toBe(0);
    expect(optionVotePercent(3, 4)).toBe(75);
    expect(optionVotePercent(10, 4)).toBe(100);
    expect(epicProgressPercent(2, 5)).toBe(40);
    expect(epicProgressPercent(0, 0)).toBe(0);
    expect(summarizeIdeaCounts(['draft', 'discussing', 'ready', 'accepted', 'postponed', 'rejected'])).toEqual({
      all: 6,
      discussing: 3,
      accepted: 1,
      postponed: 1,
      rejected: 1,
    });
    expect(isDecisionStatus('accepted')).toBe(true);
    expect(isDecisionStatus('discussing')).toBe(false);
  });
});

describe('ideas service (видимость, права, голосование и атомарное превращение в эпик)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockResolvedValue(true);
    assertMayChangeTaskMock.mockResolvedValue(undefined);
    isRecordAuditorMock.mockResolvedValue(false);
    visibleProjectTitlesMock.mockResolvedValue(new Map([[77, 'TeamERP']]));
    visibleProjectsAmongMock.mockResolvedValue(new Set([77]));
    productsOfProjectsMock.mockResolvedValue(new Map([[77, 77]]));
  });

  it('не пускает внешних контактов (isStaff === false) на чтение и мутации', async () => {
    await expect(listDevIdeas(77, EXTERNAL)).rejects.toMatchObject({ status: 403 });
    await expect(createDevIdea({ projectId: 77, title: 'Новая идея' }, EXTERNAL)).rejects.toMatchObject({ status: 403 });
    await expect(decideDevIdea(1, { decision: 'postponed', reason: 'Позже' }, EXTERNAL)).rejects.toMatchObject({ status: 403 });
  });

  it('возвращает 404 для скрытого проекта и 403 для наблюдателя при голосовании', async () => {
    visibleProjectTitlesMock.mockResolvedValueOnce(new Map());
    await expect(listDevIdeas(999, STAFF)).rejects.toMatchObject({ status: 404 });

    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'discussing', epic_record_id: null }],
    });
    isRecordAuditorMock.mockResolvedValueOnce(true);
    await expect(toggleDevIdeaVote(5, 12, STAFF)).rejects.toMatchObject({ status: 403 });
  });

  it('запрещает сбрасывать статус уже принятого замысла и отклонять замысел с живым эпиком', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'accepted', epic_record_id: '501' }],
    });
    await expect(updateDevIdea(5, { status: 'discussing' }, STAFF)).rejects.toMatchObject({ status: 409 });

    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'accepted', epic_record_id: '501' }],
    });
    const txClientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ live_epic_id: '501' }] });
    txMock.mockImplementationOnce(async (fn: (c: { query: typeof txClientQuery }) => Promise<unknown>) =>
      fn({ query: txClientQuery }),
    );
    await expect(decideDevIdea(5, { decision: 'rejected', reason: 'Неактуально' }, STAFF)).rejects.toMatchObject({ status: 409 });
  });

  it('требует причину при откладывании и отклоняет чужой releaseBoardId другого проекта', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: 'Боль', status: 'discussing', epic_record_id: null }],
    });
    await expect(decideDevIdea(5, { decision: 'rejected', reason: '   ' }, STAFF)).rejects.toMatchObject({ status: 400 });

    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'ready', epic_record_id: null }] })
      .mockResolvedValueOnce({ rows: [{ id: '88', project_id: '999' }] });
    await expect(decideDevIdea(5, { decision: 'accepted', releaseBoardId: 88 }, STAFF)).rejects.toMatchObject({ status: 400 });
  });

  it('снимает голос при повторном клике за тот же вариант и переключает при выборе другого', async () => {
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'discussing', epic_record_id: null }] })
      .mockResolvedValueOnce({ rows: [{ id: '12' }] })
      .mockResolvedValueOnce({ rows: [{ option_id: '12' }] })
      .mockResolvedValueOnce({ rows: [] });
    expect(await toggleDevIdeaVote(5, 12, STAFF)).toEqual({ optionId: null });
    expect(poolQueryMock.mock.calls[3]?.[0]).toContain('DELETE FROM dev_idea_votes');

    poolQueryMock.mockReset();
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'discussing', epic_record_id: null }] })
      .mockResolvedValueOnce({ rows: [{ id: '13' }] })
      .mockResolvedValueOnce({ rows: [{ option_id: '12' }] })
      .mockResolvedValueOnce({ rows: [] });
    expect(await toggleDevIdeaVote(5, 13, STAFF)).toEqual({ optionId: 13 });
    expect(poolQueryMock.mock.calls[3]?.[0]).toContain('ON CONFLICT (account_id, idea_id, user_id) DO UPDATE');
  });

  it('при «Делаем → эпик» берёт advisory lock, перепроверяет релиз под FOR SHARE и привязывает эпик', async () => {
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ id: '5', project_id: '77', title: 'Экспорт отчёта', problem: 'Нужен PDF', status: 'ready', epic_record_id: null }] })
      .mockResolvedValueOnce({ rows: [{ label: 'А', title: 'В фоне' }] })
      .mockResolvedValueOnce({ rows: [{ id: '88', project_id: '77' }] });

    const txClientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ live_epic_id: null }] }) // проверка отсутствия живого эпика
      .mockResolvedValueOnce({ rows: [{ id: '88', release_id: '42', col_id: '9' }] }) // FOR SHARE OF b
      .mockResolvedValueOnce({ rows: [] }) // record_actions
      .mockResolvedValueOnce({ rows: [] }) // dev_release_tasks
      .mockResolvedValueOnce({ rows: [] }); // UPDATE dev_ideas

    createRecordMock.mockImplementationOnce(async (input: CreationRecord) => {
      expect(input.data).not.toHaveProperty('severity');
      await input[finishRecordCreation]?.({ query: txClientQuery } as never, 501);
      return { id: 501 };
    });

    const result = await decideDevIdea(5, { decision: 'accepted', optionId: 12, releaseBoardId: 88 }, STAFF);
    expect(result).toEqual({
      status: 'accepted',
      epic: { id: 501, key: 'ERP-501', title: 'Экспорт отчёта' },
    });
    expect(txClientQuery.mock.calls[0]?.[0]).toContain('pg_advisory_xact_lock');
    expect(txClientQuery.mock.calls[2]?.[0]).toContain('FOR SHARE OF b');
    expect(txClientQuery.mock.calls[4]?.[0]).toContain('INSERT INTO dev_release_tasks');
  });

  it('возвращает 409 при гонке двойного «Делаем → эпик» и откатывает транзакцию', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Экспорт отчёта', problem: '', status: 'ready', epic_record_id: null }],
    });
    const txClientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ live_epic_id: '404' }] });

    createRecordMock.mockImplementationOnce(async (input: CreationRecord) => {
      await input[finishRecordCreation]?.({ query: txClientQuery } as never, 502);
      return { id: 502 };
    });

    await expect(decideDevIdea(5, { decision: 'accepted' }, STAFF)).rejects.toMatchObject({ status: 409 });
  });

  it('updateDevIdea не трогает решение и причину при правке текста и возвращает 409 при попытке перезаписать принятое решение (#738)', async () => {
    // 1. Правка текста (без status) у уже отложенного замысла сохраняет только текстовые поля.
    poolQueryMock
      .mockResolvedValueOnce({ rows: [{ id: '5', project_id: '77', title: 'Старое', problem: '', status: 'postponed', epic_record_id: null }] })
      .mockResolvedValueOnce({ rows: [] });

    await expect(updateDevIdea(5, { title: 'Новое название', problem: 'Уточнили' }, STAFF)).resolves.toEqual({ ok: true });
    const textUpdateSql = String(poolQueryMock.mock.calls[1]?.[0] ?? '');
    expect(textUpdateSql).toContain('title = $3');
    expect(textUpdateSql).toContain('problem = $4');
    expect(textUpdateSql).not.toContain('status =');
    expect(textUpdateSql).not.toContain('decision_reason');
    expect(textUpdateSql).not.toContain('decided_by');
    expect(textUpdateSql).not.toContain('decided_at');
    expect(txMock).not.toHaveBeenCalled();

    // 2. Попытка передать status поверх уже postponed/rejected замысла отклоняется 409 без UPDATE.
    poolQueryMock.mockReset();
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'rejected', epic_record_id: null }],
    });
    await expect(updateDevIdea(5, { title: 'Новое', status: 'discussing' }, STAFF)).rejects.toMatchObject({ status: 409 });
    expect(poolQueryMock).toHaveBeenCalledTimes(1);

    // 3. Гонка: на момент readIdeaTarget замысел был discussing, но коллега успел перевести его в postponed до блокировки.
    poolQueryMock.mockReset();
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'discussing', epic_record_id: null }],
    });
    const raceClientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ status: 'postponed' }] }); // SELECT status ... FOR UPDATE
    txMock.mockImplementationOnce(async (fn: (c: { query: typeof raceClientQuery }) => Promise<unknown>) =>
      fn({ query: raceClientQuery }),
    );
    await expect(updateDevIdea(5, { title: 'Новое', status: 'ready' }, STAFF)).rejects.toMatchObject({ status: 409 });
    expect(raceClientQuery).toHaveBeenCalledTimes(2);
    expect(raceClientQuery.mock.calls[0]?.[0]).toContain('pg_advisory_xact_lock');
    expect(raceClientQuery.mock.calls[1]?.[0]).toContain('FOR UPDATE');

    // 4. Явная смена рабочего статуса (discussing → ready) под блокировкой проходит и не трогает decision_reason.
    poolQueryMock.mockReset();
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ id: '5', project_id: '77', title: 'Идея', problem: '', status: 'discussing', epic_record_id: null }],
    });
    const okClientQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [] }) // pg_advisory_xact_lock
      .mockResolvedValueOnce({ rows: [{ status: 'discussing' }] }) // SELECT status ... FOR UPDATE
      .mockResolvedValueOnce({ rows: [] }); // UPDATE dev_ideas
    txMock.mockImplementationOnce(async (fn: (c: { query: typeof okClientQuery }) => Promise<unknown>) =>
      fn({ query: okClientQuery }),
    );
    await expect(updateDevIdea(5, { status: 'ready' }, STAFF)).resolves.toEqual({ ok: true });
    const statusUpdateSql = String(okClientQuery.mock.calls[2]?.[0] ?? '');
    expect(statusUpdateSql).toContain('status = $3');
    expect(statusUpdateSql).not.toContain('decision_reason');
  });
});
