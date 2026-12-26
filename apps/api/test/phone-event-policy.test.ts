import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';

// 0037 grants UPDATE/DELETE on future tables by default. Inspect the resulting
// catalog after migrations so a SELECT/INSERT grant alone cannot pass this test.
const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgres://avateam:avateam@localhost:5544/avateam_test',
  connectionTimeoutMillis: 10000,
});
const SLOW = { timeout: 60000 };

afterAll(async () => { await db.end(); });

describe('phone event ledger security (0274)', () => {
  it('grants the app role only SELECT and INSERT', async () => {
    const { rows } = await db.query<{ privilege: string; allowed: boolean }>(
      `SELECT privilege, has_table_privilege('avateam_app', 'public.phone_call_events', privilege) AS allowed
       FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS privileges(privilege)`,
    );
    expect(Object.fromEntries(rows.map((row) => [row.privilege, row.allowed]))).toEqual({
      SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false,
    });
  }, SLOW.timeout);

  it('enables and forces row-level security', async () => {
    const { rows } = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relrowsecurity, relforcerowsecurity
       FROM pg_class WHERE oid='public.phone_call_events'::regclass`,
    );
    expect(rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
  }, SLOW.timeout);

  it('isolates reads and inserts by the current account without another permissive policy', async () => {
    const { rows } = await db.query<{ policyname: string; cmd: string; qual: string; with_check: string }>(
      `SELECT policyname, cmd, qual, with_check FROM pg_policies
       WHERE schemaname='public' AND tablename='phone_call_events'`,
    );
    expect(rows).toHaveLength(1);
    const policy = rows[0]!;
    expect(policy.policyname).toBe('phone_call_events_isolation');
    expect(policy.cmd).toBe('ALL');
    const accountPredicate = "account_id=current_setting'app.current_account'::text,true::bigint";
    // pg_get_expr adds parentheses; removing only formatting keeps a TRUE/OR
    // bypass or a missing account comparison visible in the assertion.
    expect(policy.qual?.replace(/[\s()]/g, '')).toBe(accountPredicate);
    expect(policy.with_check?.replace(/[\s()]/g, '')).toBe(accountPredicate);
  }, SLOW.timeout);
});
