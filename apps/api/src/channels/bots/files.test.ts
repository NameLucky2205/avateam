import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadFile, fileName, MAX_FILE_BYTES } from './files.js';

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([1, 2, 3])); return; }
    if (req.url === '/big') { res.writeHead(200, { 'content-length': String(MAX_FILE_BYTES + 1) }).end(); return; }
    if (req.url === '/hop') { res.writeHead(302, { location: '/ok' }).end(); return; }
    if (req.url === '/evil') { res.writeHead(302, { location: 'file:///etc/passwd' }).end(); return; }
    if (req.url === '/evil-meta') { res.writeHead(302, { location: 'https://169.254.169.254/latest/meta-data/' }).end(); return; }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

describe('downloadFile', () => {
  it('скачивает файл и тип содержимого; идёт по перенаправлению', async () => {
    expect(await downloadFile(`${base}/ok`)).toEqual({ data: Buffer.from([1, 2, 3]), mime: 'image/png' });
    expect((await downloadFile(`${base}/hop`)).data).toEqual(Buffer.from([1, 2, 3]));
  });

  it('больше предела — отказ, не читая тело', async () => {
    await expect(downloadFile(`${base}/big`)).rejects.toMatchObject({ code: 'TOO_BIG' });
  });

  it('не https (file://, ftp://) и частные/metadata IP — отказ, в том числе после перенаправления', async () => {
    await expect(downloadFile('ftp://example.com/x')).rejects.toMatchObject({ code: 'BAD_URL' });
    await expect(downloadFile(`${base}/evil`)).rejects.toMatchObject({ code: 'BAD_URL' });
    await expect(downloadFile(`${base}/evil-meta`)).rejects.toMatchObject({ code: 'BAD_URL' });
    await expect(downloadFile('https://169.254.169.254/latest/meta-data/')).rejects.toMatchObject({ code: 'BAD_URL' });
    await expect(downloadFile('https://10.0.0.1/internal')).rejects.toMatchObject({ code: 'BAD_URL' });
    await expect(downloadFile(`${base}/missing`)).rejects.toMatchObject({ code: 'HTTP_404' });
  });
});

describe('fileName', () => {
  it('имя от клиента — как есть; без имени — вид, номер сообщения и расширение по типу', () => {
    expect(fileName({ kind: 'file', ref: 'x', name: 'акт.pdf' }, null, 10, 0)).toBe('акт.pdf');
    expect(fileName({ kind: 'photo', ref: 'x' }, 'image/jpeg', 10, 0)).toBe('фото-10-1.jpg');
    expect(fileName({ kind: 'voice', ref: 'x', mime: 'audio/ogg' }, null, 7, 1)).toBe('голосовое-7-2.ogg');
    expect(fileName({ kind: 'video', ref: 'x' }, 'application/x-unknown', 7, 0)).toBe('видео-7-1');
  });
});
