import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/*
 * У участника право удаления задач есть на боевом (object_permissions member
 * task can_delete=true), а в тестовой базе строки может не быть — и тогда
 * удаление упиралось бы в право типа раньше, чем в правило задачи. Подменяем
 * только «удаление для member» и только в этом файле (форк изолирован).
 */
vi.mock('../src/permissions.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/permissions.js')>();
  return {
    ...orig,
    can: async (...args: Parameters<typeof orig.can>) =>
      (args[1] === 'member' && args[2] === 'delete') ? true : orig.can(...args),
  };
});

const { pool } = await import('../src/db.js');
const { accountId } = await import('../src/metamodel.js');
const {
  addAssignee, assertMayChangeTask, createRecord, deleteRecord, getRecord, removeAssignee, rightsOfViewer,
} = await import('../src/records.js');
const { addTimeEntry, deleteTimeEntry, listTime, updateTimeEntry } = await import('../src/time.js');
const { settleOpenChildren } = await import('../src/records-open-children.js');
const { createBoard, moveRecord } = await import('../src/dev/boards.js');
const { mergeRecords } = await import('../src/records-merge.js');
const { testActorId, TEST_DUE_AT } = await import('./task-fixture.js');

/**
 * Жучки QA 19.10.2026 (роль «Участник»): каждый серверный запрет — на живой
 * базе. Правило владельца: менять задачу вправе администратор, постановщик и
 * исполнитель; наблюдатель только читает; удаляет — постановщик или админ.
 */
const SLOW = { timeout: 60000 };
const MARK = `QA1019-${Date.now()}`;
const users: number[] = [];
let acc = 0;
let admin = 0;
let author = 0;     // постановщик-участник
let worker = 0;     // исполнитель
let coworker = 0;   // второй исполнитель
let watcher = 0;    // наблюдатель
let stranger = 0;   // посторонний участник

type Viewer = { userId: number; role: 'owner' | 'admin' | 'member'; isStaff: boolean };
const member = (userId: number): Viewer => ({ userId, role: 'member', isStaff: true });

async function user(login: string): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, $2, 'member') RETURNING id`,
    [acc, `${MARK}-${login}`]
  )).rows[0].id);
  users.push(id);
  return id;
}

/** Задача участника-постановщика: исполнитель worker (и coworker), наблюдатель watcher. */
async function task(note: string, opts: { coworker?: boolean; parentId?: number } = {}): Promise<number> {
  const id = Number((await createRecord({
    objectTypeKey: 'task', title: `${MARK} ${note}`, data: {}, dueAt: TEST_DUE_AT,
    assigneeIds: opts.coworker ? [worker, coworker] : [worker],
    ...(opts.parentId ? { parentId: opts.parentId } : {}),
  }, author)).id);
  await addAssignee(id, watcher, 'auditor', author);
  return id;
}

async function statusOf(recordId: number): Promise<string> {
  return String((await pool.query(
    'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id=$1', [recordId]
  )).rows[0].key);
}

beforeAll(async () => {
  acc = await accountId();
  admin = await testActorId();
  author = await user('author');
  worker = await user('worker');
  coworker = await user('coworker');
  watcher = await user('watcher');
  stranger = await user('stranger');
});

afterAll(async () => {
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM time_entries WHERE record_id IN (SELECT id FROM records WHERE title LIKE $1 || '%')`, [MARK]);
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM notifications WHERE user_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
}, 60000);

describe('№230: наблюдатель только читает — на всех путях', () => {
  it('смена статуса, доска, оценка, состав — 403; исполнителю можно', SLOW, async () => {
    const id = await task('наблюдатель двигает');
    // assertMayChangeTask стоит на /api/boards/move, /status, оценке, снятии с
    // доски, составе, пакете и в MCP (set_status, place_on_board).
    await expect(assertMayChangeTask(id, watcher)).rejects.toMatchObject({
      status: 403, message: expect.stringContaining('наблюдатель'),
    });
    await expect(assertMayChangeTask(id, worker)).resolves.toBeUndefined();
    // Постороннему скрываем существование задачи до проверки права её менять.
    await expect(getRecord(id, member(stranger))).resolves.toBeNull();
    await expect(assertMayChangeTask(id, stranger)).rejects.toMatchObject({ status: 404 });
  });

  it('права для карточки: наблюдатель — только чтение с объяснением', SLOW, async () => {
    const id = await task('права карточки');
    const rights = await rightsOfViewer(id, member(watcher));
    expect(rights).toMatchObject({ edit: false, changeStatus: false, delete: false, comment: false });
    expect(rights?.readOnlyReason).toContain('наблюдатель');
    expect(await rightsOfViewer(id, member(worker))).toMatchObject({ changeStatus: true, delete: false, requestDelete: true });
  });
});

describe('№231: удалить задачу — постановщик или администратор', () => {
  it('исполнитель (не постановщик) — 403 с подсказкой «поставьте на удаление»', SLOW, async () => {
    const id = await task('исполнитель удаляет');
    await expect(deleteRecord(id, member(worker))).rejects.toMatchObject({
      status: 403, message: expect.stringContaining('на удаление'),
    });
    expect(await getRecord(id)).not.toBeNull();
  });

  it('постановщик-участник — удаляет', SLOW, async () => {
    const id = await task('постановщик удаляет');
    await expect(deleteRecord(id, member(author))).resolves.toBeUndefined();
    expect(await getRecord(id)).toBeNull();
  });
});

describe('№231: слияние не обходит запрет удаления', () => {
  it('исполнитель сливает чужую задачу в свою — источник не в Корзине, а «На удаление»', SLOW, async () => {
    const source = await task('источник слияния');
    const target = await task('цель слияния');
    const result = await mergeRecords(source, target, member(worker));
    expect(result).toMatchObject({ source: 'delete_requested' });
    const row = (await pool.query('SELECT deleted_at, delete_requested_at FROM records WHERE id=$1', [source])).rows[0];
    expect(row.deleted_at).toBeNull();
    expect(row.delete_requested_at).not.toBeNull();
  });
});

