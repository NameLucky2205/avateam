import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Отдача файла хранилища без базы: настоящий express на случайном порту и
 * хранилище во временном каталоге. Главное — файла нет на диске, а процесс
 * жив и отвечает 410 (раньше голый .pipe(res) ронял весь API).
 */
const dir = mkdtempSync(path.join(tmpdir(), 'avateam-files-'));
process.env.FILES_DIR = dir;

let server: Server;
let base = '';
let storedKey = '';

beforeAll(async () => {
  const express = (await import('express')).default;
  const { putFile } = await import('./storage.js');
  const { sendStoredFile } = await import('./send-stored.js');
  storedKey = (await putFile(Buffer.from('договор'))).storageKey;
  const app = express();
  app.get('/file/:key', (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="x.docx"');
    sendStoredFile(res, req.params.key === 'ok' ? storedKey : 'aa/bb/нет-такого');
  });
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('sendStoredFile', () => {
  it('отдаёт содержимое файла', async () => {
    const res = await fetch(`${base}/file/ok`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('договор');
  });

  it('файла нет на диске — 410 с понятной ошибкой, процесс жив, «скачать как» снят', async () => {
    const res = await fetch(`${base}/file/missing`);
    expect(res.status).toBe(410);
    expect(res.headers.get('content-disposition')).toBeNull();
    expect(await res.json()).toEqual({ error: 'Содержимое файла недоступно' });
    // Сервер продолжает отвечать после ошибки потока.
    expect((await fetch(`${base}/file/ok`)).status).toBe(200);
  });
});
