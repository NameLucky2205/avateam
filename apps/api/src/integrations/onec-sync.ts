import { runWithAccount } from '../db.js';
import { log } from '../logger.js';
import { trackOnecAttempt } from '../document-workflows/onec-status.js';
import { getOnecConnectionStatus, importOnecDocuments, type OnecImportResult } from './onec-documents.js';

const lg = log('onec-sync');

/** Фоновый и ручной запуск: аккаунт берётся только из ONEC_ACCOUNT_ID. */
export async function syncOnecDocuments(env: Record<string, string | undefined> = process.env): Promise<OnecImportResult | null> {
  const accountId = Number(env.ONEC_ACCOUNT_ID);
  if (!Number.isSafeInteger(accountId) || accountId <= 0 || !getOnecConnectionStatus(accountId, env).configured) {
    return null;
  }
  const result = await runWithAccount(accountId, () => trackOnecAttempt(accountId, () => importOnecDocuments(accountId)));
  lg.info({ contracts: result.contracts, invoices: result.invoices, payments: result.payments, banksFilled: result.banksFilled, linked: result.linked, unmapped: result.unmapped }, '1c sync done');
  return result;
}
