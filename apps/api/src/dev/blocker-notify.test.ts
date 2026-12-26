// Тесты уведомления «блокер закрыт» и обогащения карточек доски связями
// (GitLab #335): модульные + интеграционные на реальной PostgreSQL.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { pool, runWithAccount } from '../db.js';
import { addLink } from '../links.js';
import { createRecord, setStatus, type Viewer } from '../records.js';
import { boardCards, createBoard, moveRecord } from './boards.js';
import {
  formatBlockerClosedMessage,
  notifyBlockedRecordsOnBlockerClosed,
} from './blocker-notify.js';

const SLOW = { timeout: 60_000 };

describe('GitLab #335: форматирование и отказоустойчивость blocker-notify', () => {
  it('форматирует сообщение при полном разблокировании и при оставшихся блокерах', () => {
    expect(
      formatBlockerClosedMessage({ id: 61234, title: 'Починить API' }, { id: 61235, title: 'Собрать экран' }, 0),
    ).toBe('Блокер AVA-61234 «Починить API» закрыт. У задачи «Собрать экран» больше нет видимых блокеров.');

    expect(
      formatBlockerClosedMessage({ id: 61234, title: 'Починить API' }, { id: 61235, title: 'Собрать экран' }, 2),
    ).toBe('Блокер AVA-61234 «Починить API» закрыт для «Собрать экран» (осталось блокеров: 2)');
  });

  it('перехватывает ошибку БД и не роняет смену статуса', async () => {
    const fakeClient = {
      query: vi.fn().mockRejectedValue(new Error('db down')),
    } as unknown as pg.PoolClient;

    const count = await notifyBlockedRecordsOnBlockerClosed(
      fakeClient,
      1,
      { id: 100, title: 'Блокер' },
      7,
    );
    expect(count).toBe(0);
  });
});

describe('GitLab #335: интеграция на реальной PostgreSQL (boardCards + уведомление при закрытии блокера)', () => {
  const tag = `blocker-335-${Date.now()}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  let ownerViewer: Viewer;
  let assigneeA: number;
  let assigneeB: number;
  let projectId: number;
  let boardId: number;
  let backlogColId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      const mkUser = async (suffix: string, name: string): Promise<number> => {
        const res = await pool.query<{ id: number }>(
          `INSERT INTO users (account_id, login, name, role, status)
           VALUES (1, $1, $2, 'member', 'active')
           RETURNING id`,
          [`${tag}-${suffix}`, name],
        );
        const id = Number(res.rows[0]!.id);
        createdUserIds.push(id);
        return id;
      };
      assigneeA = await mkUser('assignee-a', 'Исполнитель А');
      assigneeB = await mkUser('assignee-b', 'Исполнитель Б');

      const project = await createRecord(
        { objectTypeKey: 'project', title: `Проект ${tag}`, data: {}, assigneeIds: [assigneeA, assigneeB] },
        ownerViewer.userId,
      );
      projectId = Number(project.id);
      createdRecordIds.push(projectId);

      const board = await createBoard(
        { name: `Доска ${tag}`, projectId },
        ownerViewer.userId,
        ownerViewer,
      );
      boardId = Number(board.id);
      createdBoardIds.push(boardId);
      backlogColId = Number(board.columns[0]!.id);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM notifications WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [createdUserIds]);
        await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM users WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdUserIds]);
      }
    });
  }, SLOW.timeout);

  async function makeTask(title: string, assigneeIds: number[]): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task',
        title,
        statusKey: 'new',
        projectId,
        dueAt: '2026-12-30T10:00:00.000Z',
        data: { _dev: true },
        assigneeIds,
      },
      ownerViewer.userId,
    );
    const id = Number(rec.id);
    createdRecordIds.push(id);
    await moveRecord(id, backlogColId, ownerViewer.userId, id, undefined, ownerViewer);
    return id;
  }

  it('boardCards возвращает blockedByKeys и blockingCount, а закрытие блокеров уведомляет исполнителя зависимой задачи', async () => {
    await runWithAccount(1, async () => {
      const blocker1 = await makeTask(`Блокер 1 ${tag}`, [ownerViewer.userId]);
      const blocker2 = await makeTask(`Блокер 2 ${tag}`, [assigneeB]);
      const dependent = await makeTask(`Зависимая ${tag}`, [assigneeA, assigneeB]);

      // blocker1 blocks dependent; dependent depends on blocker2
      await addLink(blocker1, dependent, 'blocks', ownerViewer);
      await addLink(dependent, blocker2, 'depends', ownerViewer);

      const cardsBefore = await boardCards(boardId, ownerViewer);
      const depCard = cardsBefore.find((c) => c.id === dependent)!;
      const b1Card = cardsBefore.find((c) => c.id === blocker1)!;
      const b2Card = cardsBefore.find((c) => c.id === blocker2)!;

      expect(depCard.blockedByCount).toBe(2);
      expect(depCard.blockedByKeys).toEqual([`AVA-${blocker1}`, `AVA-${blocker2}`]);
      expect(depCard.blockingCount).toBe(0);
      expect(b1Card.blockingCount).toBe(1);
      expect(b2Card.blockingCount).toBe(1);

      // Закрываем первый блокер от имени ownerViewer → у assigneeA и assigneeB уведомление с remaining = 1.
      await setStatus(blocker1, 'done', ownerViewer.userId, { role: 'owner' });

      const notifAfterFirst = (await pool.query<{ userId: number; type: string; text: string }>(
        `SELECT user_id AS "userId", type, text
           FROM notifications
          WHERE account_id = 1 AND record_id = $1 AND type = 'blocker_resolved'
          ORDER BY id`,
        [dependent],
      )).rows;
      expect(notifAfterFirst).toHaveLength(2);
      expect(notifAfterFirst.map((n) => Number(n.userId)).sort((a, b) => a - b)).toEqual(
        [assigneeA, assigneeB].sort((a, b) => a - b),
      );
      expect(notifAfterFirst[0]!.text).toContain(`Блокер AVA-${blocker1}`);
      expect(notifAfterFirst[0]!.text).toContain('осталось блокеров: 1');

      // Закрываем второй блокер от имени assigneeB → assigneeB не получает уведомление (он actor),
      // а assigneeA больше не видит открытых блокеров.
      await setStatus(blocker2, 'done', assigneeB, { role: 'member' });

      const notifAfterSecond = (await pool.query<{ userId: number; text: string }>(
        `SELECT user_id AS "userId", text
           FROM notifications
          WHERE account_id = 1 AND record_id = $1 AND type = 'blocker_resolved'
          ORDER BY id`,
        [dependent],
      )).rows;
      expect(notifAfterSecond).toHaveLength(3);
      const last = notifAfterSecond[2]!;
      expect(Number(last.userId)).toBe(assigneeA);
      expect(last.text).toContain(`Блокер AVA-${blocker2}`);
      expect(last.text).toContain('больше нет видимых блокеров.');

      // После закрытия обоих блокеров карточка больше не заблокирована.
      const cardsAfter = await boardCards(boardId, ownerViewer);
      const depCardAfter = cardsAfter.find((c) => c.id === dependent)!;
      expect(depCardAfter.blockedByCount).toBe(0);
      expect(depCardAfter.blockedByKeys).toBeUndefined();
    });
  }, SLOW.timeout);
});
