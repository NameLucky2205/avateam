import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnvFile, parseEnv, ROOT_ENV_PATH } from './load-env.js';

describe('runtime/load-env', () => {
  it('resolves ROOT_ENV_PATH to the monorepo root .env', () => {
    expect(ROOT_ENV_PATH.endsWith('/.env') || ROOT_ENV_PATH.endsWith('\\.env')).toBe(true);
    expect(ROOT_ENV_PATH).not.toContain('apps/api');
  });

  it('parses comments, export statements, quotes, escapes, and inline hashes', () => {
    const raw = [
      '\uFEFF# comment',
      'API_PORT=4000 # default api port',
      'export AI_MODEL="gpt-4o-mini"',
      "SINGLE='keep \\n and # literal'",
      'DOUBLE="hello\\n\\"world\\" # kept" # comment',
      'COLOR=#3d85c6',
      'EMPTY=',
      'BAD-KEY=ignored',
    ].join('\r\n');

    expect(parseEnv(raw)).toEqual({
      API_PORT: '4000',
      AI_MODEL: 'gpt-4o-mini',
      SINGLE: 'keep \\n and # literal',
      DOUBLE: 'hello\n"world" # kept',
      COLOR: '#3d85c6',
      EMPTY: '',
    });
  });

  it('never overwrites already-set env vars (including explicit empty strings)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avateam-api-env-'));
    try {
      const envPath = join(dir, '.env');
      writeFileSync(
        envPath,
        [
          'API_PORT=4100',
          'DATABASE_URL=postgres://file@localhost:5544/avateam',
          'EMPTY_OVERRIDE=should_not_apply',
          'NEW_SETTING=enabled',
        ].join('\n'),
        'utf8',
      );

      const target: NodeJS.ProcessEnv = {
        DATABASE_URL: 'postgres://shell@localhost:5544/avateam',
        EMPTY_OVERRIDE: '',
      };

      const res = loadEnvFile(envPath, target);
      expect(res.loaded).toBe(true);
      expect(res.applied).toEqual(['API_PORT', 'NEW_SETTING']);
      expect(target.API_PORT).toBe('4100');
      expect(target.DATABASE_URL).toBe('postgres://shell@localhost:5544/avateam');
      expect(target.EMPTY_OVERRIDE).toBe('');
      expect(target.NEW_SETTING).toBe('enabled');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('silently skips when the target .env file does not exist', () => {
    const target: NodeJS.ProcessEnv = { API_PORT: '4000' };
    const missing = join(tmpdir(), `avateam-nonexistent-${Date.now()}.env`);
    const res = loadEnvFile(missing, target);

    expect(res).toEqual({ loaded: false, path: missing, applied: [] });
    expect(target).toEqual({ API_PORT: '4000' });
  });
});
