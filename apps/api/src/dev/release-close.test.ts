// Тесты закрытия релиза с защитой от открытых задач и автопостановки на доску релиза (GitLab #342):
// модульные + интеграционные на реальной PostgreSQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, getRecord, setStatus, updateRecord, updateRecordWithoutResult, type Viewer } from '../records.js';
import { closeBoard, createBoard, moveRecord } from './boards.js';
import {
  closeReleaseBoard,
  extractReleaseValue,
  isReleaseOpenTasksError,
  previewReleaseClose,
  RELEASE_HAS_OPEN_TASKS_CODE,
  syncTaskToReleaseBoard,
} from './release-close.js';

const SLOW = { timeout: 60_000 };

describe('GitLab #342: чистые функции extractReleaseValue', () => {
  it('извлекает fixedInRelease приоритетнее release и отбрасывает пустые значения', () => {
    expect(extractReleaseValue({ fixedInRelease: ' v1.2.0 ', release: 'v1.1.0' })).toBe('v1.2.0');
    expect(extractReleaseValue({ fixedInRelease: '', release: 'v1.1.0' })).toBe('v1.1.0');
    expect(extractReleaseValue({ release: 42 })).toBe(42);
    expect(extractReleaseValue({ fixedInRelease: '   ' })).toBeNull();
    expect(extractReleaseValue({ release: -1 })).toBeNull();
    expect(extractReleaseValue(null)).toBeNull();
  });
});

