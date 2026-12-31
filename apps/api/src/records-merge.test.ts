import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Объединение записей без базы: права, обращения разных клиентов, след в
 * истории и понятный отказ, когда на источник ссылаются. Живой прогон на базе —
 * test/records-merge.test.ts.
 *
 * Было: маршрут проверял только видимость, тип и наблюдателя на источнике,
 * а источник удалял навсегда — мимо Корзины и мимо права на удаление.
 */
const sqlLog: Array<{ sql: string; params: unknown[] }> = [];
let failOn: { match: string; error: unknown } | null = null;
/** Статус источника-обращения и завершающий статус его набора. */
let ticketStatus: { isOpen: boolean | null; finalKey: string | null } = { isOpen: true, finalKey: 'closed' };
let ticketHolders: Record<number, number[]> = {};
let targetIsDescendant = false;
let movedDataTagIds: number[] = [];
const client = {
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    sqlLog.push({ sql, params });
    if (failOn && sql.includes(failOn.match)) throw failOn.error;
    if (sql.includes("ra.role = 'assignee'")) {
      const ids = ticketHolders[Number(params[0])] ?? [];
      const rows = ids.map((id) => ({ typeKey: 'ticket', id, name: `Оператор ${id}` }));
      return { rowCount: rows.length, rows };
    }
    if (sql.includes('WITH RECURSIVE ancestors')) {
      return targetIsDescendant ? { rowCount: 1, rows: [{ '?column?': 1 }] } : { rowCount: 0, rows: [] };
    }
    if (sql.includes('UPDATE data_tag_entries')) {
      const rows = movedDataTagIds.map((dataTagId) => ({ dataTagId }));
      return { rowCount: rows.length, rows };
    }
    if (sql.includes('SELECT summary_config FROM data_tags')) {
      return { rowCount: 1, rows: [{ summary_config: { total: { fn: 'sum', field: 'amount' } } }] };
    }
    if (sql.includes('SELECT values FROM data_tag_entries')) {
      return { rowCount: 2, rows: [{ values: { amount: 100 } }, { values: { amount: 250 } }] };
    }
    if (sql.includes('"finalKey"')) return { rowCount: 1, rows: [ticketStatus] };
    return { rowCount: sql.startsWith('UPDATE record_actions') ? 3 : 0, rows: [] };
  }),
};

vi.mock('./db.js', () => ({ pool: client, tx: vi.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client)) }));
vi.mock('./records.js', () => ({
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  setStatusInTransaction: vi.fn(),
  assertMayChangeTask: vi.fn(async () => undefined),
  recordActorFacts: vi.fn(async () => null),
}));
vi.mock('./permissions.js', () => ({ can: vi.fn() }));
vi.mock('./dev/project-access.js', () => ({ hasRestrictedProjectScope: vi.fn(async () => false) }));
vi.mock('./calc.js', () => ({ recomputeRecordCalc: vi.fn(async () => undefined) }));

const { tx } = await import('./db.js');
const { getRecord, isRecordAuditor, setStatusInTransaction } = await import('./records.js');
const { can } = await import('./permissions.js');
const { recomputeRecordCalc } = await import('./calc.js');
const { mergeRecords } = await import('./records-merge.js');

const viewer = { userId: 5, role: 'member' as const, isStaff: true };
const record = (id: number, over: Record<string, unknown> = {}) => ({
  id, title: `Запись ${id}`, objectTypeKey: 'deal', objectTypeName: 'Сделка', counterpartyId: null, ...over,
});
let records: Record<number, ReturnType<typeof record>> = {};

beforeEach(() => {
  sqlLog.length = 0;
  failOn = null;
  ticketStatus = { isOpen: true, finalKey: 'closed' };
  ticketHolders = {};
  targetIsDescendant = false;
  movedDataTagIds = [];
  records = { 10: record(10), 20: record(20) };
  vi.mocked(setStatusInTransaction).mockReset();
  vi.mocked(tx).mockClear();
  vi.mocked(getRecord).mockReset().mockImplementation(async (id: number) => records[id] ?? null);
  vi.mocked(isRecordAuditor).mockReset().mockResolvedValue(false);
  vi.mocked(can).mockReset().mockResolvedValue(true);
  vi.mocked(recomputeRecordCalc).mockReset().mockResolvedValue(undefined);
});

/** Ошибка, которой ответил mergeRecords: статус и текст для человека. */
const refusal = (p: Promise<unknown>) =>
  p.then(() => null, (e: Error & { status?: number }) => ({ status: e.status, message: e.message }));

