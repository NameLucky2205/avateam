#!/usr/bin/env node
// Автоматический пост-деплой E2E-дым критических путей AVATEAM (веха 0.13.0).
//
// Использование:
//   node tools/e2e-smoke.mjs --base-url https://erp.example.com [--expected-commit <sha>] [--timeout-ms 15000]
//
// Проверяет без аутентификации (read-only):
//   1. GET /api/health             → 200, JSON ok === true (+ сверка commit при --expected-commit)
//   2. GET /                       → 200, SPA root (<div id="app">) и >= 1 модуль /assets/*.js
//   3. GET <первый /assets/*.js>   → 200, непустой JavaScript-бандл (не HTML-fallback)
//   4. GET /api/auth/me            → 401 (fail-closed без сессии)
//   5. GET /api/channels/status    → 401 (fail-closed без сессии)

import { pathToFileURL } from 'node:url';

function readAttr(tagAttrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = re.exec(tagAttrs);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

/**
 * Извлечь пути основных ассетов SPA (`/assets/...`) из HTML главной страницы:
 * `<script type="module" src="/assets/...">` и `<link rel="stylesheet" href="/assets/...">`.
 */
export function extractPrimaryAssetPaths(html) {
  if (typeof html !== 'string' || html.length === 0) {
    return { scripts: [], stylesheets: [] };
  }

  const scripts = [];
  const seenScripts = new Set();
  const scriptTagRe = /<script\b([^>]*)>/gi;
  for (const match of html.matchAll(scriptTagRe)) {
    const attrs = match[1] ?? '';
    const type = readAttr(attrs, 'type');
    const src = readAttr(attrs, 'src');
    if (
      type?.toLowerCase() === 'module'
      && typeof src === 'string'
      && src.startsWith('/assets/')
      && !seenScripts.has(src)
    ) {
      seenScripts.add(src);
      scripts.push(src);
    }
  }

  const stylesheets = [];
  const seenStylesheets = new Set();
  const linkTagRe = /<link\b([^>]*)>/gi;
  for (const match of html.matchAll(linkTagRe)) {
    const attrs = match[1] ?? '';
    const rel = readAttr(attrs, 'rel');
    const href = readAttr(attrs, 'href');
    const relTokens = (rel ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (
      relTokens.includes('stylesheet')
      && typeof href === 'string'
      && href.startsWith('/assets/')
      && !seenStylesheets.has(href)
    ) {
      seenStylesheets.add(href);
      stylesheets.push(href);
    }
  }

  return { scripts, stylesheets };
}

/**
 * Проверить JSON-ответ `/api/health`: `ok === true` и (если передан `expectedCommit`)
 * совпадение поля `commit` (точное или по префиксу длиной >= 7 символов).
 */
export function validateHealthPayload(payload, expectedCommit) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'ответ /api/health не является JSON-объектом' };
  }
  if (payload.ok !== true) {
    return { ok: false, reason: `ожидалось ok === true, получено ${JSON.stringify(payload.ok)}` };
  }

  const commit = typeof payload.commit === 'string' ? payload.commit.trim() : '';
  const expected = typeof expectedCommit === 'string' ? expectedCommit.trim() : '';

  if (expected.length > 0) {
    if (!commit) {
      return { ok: false, reason: `в ответе отсутствует commit (ожидался ${expected})` };
    }
    const actualLower = commit.toLowerCase();
    const expectedLower = expected.toLowerCase();
    const matches = actualLower === expectedLower
      || (expectedLower.length >= 7 && actualLower.startsWith(expectedLower))
      || (actualLower.length >= 7 && expectedLower.startsWith(actualLower));
    if (!matches) {
      return { ok: false, reason: `commit ${commit} не совпадает с ожидаемым ${expected}` };
    }
  }

  return {
    ok: true,
    commit: commit || undefined,
    version: typeof payload.version === 'string' ? payload.version : undefined,
  };
}

