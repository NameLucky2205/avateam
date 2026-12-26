// Завести почтовый ящик сотруднику, не отдав ему чужой.
//
// Было (QA-аудит почты 16.10.2026, M13): ящик заводился так:
//   INSERT … ON CONFLICT (account_id, email_address) DO UPDATE … RETURNING id
// Если адрес по логину уже принадлежал другому сотруднику (два «ivanov» в
// разные годы, переименованный ящик), конфликт молча возвращал ЧУЖОЙ ящик —
// и новый человек читал чужую почту, а его письма ложились туда же. Заодно
// затиралось отображаемое имя владельца.
//
// Стало: вставка ON CONFLICT DO NOTHING, затем проверка владельца. Свой — тот
// же ящик; чужой — для автоматического адреса берём user<id>@домен (он
// уникален по id), для адреса, который ввёл администратор, — ошибка 409.

import type { Db } from '../db.js';
import { t } from '@avateam/shared';

export interface MailboxClaim {
  accountId: number;
  userId: number;
  address: string;
  displayName: string | null;
  /** Адрес ввёл человек: при конфликте — ошибка, а не подмена адреса. */
  explicit: boolean;
}

function conflict(address: string): Error {
  return Object.assign(new Error(t('Адрес {v0} уже занят другим сотрудником', { v0: address })), { status: 409 });
}

/** Запасной адрес по id: user<id>@тот-же-домен. */
export function fallbackAddress(address: string, userId: number): string {
  const domain = address.includes('@') ? address.slice(address.lastIndexOf('@') + 1) : 'avateam.ru';
  return `user${userId}@${domain}`;
}

/** Вставить адрес или найти его, если он уже наш. null — адрес чужой. */
async function tryClaim(db: Db, c: MailboxClaim, address: string): Promise<number | null> {
  const inserted = (await db.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, email_address) DO NOTHING
     RETURNING id`,
    [c.accountId, c.userId, address, c.displayName]
  )).rows[0] as { id: number } | undefined;
  if (inserted) return Number(inserted.id);

  const existing = (await db.query(
    `SELECT id, user_id AS "userId" FROM email_mailboxes WHERE account_id = $1 AND email_address = $2`,
    [c.accountId, address]
  )).rows[0] as { id: number; userId: number } | undefined;
  if (existing && Number(existing.userId) === c.userId) return Number(existing.id);
  return null;
}

/**
 * Ящик сотрудника с адресом c.address — или с запасным, если адрес чужой.
 * Возвращает id ящика и адрес, который ему достался.
 */
export async function claimMailbox(db: Db, c: MailboxClaim): Promise<{ id: number; address: string }> {
  const own = await tryClaim(db, c, c.address);
  if (own != null) return { id: own, address: c.address };
  if (c.explicit) throw conflict(c.address);

  const spare = fallbackAddress(c.address, c.userId);
  const spareId = spare === c.address ? null : await tryClaim(db, c, spare);
  if (spareId == null) throw conflict(spare);
  return { id: spareId, address: spare };
}
