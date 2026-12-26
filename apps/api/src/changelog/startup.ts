// Старт сервера = выкладка: перенести записи «Что нового» в базу и, если пора,
// выпустить версию. Сбой здесь не мешает серверу работать — окно просто не
// узнает о новых записях до следующего старта, а журнал скажет почему.

import { readFileSync } from 'node:fs';
import { bypassConnect } from '../db.js';
import { log } from '../logger.js';
import { CHANGES_DIR, loadChangeEntries } from './entries.js';
import { syncChangelog } from './sync.js';

const lg = log('changelog');

/** Номер из корневого package.json — тема, от которой считаются патчи. */
export function baseVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as { version?: string };
  if (!pkg.version) throw new Error('В package.json нет version');
  return pkg.version;
}

export async function syncChangelogOnStart(): Promise<void> {
  try {
    const { entries, errors } = await loadChangeEntries(CHANGES_DIR);
    for (const error of errors) lg.warn({ error }, 'что нового: запись пропущена');
    const client = await bypassConnect();
    try {
      const result = await syncChangelog(client, entries, baseVersion());
      lg.info(`что нового: записей ${entries.length}, вышло этой выкладкой ${result.added}`
        + (result.issued ? `, выпущена версия ${result.issued}` : ''));
    } finally {
      client.release();
    }
  } catch (err) {
    lg.error({ err }, 'что нового: записи не перенесены в базу');
  }
}