describe('права на объединение', () => {
  it('без права удаления (жучок №172) источник не удаляется, а ставится «На удаление»', async () => {
    vi.mocked(can).mockImplementation(async (_type, _role, action) => action !== 'delete');
    await expect(mergeRecords(10, 20, viewer)).resolves.toEqual({ ok: true, targetId: 20, movedActions: 3, source: 'delete_requested' });
    expect(sqlLog.some((q) => q.sql.includes('deleted_at = now()'))).toBe(false);
    const mark = sqlLog.find((q) => q.sql.includes('delete_requested_at = COALESCE'));
    expect(mark?.params).toEqual([10, 20, 5]);
    // Лента и ссылки переезжают так же, как при удалении.
    expect(sqlLog.some((q) => /^UPDATE record_actions\s+SET record_id/.test(q.sql))).toBe(true);
  });

  // GitLab #99: перенесённые действия помечены источником — лента цели не
  // выглядит двойной историей.
  it('перенесённые действия помнят, из какой записи пришли', async () => {
    await mergeRecords(10, 20, viewer);
    const move = sqlLog.find((q) => /^UPDATE record_actions\s+SET record_id/.test(q.sql));
    expect(move?.sql).toContain("jsonb_build_object('mergedFrom', $1::bigint) || COALESCE(payload, '{}'::jsonb)");
    expect(move?.params).toEqual([10, 20]);
  });

  it('без права удаления нужно право править источник — иначе отказ до всяких изменений', async () => {
    vi.mocked(can).mockImplementation(async (type, _role, action) => action === 'view' || (action === 'edit' && type === 'contract'));
    records = { 10: record(10), 20: record(20, { objectTypeKey: 'contract', objectTypeName: 'Договор' }) };
    expect((await refusal(mergeRecords(10, 20, viewer)))?.status).toBe(403);
    expect(tx).not.toHaveBeenCalled();
  });

  it('без права правки цели — отказ', async () => {
    vi.mocked(can).mockImplementation(async (_type, _role, action) => action !== 'edit');
    expect((await refusal(mergeRecords(10, 20, viewer)))?.status).toBe(403);
    expect(tx).not.toHaveBeenCalled();
  });

  it('права проверяются по типу источника (удаление) и цели (правка)', async () => {
    await mergeRecords(10, 20, viewer);
    expect(vi.mocked(can).mock.calls).toEqual(expect.arrayContaining([
      ['deal', 'member', 'edit'], ['deal', 'member', 'delete'],
    ]));
  });

  it('наблюдатель на цели не вливает в неё чужую запись', async () => {
    vi.mocked(isRecordAuditor).mockImplementation(async (id) => id === 20);
    expect((await refusal(mergeRecords(10, 20, viewer)))?.status).toBe(403);
    expect(tx).not.toHaveBeenCalled();
  });

  it('невидимая запись — 404, та же запись или мусор вместо номера — 400', async () => {
    expect((await refusal(mergeRecords(10, 99, viewer)))?.status).toBe(404);
    expect((await refusal(mergeRecords(10, 10, viewer)))?.status).toBe(400);
    expect((await refusal(mergeRecords(10, Number.NaN, viewer)))?.status).toBe(400);
  });
});

