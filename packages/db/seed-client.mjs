// Завести учётную запись клиента — внешнего пользователя с личным кабинетом.
//
//   node seed-client.mjs                              → client / client
//   node seed-client.mjs ivanov secret123 "Иван Иванов"
//
// Клиент отличается от сотрудника типом учётной записи (users.kind='client'),
// а не ролью: роль — это объём прав ВНУТРИ компании, и клиенту доступна только
// самая ограниченная из них (member). Признак users.is_staff выводится из kind
// автоматически, задать его отдельно нельзя (миграция 0067).
//
// Что это даёт сразу, без дополнительной настройки: внутренние комментарии
// (отметка «Внутренний») такому пользователю не показываются нигде — ни в ленте
// записи, ни в закреплённых, ни при догрузке ранних действий, ни в хронике
// аккаунта, ни в сквозном поиске.
import { withClient } from './lib.mjs';
import { hashPassword } from './password.mjs';

const login = process.argv[2] || 'client';
const password = process.argv[3] || 'client';
const fullName = process.argv[4] || 'Клиент Внешний';

const [name, ...rest] = fullName.trim().split(/\s+/);
const surname = rest.join(' ');

await withClient(async (c) => {
  const acc = (await c.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0];
  if (!acc) {
    console.error('seed-client: аккаунт не найден — сначала выполните pnpm db:seed');
    process.exit(1);
  }

  const hash = await hashPassword(password);

  // Идемпотентно: повторный запуск не плодит учётки, а обновляет существующую.
  // Роль явно возвращаем в member — иначе прежде выданные права сотрудника
  // пережили бы превращение в клиента (и CHECK бы это не пропустил).
  const r = await c.query(
    `INSERT INTO users (account_id, login, name, surname, password_hash, type, status, role, kind)
     VALUES ($1, $2, $3, $4, $5, 'user', 'active', 'member', 'client')
     ON CONFLICT (account_id, login) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name, surname = EXCLUDED.surname,
           role = 'member', kind = 'client', status = 'active'
     RETURNING id, is_staff AS "isStaff"`,
    [acc.id, login, name || 'Клиент', surname, hash]
  );

  const row = r.rows[0];
  console.log(
    `seed-client: клиент '${login}' готов (id=${row.id}, kind=client, is_staff=${row.isStaff}).\n` +
    '  Внутренние комментарии ему не видны. Вход: ' + login + ' / ' + password
  );
});
