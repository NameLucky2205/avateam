import { once } from 'node:events';
import type { Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installRequestParsers, MCP_JSON_BODY_LIMIT } from './request-parsers.js';
import { MCP_ATTACHMENT_MAX_BYTES, validateAttachmentInput } from '../mcp/attachment-tools.js';

const MiB = 1024 * 1024;

describe('MCP JSON body limit (#736)', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = express();
    installRequestParsers(app, ['https://erp.example.test']);
    app.post('/api/mcp', (req, res) => {
      const body = req.body as { params?: { arguments?: { filename: string; mimeType: string; contentBase64: string } } };
      const attach = body?.params?.arguments;
      if (attach?.contentBase64) {
        const validated = validateAttachmentInput(attach);
        res.status(200).json({ ok: true, decodedBytes: validated.buffer.length, filename: validated.filename });
        return;
      }
      res.status(200).json({ ok: true, hasBody: Boolean(req.body) });
    });
    app.post('/api/mcp/keys', (_req, res) => res.status(200).json({ ok: true }));
    app.post('/api/other', (_req, res) => res.status(200).json({ ok: true }));
    const onError: ErrorRequestHandler = (err, _req, res, _next) => {
      const status = (err as { type?: string; status?: number }).type === 'entity.too.large'
        ? 413
        : ((err as { status?: number }).status ?? 500);
      res.status(status).json({ error: (err as Error).message });
    };
    app.use(onError);

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test HTTP server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function buildAttachRpcPayload(byteSize: number): string {
    const pdfContent = Buffer.alloc(byteSize, 0x25); // '%'
    return JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'attach_file',
        arguments: {
          recordId: 42,
          filename: 'report.pdf',
          mimeType: 'application/pdf',
          contentBase64: pdfContent.toString('base64'),
        },
      },
    });
  }

  it('MCP_JSON_BODY_LIMIT вмещает base64-кодированный файл на 5 МБ с конвертом JSON-RPC', () => {
    const maxBase64Bytes = Math.ceil(MCP_ATTACHMENT_MAX_BYTES / 3) * 4;
    expect(MCP_JSON_BODY_LIMIT).toBeGreaterThan(maxBase64Bytes + 256 * 1024);
    expect(MCP_JSON_BODY_LIMIT).toBeLessThanOrEqual(16 * MiB);
  });

  it('принимает на POST /api/mcp (и ?mode=code) PDF 4 МиБ и 5 МиБ в base64 (>5 МБ JSON)', async () => {
    for (const [size, path] of [[4 * MiB, '/api/mcp'], [MCP_ATTACHMENT_MAX_BYTES, '/api/mcp?mode=code']] as const) {
      const payload = buildAttachRpcPayload(size);
      expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(5 * MiB);

      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, decodedBytes: size, filename: 'report.pdf' });
    }
  });

  it('принимает на POST /api/mcp сжатый gzip JSON с вложением 5 МиБ', async () => {
    const payload = buildAttachRpcPayload(MCP_ATTACHMENT_MAX_BYTES);
    const compressed = gzipSync(Buffer.from(payload, 'utf8'));

    const res = await fetch(`${baseUrl}/api/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
      },
      body: compressed,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, decodedBytes: MCP_ATTACHMENT_MAX_BYTES, filename: 'report.pdf' });
  });

  it('отклоняет на POST /api/mcp тело сверх MCP_JSON_BODY_LIMIT (HTTP 413)', async () => {
    const oversized = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'a'.repeat(MCP_JSON_BODY_LIMIT + 1024) });
    const res = await fetch(`${baseUrl}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversized,
    });
    expect(res.status).toBe(413);
  });

  it('сохраняет глобальный лимит 5 МБ на прочих маршрутах, включая /api/mcp/keys и /api/other', async () => {
    const body533MiB = buildAttachRpcPayload(4 * MiB);
    expect(Buffer.byteLength(body533MiB, 'utf8')).toBeGreaterThan(5 * MiB);

    for (const path of ['/api/other', '/api/mcp/keys']) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body533MiB,
      });
      expect(res.status).toBe(413);
    }
  });
});
