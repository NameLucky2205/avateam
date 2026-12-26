import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);

describe('compressed JSON request process survival', () => {
  it('survives the upstream trailing-frame payload and rejects corrupt gzip', async () => {
    const fixture = fileURLToPath(new URL('./fixtures/body-parser-process.mjs', import.meta.url));
    // Includes cold tsx/application-module startup on a shared CI worker; each
    // HTTP request keeps its own short timeout in the fixture.
    const { stdout, stderr } = await run(process.execPath, ['--max-old-space-size=128', '--import', 'tsx', fixture], { timeout: 20000 });
    expect(stderr).toBe('');
    const result = JSON.parse(stdout);
    expect(result.parserVersion).toMatch(/^1\.20\.(?:9|[1-9]\d+)$/);
    expect(result.trailing.status).toBe(400);
    expect(result.deflateTrailing.status).toBe(400);
    expect(result.corrupt.status).toBe(400);
    for (const name of ['gzip', 'deflate', 'gzipPadding', 'json', 'after', 'utf16', 'smallValid']) {
      expect(result[name].status).toBe(200);
      expect(JSON.parse(result[name].body)).toEqual({ ok: true });
    }
    expect(result.unauthorized.status).toBe(401);
    expect(result.unknownEncoding.status).toBe(415);
    expect(result.unsupportedCharset.status).toBe(415);
    expect(result.invalidJson.status).toBe(400);
    expect(result.scalarJson.status).toBe(400);
    expect(result.inflatedLimit.status).toBe(413);
    expect(result.encodedLimit.status).toBe(413);
    for (const name of ['webhook', 'plainWebhook']) {
      expect(result[name].status).toBe(200);
      expect(JSON.parse(result[name].body)).toMatchObject({ raw: '{"ok":true}', body: { ok: true } });
    }
    expect(JSON.parse(result.webhook.body).encoding).toBe('gzip');
  }, 25000);
});
