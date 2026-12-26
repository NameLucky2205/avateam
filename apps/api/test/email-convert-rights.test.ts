import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Аудит почты 16.10.2026, M5: конвертация письма создавала задачу, сделку,
 * договор и обращение без проверки прав на тип, контакт и организацию —
 * прямым INSERT; повторная конвертация в обращение дописывала письмо ещё раз.
 * Здесь — без базы: права и база подменены, проверяем, что отказ случается
 * ДО первой записи.
 */
const state = vi.hoisted(() => ({
  allowed: new Set<string>(), writes: [] as string[], existingTicket: null as number | null,
  existingContact: null as number | null, lastData: {} as Record<string, unknown>, ingested: 0, created: 0, own: [] as string[],
}));

vi.mock('../src/permissions.js', () => ({
  can: async (type: string, _role: string, action: string) => state.allowed.has(`${type}:${action}`),
}));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../src/user-timezone.js', () => ({ userTimezone: async () => 'Europe/Moscow' }));
vi.mock('../src/email/model.js', () => ({
  getMessage: async () => ({ id: 5, subject: 'Заявка', bodyText: 'Хотим подключиться' }),
}));
vi.mock('../src/records.js', () => ({
  createRecord: async (input: { data: Record<string, unknown> }) => { state.lastData = input.data; state.created += 1; return { id: 900 }; },
}));
vi.mock('../src/channels/inbound.js', () => ({
  resolveObjectType: async () => ({ id: 11 }),
  findOrCreateContact: async () => { state.writes.push('contact'); return 70; },
  ingestInbound: async () => { state.ingested += 1; return { contactId: 70, recordId: 901 }; },
}));
const client = {
  query: async (sql: string) => {
    if (/^\s*(INSERT|UPDATE)/i.test(sql)) state.writes.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
    if (sql.includes("lower(btrim(data->>'email'))")) return { rows: state.existingContact ? [{ id: state.existingContact }] : [] };
    if (sql.includes("key='counterparty'")) return { rows: [{ id: 12 }] };
    return { rows: [] };
  },
};
vi.mock('../src/db.js', () => ({
  tx: async (fn: (c: typeof client) => unknown) => fn(client),
  pool: {
    query: async (sql: string) => {
      if (sql.includes('FROM record_actions')) return { rows: state.existingTicket ? [{ record_id: state.existingTicket }] : [] };
      if (sql.includes('FROM email_messages m')) return { rows: [{ messageId: '<m1@client.ru>', via: null }] };
      if (sql.includes('FROM email_imap_accounts')) return { rows: state.own.map((email) => ({ email })) };
      if (/^\s*(INSERT|UPDATE)/i.test(sql)) state.writes.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
      return { rows: [] };
    },
  },
}));

import { convertMessage, defaultDueAt } from '../src/email/convert.js';

const viewer = { userId: 3, role: 'member' };
const input = { nextAction: 'Позвонить клиенту', title: 'Подключение', contactName: 'Клиент', contactEmail: 'new@client.ru' };

beforeEach(() => {
  state.allowed = new Set();
  state.writes.length = 0;
  state.existingTicket = null;
  state.existingContact = null;
  state.ingested = 0;
  state.created = 0;
  state.own = [];
});

