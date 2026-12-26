import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createBoard, moveRecord, updateBoard } from '../src/dev/boards.js';
import { setStatus } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Карточка едет за статусом — но только когда колонка действительно не та.
 *
 * Регресс с боевого (баг-репорты №49 и №50): на досках из переноса один статус
 * стоит у нескольких колонок сразу — «Бэклог», «В работе» и «Готово» все
 * помечены in_progress. Прежнее условие «любая колонка с этим статусом, кроме
 * текущей» выбирало из них произвольную: человек перекладывал задачу, а она
 * уезжала обратно или в соседнюю колонку сама, и выглядело это как «задача
 * пропала с доски».
 */
const MARK = `SYNC-${Date.now()}`;
const SLOW = { timeout: 60000 };
let acc: number;
let actorId: number;

async function columnsOf(boardId: number): Promise<Array<{ id: number; name: string }>> {
  return (await pool.query(
    'SELECT id, name FROM board_columns WHERE board_id=$1 ORDER BY position, id', [boardId]
  )).rows as Array<{ id: number; name: string }>;
}

/** Сделать всем колонкам доски один статус — как на досках из переноса. */
async function sameStatusEverywhere(boardId: number, key: string): Promise<void> {
  await pool.query('UPDATE board_columns SET status_key=$2 WHERE board_id=$1', [boardId, key]);
}

