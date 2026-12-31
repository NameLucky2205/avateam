import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getRecord: vi.fn(),
  putFile: vi.fn(),
  readStored: vi.fn(),
  fileExists: vi.fn(),
  sendStoredFile: vi.fn(),
  getAttachmentVersion: vi.fn(),
  addUploadedAttachment: vi.fn(),
  attachmentForViewer: vi.fn(),
  ownMailboxId: vi.fn(),
  addDraftAttachment: vi.fn(),
}));

vi.mock('../records.js', async (orig) => {
  const actual = await orig<typeof import('../records.js')>();
  return { ...actual, getRecord: mocks.getRecord };
});
vi.mock('../files/storage.js', async (orig) => {
  const actual = await orig<typeof import('../files/storage.js')>();
  return { ...actual, putFile: mocks.putFile, readStored: mocks.readStored, exists: mocks.fileExists };
});
vi.mock('../files/send-stored.js', () => ({
  sendStoredFile: mocks.sendStoredFile,
}));
vi.mock('../files/attachment-versions.js', async (orig) => {
  const actual = await orig<typeof import('../files/attachment-versions.js')>();
  return { ...actual, getAttachmentVersion: mocks.getAttachmentVersion };
});
vi.mock('../files/record-attachments.js', async (orig) => {
  const actual = await orig<typeof import('../files/record-attachments.js')>();
  return { ...actual, addUploadedAttachment: mocks.addUploadedAttachment };
});
vi.mock('../email/model.js', async (orig) => {
  const actual = await orig<typeof import('../email/model.js')>();
  return {
    ...actual,
    attachmentForViewer: mocks.attachmentForViewer,
    ownMailboxId: mocks.ownMailboxId,
  };
});
vi.mock('../email/compose-attachments.js', async (orig) => {
  const actual = await orig<typeof import('../email/compose-attachments.js')>();
  return { ...actual, addDraftAttachment: mocks.addDraftAttachment };
});

import { recordExtrasRouter } from '../routes/record-extras-routes.js';
import { emailRouter } from '../email/routes.js';
import { cleanFilename } from '../files/record-attachments.js';

