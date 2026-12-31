import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
}));

vi.mock('../db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db.js')>()),
  pool: { query: mocks.query },
}));

vi.mock('../metamodel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../metamodel.js')>()),
  accountId: mocks.accountId,
}));

vi.mock('./contact-visibility.js', () => ({
  contactReaderOf: async () => ({ accountId: 1, role: 'owner', userId: 7, canViewContact: true, canViewOrg: true }),
  clientCorrespondenceSql: () => 'FALSE',
  visibleContactJoinSql: () => 'LEFT JOIN records c ON FALSE',
  visibleContactOrgJoinSql: () => 'LEFT JOIN records org ON FALSE',
}));

import { getMessage, SIGNATURE_MAX_LEN } from './model.js';
import { emailRouter } from './routes.js';

describe('Почта: подпись 300 КБ, BCC черновика и валидация :id', () => {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req, _res, next) => {
    req.auth = { userId: 7, accountId: 1, role: 'owner', login: 'admin', isStaff: true } as never;
    next();
  });
  app.use('/api', emailRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'validation' });
      return;
    }
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'err' });
  });

  let server: Server;
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountId.mockResolvedValue(1);
  });

  it('PUT /api/mail/settings принимает HTML-подпись с логотипом больше 2000 символов (до SIGNATURE_MAX_LEN)', async () => {
    expect(SIGNATURE_MAX_LEN).toBe(300_000);
    const bigSignature = `<p>С уважением</p><img src="data:image/png;base64,${'A'.repeat(20_000)}" />`;

    mocks.query
      .mockResolvedValueOnce({
        rows: [{ id: 10, emailAddress: 'admin@avateam.ru', displayName: 'Админ', signature: '', settings: {} }],
      })
      .mockResolvedValueOnce({
        rows: [{ id: 10, emailAddress: 'admin@avateam.ru', displayName: 'Админ', signature: bigSignature, settings: {} }],
      });

    const res = await fetch(`${base}/api/mail/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signature: bigSignature }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { signature: string };
    expect(body.signature.length).toBe(bigSignature.length);
  });

  it('возвращает 404 на невалидные :id во всех маршрутах emailRouter без обращения к БД', async () => {
    const cases: Array<[string, string, unknown?]> = [
      ['GET', '/api/mail/attachments/abc/download'],
      ['GET', '/api/mail/messages/abc'],
      ['GET', '/api/mail/messages/0/meeting'],
      ['POST', '/api/mail/messages/abc/meeting', {}],
      ['POST', '/api/mail/messages/abc/retry'],
      ['POST', '/api/mail/messages/abc/stop'],
      ['PATCH', '/api/mail/labels/abc', { name: 'x' }],
      ['DELETE', '/api/mail/labels/-1'],
      ['POST', '/api/mail/messages/abc/label', { labelId: 1, on: true }],
      ['POST', '/api/mail/messages/abc/convert', {}],
      ['POST', '/api/mail/messages/abc/read', { read: true }],
      ['POST', '/api/mail/messages/abc/star', { starred: true }],
      ['POST', '/api/mail/messages/abc/move', { folder: 'archive' }],
      ['DELETE', '/api/mail/messages/abc'],
      ['PATCH', '/api/mail/external-accounts/abc', {}],
      ['DELETE', '/api/mail/external-accounts/abc'],
      ['PATCH', '/api/mail/imap-accounts/abc', {}],
      ['PUT', '/api/mail/imap-accounts/abc/team-feed', { teamFeed: true }],
      ['DELETE', '/api/mail/imap-accounts/abc'],
      ['POST', '/api/mail/imap-accounts/abc/sync'],
      ['PUT', '/api/mail/mailboxes/abc', {}],
      ['DELETE', '/api/mail/mailboxes/abc'],
      ['POST', '/api/mail/mailboxes/abc/sync'],
    ];

    for (const [method, path, payload] of cases) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('getMessage возвращает bcc для собственных черновиков/исходящих/отправленных и скрывает bcc на входящих', async () => {
    const baseRow = {
      id: 55,
      fromName: 'Админ',
      fromEmail: 'admin@avateam.ru',
      toAddrs: [{ name: null, email: 'to@example.com' }],
      ccAddrs: [{ name: null, email: 'cc@example.com' }],
      bccAddrs: [{ name: 'Скрытый', email: 'secret-bcc@example.com' }],
      subject: 'Тест',
      bodyText: 'Привет',
      bodyHtml: null,
      isRead: true,
      isStarred: false,
      threadId: null,
      sentAt: null,
      createdAt: '2026-12-20T10:00:00.000Z',
      hasAttachments: false,
      isClient: false,
      contactId: null,
      contactName: null,
      labelIds: [],
      mailboxEmail: null,
      sendError: null,
      deliveryUnconfirmed: false,
      sendAt: null,
      contactOrgId: null,
      contactOrgName: null,
      brand: null,
      category: null,
    };

    // Черновик → bcc возвращается
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'admin@avateam.ru', displayName: 'Админ', signature: '', settings: {} }] })
      .mockResolvedValueOnce({ rows: [{ ...baseRow, folder: 'drafts', direction: 'out' }] })
      .mockResolvedValueOnce({ rows: [] });
    const draft = await getMessage({ userId: 7, role: 'owner' }, 55);
    expect(draft?.bcc).toEqual([{ name: 'Скрытый', email: 'secret-bcc@example.com' }]);

    // Входящее письмо → bcc никогда не утекает
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 10, emailAddress: 'admin@avateam.ru', displayName: 'Админ', signature: '', settings: {} }] })
      .mockResolvedValueOnce({ rows: [{ ...baseRow, folder: 'inbox', direction: 'in' }] })
      .mockResolvedValueOnce({ rows: [] });
    const inbox = await getMessage({ userId: 7, role: 'owner' }, 55);
    expect(inbox?.bcc).toEqual([]);
  });
});