async function putOn(columnId: number, boardId: number, recordId: number): Promise<void> {
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
     VALUES ($1,$2,$3,$4,TRUE)`,
    [acc, recordId, boardId, columnId]
  );
}

async function columnOf(recordId: number): Promise<number> {
  const r = await pool.query('SELECT column_id FROM record_locations WHERE record_id=$1', [recordId]);
  return Number(r.rows[0]?.column_id);
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
});

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM boards WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('карточка следует за статусом', () => {
  it('несколько колонок с одним статусом: карточка остаётся там, где её оставили', async () => {
    // Arrange
    const board = await createBoard({ name: `${MARK}-ambiguous`, moveOnStatus: true }, actorId);
    await sameStatusEverywhere(board.id, 'in_progress');
    const cols = await columnsOf(board.id);
    const task = (await createTestTask(`${MARK}-stay`)) as { id: number };
    // Кладём в ПОСЛЕДНЮЮ колонку: при выборе «любой подходящей» карточка
    // уехала бы в первую, и это заметно.
    const parked = cols[cols.length - 1]!.id;
    await putOn(parked, board.id, task.id);

    // Act
    await setStatus(task.id, 'in_progress', actorId);

    // Assert
    expect(await columnOf(task.id)).toBe(parked);
  });

  it('статус разошёлся с колонкой: карточка переезжает в подходящую', async () => {
    // Автоперенос включаем явно: у новой доски он выключен (жучок №75).
    const board = await createBoard({ name: `${MARK}-move`, moveOnStatus: true }, actorId);
    const cols = await columnsOf(board.id);
    const done = (await pool.query(
      `SELECT id FROM board_columns WHERE board_id=$1 AND status_key='done' ORDER BY position LIMIT 1`,
      [board.id]
    )).rows[0] as { id: number } | undefined;
    // Доска из сида обязана иметь колонку «Готово» — иначе проверять нечего.
    expect(done).toBeTruthy();
    const task = (await createTestTask(`${MARK}-follow`)) as { id: number };
    await putOn(cols[0]!.id, board.id, task.id);

    await setStatus(task.id, 'done', actorId);

    expect(await columnOf(task.id)).toBe(done!.id);
  });

  it('подходящей колонки на доске нет: карточка не трогается', async () => {
    const board = await createBoard({ name: `${MARK}-nocol`, moveOnStatus: true }, actorId);
    await sameStatusEverywhere(board.id, 'new');
    // И колонки завершения нет: закрытой задаче некуда ехать (GitLab #15).
    await pool.query("UPDATE board_columns SET stage='active' WHERE board_id=$1", [board.id]);
    const cols = await columnsOf(board.id);
    const task = (await createTestTask(`${MARK}-nowhere`)) as { id: number };
    await putOn(cols[0]!.id, board.id, task.id);

    await setStatus(task.id, 'done', actorId);

    expect(await columnOf(task.id)).toBe(cols[0]!.id);
  });

  it('у закрытого статуса нет своей колонки: карточка едет в колонку завершения (GitLab #15, #27)', SLOW, async () => {
    // Как доска 5: отменённая #59827 висела в Backlog — колонки «Отменено» нет.
    // Здесь у «Готово» снят статус: своей колонки у done нет, этап «готово» есть.
    const board = await createBoard({ name: `${MARK}-final`, moveOnStatus: true }, actorId);
    const cols = await columnsOf(board.id);
    const doneCol = cols[cols.length - 1]!;
    await pool.query('UPDATE board_columns SET status_key=NULL WHERE id=$1', [doneCol.id]);
    const task = (await createTestTask(`${MARK}-final`)) as { id: number };
    await putOn(cols[0]!.id, board.id, task.id);

    await setStatus(task.id, 'done', actorId);
    expect(await columnOf(task.id)).toBe(doneCol.id);

    // Вернули в работу — едет в колонку своего статуса, как раньше.
    await setStatus(task.id, 'in_progress', actorId);
    expect(await columnOf(task.id)).toBe(cols[1]!.id);
  });

  it('закрытая уже в колонке завершения — её не перекладывают', SLOW, async () => {
    const board = await createBoard({ name: `${MARK}-final-stay`, moveOnStatus: true }, actorId);
    const cols = await columnsOf(board.id);
    // Две колонки завершения без статуса: человек положил задачу во вторую.
    await pool.query("UPDATE board_columns SET status_key=NULL, stage='done' WHERE id = ANY($1::bigint[])",
      [[cols[2]!.id, cols[3]!.id]]);
    const task = (await createTestTask(`${MARK}-final-stay`)) as { id: number };
    await putOn(cols[3]!.id, board.id, task.id);

    await setStatus(task.id, 'done', actorId);

    expect(await columnOf(task.id)).toBe(cols[3]!.id);
  });
});

/**
 * Автоперенос выключен — закрытая задача остаётся в своей колонке.
 *
 * Жучок №75 (задача №60669, 16.10.2026), Сергей: «убрать автоматическое
 * перекидывание задачи из колонки "в работе" или другой любой в колонку готово
 * при закрытии задачи». У новых досок перенос выключен по умолчанию — и в
 * createBoard, и в умолчании колонки (миграция 0138).
 */
describe('автоматизация доски: перенос по статусу', () => {
  it('новая доска рождается с включённым автопереносом (GitLab #336)', async () => {
    const board = await createBoard({ name: `${MARK}-default` }, actorId);
    expect(board.moveOnStatus).toBe(true);
  });

  it('умолчание колонки в базе — включено (вставка мимо createBoard, миграция 0305)', async () => {
    const r = await pool.query(
      `INSERT INTO boards (account_id, name, kind) VALUES ($1,$2,'standard') RETURNING move_on_status`,
      [acc, `${MARK}-raw`]
    );
    expect(r.rows[0].move_on_status).toBe(true);
  });

  it('перенос выключен: задачу закрыли — карточка осталась «В работе»', async () => {
    const board = await createBoard({ name: `${MARK}-off`, moveOnStatus: false }, actorId);
    const inWork = (await pool.query(
      `SELECT id FROM board_columns WHERE board_id=$1 AND status_key='in_progress' ORDER BY position LIMIT 1`,
      [board.id]
    )).rows[0] as { id: number };
    const task = (await createTestTask(`${MARK}-closed-stays`)) as { id: number };
    await putOn(inWork.id, board.id, task.id);

    await setStatus(task.id, 'done', actorId);

    expect(await columnOf(task.id)).toBe(Number(inWork.id));
  });

  it('перенос включили в настройках — карточка снова едет за статусом', async () => {
    const created = await createBoard({ name: `${MARK}-on`, moveOnStatus: false }, actorId);
    const board = await updateBoard(created.id, { moveOnStatus: true });
    expect(board.moveOnStatus).toBe(true);
    const cols = await columnsOf(board.id);
    const done = (await pool.query(
      `SELECT id FROM board_columns WHERE board_id=$1 AND status_key='done' ORDER BY position LIMIT 1`,
      [board.id]
    )).rows[0] as { id: number };
    const task = (await createTestTask(`${MARK}-closed-moves`)) as { id: number };
    await putOn(cols[1]!.id, board.id, task.id);

    await setStatus(task.id, 'done', actorId);

    expect(await columnOf(task.id)).toBe(Number(done.id));
  });
});

/** Колонка доски с этим статусом — первая по порядку. */
async function columnWithStatus(boardId: number, key: string): Promise<number> {
  const row = (await pool.query(
    `SELECT id FROM board_columns WHERE board_id=$1 AND status_key=$2 ORDER BY position, id LIMIT 1`,
    [boardId, key]
  )).rows[0] as { id: number } | undefined;
  expect(row, `на доске есть колонка со статусом ${key}`).toBeTruthy();
  return Number(row!.id);
}

async function columnOnBoard(recordId: number, boardId: number): Promise<number> {
  const r = await pool.query(
    'SELECT column_id FROM record_locations WHERE record_id=$1 AND board_id=$2', [recordId, boardId]
  );
  return Number(r.rows[0]?.column_id);
}

/**
 * Выключенный автоперенос соблюдается на всех путях смены статуса.
 *
 * Жучок №217 (QA, 19.10.2026): на «Тест доске» тумблер выключен, а закрытая
 * задача всё равно уезжала из «Бэклога» в «Готово». Сервер двигает карточки
 * по статусу в одном месте (dev/status-follow.ts); здесь — что его зовут и
 * человек, и сценарий, и перенос на другой доске, и что выключенная доска
 * отказывается везде.
 */
describe('жучок №217: тумблер автопереноса на всех путях', () => {
  it('перенос на одной доске не двигает карточку на доске с выключенным автопереносом', SLOW, async () => {
    const main = await createBoard({ name: `${MARK}-drag-main`, moveOnStatus: false }, actorId);
    const other = await createBoard({ name: `${MARK}-drag-other`, moveOnStatus: false }, actorId);
    const otherBacklog = await columnWithStatus(other.id, 'new');
    const task = (await createTestTask(`${MARK}-drag`)) as { id: number };
    await putOn(await columnWithStatus(main.id, 'new'), main.id, task.id);
    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
       VALUES ($1,$2,$3,$4,FALSE)`,
      [acc, task.id, other.id, otherBacklog]
    );

    // Человек перетащил главную карточку в «Готово» — статус сменился.
    const moved = await moveRecord(task.id, await columnWithStatus(main.id, 'done'), actorId);

    expect(moved.statusChanged).toBe(true);
    expect(await columnOnBoard(task.id, other.id)).toBe(otherBacklog);
  });

  it('тумблер выключили после включения — закрытие больше не двигает карточку', SLOW, async () => {
    const created = await createBoard({ name: `${MARK}-toggle`, moveOnStatus: true }, actorId);
    const board = await updateBoard(created.id, { moveOnStatus: false });
    expect(board.moveOnStatus).toBe(false);
    const backlog = await columnWithStatus(board.id, 'new');
    const task = (await createTestTask(`${MARK}-toggle`)) as { id: number };
    await putOn(backlog, board.id, task.id);

    await setStatus(task.id, 'done', actorId);

    expect(await columnOf(task.id)).toBe(backlog);
    const status = (await pool.query(
      'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id=$1', [task.id]
    )).rows[0] as { key: string };
    expect(status.key).toBe('done');
  });
});
