import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #60721: письмо из «Отправленных» сервера (ответ из Outlook) связывается с
 * контактом по адресам получателей — свой адрес и служебные пропускаем,
 * подпись (нашу) в карточку клиента не переносим. Без базы, на подменённом пуле.
 */
const state = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; args: unknown[] }>,
  contacts: new Map<string, number>([['client@client.test', 77]]),
}));

vi.mock('../src/db.js', () => ({
  runWithAccount: (_acc: number, fn: () => unknown) => fn(),
  pool: {
    query: async (sql: string, args: unknown[]) => {
      state.queries.push({ sql, args });
      if (sql.includes('JOIN object_types')) {
        const id = state.contacts.get(String(args[1]));
        return { rows: id == null ? [] : [{ id }], rowCount: id == null ? 0 : 1 };
      }
      if (sql.includes('UPDATE email_messages')) return { rows: [{ id: 5 }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  },
}));

import { linkOutgoingMessageToContact } from '../src/email/contact-link.js';

const msg = { subject: 'Re: Счёт', text: 'Ответ\n--\nВладелец, тел. +7 900 000-00-00', fromName: 'Владелец', fromEmail: 'owner@owner.test' };

beforeEach(() => { state.queries.length = 0; });

describe('отправленное письмо → контакт получателя', () => {
  it('первый получатель с контактом; свой адрес и no-reply пропускаем', async () => {
    const id = await linkOutgoingMessageToContact(1, 5, ['Owner@owner.test', 'noreply@bank.test', 'Client@Client.test'], msg);
    expect(id).toBe(77);
    const lookups = state.queries.filter((q) => q.sql.includes('JOIN object_types')).map((q) => q.args[1]);
    expect(lookups).toEqual(['client@client.test']);
    const feed = state.queries.find((q) => q.sql.includes('INSERT INTO record_actions'));
    expect(feed?.args[1]).toBe('out');
    // Подпись наша — телефон в карточку клиента не пишем.
    expect(state.queries.some((q) => q.sql.includes('UPDATE records'))).toBe(false);
  });

  it('ни за одним адресом нет контакта — письмо не трогаем', async () => {
    expect(await linkOutgoingMessageToContact(1, 5, ['stranger@else.test'], msg)).toBeNull();
    expect(state.queries.some((q) => q.sql.includes('UPDATE email_messages'))).toBe(false);
  });
});