describe('что можно объединять', () => {
  it('отказывает до переноса данных, если один из контактов уже удалён в другой транзакции', async () => {
    records = { 10: record(10, { objectTypeKey: 'contact' }), 20: record(20, { objectTypeKey: 'contact' }) };
    await expect(mergeRecords(10, 20, viewer)).rejects.toMatchObject({ status: 409 });
    expect(sqlLog).toHaveLength(2);
    expect(sqlLog[0]?.sql).toContain('FROM calendar_events WHERE record_id=$1 ORDER BY id FOR UPDATE');
    expect(sqlLog[0]?.params).toEqual([10]);
    expect(sqlLog[1]?.sql).toContain('ORDER BY id FOR NO KEY UPDATE');
    expect(sqlLog[1]?.params).toEqual([10, 20]);
  });
  it('квартальные цели не объединяются, их связи и история сохраняются', async () => {
    records = { 10: record(10, { objectTypeKey: 'goal' }), 20: record(20, { objectTypeKey: 'goal' }) };
    expect(await refusal(mergeRecords(10, 20, viewer))).toMatchObject({ status: 400, message: expect.stringMatching(/цели/) });
    expect(tx).not.toHaveBeenCalled();
  });

  it('записи разных типов — нет', async () => {
    records[20] = record(20, { objectTypeKey: 'contact', objectTypeName: 'Контакт' });
    expect(await refusal(mergeRecords(10, 20, viewer))).toEqual({
      status: 400, message: 'Объединять можно записи одного типа: «Сделка» и «Контакт» — разные',
    });
  });

  it('обращения разных клиентов — нет: ответ ушёл бы не тому клиенту', async () => {
    records = {
      // Клиент обращения — человек (contact_id, 0131); организация может совпадать.
      10: record(10, { objectTypeKey: 'ticket', objectTypeName: 'Обращение', contactId: 101, counterpartyId: 7 }),
      20: record(20, { objectTypeKey: 'ticket', objectTypeName: 'Обращение', contactId: 202, counterpartyId: 7 }),
    };
    const answer = await refusal(mergeRecords(10, 20, viewer));
    expect(answer?.status).toBe(400);
    expect(answer?.message).toContain('обращения разных клиентов');
    expect(tx).not.toHaveBeenCalled();

    records[20] = record(20, { objectTypeKey: 'ticket', objectTypeName: 'Обращение', contactId: null });
    expect((await refusal(mergeRecords(10, 20, viewer)))?.status).toBe(400);
  });

  it('обращения одного клиента объединяются', async () => {
    records = {
      10: record(10, { objectTypeKey: 'ticket', objectTypeName: 'Обращение', contactId: 101 }),
      20: record(20, { objectTypeKey: 'ticket', objectTypeName: 'Обращение', contactId: 101 }),
    };
    await expect(mergeRecords(10, 20, viewer)).resolves.toEqual({ ok: true, targetId: 20, movedActions: 3, source: 'trashed' });
  });
});

describe('ход объединения', () => {
  it('в историю цели пишется system-действие {kind: merge, fromId} от имени автора', async () => {
    await expect(mergeRecords(10, 20, viewer)).resolves.toEqual({ ok: true, targetId: 20, movedActions: 3, source: 'trashed' });
    const mark = sqlLog.find((q) => q.sql.includes("'system'"));
    expect(mark?.params).toEqual([20, 5, 'присоединил запись #10 «Запись 10»', JSON.stringify({ kind: 'merge', fromId: 10 })]);
    // Источник — в Корзину с пометкой, куда его присоединили, а не стирается.
    expect(sqlLog.some((q) => q.sql.startsWith('DELETE FROM records'))).toBe(false);
    const trashAt = sqlLog.findIndex((q) => q.sql.includes('deleted_at = now()') && q.sql.includes('_mergedInto'));
    expect(trashAt).toBeGreaterThan(-1);
    expect(sqlLog.indexOf(mark!)).toBeGreaterThan(trashAt);
  });

  it('ссылки на источник переезжают на цель: клиент, контакт, проект, мессенджеры, письма, связи', async () => {
    await mergeRecords(10, 20, viewer);
    const moved = (needle: string) => sqlLog.some((q) => q.sql.includes(needle) && q.params[0] === 10 && q.params[1] === 20);
    for (const needle of ['SET counterparty_id', 'SET contact_id', 'SET project_id', 'UPDATE channel_identities',
      'UPDATE email_messages', 'UPDATE record_links', 'UPDATE crm_collections SET record_id',
      'UPDATE crm_collections SET task_id', 'UPDATE contract_register',
      'UPDATE communication_links SET contact_id', 'UPDATE communication_links SET record_id',
      'UPDATE document_comparisons']) {
      expect(moved(needle), needle).toBe(true);
    }
  });

  it('незнакомая ссылка — тоже 409; прочие ошибки базы не маскируются', async () => {
    failOn = { match: 'deleted_at = now()', error: Object.assign(new Error('fk'), { code: '23503', constraint: 'x_fkey' }) };
    expect((await refusal(mergeRecords(10, 20, viewer)))?.message).toContain('ссылаются другие данные');

    failOn = { match: 'deleted_at = now()', error: Object.assign(new Error('deadlock detected'), { code: '40P01' }) };
    await expect(mergeRecords(10, 20, viewer)).rejects.toThrow('deadlock detected');
  });
});

