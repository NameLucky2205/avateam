// Keep this the first server import: validation precedes logger, pools and listeners.
import { resolveProcessRole, shutdownTimeout } from './roles.js';

export const processRole = resolveProcessRole('server', process.env.AVATEAM_PROCESS_ROLE);
export const shutdownTimeoutMs = shutdownTimeout(process.env.AVATEAM_SHUTDOWN_TIMEOUT_MS);
