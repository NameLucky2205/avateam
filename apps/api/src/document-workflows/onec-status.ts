import { pool } from '../db.js';
import { log } from '../logger.js';
import type { WorkflowOnecAttempts, WorkflowOnecSync } from '@avateam/shared';

const lg = log('onec-sync');
/** Как часто фоновая загрузка ходит в 1С. По нему экран решает, что загрузка опоздала. */
export const ONEC_SYNC_INTERVAL_MINUTES = 60;
/** Ошибку храним коротко: это подпись для человека, а не стек. */
const ERROR_LIMIT = 300;

/** Сводка последней синхронизации с 1С: только счётчики, без реквизитов подключения. */
export async function onecSyncSummary(accountId: number): Promise<WorkflowOnecSync | null> {
  const row = (await pool.query(`SELECT max(synced_at) AS at,
      count(*) FILTER (WHERE kind='contract')::int AS contracts,
      count(*) FILTER (WHERE kind='contract' AND record_id IS NOT NULL)::int AS "linkedContracts",
      count(*) FILTER (WHERE kind='invoice')::int AS invoices,
      count(*) FILTER (WHERE kind='invoice' AND record_id IS NOT NULL)::int AS "linkedInvoices",
      count(*) FILTER (WHERE kind='invoice' AND counterparty_id IS NOT NULL)::int AS "clientInvoices"
    FROM document_workflow_external_documents
    WHERE account_id=$1 AND provider='onec' AND state<>'not_in_latest_sync'`, [accountId])).rows[0];
  if (!row?.at) return null;
  return { at: new Date(row.at).toISOString(), contracts: row.contracts, linkedContracts: row.linkedContracts,
    invoices: row.invoices, linkedInvoices: row.linkedInvoices, clientInvoices: row.clientInvoices };
}

/** Когда пробовали, когда получилось и чем кончилась последняя ошибка. */
export async function onecAttempts(accountId: number): Promise<WorkflowOnecAttempts> {
  const row = (await pool.query(`SELECT last_attempt_at,last_success_at,last_error,last_error_at
    FROM onec_sync_state WHERE account_id=$1`, [accountId])).rows[0];
  const iso = (value: unknown) => value ? new Date(value as string).toISOString() : null;
  return { lastAttemptAt: iso(row?.last_attempt_at), lastSuccessAt: iso(row?.last_success_at),
    lastError: row?.last_error ?? null, lastErrorAt: iso(row?.last_error_at) };
}

/**
 * Каждая попытка загрузки из 1С оставляет след. Раньше неудача жила только в
 * логе, и экран показывал старую дату как будто всё в порядке.
 */
export async function trackOnecAttempt<T>(accountId: number, run: () => Promise<T>): Promise<T> {
  await pool.query(`INSERT INTO onec_sync_state(account_id,last_attempt_at) VALUES($1,now())
    ON CONFLICT(account_id) DO UPDATE SET last_attempt_at=now()`, [accountId]);
  let result: T;
  try {
    result = await run();
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, ERROR_LIMIT);
    // Не удалось записать след — исходная ошибка 1С важнее, её и пробрасываем.
    await pool.query('UPDATE onec_sync_state SET last_error=$2,last_error_at=now() WHERE account_id=$1', [accountId, message])
      .catch(stateError => lg.warn({ err: stateError instanceof Error ? stateError.message : stateError }, '1c sync state not saved'));
    throw error;
  }
  await pool.query('UPDATE onec_sync_state SET last_success_at=now() WHERE account_id=$1', [accountId]);
  return result;
}
