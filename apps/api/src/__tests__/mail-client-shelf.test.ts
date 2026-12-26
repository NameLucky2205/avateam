import { describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { CLIENT_SENDER_SQL, flagConds, parseMailFilter, threadHavingSql } from '../email/mail-query-filter.js';

const SLOW = { timeout: 60_000 };

describe('полка «Клиенты»', () => {
  it('принимает только известное имя полки и не превращает его в сохранённую категорию', () => {
    expect(parseMailFilter({ category: 'clients' }).category).toBe('clients');
    expect(parseMailFilter({ category: 'anything' }).category).toBeNull();
    const params: unknown[] = [];
    const sql = flagConds(params, parseMailFilter({ category: 'clients' })).join(' AND ');
    expect(params).toEqual([]);
    expect(sql).toBe(CLIENT_SENDER_SQL);
    expect(flagConds([], parseMailFilter({ category: 'personal' })).join(' AND '))
      .toContain('AND NOT');
    expect(threadHavingSql([], parseMailFilter({ category: 'personal' })))
      .toContain('NOT bool_or(');
  });

  it('узнаёт любой контакт по точному адресу внутри аккаунта, включая исходящие', async () => {
    // CTE подменяют таблицы только внутри этого SELECT: тест не пишет в базу и
    // проверяет настоящее PostgreSQL-выражение, используемое списком и счётчиком.
    const rows = (await pool.query(`
      WITH object_types(id, account_id, key) AS (
        VALUES (1, 1, 'contact'), (2, 2, 'contact'), (3, 1, 'deal')
      ), records(id, account_id, object_type_id, data, deleted_at) AS (
        VALUES
          (1, 1, 1, '{"email":" Client@Example.org ","group":"Клиент"}'::jsonb, NULL::timestamptz),
          (2, 1, 1, '{"email":"partner@example.org","group":"Партнёр"}'::jsonb, NULL::timestamptz),
          (3, 1, 1, '{"email":"deleted@example.org","group":"Клиент"}'::jsonb, now()),
          (4, 2, 2, '{"email":"external@example.org","group":"Клиент"}'::jsonb, NULL::timestamptz),
          (5, 1, 3, '{"email":"deal@example.org","group":"Клиент"}'::jsonb, NULL::timestamptz),
          (6, 1, 1, '{"email":"ungrouped@example.org"}'::jsonb, NULL::timestamptz),
          (7, 1, 1, '{"email":"main@example.org","emails":"first@example.org;\\n Second@Example.org "}'::jsonb, NULL::timestamptz)
      ), mail_contact_addresses(account_id, record_id, email) AS (
        -- Так таблицу заполняет триггер 0150: адреса контактов и контрагентов.
        SELECT r.account_id, r.id, e FROM records r
          JOIN object_types ot ON ot.id = r.object_type_id AND ot.account_id = r.account_id
                              AND ot.key IN ('contact', 'counterparty')
          CROSS JOIN LATERAL unnest(mail_contact_emails(r.data)) AS e
      ), email_base(id, account_id, direction, from_email, category, category_manual) AS (
        VALUES
          (1, 1, 'in', 'client@example.org', 'newsletter', false),
          (2, 1, 'in', 'other@example.org', 'personal', false),
          (3, 1, 'in', 'partner@example.org', 'personal', false),
          (4, 1, 'in', 'deleted@example.org', 'personal', false),
          (5, 1, 'in', 'deal@example.org', 'personal', false),
          (6, 2, 'in', 'external@example.org', 'service', false),
          (7, 1, 'out', 'client@example.org', 'personal', false),
          (8, 2, 'in', 'client@example.org', 'personal', false),
          (9, 1, 'in', 'ungrouped@example.org', 'newsletter', false),
          (10, 1, 'in', 'client@example.org', 'personal', true),
          (11, 1, 'in', 'second@example.org', 'personal', false),
          (12, 1, 'out', 'own@example.org', 'personal', false),
          (13, 1, 'out', 'own@example.org', 'personal', true)
      ), email_messages AS (
        SELECT b.*, CASE WHEN id IN (12,13) THEN '[{"email":"second@example.org"}]'::jsonb ELSE '[]'::jsonb END AS to_addrs,
               '[]'::jsonb AS cc_addrs, '[]'::jsonb AS bcc_addrs FROM email_base b
      )
      SELECT m.id, ${CLIENT_SENDER_SQL} AS "isClient",
             CASE WHEN ${CLIENT_SENDER_SQL} THEN 'clients' ELSE m.category END AS shelf
        FROM email_messages m ORDER BY m.id
    `)).rows as { id: number; isClient: boolean; shelf: string }[];
    expect(rows.map((r) => r.isClient)).toEqual([
      true, false, true, false, false, true, false, false, true, false, true, true, false,
    ]);
    expect(rows[10]?.shelf).toBe('clients'); // дополнительный адрес карточки (поле «emails»)
    expect(rows[0]?.shelf).toBe('clients'); // прежняя «Рассылки» уступает клиенту
    expect(rows[5]?.shelf).toBe('clients'); // изоляция по аккаунту
    expect(rows[9]?.shelf).toBe('personal'); // явное правило сильнее клиентской полки
    expect(rows[8]?.shelf).toBe('clients'); // импортированный контакт без группы
    expect(rows[2]?.shelf).toBe('clients'); // группа «Партнёр» не мешает переписке
    expect(rows[11]?.shelf).toBe('clients'); // исходящее на дополнительный адрес
  }, SLOW.timeout);

  // Жучок №111: проверка «письмо клиента» идёт по mail_contact_addresses — её
  // держит триггер на records, и под RLS она находит адрес по индексу.
  it('триггер держит адреса карточки в актуальном виде', async () => {
    const mark = `shelf-${Date.now()}`;
    const typeId = (await pool.query(`SELECT id FROM object_types WHERE account_id = 1 AND key = 'contact' LIMIT 1`)).rows[0].id;
    const id = (await pool.query(
      `INSERT INTO records (account_id, object_type_id, title, data)
       VALUES (1, $1, $2, $3::jsonb) RETURNING id`,
      [typeId, mark, JSON.stringify({ email: ` ${mark}@Client.test `, emails: `a-${mark}@x.test; b-${mark}@x.test` })],
    )).rows[0].id as number;
    const addresses = async (): Promise<string[]> => (await pool.query(
      'SELECT email FROM mail_contact_addresses WHERE record_id = $1 ORDER BY email', [id],
    )).rows.map((r: { email: string }) => r.email);
    try {
      expect(await addresses()).toEqual([`${mark}@client.test`, `a-${mark}@x.test`, `b-${mark}@x.test`].sort());

      await pool.query(`UPDATE records SET data = data || '{"emails":""}'::jsonb WHERE id = $1`, [id]);
      expect(await addresses()).toEqual([`${mark}@client.test`]);

      await pool.query(`UPDATE records SET title = title || ' (правка)' WHERE id = $1`, [id]);
      expect(await addresses()).toEqual([`${mark}@client.test`]);
    } finally {
      await pool.query('DELETE FROM records WHERE id = $1', [id]);
    }
    expect(await addresses()).toEqual([]);
  }, SLOW.timeout);
});
