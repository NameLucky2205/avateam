// Keep this as the very first import in `server.ts` and `worker-entry.ts` so root `.env`
// values are available before `server-role`, `db`, `crypto`, and `storage` read `process.env`.
// Explicit shell/container env vars always win; skipped during automated test runs.
import { loadRootEnv } from './load-env.js';

if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  loadRootEnv();
}
