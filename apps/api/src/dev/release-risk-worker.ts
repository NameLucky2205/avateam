// Фоновый обход релизов под угрозой срыва срока (GitLab #431).
import { runWithAccount, type Db } from '../db.js';
import { log } from '../logger.js';
import type { Scheduler } from '../runtime/scheduler.js';
import { sweepReleasesAtRiskForAccount } from './dev-notifications.js';

const lg = log('dev-notify');
const RELEASE_RISK_INTERVAL_MS = 6 * 60 * 60_000;

export async function runReleaseRiskSweep(queryFn: Db['query']): Promise<number> {
  const { rows } = await queryFn<{ accountId: number | string }>(
    'SELECT DISTINCT account_id AS "accountId" FROM dev_releases',
  );
  let sent = 0;
  for (const row of rows) {
    const acc = Number(row.accountId);
    try {
      sent += await runWithAccount(acc, () => sweepReleasesAtRiskForAccount(acc));
    } catch (err) {
      lg.error({ err, accountId: acc }, 'release risk sweep failed for account');
    }
  }
  if (sent) lg.info(`${sent} уведомлений о релизах под угрозой разослано`);
  return sent;
}

export function registerReleaseRiskLoop(
  scheduler: Scheduler,
  queryFn: Db['query'],
  startupDelayMs: number,
): void {
  const tick = () => runReleaseRiskSweep(queryFn).catch((err) => lg.error({ err }, 'release risk loop tick failed'));
  scheduler.every(tick, RELEASE_RISK_INTERVAL_MS);
  scheduler.after(tick, startupDelayMs);
}
