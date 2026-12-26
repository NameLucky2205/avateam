import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { createAgent, deleteAgent, runAgent } from '../src/ai/agents.js';
import type { Viewer } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Права на запись при запуске ИИ-агента.
 *
 * Регресс: запуск агента открыт всем ролям, а контекст записи собирался голым
 * `SELECT title FROM records WHERE id=$1` — без единой проверки доступа. Любой
 * сотрудник, подставив чужой recordId, получал тему записи и последнее
 * сообщение клиента прямо в тексте ответа, минуя права на саму запись.
 *
 * Мок-провайдер цитирует запрос, поэтому утечка видна в ответе.
 */
const MARK = `AIACC-${Date.now()}`;
const SECRET_TITLE = `${MARK}-секретная-тема`;
const SECRET_MESSAGE = `${MARK}-текст-клиента-который-нельзя-показывать`;

let agentId: number;
let recordId: number;
let owner: Viewer;
let outsider: Viewer;
let outsiderId: number;

beforeAll(async () => {
  const ownerId = await testActorId();
  owner = { userId: ownerId, role: 'owner', isStaff: true };

  const acc = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
  // Сотрудник без единой связи с записью: не автор, не исполнитель, не в команде.
  outsiderId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, 'Посторонний', 'Сотрудник', 'member', 'staff', 'active', 'x') RETURNING id`,
    [acc, `${MARK}-outsider`.toLowerCase()]
  )).rows[0].id;
  outsider = { userId: Number(outsiderId), role: 'member', isStaff: true };

  recordId = (await createTestTask(SECRET_TITLE) as { id: number }).id;
  // Запись в личной команде постановщика: посторонний в неё не входит.
  await pool.query(
    `INSERT INTO record_actions (record_id, type, direction, channel, text, is_hidden)
     VALUES ($1, 'email', 'in', 'email', $2, false)`,
    [recordId, SECRET_MESSAGE]
  );

  agentId = (await createAgent({
    name: `${MARK}-агент`,
    systemPrompt: 'Ты помощник.',
    sources: [],
  })).id;
});

afterAll(async () => {
  await deleteAgent(agentId).catch(() => undefined);
  await pool.query('DELETE FROM record_actions WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
  await pool.query('DELETE FROM users WHERE id = $1', [outsiderId]);
});

describe('контекст записи в запуске агента', () => {
  it('постороннему сотруднику не достаётся ни тема, ни сообщение клиента', async () => {
    const res = await runAgent(agentId, {
      prompt: 'Подготовь ответ',
      recordId,
      viewer: outsider,
    });

    expect(res.text).not.toContain(SECRET_TITLE);
    expect(res.text).not.toContain(SECRET_MESSAGE);
  });

  it('тому, кто запись видит, контекст по-прежнему подмешивается', async () => {
    const res = await runAgent(agentId, {
      prompt: 'Подготовь ответ',
      recordId,
      viewer: owner,
    });

    expect(res.text).toContain(SECRET_TITLE);
  });

  it('несуществующая запись не ломает запуск', async () => {
    const res = await runAgent(agentId, {
      prompt: 'Подготовь ответ',
      recordId: 2_000_000_000,
      viewer: owner,
    });
    expect(res.text.length).toBeGreaterThan(0);
  });
});
