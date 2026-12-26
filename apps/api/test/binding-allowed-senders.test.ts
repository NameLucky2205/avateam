import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { resolveBinding } from '../src/email/bindings.js';
import { createTestTask } from './task-fixture.js';

/**
 * Белый список отправителей email-привязки.
 *
 * Регресс: config привязки хранил allowedSenders и описывал его как «белый
 * список отправителей», но НИКТО его не читал — resolveBinding даже не получал
 * адрес отправителя. Настройка была, работы за ней не стояло: письмо от кого
 * угодно попадало в ленту привязанной записи.
 *
 * Заодно проверяем createCommentsFromBody — второй флаг из того же config,
 * который тоже никто не применял.
 */
const MARK = `BIND-${Date.now()}`;
const ADDRESS = `${MARK}-inbox@example.com`.toLowerCase();

let recordId: number;

async function bind(address: string, config: Record<string, unknown>): Promise<void> {
  const acc = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
  await pool.query(
    `INSERT INTO email_bindings (account_id, target_type, target_id, address, config, is_active)
     VALUES ($1, 'record', $2, $3, $4::jsonb, TRUE)`,
    [acc, recordId, address, JSON.stringify(config)]
  );
}

beforeAll(async () => {
  recordId = (await createTestTask(`${MARK}-запись`) as { id: number }).id;
});

afterAll(async () => {
  await pool.query(`DELETE FROM email_bindings WHERE address LIKE $1 || '%'`, [MARK.toLowerCase()]);
  await pool.query('DELETE FROM record_actions WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
});

describe('белый список отправителей привязки', () => {
  it('пустой список принимает от всех', async () => {
    const addr = `${MARK}-all@example.com`.toLowerCase();
    await bind(addr, {});
    expect(await resolveBinding(addr, 'кто-угодно@example.com')).toMatchObject({ recordId });
  });

  it('свой отправитель проходит, посторонний — нет', async () => {
    await bind(ADDRESS, { allowedSenders: ['svoi@example.com'] });

    expect(await resolveBinding(ADDRESS, 'svoi@example.com')).toMatchObject({ recordId });
    expect(await resolveBinding(ADDRESS, 'chuzhoi@example.com')).toBeNull();
  });

  it('регистр и пробелы отправителя не обходят список', async () => {
    expect(await resolveBinding(ADDRESS, '  SVOI@Example.COM ')).toMatchObject({ recordId });
  });

  it('письмо без отправителя при непустом списке не проходит', async () => {
    // «Неизвестно кто» — это не «свой»: иначе список обходится пустым полем From.
    expect(await resolveBinding(ADDRESS)).toBeNull();
    expect(await resolveBinding(ADDRESS, '')).toBeNull();
  });

  it('флаг «комментарием» доезжает до приёма', async () => {
    const addr = `${MARK}-comment@example.com`.toLowerCase();
    await bind(addr, { createCommentsFromBody: true });
    expect(await resolveBinding(addr, 'kto@example.com')).toMatchObject({ asComment: true });

    const plain = await resolveBinding(`${MARK}-all@example.com`.toLowerCase(), 'kto@example.com');
    expect(plain?.asComment).toBe(false);
  });
});