function hasSpaRoot(html) {
  return /<div\b[^>]*\bid=(?:"app"|'app'|app\b)/i.test(html);
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  return fetchImpl(url, {
    method: 'GET',
    redirect: 'follow',
    headers: { Accept: '*/*' },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function checkHealth(baseUrl, expectedCommit, timeoutMs, fetchImpl) {
  const name = 'GET /api/health';
  try {
    const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/api/health`, timeoutMs);
    if (res.status !== 200) {
      return { name, ok: false, details: `HTTP ${res.status} (ожидался 200)` };
    }
    let payload;
    try {
      payload = await res.json();
    } catch {
      return { name, ok: false, details: 'HTTP 200, но тело невалидный JSON' };
    }
    const validation = validateHealthPayload(payload, expectedCommit);
    if (!validation.ok) {
      return { name, ok: false, details: validation.reason };
    }
    const meta = [
      validation.version ? `v${validation.version}` : null,
      validation.commit ? `commit ${validation.commit.slice(0, 8)}` : null,
    ].filter(Boolean).join(', ');
    return { name, ok: true, details: meta ? `200 OK (${meta})` : '200 OK' };
  } catch (err) {
    return { name, ok: false, details: err instanceof Error ? err.message : String(err) };
  }
}

async function checkSpaIndex(baseUrl, timeoutMs, fetchImpl) {
  const name = 'GET / (SPA)';
  try {
    const res = await fetchWithTimeout(fetchImpl, `${baseUrl}/`, timeoutMs);
    if (res.status !== 200) {
      return { check: { name, ok: false, details: `HTTP ${res.status} (ожидался 200)` }, firstJsAsset: null };
    }
    const html = await res.text();
    if (!hasSpaRoot(html)) {
      return { check: { name, ok: false, details: 'в HTML нет корневого контейнера <div id="app">' }, firstJsAsset: null };
    }
    const { scripts, stylesheets } = extractPrimaryAssetPaths(html);
    const jsAssets = scripts.filter((p) => /\.m?js(?:$|\?)/i.test(p));
    if (jsAssets.length === 0) {
      return { check: { name, ok: false, details: 'в HTML не найден модульный скрипт /assets/*.js' }, firstJsAsset: null };
    }
    const firstJsAsset = jsAssets[0];
    return {
      check: {
        name,
        ok: true,
        details: `200 OK (app root, ${jsAssets.length} js, ${stylesheets.length} css)`,
      },
      firstJsAsset,
    };
  } catch (err) {
    return {
      check: { name, ok: false, details: err instanceof Error ? err.message : String(err) },
      firstJsAsset: null,
    };
  }
}

async function checkJsAsset(baseUrl, assetPath, timeoutMs, fetchImpl) {
  const name = assetPath ? `GET ${assetPath}` : 'GET /assets/*.js';
  if (!assetPath) {
    return { name, ok: false, details: 'пропущено: JS-ассет не найден в GET /' };
  }
  try {
    const res = await fetchWithTimeout(fetchImpl, `${baseUrl}${assetPath}`, timeoutMs);
    if (res.status !== 200) {
      return { name, ok: false, details: `HTTP ${res.status} (ожидался 200)` };
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const body = await res.text();
    if (contentType.includes('text/html') || /^\s*<!doctype\s+html/i.test(body)) {
      return { name, ok: false, details: `получен HTML вместо JavaScript (${contentType || 'без Content-Type'})` };
    }
    if (body.trim().length === 0) {
      return { name, ok: false, details: 'HTTP 200, но пустой JS-ответ' };
    }
    return { name, ok: true, details: `200 OK (${body.length} байт)` };
  } catch (err) {
    return { name, ok: false, details: err instanceof Error ? err.message : String(err) };
  }
}

async function checkAuthRequired(baseUrl, path, timeoutMs, fetchImpl) {
  const name = `GET ${path}`;
  try {
    const res = await fetchWithTimeout(fetchImpl, `${baseUrl}${path}`, timeoutMs);
    if (res.status !== 401) {
      return { name, ok: false, details: `HTTP ${res.status} (ожидался 401 fail-closed)` };
    }
    return { name, ok: true, details: '401 Unauthorized (fail-closed)' };
  } catch (err) {
    return { name, ok: false, details: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Выполнить полный набор пост-деплой проверок.
 */
export async function runSmokeChecks({
  baseUrl,
  expectedCommit = '',
  timeoutMs = 15000,
  fetchImpl = globalThis.fetch,
}) {
  const normalizedBase = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(normalizedBase)) {
    throw new Error(`Некорректный --base-url «${String(baseUrl ?? '')}»: ожидается http(s)://host`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Некорректный --timeout-ms: ${timeoutMs}`);
  }

  const healthResult = await checkHealth(normalizedBase, expectedCommit, timeoutMs, fetchImpl);
  const { check: spaResult, firstJsAsset } = await checkSpaIndex(normalizedBase, timeoutMs, fetchImpl);
  const assetResult = await checkJsAsset(normalizedBase, firstJsAsset, timeoutMs, fetchImpl);
  const authMeResult = await checkAuthRequired(normalizedBase, '/api/auth/me', timeoutMs, fetchImpl);
  const channelsResult = await checkAuthRequired(normalizedBase, '/api/channels/status', timeoutMs, fetchImpl);

  const checks = [healthResult, spaResult, assetResult, authMeResult, channelsResult];
  return {
    ok: checks.every((c) => c.ok),
    baseUrl: normalizedBase,
    checks,
  };
}

export function formatSummaryTable(report) {
  const nameWidth = Math.max('Проверка'.length, ...report.checks.map((c) => c.name.length));
  const statusWidth = 6;
  const header = `${'Проверка'.padEnd(nameWidth)} | ${'Статус'.padEnd(statusWidth)} | Детали`;
  const sep = `${'-'.repeat(nameWidth)}-+-${'-'.repeat(statusWidth)}-+-------`;
  const rows = report.checks.map((c) => {
    const status = (c.ok ? 'PASS' : 'FAIL').padEnd(statusWidth);
    return `${c.name.padEnd(nameWidth)} | ${status} | ${c.details}`;
  });
  const passed = report.checks.filter((c) => c.ok).length;
  const verdict = report.ok
    ? `ИТОГО: PASS (${passed}/${report.checks.length}) — ${report.baseUrl}`
    : `ИТОГО: FAIL (${passed}/${report.checks.length}) — ${report.baseUrl}`;
  return [header, sep, ...rows, '', verdict].join('\n');
}

function parseCliArgs(argv) {
  const args = {
    baseUrl: '',
    expectedCommit: '',
    timeoutMs: 15000,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url' && i + 1 < argv.length) {
      args.baseUrl = argv[++i];
    } else if (arg.startsWith('--base-url=')) {
      args.baseUrl = arg.slice('--base-url='.length);
    } else if (arg === '--expected-commit' && i + 1 < argv.length) {
      args.expectedCommit = argv[++i];
    } else if (arg.startsWith('--expected-commit=')) {
      args.expectedCommit = arg.slice('--expected-commit='.length);
    } else if (arg === '--timeout-ms' && i + 1 < argv.length) {
      args.timeoutMs = Number(argv[++i]);
    } else if (arg.startsWith('--timeout-ms=')) {
      args.timeoutMs = Number(arg.slice('--timeout-ms='.length));
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`e2e-smoke: ${err.message}`);
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    console.log('Использование: node tools/e2e-smoke.mjs --base-url https://erp.example.com [--expected-commit <sha>] [--timeout-ms 15000]');
    return;
  }

  try {
    const report = await runSmokeChecks(args);
    console.log(formatSummaryTable(report));
    if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`e2e-smoke: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
