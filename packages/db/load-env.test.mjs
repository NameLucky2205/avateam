import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadEnvFile, parseEnv } from './load-env.mjs';

describe('packages/db/load-env', () => {
  it('parses basic pairs, comments, export prefix, CRLF, and UTF-8 BOM', () => {
    const content = [
      '\uFEFF# top comment',
      '',
      'DATABASE_URL=postgres://user:pass@localhost:5544/db?sslmode=disable',
      'export API_PORT=4000 # inline comment',
      '  TRIMMED_KEY = value_here  ',
      'EMPTY_VALUE=',
      'HASH_WITHOUT_SPACE=#ff00aa',
      'INVALID-KEY=ignored',
      'NO_EQUALS_LINE',
    ].join('\r\n');

    assert.deepEqual(parseEnv(content), {
      DATABASE_URL: 'postgres://user:pass@localhost:5544/db?sslmode=disable',
      API_PORT: '4000',
      TRIMMED_KEY: 'value_here',
      EMPTY_VALUE: '',
      HASH_WITHOUT_SPACE: '#ff00aa',
    });
  });

  it('handles single-quoted and double-quoted values accurately', () => {
    const content = [
      'SINGLE=\'literal \\n value # with hash\' # trailing comment',
      'DOUBLE="line1\\nline2\\t\\"quoted\\" \\\\ # kept" # trailing comment',
      'SPACES="  keep outer spaces  "',
      'EQUALS="a=b=c=="',
    ].join('\n');

    assert.deepEqual(parseEnv(content), {
      SINGLE: 'literal \\n value # with hash',
      DOUBLE: 'line1\nline2\t"quoted" \\ # kept',
      SPACES: '  keep outer spaces  ',
      EQUALS: 'a=b=c==',
    });
  });

  it('loads file into target env without overwriting existing variables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'avateam-load-env-'));
    try {
      const envPath = join(dir, '.env');
      writeFileSync(
        envPath,
        [
          'API_PORT=4000',
          'ADMIN_PASSWORD=from_file',
          'EXPLICIT_EMPTY=from_file',
          'NEW_VAR=loaded_value',
        ].join('\n'),
        'utf8',
      );

      const target = {
        ADMIN_PASSWORD: 'from_shell',
        EXPLICIT_EMPTY: '',
        UNDEF_VAR: undefined,
      };

      const res = loadEnvFile(envPath, target);
      assert.equal(res.loaded, true);
      assert.deepEqual(res.applied, ['API_PORT', 'NEW_VAR']);
      assert.equal(target.API_PORT, '4000');
      assert.equal(target.ADMIN_PASSWORD, 'from_shell');
      assert.equal(target.EXPLICIT_EMPTY, '');
      assert.equal(target.NEW_VAR, 'loaded_value');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('silently skips when .env file does not exist', () => {
    const target = { EXISTING: '1' };
    const missingPath = join(tmpdir(), `avateam-missing-${Date.now()}.env`);
    const res = loadEnvFile(missingPath, target);

    assert.equal(res.loaded, false);
    assert.deepEqual(res.applied, []);
    assert.deepEqual(target, { EXISTING: '1' });
  });
});
