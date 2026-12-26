#!/usr/bin/env node
// API baseline. Token only via environment; no bodies, titles or credentials in output.
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';

const origin = new URL(process.env.PERF_ORIGIN || 'http://localhost:4000');
if (!['https:', 'http:'].includes(origin.protocol) || origin.username || origin.password) throw new Error('Invalid origin');
const token = process.env.AVATEAM_PERF_TOKEN;
const samples = Number(process.env.PERF_SAMPLES || 20);
const concurrency = Number(process.env.PERF_CONCURRENCY || 1);
if (!Number.isInteger(samples) || samples < 5 || samples > 30) throw new Error('PERF_SAMPLES must be 5..30');
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 3) throw new Error('PERF_CONCURRENCY must be 1..3');
const cases = [
  ['health', '/api/health'], ['session', '/api/auth/me'], ['bootstrap', '/api/bootstrap?type=task'],
  ['notifications', '/api/notifications?limit=30'], ['preferences', '/api/me/ui-prefs'],
  ['types', '/api/object-types'], ['users', '/api/users'], ['teams', '/api/teams'],
  ...['task', 'deal', 'contract', 'contact', 'project', 'counterparty', 'ticket', 'meeting', 'lead'].map(type =>
    [`list:${type}`, '/api/records/search', { objectTypeKey: type, page: 1, limit: 200 }]),
  ['overview', '/api/overview?period=week&scope=all&taskScope=mine'],
  ['boards', '/api/boards?taskScope=all'], ['my-tasks', '/api/boards/my-cards'],
  ['mail', '/api/mail/threads?folder=inbox'], ['mail-folders', '/api/mail/folders'],
  ['mail-counts', '/api/mail/account-stats'], ['channels', '/api/inbound/log?limit=200'],
  ['documents', '/api/document-workflows/home?scope=all'], ['chronicle', '/api/chronicle?limit=50'],
  ['reports', '/api/reports'], ['wiki', '/api/dev/wiki'], ['trash', '/api/records/trash'],
  ['assistant', '/api/ai/chats'], ['search', '/api/search?q='+encodeURIComponent('договор')+'&taskScope=all'],
];
const only = process.env.PERF_CASES?.split(',');
const selected = only ? cases.filter(([name]) => only.includes(name)) : cases;
if (!selected.length) throw new Error('No matching PERF_CASES');
if (!token && selected.some(([name]) => name !== 'health')) throw new Error('Set AVATEAM_PERF_TOKEN; never pass a token as a command argument');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const round = value => Math.round(value * 10) / 10;
const percentile = (values, p) => [...values].sort((a,b) => a-b)[Math.max(0, Math.ceil(values.length*p)-1)] ?? null;
const results = [];
let stopped = false;
let next = 0;
async function worker() {
  while (!stopped && next < selected.length) {
    const [name, path, body] = selected[next++];
    const observations = [];
    for (let i = 0; i < samples && !stopped; i++) {
      const started = performance.now();
      try {
        const response = await fetch(new URL(path, origin), {
          method: body ? 'POST' : 'GET',
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        const headersAt = performance.now();
        const bytes = await response.arrayBuffer();
        const serverTiming = response.headers.get('server-timing');
        const appMatch = /(?:^|,)\s*app\s*;\s*dur=([0-9.]+)/.exec(serverTiming || '');
        const appMs = appMatch ? Number(appMatch[1]) : null;
        observations.push({ status: response.status, ttfbMs: round(headersAt-started),
          totalMs: round(performance.now()-started), payloadBytes: bytes.byteLength,
          contentLengthHeader: response.headers.get('content-length'), encoding: response.headers.get('content-encoding'),
          serverTiming, appMs, requestId: response.headers.get('x-request-id') });
        if (!response.ok) stopped = true;
      } catch (error) {
        observations.push({ error: error.name, totalMs: round(performance.now()-started) });
        stopped = true;
      }
      await sleep(200);
    }
    const warm = observations.slice(1).filter(r => r.status === 200);
    results.push({ name, method: body ? 'POST' : 'GET', path, request: body,
      first: observations[0], warmSamples: warm.length,
      p50Ms: percentile(warm.map(r=>r.totalMs), .5), p95Ms: percentile(warm.map(r=>r.totalMs), .95),
      appP50Ms: percentile(warm.filter(r=>r.appMs != null).map(r=>r.appMs), .5),
      appP95Ms: percentile(warm.filter(r=>r.appMs != null).map(r=>r.appMs), .95), observations });
    console.log(`${name}: ${observations.length} samples`);
  }
}
await Promise.all(Array.from({length: concurrency}, worker));
const output = process.env.PERF_OUTPUT || `/tmp/avateam-perf-${Date.now()}.json`;
await writeFile(output, JSON.stringify({ at: new Date().toISOString(), origin: origin.origin, samples, concurrency, stopped,
  method: 'First request is not a cold browser/cache test. Warm percentiles use nearest rank; totalMs includes network and body transfer. Payload bytes are decompressed, not wire bytes. Server-Timing app measures server handling until headers; requestId links to API logs. The remainder includes network, proxy, client scheduling and body transfer, not pure network latency.', results }, null, 2), { mode: 0o600 });
console.log(`Saved ${output}`);
if (stopped) process.exitCode = 1;