describe('GitLab #342: интеграция на реальной PostgreSQL (закрытие релиза + перенос хвоста + автопостановка)', () => {
  const tag = `rel-342-${Date.now()}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  let ownerViewer: Viewer;
  let projectId: number;
  let otherProjectId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      const p1 = await createRecord(
        { objectTypeKey: 'project', title: `Проект 342 A ${tag}`, data: {}, assigneeIds: [] },
        ownerViewer.userId,
      );
      projectId = Number(p1.id);
      createdRecordIds.push(projectId);

      const p2 = await createRecord(
        { objectTypeKey: 'project', title: `Проект 342 B ${tag}`, data: {}, assigneeIds: [] },
        ownerViewer.userId,
      );
      otherProjectId = Number(p2.id);
      createdRecordIds.push(otherProjectId);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM board_results WHERE account_id = 1 AND board_id = ANY($1::bigint[])', [createdBoardIds]);
        await pool.query('DELETE FROM record_locations WHERE account_id = 1 AND board_id = ANY($1::bigint[])', [createdBoardIds]);
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM project_access WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
    });
  }, SLOW.timeout);

  async function makeBoard(name: string, kind: 'milestones' | 'standard', projId = projectId) {
    const board = await createBoard({ name, kind, projectId: projId }, ownerViewer.userId, ownerViewer);
    createdBoardIds.push(board.id);
    return board;
  }

  async function makeTask(title: string, data: Record<string, unknown> = {}, projId = projectId): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task',
        title,
        statusKey: 'new',
        projectId: projId,
        dueAt: '2026-12-30T10:00:00.000Z',
        data: { _dev: true, ...data },
        assigneeIds: [ownerViewer.userId],
      },
      ownerViewer.userId,
    );
    const id = Number(rec.id);
    createdRecordIds.push(id);
    return id;
  }

  it('отклоняет закрытие релиза с открытыми задачами (409 RELEASE_HAS_OPEN_TASKS) и переносит хвост одной транзакцией', async () => {
    await runWithAccount(1, async () => {
      const rel1Name = `Релиз 1.0 ${tag}`;
      const rel2Name = `Релиз 1.1 ${tag}`;
      const rel1 = await makeBoard(rel1Name, 'milestones');
      const rel2 = await makeBoard(rel2Name, 'milestones');

      const openTask1 = await makeTask(`Открытая 1 ${tag}`, { fixedInRelease: rel1Name });
      const openTask2 = await makeTask(`Открытая 2 ${tag}`);
      const doneTask = await makeTask(`Готовая ${tag}`, { fixedInRelease: rel1Name });

      // openTask1 и doneTask должны встать на rel1 автоматически через fixedInRelease,
      // а openTask2 ставим вручную
      await moveRecord(openTask2, rel1.columns[0]!.id, ownerViewer.userId, 1, undefined, ownerViewer);
      await setStatus(doneTask, 'done', ownerViewer.userId, { role: 'owner' });

      // 1. Попытка закрыть через closeBoard без carryoverBoardId → 409 RELEASE_HAS_OPEN_TASKS
      let caught: unknown;
      try {
        await closeBoard(rel1.id, ownerViewer.userId, null, null, ownerViewer);
      } catch (err) {
        caught = err;
      }
      expect(isReleaseOpenTasksError(caught)).toBe(true);
      if (isReleaseOpenTasksError(caught)) {
        expect(caught.status).toBe(409);
        expect(caught.code).toBe(RELEASE_HAS_OPEN_TASKS_CODE);
        expect(caught.openCount).toBe(2);
        expect(caught.openTasks.map((t) => t.id).sort((a, b) => a - b)).toEqual([openTask1, openTask2].sort((a, b) => a - b));
        expect(caught.targetOptions.some((o) => o.id === rel2.id)).toBe(true);
        expect(caught.message).toContain('(2)');
      }

      // Предпросмотр возвращает те же открытые задачи и варианты переноса
      const preview = await previewReleaseClose(rel1.id, ownerViewer);
      expect(preview.openCount).toBe(2);
      expect(preview.targetOptions.some((o) => o.id === rel2.id)).toBe(true);

      // Релиз по-прежнему открыт
      const stillOpen = (await pool.query<{ closed_at: Date | null }>('SELECT closed_at FROM boards WHERE id = $1', [rel1.id])).rows[0];
      expect(stillOpen?.closed_at).toBeNull();

      // 2. Закрытие с carryoverBoardId переносит все открытые задачи, обновляет fixedInRelease, пишет ленту и закрывает релиз
      const result = await closeReleaseBoard(rel1.id, ownerViewer.userId, { carryoverBoardId: rel2.id }, ownerViewer);
      expect(result.boardId).toBe(rel1.id);
      expect(result.carriedCards).toBe(2);
      expect(result.closedAt).toBeTruthy();

      // Проверяем record_locations: обе открытые задачи теперь на rel2 и сняты с rel1; закрытая осталась на rel1
      const locs = (await pool.query<{ record_id: string; board_id: string; is_primary: boolean }>(
        `SELECT record_id, board_id, is_primary FROM record_locations WHERE record_id = ANY($1::bigint[])`,
        [[openTask1, openTask2, doneTask]],
      )).rows;
      expect(locs.some((l) => Number(l.record_id) === openTask1 && Number(l.board_id) === rel2.id)).toBe(true);
      expect(locs.some((l) => Number(l.record_id) === openTask1 && Number(l.board_id) === rel1.id)).toBe(false);
      expect(locs.some((l) => Number(l.record_id) === openTask2 && Number(l.board_id) === rel2.id)).toBe(true);
      expect(locs.some((l) => Number(l.record_id) === doneTask && Number(l.board_id) === rel1.id)).toBe(true);

      // fixedInRelease обновилось у openTask1, не тронуто у openTask2 и осталось прежним у doneTask
      expect((await getRecord(openTask1, ownerViewer))?.data?.fixedInRelease).toBe(rel2Name);
      expect((await getRecord(openTask2, ownerViewer))?.data?.fixedInRelease).toBeUndefined();
      expect((await getRecord(doneTask, ownerViewer))?.data?.fixedInRelease).toBe(rel1Name);

      // В ленте обеих перенесённых задач есть системная запись о переносе
      const actions = (await pool.query<{ record_id: string; text: string; payload: { kind?: string } }>(
        `SELECT record_id, text, payload FROM record_actions
          WHERE record_id = ANY($1::bigint[]) AND payload->>'kind' = 'release_carryover'`,
        [[openTask1, openTask2]],
      )).rows;
      expect(actions).toHaveLength(2);
      expect(actions[0]!.text).toContain(rel1Name);
      expect(actions[0]!.text).toContain(rel2Name);
    });
  }, SLOW.timeout);

  it('автоматически ставит задачу на доску релиза при создании и обновлении fixedInRelease (не ломая primary)', async () => {
    await runWithAccount(1, async () => {
      const stdBoard = await makeBoard(`Бэклог ${tag}`, 'standard');
      const relName = `Релиз 2.0 ${tag}`;
      const relBoard = await makeBoard(relName, 'milestones');
      const foreignRel = await makeBoard(`Чужой релиз ${tag}`, 'milestones', otherProjectId);

      // 1. Задача уже имеет primary-доску stdBoard; при updateRecord(fixedInRelease) встаёт на relBoard как is_primary=false
      const t1 = await makeTask(`Задача с бэклога ${tag}`);
      await moveRecord(t1, stdBoard.columns[0]!.id, ownerViewer.userId, 1, undefined, ownerViewer);

      await updateRecord(t1, { data: { fixedInRelease: relName } }, ownerViewer.userId);
      const t1Locs = (await pool.query<{ board_id: string; is_primary: boolean }>(
        `SELECT board_id, is_primary FROM record_locations WHERE record_id = $1 ORDER BY board_id`,
        [t1],
      )).rows;
      expect(t1Locs.find((l) => Number(l.board_id) === stdBoard.id)?.is_primary).toBe(true);
      expect(t1Locs.find((l) => Number(l.board_id) === relBoard.id)?.is_primary).toBe(false);

      // Повторное обновление — идемпотентно (без дублей и ошибок)
      const secondSync = await syncTaskToReleaseBoard(t1, relName, ownerViewer.userId);
      expect(secondSync.placed).toBe(false);
      expect(secondSync.boardId).toBe(relBoard.id);

      // 2. Задача без досок, созданная сразу с fixedInRelease (без учёта регистра) → встаёт на relBoard как is_primary=true
      const t2 = await makeTask(`Сразу в релиз ${tag}`, { fixedInRelease: relName.toUpperCase() });
      const t2Locs = (await pool.query<{ board_id: string; is_primary: boolean }>(
        `SELECT board_id, is_primary FROM record_locations WHERE record_id = $1`,
        [t2],
      )).rows;
      expect(t2Locs).toHaveLength(1);
      expect(Number(t2Locs[0]!.board_id)).toBe(relBoard.id);
      expect(t2Locs[0]!.is_primary).toBe(true);

      // 3. updateRecordWithoutResult тоже синхронизирует по числовому id доски релиза, но НЕ трогает чужой проект
      const t3 = await makeTask(`Числовой релиз ${tag}`);
      await updateRecordWithoutResult(t3, { data: { release: String(relBoard.id) } }, ownerViewer.userId);
      const t3Locs = (await pool.query<{ board_id: string }>(
        `SELECT board_id FROM record_locations WHERE record_id = $1`,
        [t3],
      )).rows;
      expect(t3Locs.map((l) => Number(l.board_id))).toEqual([relBoard.id]);

      const crossProject = await syncTaskToReleaseBoard(t3, foreignRel.name, ownerViewer.userId);
      expect(crossProject.placed).toBe(false);
    });
  }, SLOW.timeout);
});
