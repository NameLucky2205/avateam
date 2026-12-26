/**
 * Loopback-стенд SEC-02 для оставшегося входа экспорта.
 * Это не API и не обход авторизации: процесс проверяет ту же схему,
 * что `recordExportIdsSchema.parse(body.ids)` на POST /api/records/export,
 * за express.json с тем же пределом 5mb. Слушает лишь 127.0.0.1.
 * Запускать с --max-old-space-size=64.
 */
import v8 from 'node:v8';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { recordExportIdsSchema } from '../bounded-array.js';
import { zodMessage } from '../../zod-message.js';

const BODY_LIMIT = 5 * 1024 * 1024;
const ELEMENTS = 900_000;

function invalidIdsPayload(count: number): string {
  const parts = new Array<string>(count);
  for (let i = 0; i < count; i++) parts[i] = 'null';
  return `{"ids":[${parts.join(',')}]}`;
}

const app = express();
app.use(express.json({ limit: '5mb' }));
app.post('/api/records/export', (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { ids?: unknown };
    recordExportIdsSchema.parse(body.ids);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: zodMessage(err), details: err.issues });
    return;
  }
  const status = typeof (err as { status?: unknown })?.status === 'number'
    ? (err as { status: number }).status
    : 500;
  const message = err instanceof Error ? err.message : 'error';
  res.status(status).json({ error: message });
});

const body = invalidIdsPayload(ELEMENTS);
const bodyBytes = Buffer.byteLength(body);
if (bodyBytes > BODY_LIMIT) {
  console.error(`payload ${bodyBytes} exceeds ${BODY_LIMIT}`);
  process.exit(2);
}

const server = app.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') {
    console.error('listen failed');
    process.exit(2);
  }
  const url = `http://127.0.0.1:${address.port}/api/records/export`;
  const started = Date.now();
  void (async () => {
    const first = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    const elapsedMs = Date.now() - started;
    const text = await first.text();
    let parsed: { error?: string; details?: unknown[] } = {};
    try {
      parsed = JSON.parse(text) as { error?: string; details?: unknown[] };
    } catch {
      parsed = {};
    }
    const follow = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"ids":[1]}',
    });
    const followText = await follow.text();
    const heap = v8.getHeapStatistics();
    const report = {
      status: first.status,
      issues: Array.isArray(parsed.details) ? parsed.details.length : null,
      error: parsed.error ?? null,
      body_bytes: bodyBytes,
      response_bytes: Buffer.byteLength(text),
      elapsed_ms: elapsedMs,
      followup_status: follow.status,
      followup_body: followText,
      exec_argv: process.execArgv,
      heap_size_limit: heap.heap_size_limit,
      heap_used: process.memoryUsage().heapUsed,
    };
    process.stdout.write(`${JSON.stringify(report)}\n`);
    server.close();
    const ok = first.status === 400
      && Array.isArray(parsed.details)
      && parsed.details.length === 1
      && follow.status === 200
      && Buffer.byteLength(text) < 8000
      && elapsedMs < 5000;
    process.exit(ok ? 0 : 1);
  })().catch((err: unknown) => {
    console.error(err instanceof Error ? err.stack ?? err.message : err);
    server.close();
    process.exit(1);
  });
});