describe('№227, №232: время', () => {
  it('участник за коллегу — 403; своё — можно; администратор — за коллегу', SLOW, async () => {
    const id = await task('время за коллегу');
    await expect(addTimeEntry(id, coworker, 30, 'за коллегу', { actorId: worker, actorRole: 'member' }))
      .rejects.toMatchObject({ status: 403 });
    await expect(addTimeEntry(id, worker, 30, 'своё', { actorId: worker, actorRole: 'member' })).resolves.toBeTruthy();
    await expect(addTimeEntry(id, worker, 15, 'админ за него', { actorId: admin, actorRole: 'owner' })).resolves.toBeTruthy();
  });

  it('внёсший за коллегу правит и удаляет; посторонний — 403; кнопки — по праву', SLOW, async () => {
    const id = await task('время правка');
    const entry = await addTimeEntry(id, worker, 20, 'внёс постановщик', { actorId: author, actorRole: 'owner' });
    await expect(updateTimeEntry(stranger, 'member', entry.id, { minutes: 25 })).rejects.toMatchObject({ status: 403 });
    await expect(updateTimeEntry(author, 'member', entry.id, { minutes: 25 })).resolves.toMatchObject({ minutes: 25 });
    await expect(updateTimeEntry(worker, 'member', entry.id, { minutes: 30 })).resolves.toMatchObject({ minutes: 30 });

    const forStranger = await listTime(id, { userId: stranger, role: 'member' });
    expect(forStranger.entries.find((e) => e.id === entry.id)?.canEdit).toBe(false);
    expect(forStranger.canLogForOthers).toBe(false);
    const forAuthor = await listTime(id, { userId: author, role: 'member' });
    expect(forAuthor.entries.find((e) => e.id === entry.id)?.canEdit).toBe(true);

    await expect(deleteTimeEntry(stranger, 'member', entry.id)).rejects.toMatchObject({ status: 403 });
    await expect(deleteTimeEntry(author, 'member', entry.id)).resolves.toBeUndefined();
  });
});

describe('№229: снять исполнителя', () => {
  it('соисполнитель снимает другого — 403; себя — можно', SLOW, async () => {
    const id = await task('снятие', { coworker: true });
    await expect(removeAssignee(id, worker, 'assignee', coworker)).rejects.toMatchObject({ status: 403 });
    const left = await removeAssignee(id, coworker, 'assignee', coworker);
    expect(left.some((a: { id: number }) => Number(a.id) === coworker)).toBe(false);
  });

  it('последнего исполнителя не снять даже постановщику — 409', SLOW, async () => {
    const id = await task('последний исполнитель');
    await expect(removeAssignee(id, worker, 'assignee', author)).rejects.toMatchObject({ status: 409 });
    await expect(removeAssignee(id, worker, 'assignee', worker)).rejects.toMatchObject({ status: 409 });
  });

  it('постановщик снимает другого, когда исполнитель остаётся', SLOW, async () => {
    const id = await task('постановщик снимает', { coworker: true });
    await expect(removeAssignee(id, coworker, 'assignee', author)).resolves.toBeTruthy();
  });
});

describe('№226: закрытие с открытой подзадачей', () => {
  it('без согласия — 409 open_children, родитель открыт; с согласием — закрыты оба', SLOW, async () => {
    const parent = await task('родитель');
    const child = await task('подзадача', { parentId: parent });
    await expect(settleOpenChildren(parent, 'done', member(worker))).rejects.toMatchObject({
      status: 409, code: 'open_children', message: expect.stringContaining('подзадача'),
    });
    expect(await statusOf(child)).not.toBe('done');

    await settleOpenChildren(parent, 'done', member(worker), { closeChildren: true });
    expect(await statusOf(child)).toBe('done');
  });

  it('перенос в «Готово» на доске без согласия — 409, с согласием — закрывает подзадачу', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-доска` }, admin);
    const doneColumn = Number((await pool.query(
      `SELECT id FROM board_columns WHERE board_id=$1 AND status_key='done' ORDER BY position, id LIMIT 1`, [board.id]
    )).rows[0].id);
    const parent = await task('родитель на доске');
    const child = await task('подзадача на доске', { parentId: parent });

    // Права на доску и задачу маршрут проверяет до moveRecord; здесь — только вопрос о подзадачах.
    await expect(moveRecord(parent, doneColumn, worker))
      .rejects.toMatchObject({ status: 409, code: 'open_children' });
    expect(await statusOf(parent)).not.toBe('done');

    await moveRecord(parent, doneColumn, worker, undefined, undefined, undefined, { closeChildren: true });
    expect(await statusOf(parent)).toBe('done');
    expect(await statusOf(child)).toBe('done');
  });

  it('подзадачу, которую закрыть нельзя, не закрываем и родителя тоже', SLOW, async () => {
    const parent = await task('родитель с чужой подзадачей');
    const child = Number((await createRecord({
      objectTypeKey: 'task', title: `${MARK} чужая подзадача`, data: {}, dueAt: TEST_DUE_AT, assigneeIds: [stranger], parentId: parent,
    }, author)).id);
    // worker видит подзадачу (наблюдатель), но менять её не вправе.
    await pool.query('INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,\'auditor\') ON CONFLICT DO NOTHING', [child, worker]);
    await expect(settleOpenChildren(parent, 'done', member(worker), { closeChildren: true }))
      .rejects.toMatchObject({ status: 403 });
    expect(await statusOf(child)).not.toBe('done');
  });
});
