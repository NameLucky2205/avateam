import { startWorker } from '../worker.js';
import { startImapLoop } from '../email/imap-loop.js';
import type { Stoppable } from './scheduler.js';

let current: Stoppable | undefined;

/** The same background composition serves combined and worker-only processes. */
export function startBackground(): Stoppable {
  if (current) return current;
  const worker = startWorker();
  const imap = startImapLoop();
  let stopping: Promise<void> | undefined;
  const group: Stoppable = {
    stop() {
      // Both stop() calls disable timers before either drain is awaited.
      return stopping ??= Promise.all([worker.stop(), imap.stop()]).then(() => {
        // A faster loop cannot restart while another member is still draining.
        if (current === group) current = undefined;
      });
    },
  };
  current = group;
  return group;
}
