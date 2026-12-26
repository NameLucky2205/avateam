export type ProcessRole = 'combined' | 'api' | 'worker';
export type EntryPoint = 'server' | 'worker';

/** Fail closed on typos and roles used with the wrong executable. */
export function resolveProcessRole(entryPoint: EntryPoint, value: string | undefined): ProcessRole {
  const role = value ?? (entryPoint === 'server' ? 'combined' : 'worker');
  if (entryPoint === 'server' && (role === 'combined' || role === 'api')) return role;
  if (entryPoint === 'worker' && role === 'worker') return role;
  throw new Error(`Invalid AVATEAM_PROCESS_ROLE=${JSON.stringify(role)} for ${entryPoint} entrypoint`);
}

export function shutdownTimeout(value: string | undefined): number {
  if (value === undefined) return 30_000;
  const timeout = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
    throw new Error('AVATEAM_SHUTDOWN_TIMEOUT_MS must be a positive integer <= 2147483647');
  }
  return timeout;
}

export function startForRole(
  role: ProcessRole,
  startHttp: (onListening: () => void) => void,
  startBackground: () => void,
  isDraining: () => boolean,
): void {
  if (isDraining()) return;
  if (role === 'worker') {
    startBackground();
    return;
  }
  startHttp(() => {
    if (!isDraining() && role === 'combined') startBackground();
  });
}
