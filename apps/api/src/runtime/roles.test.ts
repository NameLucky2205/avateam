import { describe, expect, it, vi } from 'vitest';
import { resolveProcessRole, shutdownTimeout, startForRole } from './roles.js';

describe('process entrypoint roles', () => {
  it('keeps server combined by default and worker entry worker-only by default', () => {
    expect(resolveProcessRole('server', undefined)).toBe('combined');
    expect(resolveProcessRole('server', 'api')).toBe('api');
    expect(resolveProcessRole('server', 'combined')).toBe('combined');
    expect(resolveProcessRole('worker', undefined)).toBe('worker');
    expect(resolveProcessRole('worker', 'worker')).toBe('worker');
  });

  it.each(['', 'API', 'other', ' worker '])('rejects invalid role %j', (role) => {
    expect(() => resolveProcessRole('server', role)).toThrow('AVATEAM_PROCESS_ROLE');
    expect(() => resolveProcessRole('worker', role)).toThrow('AVATEAM_PROCESS_ROLE');
  });

  it('rejects roles aimed at the wrong executable', () => {
    expect(() => resolveProcessRole('server', 'worker')).toThrow('server entrypoint');
    expect(() => resolveProcessRole('worker', 'api')).toThrow('worker entrypoint');
    expect(() => resolveProcessRole('worker', 'combined')).toThrow('worker entrypoint');
  });

  it.each(['combined', 'api', 'worker'] as const)('starts the correct callbacks for %s', (role) => {
    let listening!: () => void;
    const http = vi.fn((callback: () => void) => { listening = callback; });
    const background = vi.fn();
    startForRole(role, http, background, () => false);
    expect(http).toHaveBeenCalledTimes(role === 'worker' ? 0 : 1);
    expect(background).toHaveBeenCalledTimes(role === 'worker' ? 1 : 0);
    if (role !== 'worker') listening();
    expect(background).toHaveBeenCalledTimes(role === 'api' ? 0 : 1);
  });

  it('does not start background work if shutdown wins the listening callback race', () => {
    let listening!: () => void;
    let draining = false;
    const background = vi.fn();
    startForRole('combined', (callback) => { listening = callback; }, background, () => draining);
    draining = true;
    listening();
    expect(background).not.toHaveBeenCalled();
    const http = vi.fn();
    startForRole('combined', http, background, () => true);
    expect(http).not.toHaveBeenCalled();
  });

  it('validates the bounded shutdown deadline', () => {
    expect(shutdownTimeout(undefined)).toBe(30_000);
    expect(shutdownTimeout('1000')).toBe(1000);
    for (const value of ['', '0', '-1', '1.5', 'NaN', '2147483648']) {
      expect(() => shutdownTimeout(value)).toThrow('AVATEAM_SHUTDOWN_TIMEOUT_MS');
    }
  });
});
