import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Аудит почты 16.10.2026, M1: письмо в ящик поддержки от нового клиента
 * оставалось без контакта — связывание по адресу шло ДО того, как конвейер
 * обращений заводил контакт. Теперь после маршрутизации письмо связывается
 * с клиентом обращения. Здесь — без базы, на подменённом пуле.
 */
const state = vi.hoisted(() => ({ queries: [] as Array<{ sql: string; args: unknown[] }>, contactId: 77 as number | null, linked: true }));

vi.mock('../src/db.js', () => ({
  runWithAccount: (_acc: number, fn: () => unknown) => fn(),
  pool: {
    query: async (sql: string, args: unknown[]) => {
      state.queries.push({ sql, args });
      if (sql.includes('FROM records WHERE id')) return { rows: state.contactId == null ? [] : [{ contactId: state.contactId }], rowCount: 1 };
      if (sql.includes('UPDATE email_messages')) return { rows: state.linked ? [{ id: 5 }] : [], rowCount: state.linked ? 1 : 0 };
      return { rows: [], rowCount: 1 };
    },
  },
}));

import { linkMessageToRecordContact } from '../src/email/contact-link.js';

const msg = { subject: 'Не работает', text: 'Помогите', fromName: 'Клиент', fromEmail: 'new@client.ru', direction: 'in' as const };

beforeEach(() => {
  state.queries.length = 0;
  state.contactId = 77;
  state.linked = true;
});

describe('письмо поддержки → клиент обращения', () => {
  it('письмо получает контакт обращения и попадает в его историю', async () => {
    expect(await linkMessageToRecordContact(1, 5, 900, msg)).toBe(77);
    const update = state.queries.find((q) => q.sql.includes('UPDATE email_messages'));
    expect(update?.args).toEqual([5, 77, 1]);
    expect(update?.sql).toContain('contact_id IS NULL');
    expect(state.queries.some((q) => q.sql.includes('INSERT INTO record_actions'))).toBe(true);
  });

  it('у обращения нет клиента — письмо не трогаем', async () => {
    state.contactId = null;
    expect(await linkMessageToRecordContact(1, 5, 900, msg)).toBeNull();
    expect(state.queries.some((q) => q.sql.includes('UPDATE email_messages'))).toBe(false);
  });

  it('у письма уже есть контакт — не перезаписываем и в ленту второй раз не пишем', async () => {
    state.linked = false;
    expect(await linkMessageToRecordContact(1, 5, 900, msg)).toBeNull();
    expect(state.queries.some((q) => q.sql.includes('INSERT INTO record_actions'))).toBe(false);
  });
});
