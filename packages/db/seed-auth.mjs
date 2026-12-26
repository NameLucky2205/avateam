// Установить пароль пользователю (по умолчанию — admin).
//
//   node seed-auth.mjs                  → admin / <ADMIN_PASSWORD|admin>
//   node seed-auth.mjs bob secret123    → bob / secret123
import { withClient } from './lib.mjs';
import { hashPassword } from './password.mjs';

const login = process.argv[2] || 'admin';
const password = process.argv[3] || process.env.ADMIN_PASSWORD || 'admin';

await withClient(async (c) => {
  const hash = await hashPassword(password);
  const r = await c.query(
    "UPDATE users SET password_hash=$1 WHERE login=$2 AND type='user' RETURNING id",
    [hash, login]
  );
  if (!r.rowCount) {
    console.error(`seed-auth: пользователь '${login}' не найден`);
    process.exit(1);
  }
  console.log(`seed-auth: пароль установлен для '${login}' (id=${r.rows[0].id})`);
});