describe('влитое обращение уходит из очереди и SLA (GitLab #90)', () => {
  const ticket = (id: number) => record(id, { objectTypeKey: 'ticket', objectTypeName: 'Обращение', contactId: 101 });
  const slaCleared = () => sqlLog.some((q) =>
    q.sql.includes('sla_deadline_at = NULL') && q.sql.includes('sla_escalate_at = NULL') && q.params[0] === 10);

  it.each([
    { side: 'источник', id: 10, canDelete: true },
    { side: 'цель', id: 20, canDelete: true },
    { side: 'источник', id: 10, canDelete: false },
    { side: 'цель', id: 20, canDelete: false },
  ])('#91: когда $side ведёт другой, отказ до переноса состава (удаление: $canDelete)', async ({ id, canDelete }) => {
    records = { 10: ticket(10), 20: ticket(20) };
    ticketHolders = { 10: [viewer.userId], 20: [viewer.userId] };
    ticketHolders[id] = [7];
    vi.mocked(can).mockImplementation(async (_type, _role, action) => action !== 'delete' || canDelete);
    expect(await refusal(mergeRecords(10, 20, viewer))).toMatchObject({
      status: 403, message: expect.stringContaining('Оператор 7'),
    });
    expect(tx).not.toHaveBeenCalled();
    expect(setStatusInTransaction).not.toHaveBeenCalled();
    expect(sqlLog.every(({ sql }) => sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('#91: второй исполнитель обоих обращений может объединить их', async () => {
    records = { 10: ticket(10), 20: ticket(20) };
    ticketHolders = { 10: [2, viewer.userId], 20: [3, viewer.userId] };
    await expect(mergeRecords(10, 20, viewer)).resolves.toMatchObject({ ok: true, targetId: 20 });
    expect(setStatusInTransaction).toHaveBeenCalledWith(client, 10, 'closed', viewer.userId, { silent: true, system: true });
  });

  it('без права удаления: источник «На удаление» и закрыт служебным переходом, сроки SLA и эскалации погашены', async () => {
    records = { 10: ticket(10), 20: ticket(20) };
    vi.mocked(can).mockImplementation(async (_type, _role, action) => action !== 'delete');
    await expect(mergeRecords(10, 20, viewer)).resolves.toMatchObject({ source: 'delete_requested' });
    expect(setStatusInTransaction).toHaveBeenCalledWith(client, 10, 'closed', 5, { silent: true, system: true });
    expect(slaCleared()).toBe(true);
  });

  it('с правом удаления — то же: в Корзине обращение не должно тикать по SLA', async () => {
    records = { 10: ticket(10), 20: ticket(20) };
    await expect(mergeRecords(10, 20, viewer)).resolves.toMatchObject({ source: 'trashed' });
    expect(setStatusInTransaction).toHaveBeenCalledWith(client, 10, 'closed', 5, { silent: true, system: true });
    expect(slaCleared()).toBe(true);
  });

  it('уже закрытое не переводим повторно, но сроки гасим', async () => {
    records = { 10: ticket(10), 20: ticket(20) };
    ticketStatus = { isOpen: false, finalKey: 'closed' };
    await mergeRecords(10, 20, viewer);
    expect(setStatusInTransaction).not.toHaveBeenCalled();
    expect(slaCleared()).toBe(true);
  });

  it('не обращение — статус источника не трогаем', async () => {
    await mergeRecords(10, 20, viewer);
    expect(setStatusInTransaction).not.toHaveBeenCalled();
    expect(slaCleared()).toBe(false);
  });
});

describe('иерархия parent_id при объединении (#468)', () => {
  it('отклоняет объединение записи со своей прямой подзадачей до запуска транзакции', async () => {
    records = {
      10: record(10, { objectTypeKey: 'task', objectTypeName: 'Задача' }),
      20: record(20, { objectTypeKey: 'task', objectTypeName: 'Задача', parentId: 10 }),
    };
    const answer = await refusal(mergeRecords(10, 20, viewer));
    expect(answer?.status).toBe(400);
    expect(answer?.message).toContain('подзадачей');
    expect(tx).not.toHaveBeenCalled();
  });

  it('отклоняет объединение записи с глубоким потомком (внучатой подзадачей) до любых UPDATE и защищён от циклов', async () => {
    records = {
      10: record(10, { objectTypeKey: 'task', objectTypeName: 'Задача' }),
      30: record(30, { objectTypeKey: 'task', objectTypeName: 'Задача', parentId: 20 }),
    };
    targetIsDescendant = true;
    const answer = await refusal(mergeRecords(10, 30, viewer));
    expect(answer?.status).toBe(400);
    expect(answer?.message).toContain('подзадачей');
    const cte = sqlLog.find((q) => q.sql.includes('WITH RECURSIVE ancestors'));
    expect(cte?.sql).toContain('NOT (r.id = ANY(a.path))');
    expect(cte?.params).toEqual([10, 30]);
    expect(sqlLog.some((q) => /^\s*(UPDATE|DELETE|INSERT)/i.test(q.sql))).toBe(false);
  });

  it('перенос подзадач на цель защищён условием AND id<>$2 и позволяет слить подзадачу в родителя', async () => {
    records = {
      20: record(20, { objectTypeKey: 'task', objectTypeName: 'Задача', parentId: 10 }),
      10: record(10, { objectTypeKey: 'task', objectTypeName: 'Задача', parentId: null }),
    };
    await expect(mergeRecords(20, 10, viewer)).resolves.toMatchObject({ ok: true, targetId: 10 });
    const reparent = sqlLog.find((q) => q.sql.includes('SET parent_id=$2'));
    expect(reparent?.sql).toContain('WHERE parent_id=$1 AND id<>$2');
    expect(reparent?.params).toEqual([20, 10]);
  });
});

describe('перенос меток данных и пересчёт сводок при объединении (#510)', () => {
  it('переносит data_tag_entries на цель, очищает сводки источника и пересчитывает data_tag_summaries цели в транзакции', async () => {
    movedDataTagIds = [102, 101, 102];
    await expect(mergeRecords(10, 20, viewer)).resolves.toMatchObject({ ok: true, targetId: 20 });

    const moveEntries = sqlLog.find((q) => q.sql.includes('UPDATE data_tag_entries'));
    expect(moveEntries?.params).toEqual([10, 20]);
    const clearSourceSummaries = sqlLog.find((q) => q.sql.includes('DELETE FROM data_tag_summaries WHERE record_id = $1'));
    expect(clearSourceSummaries?.params).toEqual([10]);

    // Сводки пересчитаны ровно один раз на каждый уникальный data_tag_id в отсортированном порядке (101, затем 102).
    const locks = sqlLog.filter((q) => q.sql.includes('pg_advisory_xact_lock($1::int, $2::int)'));
    expect(locks.map((q) => q.params)).toEqual([[101, 20], [102, 20]]);

    const upserts = sqlLog.filter((q) => q.sql.includes('INSERT INTO data_tag_summaries'));
    expect(upserts).toHaveLength(2);
    expect(upserts[0]?.params).toEqual([101, 20, JSON.stringify({ total: 350 })]);
    expect(upserts[1]?.params).toEqual([102, 20, JSON.stringify({ total: 350 })]);
    expect(recomputeRecordCalc).toHaveBeenCalledWith(20);
  });

  it('очищает устаревшие сводки источника даже когда у него не было строк data_tag_entries', async () => {
    movedDataTagIds = [];
    await mergeRecords(10, 20, viewer);
    expect(sqlLog.some((q) => q.sql.includes('DELETE FROM data_tag_summaries WHERE record_id = $1') && q.params[0] === 10)).toBe(true);
    expect(sqlLog.some((q) => q.sql.includes('INSERT INTO data_tag_summaries'))).toBe(false);
    expect(recomputeRecordCalc).not.toHaveBeenCalled();
  });
});

describe('перенос связей git_links при объединении (#644, #645)', () => {
  it('сливает совпадающие коммиты по префиксу SHA с сохранением resolving=true и переносит уникальные ссылки', async () => {
    await mergeRecords(10, 20, viewer);
    const mergeGit = sqlLog.find((q) => q.sql.includes('UPDATE git_links t') && q.sql.includes('resolving = t.resolving OR m.s_resolving'));
    const moveGit = sqlLog.find((q) => q.sql.includes('UPDATE git_links s SET record_id = $2'));
    const cleanupGit = sqlLog.find((q) => q.sql.includes('DELETE FROM git_links s'));

    expect(mergeGit?.params).toEqual([10, 20]);
    expect(mergeGit?.sql).toContain('left(t.ref, length(s.ref)) = s.ref OR left(s.ref, length(t.ref)) = t.ref');
    expect(moveGit?.params).toEqual([10, 20]);
    expect(moveGit?.sql).toContain('left(t.ref, length(s.ref)) = s.ref OR left(s.ref, length(t.ref)) = t.ref');
    expect(cleanupGit?.params).toEqual([10, 20]);
  });
});
