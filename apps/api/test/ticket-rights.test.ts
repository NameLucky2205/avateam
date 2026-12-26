import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { assertMayHandleTicket } from '../src/helpdesk/rights.js';
import { createTestTask } from './task-fixture.js';

/**
 * Обращение ведут все исполнители и owner/admin (#91). Присутствие в списке
 * участников или наблюдателей не считается назначением.
 */
const SLOW = { timeout: 60000 };
const ACC = 1;
const RUN = Date.now();
const MARK = `it-ticket-rights-${RUN}`;

const users = { holder: 0, second: 0, other: 0, observer: 0 };
const names = { holder: 'Анна', second: 'Борис', other: 'Вера', observer: 'Глеб' };
let ticketId = 0;
let taskId = 0;

async function makeUser(key: keyof typeof users): Promise<void> {
  users[key] = Number((await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, $3, 'Оператор', 'member', 'staff', 'active', 'x') RETURNING id`,
    [ACC, `${MARK}-${key}`, names[key]]
  )).rows[0]!.id);
}

beforeAll(async () => {
  await makeUser('holder');
  await makeUser('second');
  await makeUser('other');
  await makeUser('observer');
  ticketId = Number((await pool.query<{ id: number }>(
    `INSERT INTO records (account_id, object_type_id, title, data, team_id)
     SELECT $1, ot.id, $2, '{}'::jsonb, (SELECT id FROM teams WHERE account_id = $1 AND is_default LIMIT 1)
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'ticket' RETURNING id`,
    [ACC, MARK]
  )).rows[0]!.id);
  taskId = Number(((await createTestTask(`${MARK} задача`)) as { id: number }).id);
}, 60000);

beforeEach(async () => {
  await pool.query('DELETE FROM record_assignees WHERE record_id = $1', [ticketId]);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[ticketId, taskId]]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [Object.values(users)]);
}, 60000);

describe('Кто ведёт обращение (живая база)', () => {
  it('без исполнителя — вести может любой сотрудник', SLOW, async () => {
    await expect(assertMayHandleTicket(ticketId, { userId: users.other, role: 'member' })).resolves.toBeUndefined();
  });

  it('с исполнителем — он и owner/admin; другому отказ с именем исполнителя', SLOW, async () => {
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')`,
      [ticketId, users.holder]);
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'participant')`,
      [ticketId, users.other]);

    await expect(assertMayHandleTicket(ticketId, { userId: users.holder, role: 'member' })).resolves.toBeUndefined();
    await expect(assertMayHandleTicket(ticketId, { userId: users.other, role: 'admin' })).resolves.toBeUndefined();
    await expect(assertMayHandleTicket(ticketId, { userId: users.other, role: 'member' }))
      .rejects.toMatchObject({ status: 403, message: expect.stringContaining('Обращение ведёт Анна Оператор') });
  });

  it('второй исполнитель вправе вести обращение, участник и наблюдатель получают 403 (#91)', SLOW, async () => {
    await pool.query(
      `INSERT INTO record_assignees (record_id, user_id, role) VALUES
        ($1, $2, 'assignee'), ($1, $3, 'assignee'), ($1, $4, 'participant'), ($1, $5, 'auditor')`,
      [ticketId, users.holder, users.second, users.other, users.observer],
    );
    for (const userId of [users.holder, users.second]) {
      await expect(assertMayHandleTicket(ticketId, { userId, role: 'member' })).resolves.toBeUndefined();
    }
    for (const userId of [users.other, users.observer]) {
      await expect(assertMayHandleTicket(ticketId, { userId, role: 'member' })).rejects.toMatchObject({
        status: 403,
        message: 'Обращение ведёт Анна Оператор, Борис Оператор — попросите передать его вам',
      });
    }
  });

  it('задачи правило не трогает', SLOW, async () => {
    await expect(assertMayHandleTicket(taskId, { userId: users.other, role: 'member' })).resolves.toBeUndefined();
  });
});