describe('права конвертации письма', () => {
  it('не создаёт контакт или организацию при отсутствии следующего действия сделки', async () => {
    state.allowed = new Set(['deal:create', 'contact:create', 'counterparty:create']);
    await expect(convertMessage(viewer, 5, { ...input, target: 'deal', nextAction: '  ', companyName: 'Новая организация' }))
      .rejects.toMatchObject({ status: 400, code: 'deal_incomplete' });
    expect(state.writes).toEqual([]);
    expect(state.created).toBe(0);
  });
  it('передаёт указанное следующее действие в данные новой сделки', async () => {
    state.allowed = new Set(['deal:create']);
    await convertMessage(viewer, 5, { ...input, target: 'deal', withContact: false, nextAction: '  Подготовить предложение  ' });
    expect(state.lastData.next_action).toBe('Подготовить предложение');
  });
  it('нет права создавать сделки — 403 и ни одной записи', async () => {
    await expect(convertMessage(viewer, 5, { ...input, target: 'deal' })).rejects.toMatchObject({ status: 403 });
    expect(state.writes).toEqual([]);
    expect(state.created).toBe(0);
  });

  it('сделку можно, а контакта нет и заводить контакты нельзя — 403 до записи', async () => {
    state.allowed = new Set(['deal:create']);
    await expect(convertMessage(viewer, 5, { ...input, target: 'deal' })).rejects.toMatchObject({ status: 403 });
    expect(state.writes).toEqual([]);
  });

  it('контакт уже есть — его берём, право заводить контакты не нужно', async () => {
    state.allowed = new Set(['deal:create']);
    state.existingContact = 70;
    const r = await convertMessage(viewer, 5, { ...input, target: 'deal' });
    expect(r.contactId).toBe(70);
    expect(state.writes).not.toContain('contact');
  });

  it('организации нет и заводить контрагентов нельзя — 403', async () => {
    state.allowed = new Set(['deal:create', 'contact:create']);
    await expect(convertMessage(viewer, 5, { ...input, target: 'deal', companyName: 'ООО Ромашка' }))
      .rejects.toMatchObject({ status: 403 });
    expect(state.created).toBe(0);
  });

  it('письмо уже стало обращением — 409 с номером, второй раз не дописываем', async () => {
    state.allowed = new Set(['ticket:create', 'contact:create']);
    state.existingTicket = 4242;
    await expect(convertMessage(viewer, 5, { ...input, target: 'ticket' }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('№4242') });
    expect(state.ingested).toBe(0);
  });

  it('нет права на обращения — 403', async () => {
    state.allowed = new Set(['contact:create']);
    await expect(convertMessage(viewer, 5, { ...input, target: 'ticket' })).rejects.toMatchObject({ status: 403 });
    expect(state.ingested).toBe(0);
  });
});

// Жучок №197: из своего исходящего письма контактом предлагался сам сотрудник.
describe('контакт при создании записи из письма', () => {
  it('свой адрес контактом не становится — 400 до первой записи', async () => {
    state.allowed = new Set(['task:create', 'contact:create']);
    state.own = ['me@example.com', 'me@avateam.ru'];
    await expect(convertMessage(viewer, 5, { ...input, target: 'task', contactEmail: 'Me@Example.com' }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('собственный адрес') });
    expect(state.writes).toEqual([]);
    expect(state.created).toBe(0);
  });

  it('без контакта запись создаётся, контакт не заводится и адрес не нужен', async () => {
    state.allowed = new Set(['task:create']);
    const r = await convertMessage(viewer, 5, { ...input, target: 'task', contactEmail: '', withContact: false });
    expect(r.contactId).toBeNull();
    expect(state.created).toBe(1);
    expect(state.writes).not.toContain('contact');
    expect(state.writes.some((w) => w.startsWith('UPDATE email_messages'))).toBe(false);
  });

  it('обращение без клиента не создаётся', async () => {
    state.allowed = new Set(['ticket:create', 'contact:create']);
    await expect(convertMessage(viewer, 5, { ...input, target: 'ticket', contactEmail: '', withContact: false }))
      .rejects.toMatchObject({ status: 400 });
    expect(state.ingested).toBe(0);
  });
});

// L10: срок задачи из письма — завтра 18:00 по времени человека, не сервера.
describe('defaultDueAt', () => {
  it('завтра 18:00 в поясе человека', () => {
    const now = new Date('2026-10-16T22:30:00Z'); // во Владивостоке уже 17.10, 08:30
    expect(defaultDueAt('Asia/Vladivostok', now)).toBe('2026-10-18T08:00:00.000Z');
    expect(defaultDueAt('Europe/Moscow', now)).toBe('2026-10-18T15:00:00.000Z');
  });
});
