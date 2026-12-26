import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { defaultTeamId, createTeam, deleteTeam } from '../src/teams.js';
import { createTestTask } from './task-fixture.js';

/**
 * Инвариант «у аккаунта ровно одна команда по умолчанию» (миграция 0083).
 *
 * Зачем он: записи из каналов и из конвертации письма берут команду
 * подзапросом по is_default, а records.team_id nullable. Без команды по
 * умолчанию входящая заявка получала team_id = NULL и author_id = NULL —
 * и не показывалась никому, кроме owner/admin, без единой ошибки.
 */
const MARK = `TEAM-${Date.now()}`;

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  await pool.query(`DELETE FROM teams WHERE name LIKE $1 || '%'`, [MARK]);
});

describe('команда по умолчанию', () => {
  it('в аккаунте она есть — на неё опирается вся подстановка команды', async () => {
    expect(await defaultTeamId()).not.toBeNull();
  });

  it('вторую команду по умолчанию база не принимает', async () => {
    const acc = await accountId();
    let failed = false;
    try {
      await pool.query(
        `INSERT INTO teams (account_id, name, is_default) VALUES ($1, $2, TRUE)`,
        [acc, `${MARK}-вторая-основная`]
      );
    } catch (e) {
      // teams_one_default_per_account — частичный уникальный индекс
      failed = (e as { code?: string }).code === '23505';
    }
    expect(failed).toBe(true);
  });

  it('вставка «как из канала» получает команду, а не NULL', async () => {
    const acc = await accountId();
    const row = (await pool.query(
      `INSERT INTO records (account_id, object_type_id, author_id, title, data, team_id)
       SELECT $1, (SELECT id FROM object_types WHERE account_id=$1 AND key='task'), NULL,
              $2, '{}'::jsonb,
              (SELECT id FROM teams WHERE account_id=$1 AND is_default LIMIT 1)
       RETURNING team_id`,
      [acc, `${MARK}-из-канала`]
    )).rows[0] as { team_id: number | null };
    expect(row.team_id).not.toBeNull();
  });
});

describe('удаление команды', () => {
  it('записи переезжают в команду по умолчанию, а не обнуляются', async () => {
    const team = await createTeam(`${MARK}-расформируем`);
    const task = (await createTestTask(`${MARK}-запись`)) as { id: number };
    await pool.query('UPDATE records SET team_id=$1 WHERE id=$2', [team.id, task.id]);

    await deleteTeam(team.id);

    const after = (await pool.query(
      'SELECT team_id FROM records WHERE id=$1', [task.id]
    )).rows[0] as { team_id: number | null };
    expect(after.team_id).not.toBeNull();          // регресс: было NULL
    expect(after.team_id).toBe(await defaultTeamId());
  });

  it('команду по умолчанию удалить нельзя', async () => {
    const id = await defaultTeamId();
    let status: number | undefined;
    try {
      await deleteTeam(id!);
    } catch (e) { status = (e as { status?: number }).status; }
    expect(status).toBe(400);
  });
});