async function withServer(
  mount: (app: express.Express) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use((req, _res, next) => {
    req.auth = {
      sessionId: 1, accountId: 1, userId: 7, login: 'qa', name: 'QA', role: 'admin', isStaff: true,
    };
    next();
  });
  mount(app);
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message });
  });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(base);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRecord.mockResolvedValue({ id: 42, rights: { edit: true, comment: true } });
  mocks.putFile.mockResolvedValue({ storageKey: 'aa/bb', sha256: 'a'.repeat(64), size: 12 });
  mocks.fileExists.mockResolvedValue(true);
  mocks.sendStoredFile.mockImplementation((res: express.Response) => { res.end('ok'); });
  mocks.addUploadedAttachment.mockImplementation(async (args) => ({
    id: 101, filename: args.filename, mimeType: args.mimeType, sizeBytes: args.sizeBytes,
  }));
  mocks.ownMailboxId.mockResolvedValue(5);
  mocks.addDraftAttachment.mockImplementation(async (_mailboxId, _draftId, file) => ({
    id: 201, filename: file.name, mimeType: file.mimeType ?? 'application/octet-stream', size: file.content.length,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Wave 1 QA security regressions (W7-BUG-04, W7-BUG-05, W6-02)', () => {
  it('W7-BUG-04 / #412: POST /api/records/:id/attachments и download очищают path traversal, но сохраняют .env, a..b.pdf и расширение длинных имён', async () => {
    const assertSafeName = (name: string) => {
      expect(name).not.toContain('/');
      expect(name).not.toContain('\\');
      expect(name).not.toBe('.');
      expect(name).not.toBe('..');
    };
    await withServer(
      (app) => app.use('/api', recordExtrasRouter),
      async (base) => {
        const res = await fetch(`${base}/api/records/42/attachments?name=${encodeURIComponent('../../etc/passwd.txt')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'x-file-type': 'text/plain' },
          body: 'hello world!',
        });
        expect(res.status).toBe(201);
        const body = await res.json() as { filename: string };
        expect(body.filename).toBe('passwd.txt');
        assertSafeName(body.filename);
        expect(mocks.addUploadedAttachment).toHaveBeenCalledWith(expect.objectContaining({
          filename: 'passwd.txt',
        }));

        const nulRes = await fetch(`${base}/api/records/42/attachments?name=${encodeURIComponent('..\\dir\\act\u0000\r\n.pdf')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'x-file-type': 'application/pdf' },
          body: '%PDF-1.4',
        });
        expect(nulRes.status).toBe(201);
        const nulName = (await nulRes.json() as { filename: string }).filename;
        expect(nulName).toBe('act.pdf');
        assertSafeName(nulName);

        const envRes = await fetch(`${base}/api/records/42/attachments?name=${encodeURIComponent('../../.env')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'x-file-type': 'text/plain' },
          body: 'PORT=4000',
        });
        expect(envRes.status).toBe(201);
        const envName = (await envRes.json() as { filename: string }).filename;
        expect(envName).toBe('.env');
        assertSafeName(envName);

        const dotRes = await fetch(`${base}/api/records/42/attachments?name=${encodeURIComponent('..')}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: 'abc',
        });
        expect(dotRes.status).toBe(201);
        const dotName = (await dotRes.json() as { filename: string }).filename;
        expect(dotName).toBe('file');
        assertSafeName(dotName);

        // Даже если в БД осталась устаревшая запись с path traversal — Content-Disposition чист.
        mocks.getAttachmentVersion.mockResolvedValueOnce({
          id: 77, filename: '.._.._etc/../../.secret..txt', mimeType: 'text/plain', storageKey: 'aa/bb',
        });
        const dl = await fetch(`${base}/api/attachments/77/download`);
        expect(dl.status).toBe(200);
        const cd = dl.headers.get('content-disposition') ?? '';
        expect(cd).toBe("attachment; filename*=UTF-8''.secret..txt");
        const decodedCdName = decodeURIComponent(cd.replace(/^attachment;\s*filename\*=UTF-8''/, ''));
        assertSafeName(decodedCdName);
      },
    );
  });

  it('#412: cleanFilename сохраняет .env, .gitignore, a..b.pdf и расширение при обрезке >200 символов, защищая от path traversal', () => {
    expect(cleanFilename('.env')).toBe('.env');
    expect(cleanFilename('.gitignore')).toBe('.gitignore');
    expect(cleanFilename('a..b.pdf')).toBe('a..b.pdf');
    expect(cleanFilename('Договор..финал.pdf')).toBe('Договор..финал.pdf');
    expect(cleanFilename('../../etc/passwd.txt')).toBe('passwd.txt');
    expect(cleanFilename('a\\b.pdf')).toBe('b.pdf');
    expect(cleanFilename('.')).toBe('file');
    expect(cleanFilename('..')).toBe('file');

    const longPdf = `${'a'.repeat(206)}.pdf`;
    expect(longPdf.length).toBe(210);
    const cleanedLong = cleanFilename(longPdf);
    expect(cleanedLong.length).toBe(200);
    expect(cleanedLong.endsWith('.pdf')).toBe(true);
    expect(cleanedLong).toBe(`${'a'.repeat(196)}.pdf`);
  });

  it('W7-BUG-05: вложения почты принудительно сводят image/svg+xml и HTML/JS к application/octet-stream при загрузке и скачивании', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    await withServer(
      (app) => app.use('/api', emailRouter),
      async (base) => {
        // 1. Загрузка SVG/HTML/JS в черновик письма
        for (const dangerousMime of ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/javascript', 'image/png']) {
          mocks.addDraftAttachment.mockClear();
          const up = await fetch(`${base}/api/mail/drafts/15/attachments?name=qa-xss.svg`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream', 'x-file-type': dangerousMime },
            body: svg,
          });
          expect(up.status).toBe(201);
          expect(mocks.addDraftAttachment).toHaveBeenCalledWith(
            5,
            15,
            expect.objectContaining({ mimeType: 'application/octet-stream' }),
          );
        }

        // 2. Скачивание qa-xss.svg даже если в БД сохранился mime_type = image/svg+xml
        mocks.attachmentForViewer.mockResolvedValueOnce({
          id: 99, filename: 'qa-xss.svg', mimeType: 'image/svg+xml', storageKey: 'aa/svg',
        });
        mocks.readStored.mockResolvedValueOnce(svg);
        const dl = await fetch(`${base}/api/mail/attachments/99/download`);
        expect(dl.status).toBe(200);
        expect(dl.headers.get('content-type')).toBe('application/octet-stream');
        expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
        expect(dl.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''qa-xss.svg");

        // 3. Безопасный PDF при скачивании сохраняет application/pdf
        mocks.attachmentForViewer.mockResolvedValueOnce({
          id: 100, filename: 'contract.pdf', mimeType: 'application/pdf', storageKey: 'aa/pdf',
        });
        mocks.readStored.mockResolvedValueOnce(Buffer.from('%PDF-1.4'));
        const pdfDl = await fetch(`${base}/api/mail/attachments/100/download`);
        expect(pdfDl.status).toBe(200);
        expect(pdfDl.headers.get('content-type')).toBe('application/pdf');
        expect(pdfDl.headers.get('x-content-type-options')).toBe('nosniff');
        expect(pdfDl.headers.get('content-disposition')).toBe("attachment; filename*=UTF-8''contract.pdf");
      },
    );
  });

  it('W6-02: deploy/nginx-security-headers.conf задаёт полный набор заголовков и proxy_hide_header для /api/*', () => {
    const prodNginxUrl = new URL('../../../../deploy/nginx-security-headers.conf', import.meta.url);
    const ossNginxUrl = new URL('../../../../deploy-oss/nginx.conf', import.meta.url);
    const hasProdNginx = existsSync(prodNginxUrl);
    const conf = readFileSync(hasProdNginx ? prodNginxUrl : ossNginxUrl, 'utf8');
    expect(conf).toContain('server_tokens off;');
    if (hasProdNginx) {
      expect(conf).toContain('add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;');
      expect(conf).toContain('add_header X-Frame-Options "SAMEORIGIN" always;');
    } else {
      expect(conf).toContain('add_header X-Frame-Options "DENY" always;');
    }
    expect(conf).toContain('add_header X-Content-Type-Options "nosniff" always;');
    expect(conf).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;');
    expect(conf).toContain('Permissions-Policy "camera=(), microphone=(), geolocation=()');
    expect(conf).toContain('add_header Content-Security-Policy "');

    const hiddenHeaders = [
      ...(hasProdNginx ? ['Strict-Transport-Security', 'Content-Security-Policy'] : []),
      'Referrer-Policy',
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Permissions-Policy',
    ];
    for (const header of hiddenHeaders) {
      expect(conf).toContain(`proxy_hide_header ${header};`);
    }
  });
});
