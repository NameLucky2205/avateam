import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import {
  extractPrimaryAssetPaths,
  formatSummaryTable,
  runSmokeChecks,
  validateHealthPayload,
} from './e2e-smoke.mjs';

const execFileAsync = promisify(execFile);
const SCRIPT_PATH = resolve(import.meta.dirname, 'e2e-smoke.mjs');

async function withMockServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

test('extractPrimaryAssetPaths: находит module scripts и stylesheets из /assets/', () => {
  const html = `<!doctype html>
  <html lang="ru">
    <head>
      <script crossorigin src="/assets/index-AbC123.js" type="module"></script>
      <script src="/vendor/legacy.js"></script>
      <link rel="stylesheet" crossorigin href="/assets/index-AbC123.css">
      <link href='/assets/theme-999.css' rel='preload stylesheet'>
      <link rel="icon" href="/assets/favicon.svg">
    </head>
    <body><div id="app"></div></body>
  </html>`;

  const assets = extractPrimaryAssetPaths(html);
  assert.deepEqual(assets.scripts, ['/assets/index-AbC123.js']);
  assert.deepEqual(assets.stylesheets, ['/assets/index-AbC123.css', '/assets/theme-999.css']);
});

test('extractPrimaryAssetPaths: безопасно обрабатывает пустой ввод', () => {
  assert.deepEqual(extractPrimaryAssetPaths(''), { scripts: [], stylesheets: [] });
  assert.deepEqual(extractPrimaryAssetPaths(null), { scripts: [], stylesheets: [] });
});

test('validateHealthPayload: принимает ok:true с точным или префиксным SHA и отклоняет сбои', () => {
  const fullSha = 'fd5716ce1234567890abcdef1234567890abcdef';
  assert.equal(validateHealthPayload({ ok: true }).ok, true);
  assert.equal(validateHealthPayload({ ok: true, commit: fullSha }, fullSha).ok, true);
  assert.equal(validateHealthPayload({ ok: true, commit: fullSha }, 'fd5716ce').ok, true);
  assert.equal(validateHealthPayload({ ok: true, commit: 'fd5716ce' }, fullSha).ok, true);

  assert.equal(validateHealthPayload(null).ok, false);
  assert.equal(validateHealthPayload({ ok: false }).ok, false);
  assert.equal(validateHealthPayload({ ok: true }, fullSha).ok, false);
  assert.equal(validateHealthPayload({ ok: true, commit: 'aaaaaaa' }, fullSha).ok, false);
});

test('runSmokeChecks: проходит на корректном локальном сервере', async () => {
  const expectedSha = 'fd5716ce00001111222233334444555566667777';
  const report = await withMockServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: '0.0.4', commit: expectedSha }));
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><script type="module" src="/assets/app-123.js"></script><link rel="stylesheet" href="/assets/app-123.css"></head><body><div id="app"></div></body></html>');
      return;
    }
    if (req.url === '/assets/app-123.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end('export const ready = true;');
      return;
    }
    if (req.url === '/api/auth/me' || req.url === '/api/channels/status') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    res.writeHead(404).end();
  }, (baseUrl) => runSmokeChecks({ baseUrl, expectedCommit: expectedSha, timeoutMs: 5000 }));

  assert.equal(report.ok, true);
  assert.equal(report.checks.length, 5);
  assert.ok(report.checks.every((c) => c.ok));
  const table = formatSummaryTable(report);
  assert.match(table, /ИТОГО: PASS \(5\/5\)/);
});

test('runSmokeChecks: падает при нарушении fail-closed (200 вместо 401) или несовпадении commit', async () => {
  const report = await withMockServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, commit: '1111111111111111' }));
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><script type="module" src="/assets/app-123.js"></script></head><body><div id="app"></div></body></html>');
      return;
    }
    if (req.url === '/assets/app-123.js') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><body>fallback</body></html>');
      return;
    }
    if (req.url === '/api/auth/me') {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/api/channels/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ leaked: true }));
      return;
    }
    res.writeHead(404).end();
  }, (baseUrl) => runSmokeChecks({ baseUrl, expectedCommit: 'fd5716ce00001111', timeoutMs: 5000 }));

  assert.equal(report.ok, false);
  const byName = Object.fromEntries(report.checks.map((c) => [c.name, c]));
  assert.equal(byName['GET /api/health'].ok, false);
  assert.equal(byName['GET / (SPA)'].ok, true);
  assert.equal(byName['GET /assets/app-123.js'].ok, false);
  assert.equal(byName['GET /api/auth/me'].ok, true);
  assert.equal(byName['GET /api/channels/status'].ok, false);
});

test('CLI: завершается с кодом 0 при успехе и кодом 1 при провале fail-closed', async () => {
  await withMockServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, commit: 'fd5716ce' }));
      return;
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<div id="app"></div><script type="module" src="/assets/main.js"></script>');
      return;
    }
    if (req.url === '/assets/main.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end('console.log(1);');
      return;
    }
    res.writeHead(401).end();
  }, async (baseUrl) => {
    const { stdout } = await execFileAsync(process.execPath, [
      SCRIPT_PATH,
      '--base-url', baseUrl,
      '--expected-commit', 'fd5716ce',
      '--timeout-ms', '5000',
    ]);
    assert.match(stdout, /ИТОГО: PASS \(5\/5\)/);
  });

  await withMockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  }, async (baseUrl) => {
    await assert.rejects(
      execFileAsync(process.execPath, [SCRIPT_PATH, '--base-url', baseUrl, '--timeout-ms', '5000']),
      (err) => err.code === 1 && /ИТОГО: FAIL/.test(err.stdout),
    );
  });
});
