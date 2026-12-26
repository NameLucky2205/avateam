import { expect, it } from 'vitest';
import { bypassConnect } from '../src/db.js';

const SLOW = { timeout: 60000 };

it('RLS изолирует дашборды и настройки даже без WHERE account_id', SLOW, async () => {
  const c = await bypassConnect();
  try {
    await c.query('BEGIN');
    const coreProtectedTables = [
      'account_settings', 'bug_reports', 'dashboards',
      'dev_wiki_admin_only_0213', 'dev_wiki_empty_0208',
      'email_imap_accounts', 'report_metrics', 'report_subscriptions',
      'signup_requests', 'dev_wiki_key_pages_0231', 'dev_wiki_secret_pages_0254',
      'fin_accounts', 'fin_categories', 'fin_operations', 'fin_sync_state',
    ];
    const optionalBackfillTables = [
      'agent_api_keys_0207', 'agent_block_0207', 'boards_archived_0209', 'dev_empty_project_0215',
    ];
    const allCandidateTables = [...coreProtectedTables, ...optionalBackfillTables];
    const existing = (await c.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[])",
      [allCandidateTables]
    )).rows.map((r) => r.relname).sort();
    for (const tbl of coreProtectedTables) {
      expect(existing).toContain(tbl);
    }
    const enabled = (await c.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relrowsecurity",
      [existing]
    )).rows.map((r) => r.relname).sort();
    expect(enabled).toEqual(existing);
    const accounts = (await c.query(
      "INSERT INTO accounts(name) VALUES ('RLS audit A'), ('RLS audit B') RETURNING id"
    )).rows.map((r) => Number(r.id));
    const [a, b] = accounts;
    for (const acc of accounts) {
      await c.query("INSERT INTO dashboards(account_id,name) VALUES ($1,'RLS audit')", [acc]);
      await c.query("INSERT INTO account_settings(account_id,key,value) VALUES ($1,'audit.rls','{}')", [acc]);
    }
    // account_id операции — внешний счёт ПланФакта, он не равен tenant.
    const operationId = -Date.now();
    await c.query(
      "INSERT INTO fin_operations(planfact_id,op_type,op_date,account_id) VALUES ($1,'Income',CURRENT_DATE,987654321)",
      [operationId]
    );
    await c.query('SET LOCAL ROLE avateam_app');
    await c.query("SELECT set_config('app.current_account',$1,true)", [String(a)]);
    await c.query("SELECT set_config('app.finance_owner_account',$1,true)", [String(a)]);
    expect((await c.query('SELECT planfact_id FROM fin_operations WHERE planfact_id=$1', [operationId])).rows)
      .toEqual([{ planfact_id: operationId }]);
    await c.query("SELECT set_config('app.current_account',$1,true)", [String(b)]);
    expect((await c.query('SELECT planfact_id FROM fin_operations WHERE planfact_id=$1', [operationId])).rows)
      .toEqual([]);
    await c.query("SELECT set_config('app.current_account',$1,true)", [String(a)]);
    expect((await c.query("SELECT account_id FROM dashboards WHERE name='RLS audit'")).rows)
      .toEqual([{ account_id: a }]);
    expect((await c.query("SELECT account_id FROM account_settings WHERE key='audit.rls'")).rows)
      .toEqual([{ account_id: a }]);
    await c.query('SAVEPOINT deny_other_account');
    await expect(c.query("INSERT INTO dashboards(account_id,name) VALUES ($1,'forbidden')", [b]))
      .rejects.toMatchObject({ code: '42501' });
    await c.query('ROLLBACK TO SAVEPOINT deny_other_account');
    await c.query("SELECT set_config('app.current_account','',true)");
    expect((await c.query("SELECT id FROM dashboards WHERE name='RLS audit'")).rows).toEqual([]);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});
