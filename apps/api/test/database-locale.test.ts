import { expect, it } from 'vitest';
import { pool } from '../src/db.js';

it('база распознаёт регистр кириллицы в фильтрах и поиске дублей', async () => {
  const { rows } = await pool.query(`
    SELECT (SELECT datctype FROM pg_database WHERE datname=current_database()) AS ctype,
           lower('ЁЖ') = 'ёж' AS lowercase,
           'Платёж за ИЮНЬ' ILIKE '%платёж за июнь%' AS filter_match,
           lower(trim('  Ёлка  ')) = lower('ёлка') AS duplicate_match`);
  expect(rows[0], 'Проверьте LC_CTYPE базы и сопоставление UTF-8 до загрузки данных')
    .toMatchObject({ lowercase: true, filter_match: true, duplicate_match: true });
});
