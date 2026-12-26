// Фоновый поллер IMAP: раз в интервал забирает новые письма во всех включённых
// ящиках. Интервал — IMAP_POLL_INTERVAL_MS (по умолчанию 120с). Один прогон вскоре
// после старта. syncAllEnabled не бросает (ошибки пишет в last_error каждого ящика).

import { log } from '../logger.js';
import { syncAllEnabled } from './imap-ingest.js';
import { createScheduler, type Scheduler, type Stoppable } from '../runtime/scheduler.js';

const lg = log('imap');
const POLL_INTERVAL_MS = Number(process.env.IMAP_POLL_INTERVAL_MS || 120_000);
const STARTUP_DELAY_MS = 15_000;

let scheduler: Scheduler | null = null;
let running = false;

async function tick(): Promise<void> {
  if (running) return; // не наслаиваем прогоны: пропускаем, если предыдущий ещё идёт
  running = true;
  try {
    const total = await syncAllEnabled((m) => lg.info(m));
    if (total > 0) lg.info(`забрано новых писем: ${total}`);
  } catch (err) {
    lg.error({ err }, 'imap poll tick failed');
  } finally {
    running = false;
  }
}

export function startImapLoop(): Stoppable {
  if (scheduler && scheduler.state !== 'stopped') return scheduler;
  scheduler = createScheduler((err) => lg.error({ err }, 'imap task failed'));
  scheduler.every(() => tick(), POLL_INTERVAL_MS);
  scheduler.after(() => tick(), STARTUP_DELAY_MS);
  lg.info(`imap poll loop started (interval ${POLL_INTERVAL_MS}ms)`);
  return scheduler;
}

export function stopImapLoop(): Promise<void> {
  return scheduler?.stop() ?? Promise.resolve();
}
