import { describe, it, expect } from 'vitest';
import type { Db } from '../db.js';
import { claimMailbox, fallbackAddress } from './mailbox-claim.js';

/**
 * Аудит почты 16.10.2026, M13: ON CONFLICT (account_id, email_address)
 * DO UPDATE … RETURNING возвращал ЧУЖОЙ ящик, если адрес по логину уже занят.
 * Здесь таблица email_mailboxes — в памяти: проверяем, что чужой ящик не
 * отдаётся никогда.
 */
function fakeDb(rows: Array<{ id: number; userId: number; address: string }>): Db {
  let nextId = 100;
  return {
    async query(text: string, params?: unknown[]) {
      const p = params ?? [];
      if (text.includes('INSERT INTO email_mailboxes')) {
        const [, userId, address] = p as [number, number, string];
        if (rows.some((r) => r.address === address)) return { rows: [], rowCount: 0 } as never;
        const row = { id: nextId++, userId, address };
        rows.push(row);
        return { rows: [{ id: row.id }], rowCount: 1 } as never;
      }
      const [, address] = p as [number, string];
      const found = rows.filter((r) => r.address === address).map((r) => ({ id: r.id, userId: r.userId }));
      return { rows: found, rowCount: found.length } as never;
    },
  };
}

const base = { accountId: 1, displayName: null };

describe('claimMailbox', () => {
  it('свободный адрес — новый ящик', async () => {
    const db = fakeDb([]);
    expect(await claimMailbox(db, { ...base, userId: 7, address: 'ivanov@avateam.ru', explicit: false }))
      .toEqual({ id: 100, address: 'ivanov@avateam.ru' });
  });

  it('свой адрес — тот же ящик', async () => {
    const db = fakeDb([{ id: 5, userId: 7, address: 'ivanov@avateam.ru' }]);
    expect(await claimMailbox(db, { ...base, userId: 7, address: 'ivanov@avateam.ru', explicit: false }))
      .toEqual({ id: 5, address: 'ivanov@avateam.ru' });
  });

  it('адрес по логину занят другим — запасной user<id>@, чужой ящик не отдаётся', async () => {
    const db = fakeDb([{ id: 5, userId: 3, address: 'ivanov@avateam.ru' }]);
    const got = await claimMailbox(db, { ...base, userId: 7, address: 'ivanov@avateam.ru', explicit: false });
    expect(got.id).not.toBe(5);
    expect(got.address).toBe('user7@avateam.ru');
  });

  it('адрес, введённый администратором, занят — 409', async () => {
    const db = fakeDb([{ id: 5, userId: 3, address: 'sales@avateam.ru' }]);
    await expect(claimMailbox(db, { ...base, userId: 7, address: 'sales@avateam.ru', explicit: true }))
      .rejects.toMatchObject({ status: 409 });
  });

  it('запасной адрес тоже чужой — 409, а не чужой ящик', async () => {
    const db = fakeDb([
      { id: 5, userId: 3, address: 'ivanov@avateam.ru' },
      { id: 6, userId: 4, address: 'user7@avateam.ru' },
    ]);
    await expect(claimMailbox(db, { ...base, userId: 7, address: 'ivanov@avateam.ru', explicit: false }))
      .rejects.toMatchObject({ status: 409 });
  });

  it('запасной адрес — на том же домене', () => {
    expect(fallbackAddress('a@example.com', 12)).toBe('user12@example.com');
  });
});
