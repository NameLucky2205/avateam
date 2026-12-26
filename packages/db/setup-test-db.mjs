// Создаёт изолированную тестовую БД `avateam_test` как копию `avateam` (schema+seed+
// grants+RLS). Тесты пишут в НЕЁ, а не в живую БД с реальными данными (аудит: раньше
// интеграционные тесты писали в аккаунт 1 с 51k Planfix-записей — риск порчи данных).
//
// Способ — CREATE DATABASE ... TEMPLATE: мгновенная копия без реплея миграций (нет
// конфликта CREATE ROLE). db-level GUC app.current_account шаблон НЕ копирует —
// проставляем его заново (иначе RLS у avateam_app fail-closed → 0 строк).
//
// Запуск: node packages/db/setup-test-db.mjs   (в CI — когда к avateam нет коннектов;
// локально — терминирует чужие коннекты к шаблону, dev-серверы переподключатся сами).
import pg from 'pg';
import { loadRootEnv } from './load-env.mjs';

loadRootEnv();

function deriveAdminUrl() {
  if (process.env.ADMIN_DATABASE_URL) return process.env.ADMIN_DATABASE_URL;
  if (process.env.DATABASE_URL) {
    try {
      const u = new URL(process.env.DATABASE_URL);
      u.pathname = '/postgres';
      return u.toString();
    } catch {
      // fall through to default
    }
  }
  return 'postgres://avateam:avateam@localhost:5544/postgres';
}

const ADMIN_URL = deriveAdminUrl();
const SRC = process.env.TEST_DB_TEMPLATE || 'avateam';
const TEST = process.env.TEST_DB_NAME || 'avateam_test';

const client = new pg.Client({ connectionString: ADMIN_URL });
await client.connect();
try {
  // Терминируем чужие коннекты к шаблону — иначе CREATE ... TEMPLATE не залочит его.
  await client.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`,
    [SRC]
  );
  await client.query(`DROP DATABASE IF EXISTS ${TEST}`);
  await client.query(`CREATE DATABASE ${TEST} TEMPLATE ${SRC}`);
  // db-level контекст аккаунта (как в 0036 для avateam) — иначе RLS fail-closed.
  await client.query(`ALTER DATABASE ${TEST} SET app.current_account = '1'`);
  console.log(`✓ тестовая БД ${TEST} создана из шаблона ${SRC}`);
} catch (e) {
  console.error('Ошибка создания тестовой БД:', e.message);
  process.exit(1);
} finally {
  await client.end();
}
