import { once } from 'node:events';
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassQuery, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createCaptureToken, revokeCaptureToken } from '../src/bugs/external-capture.js';
import { deleteBugFile } from '../src/bugs/files.js';
import { installRequestParsers } from '../src/http/request-parsers.js';

const MiB = 1024 * 1024;
const external = '/api/bug-capture/external';
const stand = 'https://stage.example.test';
const web = 'https://erp.example.test';
const extension = 'chrome-extension://' + 'a'.repeat(32);
let server: Server;
let url: string;

beforeAll(async () => {
  vi.stubEnv('BUG_CAPTURE_ALLOWED_ORIGINS', stand);
  vi.stubEnv('BUG_CAPTURE_STAND_USER_ID', '');
  const app = express();
  installRequestParsers(app, [web]);
  app.post('/api/other', (_req, res) => res.sendStatus(200));
  const fail: ErrorRequestHandler = (err, _req, res, _next) => {
    res.sendStatus(err.status ?? 500);
  };
  app.use(fail);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Не удалось открыть TCP-порт');
  url = 'http://127.0.0.1:' + address.port;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

function post(body: string, token?: string, origin?: string, path = external) {
  return fetch(url + path, {
    method: 'POST', body,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
  });
}

describe('Приём внешних репортов через серверные обработчики (#462, #463, #465)', () => {
  it('обрабатывает OPTIONS только для разрешённых стендов, не расширяет CORS остального API', async () => {
    const preflight = (path: string, origin: string) => fetch(url + path, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type' },
    });
    const allowed = await preflight(external, stand);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(stand);
    expect(allowed.headers.get('access-control-max-age')).toBe('600');
    expect(allowed.headers.get('access-control-allow-headers')).toMatch(/authorization, content-type/i);
    expect(allowed.headers.get('vary')).toContain('Origin');
    for (const origin of [web, 'https://foreign.example', 'null', extension]) {
      const denied = await preflight(external, origin);
      expect(denied.headers.get('access-control-allow-origin')).toBeNull();
      expect(denied.headers.get('vary')).toContain('Origin');
    }
    expect((await preflight('/api/other', stand)).headers.get('access-control-allow-origin')).toBeNull();
    expect((await preflight('/api/other', web)).headers.get('access-control-allow-origin')).toBe(web);
  });

  it.each([[6, 401], [20, 401], [30, 413]])('внешний JSON в %d МБ без токена → %d', async (size, status) => {
    const response = await post('{"videoBase64":"' + 'a'.repeat(size * MiB - 18) + '"}');
    expect(response.status).toBe(status);
  });

  it('сохраняет ограничение 5 МБ на прочих маршрутах', async () => {
    expect((await post(JSON.stringify({ value: 'a'.repeat(6 * MiB) }), undefined, web, '/api/other')).status).toBe(413);
    expect((await post('{}', undefined, web, '/api/other')).status).toBe(200);
  });

  it('создаёт задачу с большим WebM только с действующим ключом и его точным адресом', async () => {
    const acc = await accountId();
    const owner = (await bypassQuery(
      "SELECT id FROM users WHERE account_id=$1 AND role='owner' AND status='active' AND is_staff ORDER BY id LIMIT 1",
      [acc],
    )).rows[0];
    const viewer = { userId: Number(owner.id), role: 'owner' as const, isStaff: true };
    const { token, item } = await runWithAccount(acc, () =>
      createCaptureToken(viewer, { name: 'QA HTTP extension', allowedOrigins: [extension] }));
    let created: { id: number; taskId: number } | undefined;
    try {
      for (const origin of [undefined, stand, web, 'https://foreign.example']) {
        const response = await post('{}', token, origin);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'origin_denied' });
        expect(response.headers.get('access-control-allow-origin')).toBeNull();
      }
      const video = Buffer.alloc(6 * MiB);
      video.set([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);
      const success = await post(JSON.stringify({
        description: 'Проверка внешнего репорта с видео',
        videoBase64: video.toString('base64'),
        videoFilename: 'qa.webm',
        diagnostics: { recordingDurationSec: 120 },
      }), token, extension);
      expect(success.status).toBe(201);
      created = await success.json() as { id: number; taskId: number };
      expect(success.headers.get('access-control-allow-origin')).toBe(extension);
      const result = await bypassQuery(
        `SELECT a.filename, a.size_bytes::int AS bytes, s.state
           FROM record_attachments a JOIN dev_intake_state s ON s.record_id=a.record_id
           JOIN bug_report_files f ON f.report_id=$1 AND f.storage_key=a.storage_key
          WHERE a.record_id=$2 AND a.source='bug_report'`, [created.id, created.taskId]);
      expect(result.rows).toEqual([{ filename: 'qa.webm', bytes: video.length, state: 'open' }]);
      await bypassQuery("UPDATE bug_capture_tokens SET expires_at=now() - interval '1 minute' WHERE id=$1", [item.id]);
      expect((await post('{}', token, extension)).status).toBe(401);
      await bypassQuery("UPDATE bug_capture_tokens SET expires_at=now() + interval '1 day' WHERE id=$1", [item.id]);
      await runWithAccount(acc, () => revokeCaptureToken(viewer, item.id));
      expect((await post('{}', token, extension)).status).toBe(401);
    } finally {
      if (created) {
        const { id, taskId } = created;
        await bypassQuery('DELETE FROM record_attachments WHERE record_id=$1', [taskId]);
        const files = await bypassQuery('SELECT id FROM bug_report_files WHERE report_id=$1', [id]);
        for (const file of files.rows) await runWithAccount(acc, () => deleteBugFile(id, Number(file.id)));
        await bypassQuery('DELETE FROM bug_reports WHERE id=$1', [id]);
        await bypassQuery('DELETE FROM dev_intake_state WHERE record_id=$1', [taskId]);
        await bypassQuery('DELETE FROM records WHERE id=$1', [taskId]);
      }
      await bypassQuery('DELETE FROM bug_capture_tokens WHERE id=$1', [item.id]);
    }
  }, 20_000);
});
