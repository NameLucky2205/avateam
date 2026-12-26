import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

/**
 * Черновик без адресата (аудит почты 16.10.2026, H3): файл прикладывают и
 * пересылку открывают раньше, чем вписывают «Кому». Черновик для вложений
 * должен сохраняться и с пустым to, а отправка без адресата — нет.
 */
const calls = vi.hoisted(() => ({ drafts: [] as unknown[], sends: [] as unknown[] }));

vi.mock('../src/email/model.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/email/model.js')>();
  return {
    ...real,
    saveDraft: async (_v: unknown, input: unknown) => { calls.drafts.push(input); return { id: 1 }; },
    sendMessage: async (_v: unknown, input: unknown) => { calls.sends.push(input); return { id: 2 }; },
  };
});
vi.mock('../src/db.js', () => {
  const unexpected = () => { throw new Error('This route test must not access a database'); };
  return { pool: { query: unexpected, connect: unexpected }, bypassQuery: unexpected, bypassConnect: unexpected, tx: unexpected, runWithAccount: unexpected };
});

import { emailRouter } from '../src/email/routes.js';

function post(path: string, body: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = {
      method: 'POST', url: path, body, headers: {},
      auth: { userId: 10, accountId: 1, role: 'owner', login: 'tester', isStaff: true },
    } as unknown as Request;
    const res = { json: resolve, status: () => ({ json: resolve }) } as unknown as Response;
    emailRouter(req, res, (error?: unknown) => reject(error ?? new Error(`Unmatched route: ${path}`)));
  });
}

describe('черновик письма', () => {
  it('сохраняется без адресата — к нему можно приложить файл', async () => {
    await post('/mail/drafts', { to: '', subject: 'Fwd: акт', text: '', forwardOf: 7 });
    expect(calls.drafts).toHaveLength(1);
    expect(calls.drafts[0]).toMatchObject({ to: '', forwardOf: 7 });
  });

  it('отправка без адресата по-прежнему отклоняется', async () => {
    await expect(post('/mail/send', { to: '', subject: 's', text: '' })).rejects.toBeTruthy();
    expect(calls.sends).toHaveLength(0);
  });
});
