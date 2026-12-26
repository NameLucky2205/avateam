import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawUpload, templateUploadQuery } from '../upload.js';

/** Слишком большой файл шаблона — понятный текст, а не «Тело запроса слишком велико». */
let server: Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.post('/upload', rawUpload(1024, 'Файл шаблона больше предела'), (req, res) => {
    res.json({ size: (req.body as Buffer).length });
  });
  app.use((err: { status?: number; message?: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message });
  });
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => { server?.close(); });

const post = (bytes: number) => fetch(`${base}/upload`, {
  method: 'POST', body: Buffer.alloc(bytes), headers: { 'Content-Type': 'application/octet-stream' },
});

describe('rawUpload', () => {
  it('в пределах — тело приходит Buffer-ом', async () => {
    const res = await post(512);
    expect(await res.json()).toEqual({ size: 512 });
  });

  it('больше предела — 413 с человеческим текстом', async () => {
    const res = await post(4096);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Файл шаблона больше предела' });
  });
});


describe('параметры загрузки DOCX', () => {
  it('прежние клиенты могут не передавать активность', () => {
    expect(templateUploadQuery.parse({ name: 'Договор' })).toEqual({ name: 'Договор' });
  });

  it.each([['false', false], ['true', true]] as const)('isActive=%s разбирается явно', (value, expected) => {
    expect(templateUploadQuery.parse({ name: 'Договор', isActive: value }).isActive).toBe(expected);
  });

  it.each(['', '0', 'no', 'FALSE', ['false', 'true'], false])('неверный флаг %j отклоняется', (isActive) => {
    expect(templateUploadQuery.safeParse({ name: 'Договор', isActive }).success).toBe(false);
  });
});
