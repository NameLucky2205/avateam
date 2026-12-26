// Идемпотентный бэкфилл команд: на каждый аккаунт — команда по умолчанию,
// все пользователи в неё, все «бескомандные» записи → команда по умолчанию.
// Безопасно запускать многократно (db:reset и для существующей БД).
import { withClient } from './lib.mjs';
import { pickL, resolveSeedLocale } from './seed-locale.mjs';

const seedLocale = resolveSeedLocale();
const DEFAULT_TEAM = process.env.DEFAULT_TEAM_NAME?.trim() || pickL(seedLocale, 'Основная команда', 'Main Team');

await withClient(async (c) => {
  await c.query('BEGIN');
  try {
    // 1) команда по умолчанию на каждый аккаунт
    await c.query(
      `INSERT INTO teams (account_id, name, is_default)
       SELECT a.id, $1, TRUE FROM accounts a
       WHERE NOT EXISTS (SELECT 1 FROM teams t WHERE t.account_id = a.id AND t.is_default)
       ON CONFLICT (account_id, name) DO UPDATE SET is_default = TRUE`,
      [DEFAULT_TEAM]
    );

    // 2) все пользователи-люди → в команду по умолчанию своего аккаунта
    await c.query(
      `INSERT INTO team_members (team_id, user_id)
       SELECT t.id, u.id FROM users u
       JOIN teams t ON t.account_id = u.account_id AND t.is_default
       WHERE u.type = 'user'
       ON CONFLICT DO NOTHING`
    );

    // 3) записи без команды → команда по умолчанию аккаунта
    const upd = await c.query(
      `UPDATE records r
         SET team_id = t.id
        FROM teams t
       WHERE t.account_id = r.account_id AND t.is_default AND r.team_id IS NULL`
    );

    await c.query('COMMIT');
    console.log(`seed-teams: команды по умолчанию готовы, записей привязано: ${upd.rowCount}`);
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('seed-teams failed:', e.message);
    process.exit(1);
  }
});
