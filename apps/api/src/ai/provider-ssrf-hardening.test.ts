import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  safeOutboundFetch: vi.fn(),
}));

vi.mock('../security/outbound-http.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../security/outbound-http.js')>();
  return {
    ...actual,
    safeOutboundFetch: mocks.safeOutboundFetch,
  };
});

import { assertProviderUrlAllowed } from './provider-outbound.js';
import { providerHttp } from './provider-http.js';
import { envProviderSeed } from './providers-registry.js';
import { DUMMY_PASSWORD_HASH, hashPassword, MAX_PASSWORD_LENGTH, verifyPassword } from '../auth/password.js';

describe('AI provider SSRF & auth password hardening (v1.1.1 security audit)', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const keys = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROVIDER_ALLOWLIST', 'AI_PANTHEON_HOSTS'];

  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of keys) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    mocks.safeOutboundFetch.mockResolvedValue({
      status: 200,
      ok: true,
      text: async () => '{"ok":true}',
    });
  });

  afterEach(() => {
    for (const k of keys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('assertProviderUrlAllowed returns allowPrivate: false for public hosts and true only for trustedPrivate or allowlist', async () => {
    expect(await assertProviderUrlAllowed('https://1.1.1.1/v1')).toEqual({ allowPrivate: false });
    await expect(assertProviderUrlAllowed('http://10.200.0.15/v1')).rejects.toThrow();

    expect(await assertProviderUrlAllowed('http://10.200.0.15/v1', { trustedPrivate: true })).toEqual({ allowPrivate: true });

    process.env.AI_PROVIDER_ALLOWLIST = 'http://127.0.0.1:18090/v1';
    expect(await assertProviderUrlAllowed('http://127.0.0.1:18090/v1')).toEqual({ allowPrivate: true });
    await expect(assertProviderUrlAllowed('http://127.0.0.1:18091/v1')).rejects.toThrow();
  });

  it('providerHttp defaults to allowPrivate: false so safeOutboundFetch pins and validates public IPs against DNS rebinding', async () => {
    await providerHttp('https://1.1.1.1/v1/models', { method: 'GET' });
    expect(mocks.safeOutboundFetch).toHaveBeenCalledWith(
      'https://1.1.1.1/v1/models',
      expect.objectContaining({ allowPrivate: false, maxResponseBytes: 4_000_000 }),
    );

    mocks.safeOutboundFetch.mockClear();
    await providerHttp('http://127.0.0.1:18090/v1/models', { method: 'GET', allowPrivate: true });
    expect(mocks.safeOutboundFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:18090/v1/models',
      expect.objectContaining({ allowPrivate: true, maxResponseBytes: 4_000_000 }),
    );
  });

  it('envProviderSeed detects Pantheon via AI_PROVIDER=pantheon, URL path, or AI_PANTHEON_HOSTS without hardcoded IPs', () => {
    process.env.AI_API_KEY = 'test-key-synthetic';
    process.env.AI_PROVIDER = 'openai-compatible';
    process.env.AI_BASE_URL = 'http://10.200.0.15/llm/v1';
    expect(envProviderSeed()?.kind).toBe('openai-compatible');

    process.env.AI_PANTHEON_HOSTS = '10.200.0.15, gw.internal';
    expect(envProviderSeed()).toMatchObject({ kind: 'pantheon', isExternal: false });

    delete process.env.AI_PANTHEON_HOSTS;
    process.env.AI_BASE_URL = 'http://10.200.0.15/pantheon/v1';
    expect(envProviderSeed()).toMatchObject({ kind: 'pantheon', isExternal: false });

    process.env.AI_PROVIDER = 'pantheon';
    process.env.AI_BASE_URL = 'http://10.200.0.15/custom/v1';
    expect(envProviderSeed()).toMatchObject({ kind: 'pantheon', isExternal: false });
  });

  it('verifyPassword and hashPassword enforce MAX_PASSWORD_LENGTH before scrypt', async () => {
    const oversized = 'a'.repeat(MAX_PASSWORD_LENGTH + 1);
    const t0 = Date.now();
    expect(await verifyPassword(oversized, DUMMY_PASSWORD_HASH)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(100);
    await expect(hashPassword(oversized)).rejects.toMatchObject({ status: 400 });
  });
});
