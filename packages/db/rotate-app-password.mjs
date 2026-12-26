// Rotates the PostgreSQL password for the restricted RLS role `avateam_app`
// to APP_DB_PASSWORD when provided. Used by the self-hosting migrate init container
// so production instances never keep the migration default password.
import { withClient } from './lib.mjs';

const password = (process.env.APP_DB_PASSWORD || '').trim();

if (!password) {
  console.log('rotate-app-password: APP_DB_PASSWORD not set -> skip');
  process.exit(0);
}

if (process.env.NODE_ENV === 'production' && password === 'avateam_app') {
  console.error('rotate-app-password: default password "avateam_app" is forbidden in production');
  process.exit(1);
}

await withClient(async (client) => {
  await client.query('BEGIN');
  try {
    // Parameterized transaction-local GUC avoids interpolating the secret into SQL text.
    await client.query("SELECT set_config('avateam.new_app_password', $1, true)", [password]);
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_app') THEN
          EXECUTE format(
            'ALTER ROLE avateam_app WITH PASSWORD %L',
            current_setting('avateam.new_app_password')
          );
        END IF;
      END $$;
    `);
    await client.query('COMMIT');
    console.log('rotate-app-password: avateam_app password updated');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('rotate-app-password failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
});
